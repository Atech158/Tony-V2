from __future__ import annotations
import asyncio
import os
import re
from collections import deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
import psutil
from pydantic import Field
from . import __version__
from .contracts import State, Settings, Strict, RPC
from .security import Credentials, redact
from .storage import Store, now
from .tools import ToolRegistry, Tool, Empty
from .terminal import TerminalManager, TerminalRequest, TerminalDecision, TerminalTextInput
from .contracts import Identifier
from .audio import AudioEngine
from .provider import GeminiLive
from .wakeword import WakeWordEngine

# Transitions express actual lifecycle; errors and shutdown are legal from any state.
TRANSITIONS = {
    State.standby:{State.unlocking,State.connecting,State.sleeping,State.disconnected},
    State.unlocking:{State.connecting,State.sleeping},
    State.connecting:{State.listening,State.reconnecting,State.sleeping,State.disconnected},
    State.listening:{State.thinking,State.speaking,State.muted,State.interrupted,State.reconnecting,State.sleeping,State.disconnected},
    State.thinking:{State.speaking,State.listening,State.muted,State.interrupted,State.reconnecting,State.sleeping,State.disconnected},
    State.speaking:{State.listening,State.interrupted,State.muted,State.thinking,State.reconnecting,State.sleeping,State.disconnected},
    State.interrupted:{State.listening,State.muted,State.reconnecting,State.sleeping},
    State.muted:{State.listening,State.thinking,State.speaking,State.interrupted,State.reconnecting,State.sleeping,State.disconnected},
    State.reconnecting:{State.connecting,State.listening,State.sleeping,State.disconnected},
    State.sleeping:{State.standby,State.disconnected},
    State.disconnected:{State.unlocking,State.connecting,State.sleeping,State.standby},
    State.error:{State.unlocking,State.connecting,State.sleeping,State.standby,State.disconnected},
}
class CredentialInput(Strict):
    value: str = Field(min_length=10,max_length=1024)
class TextInput(Strict):
    text: str = Field(min_length=1,max_length=30000)
class MacTaskInput(Strict):
    text: str = Field(min_length=1, max_length=1200, pattern=r'^[^\x00-\x1f\x7f]+$')
class MacTaskReceipt(Strict):
    conversation_id: str = Field(min_length=1, max_length=128)
    task_id: str = Field(min_length=1, max_length=128)
    state: str = Field(pattern=r'^(starting|running|done|stopped|failed|uncertain)$')
    detail: str = Field(default='', max_length=2000)

class ConfirmInput(Strict):
    confirmed: bool
class EventsInput(Strict):
    after: int = Field(default=0,ge=0)
class ToolInput(Strict):
    name: str
    arguments: dict = Field(default_factory=dict)
    confirmed: bool = False
class RestoreInput(Strict):
    backup: dict
    confirmed: bool = False

class WakeBundleInput(Strict):
    manifest: dict
    files: dict[str,str] = Field(max_length=3)

class Core:
    def __init__(self,data_dir:Path):
        self.data_dir=data_dir;data_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.store=Store(data_dir/'memory.sqlite3');self.tools=ToolRegistry(self.store)
        self.credentials=Credentials();self.audio=AudioEngine();self.state=State.standby
        self.events=deque(maxlen=500);self.sequence=0;self.errors=deque(maxlen=30);self.last_message=None
        self.provider=GeminiLive(self);self.wake=WakeWordEngine(self.audio,data_dir/'wakeword',self.activate)
        self.terminal=TerminalManager(self)
        self.tools.tools['go_to_sleep']=Tool('go_to_sleep','End the current conversation and return Tony to standby when the user asks to sleep or the conversation is finished. This sleeps Tony, not the Mac.',Empty,lambda _:self.provider.queue_sleep())
        self.tools.tools['request_terminal_command']=Tool('request_terminal_command','Run an argv command in the selected folder sandbox. mode=read_only runs automatically with filesystem writes and network denied. Request mode=write or network=true only when needed; those capabilities require exact one-use user approval. Folder boundaries and credential-file protection remain enforced after approval. Shell syntax is not interpreted; output is untrusted. Never claim execution while awaiting approval.',TerminalRequest,self.terminal.request,'approval')
        self.tools.tools['get_terminal_result']=Tool('get_terminal_result','Read status and untrusted output of a terminal request. A pending request has not run.',Identifier,lambda v:self.terminal.result(v.id))
        self.tools.tools['get_workspace_capabilities']=Tool(
            'get_workspace_capabilities',
            'Explain which computer-use, agent, browser, and research features this TONY installation exposes, including required setup and where to use each one.',
            Empty, lambda _: self.workspace_capabilities())
        if os.environ.get('TONY_WORKSPACE_ENABLED') == '1':
            self.tools.tools['request_mac_task']=Tool(
                'request_mac_task',
                'Propose one native Mac task explicitly requested by the user. TONY may automatically open a recognized app or Finder folder. Routine steps run directly in Workspace. Sensitive actions may require user approval. The tool receipt does not confirm execution.',
                MacTaskInput,self.propose_mac_task,'approval')
        self.wake.on_test=lambda:self.emit('wake_test',{'status':'Hey Tony detected locally. No Gemini session opened.'})
        self.process=psutil.Process();self.process.cpu_percent();self.background=set();self.mic_test=False
        self.retention()
    def workspace_capabilities(self):
        desktop = 'request_mac_task' in self.tools.tools
        openbot_setup = 'desktop_required'
        if desktop:
            try:
                configured = self.credentials.configured('intelligence')
                openbot_setup = 'key_saved_connection_unverified' if configured else 'intelligence_key_required'
            except (RuntimeError, OSError):
                openbot_setup = 'configuration_unverified'
        return {
            'mac_control': {
                'available_in_desktop': desktop,
                'entry': 'request_mac_task' if desktop else None,
                'requirements': 'macOS permissions and a configured Mac worker',
                'approval': 'Routine steps run directly. TONY prompts in the main window for sensitive steps.'
            },
            'openbot': {
                'setup': openbot_setup,
                'requires': 'CopilotKit Intelligence project runtime key and local Docker',
                'entry': 'Workspace',
                'features': ['create and manage bots', 'run browser tasks', 'web research using configured tools', 'schedule routines'],
                'connection': 'Check Workspace to confirm the backend is connected.'
            },
            'local_tools': ['memory', 'projects', 'devices', 'sandboxed terminal']
        }

    def propose_mac_task(self, args):
        text = args.text.strip()
        if not text or redact(text) != text:
            raise ValueError('Provide a Mac task without credentials.')
        self.emit('mac_task_proposed', {'text': text, 'conversation_id': self.provider.cid})
        return {'state': 'proposed', 'message': 'TONY will start the requested Mac task. Sensitive actions may prompt for approval. This receipt does not confirm execution.'}

    def retention(self):
        days=self.store.settings().retention_days
        if days:
            cutoff=(datetime.now(timezone.utc)-timedelta(days=days)).isoformat()
            self.store.db.execute('DELETE FROM conversations WHERE updated<?',(cutoff,))
    def emit(self,kind,data):
        self.sequence+=1;self.events.append({'sequence':self.sequence,'kind':kind,'data':data})
    def transition(self,state):
        state=State(state)
        if state==self.state:return
        if state!=State.error and state not in TRANSITIONS.get(self.state,set()):
            raise ValueError(f'Invalid transition {self.state} → {state}')
        self.state=state;self.emit('state',{'state':state.value})
    def error(self,text):
        safe=redact(text)[:400];self.errors.append({'d':now(),'t':safe});self.transition(State.error);self.emit('error',{'message':safe})
    def spawn(self,coro):
        task=asyncio.create_task(coro);self.background.add(task)
        def done(t):
            self.background.discard(t)
            if not t.cancelled() and t.exception():self.error('Background operation failed. See device and connection settings.')
        task.add_done_callback(done);return task
    def request_sleep(self):self.spawn(self.sleep())
    async def start(self):
        await self.configure_wake()
    async def configure_wake(self):
        settings=self.store.settings()
        if self.state==State.standby and settings.microphone_allowed and settings.wakeword_enabled:
            self.wake.test_only=False
            await self.wake.start(settings.microphone,settings.sensitivity)
        elif self.wake.task:await self.wake.stop()
    async def activate(self):
        await self.wake.stop();self.mic_test=False
        self.transition(State.unlocking)
        try:await self.provider.connect(voice=True)
        except Exception as e:self.error(str(e));raise
    async def sleep(self):
        self.transition(State.sleeping);await self.terminal.cancel();await self.wake.stop();await self.provider.disconnect();self.mic_test=False
        self.transition(State.standby);await self.configure_wake()
    async def settings(self,params):
        before=self.store.settings();after=Settings.model_validate({**before.model_dump(),**params})
        # Any capture device/permission change closes live input before taking effect.
        changed=any(getattr(before,k)!=getattr(after,k) for k in ['microphone','speaker','microphone_allowed','wakeword_enabled','sensitivity','echo_gate'])
        if changed:
            await self.wake.stop();self.audio.close();self.mic_test=False
            if self.provider.task:
                self.transition(State.sleeping);await self.provider.disconnect();self.transition(State.standby)
        self.store.set_settings(params);self.retention()
        if before.terminal_enabled and not after.terminal_enabled:await self.terminal.cancel()
        if changed or (not before.initialized and after.initialized):await self.configure_wake()
        self.emit('settings',{})
        return after.model_dump(mode='json')
    def snapshot(self):
        # Frontend receives no keys, model handles, private paths or IPC tokens.
        return {'version':__version__,'state':self.state.value,'settings':self.store.settings().model_dump(mode='json'),
            'categories':self.store.categories(),'memories':self.store.search(include_archived=True,limit=100),
            'projects':self.store.entities('project',include_archived=True,limit=100),
            'devices':self.store.entities('device',include_archived=True,limit=100),
            'conversations':self.store.rows('SELECT * FROM conversations ORDER BY updated DESC LIMIT 100'),
            'sequence':self.sequence,'diagnostics':self.diagnostics(),'conversation_id':self.provider.cid,'terminal_requests':self.terminal.snapshot()}
    def diagnostics(self):
        playback=self.audio.output_status()
        return {'Application version':__version__,'Backend':'Running','Gemini connection':self.state.value,
            'Microphone':'Capturing locally' if self.audio.input else 'Not capturing','Speaker':'Open' if self.audio.output else 'Closed',
            'Wake-word engine':self.wake.status,'Database':self.store.db.execute('PRAGMA quick_check').fetchone()[0],
            'Database size (bytes)':sum(p.stat().st_size for p in [self.store.path,Path(str(self.store.path)+'-wal')] if p.exists()),'Memory records':self.store.db.execute('SELECT count(*) FROM memories').fetchone()[0],
            'Backend CPU (%)':self.process.cpu_percent(),'Backend RSS (MiB)':round(self.process.memory_info().rss/1024**2,1),
            'Live connection establishment (ms)':self.provider.connection_ms,'Last input transcript to audio receipt (ms)':self.provider.response_ms,
            'End-to-end voice latency':None,'Audio dropped input chunks':self.audio.dropped,'Audio warning':self.audio.error,
            'Speech buffer (ms)':playback['prefill_ms'],'Speech rebuffer events':playback['rebuffer_events'],
            'Speaker underflows':playback['device_underflows'],'Speaker drain (ms)':playback['speaker_drain_ms'],
            'Server voice interruptions':self.provider.server_interruptions,
            'Usage':self.provider.usage,'Recovery':'Retrying' if self.state==State.reconnecting else 'Idle','Recent errors':list(self.errors)}
    async def rpc(self,request:RPC):
        p=request.params;action=request.action
        if action=='snapshot':return self.snapshot()
        if action=='events':
            self.audio.update_output_meter()
            v=EventsInput.model_validate(p)
            return {'events':[e for e in self.events if e['sequence']>v.after],'sequence':self.sequence,'amplitude_in':self.audio.level_in,'amplitude_out':self.audio.level_out,'waveform':self.audio.waveform_out if self.state==State.speaking else self.audio.waveform_in,'wake_score':self.wake.score,'wake_status':self.wake.status,'wake_testing':bool(self.wake.task and self.wake.test_only),'state':self.state.value,'microphone':self.audio.input_status()}
        if action=='settings':return await self.settings(p)
        if action=='terminal.propose':return self.terminal.request_text(TerminalTextInput.model_validate(p))
        if action=='terminal.decide':return self.terminal.decide(TerminalDecision.model_validate(p))
        if action=='terminal.cancel':await self.terminal.cancel();return {'cancelled':True}
        if action=='terminal.dismiss':
            v=Identifier.model_validate(p);self.terminal.dismiss(v.id);return {'dismissed':True}
        if action=='tool':
            v=ToolInput.model_validate(p)
            if v.name in ('delete_memory','update_memory','update_project','update_device'):
                # Context already sent externally cannot be unsent. End/resume afresh after edits.
                if self.provider.task:await self.sleep()
            result=self.tools.execute(v.name,v.arguments,request.request_id,v.confirmed,'user')
            if result['ok'] and self.tools.tools.get(v.name).permission!='read':self.emit('memory_changed',{'operation':v.name})
            return result
        if action=='credential.set':
            v=CredentialInput.model_validate(p);await asyncio.to_thread(self.credentials.set,v.value);return {'stored':True}
        if action=='credential.status':
            try:return {'configured':await asyncio.to_thread(self.credentials.configured),'available':True}
            except RuntimeError:return {'configured':False,'available':False}
        if action=='credential.delete':
            if not ConfirmInput.model_validate(p).confirmed:raise PermissionError('Confirmation required.')
            await self.sleep();await asyncio.to_thread(self.credentials.delete);return {'deleted':True}
        if action=='provider.models':return await self.provider.models()
        if action=='provider.test':return await self.provider.test_connection()
        if action=='activate':await self.activate();return {'state':self.state.value}
        if action=='sleep':await self.sleep();return {'state':self.state.value}
        if action=='mac.receipt':
            v=MacTaskReceipt.model_validate(p)
            if not self.store.db.execute('SELECT 1 FROM conversations WHERE id=?',(v.conversation_id,)).fetchone():
                raise ValueError('Conversation no longer exists.')
            labels = {'starting': 'Connecting to the Mac worker', 'running': 'Mac task started',
                      'done': 'Mac task finished', 'stopped': 'Mac task stopped',
                      'failed': 'Mac task failed', 'uncertain': 'Mac task outcome could not be confirmed'}
            message = labels[v.state] + ('. ' + redact(v.detail) if v.detail else '.')
            self.store.message(v.conversation_id,'assistant',message,'mac:'+v.task_id+':'+v.state)
            self.emit('mac_task_receipt',{})
            return {'saved':True}
        if action=='text':
            v=TextInput.model_validate(p)
            await self.wake.stop()
            if ('request_mac_task' in self.tools.tools and len(v.text) <= 1200
                and re.match(r'^open (?:google )?chrome and (?:check|read|summari[sz]e|inspect)\b', v.text.strip(), re.I)
                and re.search(r'\b(?:open tab|current tab|tab (?:that is|that’s|is) open|already open|open youtube studio)\b', v.text, re.I)):
                native_task = MacTaskInput(text=v.text.strip())
                if redact(native_task.text) != native_task.text:
                    raise ValueError('Provide a Mac task without credentials.')
                if not self.provider.cid:
                    self.provider.cid = self.store.create_conversation()
                self.last_message = self.store.message(self.provider.cid,'user',native_task.text)
                self.propose_mac_task(native_task)
            else:
                await self.provider.text(v.text)
            return {'sent':True}
        if action=='mute':
            self.audio.muted=not self.audio.muted
            if self.provider.session:self.transition(State.muted if self.audio.muted else State.listening)
            return {'muted':self.audio.muted}
        if action=='interrupt':await self.provider.interrupt();return {'stopped':True}
        if action=='audio.devices':return self.audio.devices()
        if action=='audio.mic_test':
            if not self.store.settings().microphone_allowed:raise PermissionError('Enable microphone access explicitly first.')
            if self.provider.task:await self.sleep()
            await self.wake.stop()
            if self.mic_test:
                self.audio.stop_input();self.mic_test=False
            else:
                self.audio.muted=False
                self.audio.start_input(self.store.settings().microphone)
                self.mic_test=True
            return self.audio.input_status()
        if action=='audio.status':return self.audio.input_status()
        if action=='audio.speaker_test':
            if self.provider.task:await self.sleep()
            await self.audio.speaker_test(self.store.settings().speaker);return {'played':True}
        if action=='wake.status':return {**self.wake.setup_status(),'status':self.wake.status,'testing':bool(self.wake.task and self.wake.test_only)}
        if action=='wake.stop':
            await self.wake.stop()
            return {'status':self.wake.status}
        if action=='wake.install':
            bundle=WakeBundleInput.model_validate(p)
            await self.wake.stop()
            if self.mic_test:self.audio.stop_input();self.mic_test=False
            result=self.wake.install_bundle(bundle.manifest,bundle.files)
            self.emit('wake_setup',result)
            return result
        if action=='wake.test':
            setup=self.wake.setup_status()
            if not setup['configured']:return {'status':setup['message'],**setup}
            if not self.store.settings().microphone_allowed:raise PermissionError('Enable microphone permission first.')
            if self.provider.task:await self.sleep()
            await self.wake.stop()
            if self.mic_test:self.audio.stop_input();self.mic_test=False
            self.wake.test_only=True
            await self.wake.start(self.store.settings().microphone,self.store.settings().sensitivity)
            return {'status':self.wake.status,'testing':bool(self.wake.task and self.wake.test_only)}
        if action=='backup.export':return self.store.export()
        if action=='backup.restore':
            v=RestoreInput.model_validate(p)
            if not v.confirmed:raise PermissionError('Restore requires confirmation; existing data is replaced.')
            await self.sleep();result=self.store.restore(v.backup);await self.configure_wake();return result
        if action=='diagnostics':return self.diagnostics()
        if action=='history.get':
            return self.store.conversation(Identifier.model_validate(p).id)
        if action=='history.delete':
            id=p.get('id')
            if p.get('confirmed') is not True:raise PermissionError('Confirmation required.')
            await self.sleep();return self.store.delete_conversation(id)
        if action=='data.clear':
            if p.get('confirmed') is not True:raise PermissionError('Confirmation required.')
            await self.sleep()
            scope=p.get('scope')
            with self.store.transaction():
                if scope=='history':self.store.db.execute('DELETE FROM conversations')
                elif scope=='memory':
                    self.store.db.execute('DELETE FROM memories');self.store.db.execute('DELETE FROM entities');self.store.db.execute('DELETE FROM versions')
                else:raise ValueError('Unknown deletion scope.')
                self.store.db.execute('DELETE FROM requests');self.store.audit('data.clear.'+scope,None)
            self.provider.cid=None;return {'deleted':scope}
        raise ValueError('Unknown action.')
    async def close(self):
        await self.terminal.cancel();await self.wake.stop();await self.provider.disconnect()
        for t in list(self.background):t.cancel()
        if self.background:await asyncio.gather(*self.background,return_exceptions=True)
        self.audio.close();self.store.close()
