"""Read-only sandbox processes; writes/network require one-use UI approval."""
import asyncio
import os
import shutil
import signal
import shlex
import re
import time
import tempfile
from typing import Literal
from pathlib import Path
from pydantic import Field
from .contracts import Strict
from .security import redact, SECRET_PATTERN
from .storage import uid
from . import terminal_sandbox

PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin'
OUTPUT_LIMIT = 32000
TIMEOUT_SECONDS = 30
ANSI = re.compile(r'\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))')

class TerminalRequest(Strict):
    argv: list[str] = Field(min_length=1, max_length=100)
    directory: str = Field(default='', max_length=2000)
    reason: str = Field(min_length=1, max_length=500)
    mode: Literal['read_only', 'write'] = 'read_only'
    network: bool = False

class TerminalDecision(Strict):
    id: str = Field(max_length=100)
    approve: bool

class TerminalTextInput(Strict):
    command: str = Field(min_length=1, max_length=16000)
    directory: str = Field(default='', max_length=2000)
    mode: Literal['read_only', 'write'] = 'read_only'
    network: bool = False

class TerminalManager:
    def __init__(self, core):
        self.core = core
        self.requests = {}
        self.process = None
        self.task = None
        self.default_workspace = Path.home()/'Tony Workspace'

    def snapshot(self):
        return [{k:r[k] for k in ('id','argv','directory','reason','status','output','exit_code','mode','network','workspace')} for r in self.requests.values() if not r.get('dismissed')]

    def dismiss(self,id):
        r=self.requests.get(id)
        if not r or r['status'] in ('awaiting_approval','running'):raise ValueError('Stop or finish the command before closing it.')
        r['dismissed']=True
        self.core.emit('terminal_changed',{})

    def request_text(self, value: TerminalTextInput):
        return self.request(TerminalRequest(argv=shlex.split(value.command),directory=value.directory,reason='Command entered in Tony settings.',mode=value.mode,network=value.network))

    def request(self, value: TerminalRequest):
        settings = self.core.store.settings()
        if not settings.terminal_enabled:
            raise PermissionError('Terminal access is off. Enable it in Settings → Terminal; every command still needs approval.')
        if (self.task and not self.task.done()) or any(r['status'] in ('awaiting_approval', 'running') for r in self.requests.values()):
            raise ValueError('A terminal request is already pending or running.')
        if any(not arg or '\x00' in arg or len(arg) > 8000 for arg in value.argv) or sum(map(len, value.argv)) > 16000:
            raise ValueError('Invalid command arguments.')
        if SECRET_PATTERN.search(' '.join(value.argv)):
            raise ValueError('Do not put credentials in terminal arguments.')
        program = shutil.which(value.argv[0], path=PATH)
        if not program:
            raise ValueError('Executable was not found. Use an installed executable or its absolute path.')
        program = str(Path(program).resolve())
        if Path(program).name in ('sudo', 'su', 'security'):
            raise PermissionError('Privilege escalation and direct Keychain commands are not supported.')
        root = Path(settings.terminal_directory or self.default_workspace).expanduser().resolve()
        if root in (Path('/'),Path.home(),Path('/Users'),Path('/Library'),Path('/System'),Path('/private'),Path('/usr'),Path('/Applications'),Path('/opt')):
            raise ValueError('Choose a project folder for the terminal sandbox, not a system folder or your whole home directory.')
        if not settings.terminal_directory:root.mkdir(parents=True,exist_ok=True,mode=0o700)
        directory = Path(value.directory or root).expanduser().resolve()
        if not directory.is_relative_to(root):
            raise PermissionError('The working directory must be inside the sandbox folder selected in Settings → Terminal.')
        if not directory.is_dir():
            raise ValueError('Working directory does not exist.')
        if not Path('/usr/bin/sandbox-exec').is_file():
            raise ValueError('The macOS command sandbox is unavailable; no command was run.')
        executable = Path(program)
        record = {'id': uid(), 'argv': [program, *value.argv[1:]], 'directory': str(directory),
                  'reason': redact(value.reason), 'status': 'awaiting_approval' if value.mode=='write' or value.network else 'running', 'created': time.monotonic(),
                  'mode':value.mode,'network':value.network,'workspace':str(root),
                  'executable_identity': [executable.stat().st_dev, executable.stat().st_ino, executable.stat().st_mtime_ns],
                  'conversation_id': self.core.provider.cid, 'output': '', 'exit_code': None}
        self.requests = {record['id']: record}
        if record['status']=='running':self.task=self.core.spawn(self._run(record))
        self.core.emit('terminal_changed', {})
        return {'id': record['id'], 'status': record['status'], 'message': 'Awaiting approval in Tony. The command has not run.' if record['status']=='awaiting_approval' else 'Running automatically in the read-only sandbox. Use get_terminal_result for the actual result.'}

    def result(self, id):
        if id not in self.requests:
            raise ValueError('Unknown terminal request.')
        r = self.requests[id]
        return {k: r[k] for k in ('id', 'status', 'output', 'exit_code')}

    def decide(self, value: TerminalDecision):
        r = self.requests.get(value.id)
        if not r or r['status'] != 'awaiting_approval':
            raise ValueError('This approval is no longer valid.')
        # Consume approval before scheduling: double-clicks and retries cannot rerun it.
        if not value.approve:
            r['status'] = 'denied'
        elif time.monotonic() - r['created'] > 120:
            r['status'] = 'expired'
        elif not self.core.store.settings().terminal_enabled:
            r['status'] = 'cancelled'
        else:
            p = Path(r['argv'][0]); stat = p.stat()
            if r['executable_identity'] != [stat.st_dev, stat.st_ino, stat.st_mtime_ns]:
                r['status'] = 'cancelled'
                raise ValueError('Executable changed. Request and review the command again.')
            r['status'] = 'running'
            self.task = self.core.spawn(self._run(r))
        self.core.emit('terminal_changed', {})
        return self.result(value.id)

    async def _stop_process(self):
        p = self.process
        if p:
            try: os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            await p.wait()

    async def cancel(self):
        for r in self.requests.values():
            if r['status'] in ('running', 'awaiting_approval'):
                r['status'] = 'cancelled'
        if self.task and self.task is not asyncio.current_task():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        self.task = None
        await self._stop_process()
        self.core.emit('terminal_changed', {})

    async def _run(self, r):
        scratch = tempfile.TemporaryDirectory(prefix='tony-command-')
        buffers = []
        size = 0
        truncated = False
        async def read(stream):
            nonlocal size, truncated
            while chunk := await stream.read(4096):
                remaining = OUTPUT_LIMIT - size
                if remaining > 0:
                    buffers.append(chunk[:remaining]); size += min(remaining, len(chunk))
                if len(chunk) > remaining:
                    truncated = True
        try:
            # Keep tokens/API keys, Python bootstrap variables, agent configuration,
            # inherited shell configuration and process stdin out of subprocesses.
            env = {'PATH': PATH, 'HOME': scratch.name, 'TMPDIR':scratch.name, 'LANG': 'en_US.UTF-8', 'TERM': 'dumb',
                   'GIT_TERMINAL_PROMPT': '0', 'GIT_OPTIONAL_LOCKS':'0','PYTHONDONTWRITEBYTECODE':'1','NO_COLOR': '1'}
            argv=terminal_sandbox.command(r['argv'],Path(r['workspace']),Path(scratch.name),self.core.store.path,r['mode']=='write',r['network'])
            self.process = await asyncio.create_subprocess_exec(*argv, cwd=r['directory'], env=env,
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                start_new_session=True)
            async with asyncio.timeout(TIMEOUT_SECONDS):
                await asyncio.gather(read(self.process.stdout), read(self.process.stderr), self.process.wait())
            r['exit_code'] = self.process.returncode
            r['status'] = 'completed' if r['exit_code'] == 0 else 'failed'
        except TimeoutError:
            r['status'] = 'timed_out'
        except asyncio.CancelledError:
            r['status'] = 'cancelled'
            raise
        except (OSError, ValueError):
            r['status'] = 'failed'
            buffers.append(b'Command could not be started.')
        finally:
            await self._stop_process()
            self.process = None
            scratch.cleanup()
            text = ANSI.sub('', b''.join(buffers).decode('utf-8', errors='replace'))
            r['output'] = redact(''.join(c for c in text if c in '\n\t' or ord(c)>=32))
            if truncated: r['output'] += '\n[Output truncated]'
            self.core.store.audit('terminal.' + r['status'], r['conversation_id'])
            self.core.emit('terminal_changed', {})
        if self.core.provider.session and r['conversation_id'] == self.core.provider.cid:
            await self.core.provider.terminal_result(self.result(r['id']))
