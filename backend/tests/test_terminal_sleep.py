import asyncio
import os
import sys
import time
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
import pytest
from google.genai import types
from tony.contracts import RPC, State
from tony.terminal import TerminalRequest, TerminalDecision
from tony.security import Credentials

def propose(core, argv, directory):
    core.store.set_settings({'terminal_enabled':True,'terminal_directory':str(directory)})
    return core.terminal.request(TerminalRequest(argv=argv,directory=str(directory),reason='User requested test command.',mode='write'))['id']

@pytest.mark.asyncio
async def test_terminal_cannot_run_before_single_use_user_approval(core,tmp_path):
    target=tmp_path/'approval-proof'
    argv=[sys.executable,'-c',f'from pathlib import Path;Path({str(target)!r}).write_text("approved")']
    with pytest.raises(PermissionError):core.terminal.request(TerminalRequest(argv=argv,reason='test'))
    id=propose(core,argv,tmp_path)
    await asyncio.sleep(.02)
    assert not target.exists() and core.terminal.result(id)['status']=='awaiting_approval'
    # Neither a model-supplied confirmation nor an unknown tool can grant approval.
    assert not core.tools.execute('request_terminal_command',{'argv':['pwd'],'reason':'test','confirmed':True})['ok']
    assert not core.tools.execute('terminal.decide',{'id':id,'approve':True})['ok']
    await core.rpc(RPC(action='terminal.decide',params={'id':id,'approve':True}))
    with pytest.raises(ValueError):core.terminal.decide(TerminalDecision(id=id,approve=True))
    await core.terminal.task
    assert target.read_text()=='approved' and core.terminal.result(id)['status']=='completed'

@pytest.mark.asyncio
async def test_denied_expired_and_changed_commands_do_not_execute(core,tmp_path):
    id=propose(core,['/bin/echo','never'],tmp_path)
    core.terminal.decide(TerminalDecision(id=id,approve=False))
    assert core.terminal.result(id)['status']=='denied' and core.terminal.task is None
    id=propose(core,['/bin/echo','never'],tmp_path)
    core.terminal.requests[id]['created']=time.monotonic()-121
    core.terminal.decide(TerminalDecision(id=id,approve=True))
    assert core.terminal.result(id)['status']=='expired'
    executable=tmp_path/'example';executable.write_text('#!/bin/sh\nexit 0\n');executable.chmod(0o700)
    id=propose(core,[str(executable)],tmp_path)
    executable.write_text('#!/bin/sh\nexit 1\n')
    with pytest.raises(ValueError,match='changed'):core.terminal.decide(TerminalDecision(id=id,approve=True))
    assert core.terminal.result(id)['status']=='cancelled'

@pytest.mark.asyncio
async def test_output_bounded_redacted_and_environment_clean(core,tmp_path,monkeypatch):
    monkeypatch.setenv('GEMINI_API_KEY','not-for-child')
    token='ghp_'+'a'*35
    code="import os;print(os.getenv('GEMINI_API_KEY'));print('ghp_'+'a'*35);print('x'*100000)"
    id=propose(core,[sys.executable,'-c',code],tmp_path)
    core.terminal.decide(TerminalDecision(id=id,approve=True));await core.terminal.task
    r=core.terminal.result(id)
    assert r['status']=='completed' and len(r['output'])<32500
    assert 'None' in r['output'] and '[REDACTED]' in r['output'] and token not in r['output']
    assert '[Output truncated]' in r['output']
    # Commands and their output are ephemeral, not added to durable audit/history.
    assert token not in str(core.store.export()) and 'x'*1000 not in str(core.store.export())

@pytest.mark.asyncio
async def test_sleep_and_disable_cancel_pending_or_running_commands(core,tmp_path):
    id=propose(core,[sys.executable,'-c','import time;time.sleep(20)'],tmp_path)
    core.terminal.decide(TerminalDecision(id=id,approve=True))
    for _ in range(100):
        if core.terminal.process:break
        await asyncio.sleep(.01)
    pid=core.terminal.process.pid
    await core.sleep()
    assert core.terminal.result(id)['status']=='cancelled' and core.state==State.standby
    with pytest.raises(ProcessLookupError):os.kill(pid,0)
    id=propose(core,['/bin/echo','never'],tmp_path)
    await core.settings({'terminal_enabled':False})
    assert core.terminal.result(id)['status']=='cancelled'
    with pytest.raises(ValueError):core.terminal.decide(TerminalDecision(id=id,approve=True))

@pytest.mark.asyncio
async def test_timeout_and_nonzero_status_are_truthful(core,tmp_path,monkeypatch):
    monkeypatch.setattr('tony.terminal.TIMEOUT_SECONDS',.05)
    id=propose(core,[sys.executable,'-c','import time;time.sleep(20)'],tmp_path)
    core.terminal.decide(TerminalDecision(id=id,approve=True));await core.terminal.task
    assert core.terminal.result(id)['status']=='timed_out'
    monkeypatch.setattr('tony.terminal.TIMEOUT_SECONDS',30)
    id=propose(core,[sys.executable,'-c','raise SystemExit(7)'],tmp_path)
    core.terminal.decide(TerminalDecision(id=id,approve=True));await core.terminal.task
    assert core.terminal.result(id)['status']=='failed' and core.terminal.result(id)['exit_code']==7

@pytest.mark.asyncio
async def test_model_sleep_acknowledges_before_standby(core):
    p=core.provider;p.cid=core.store.create_conversation();p.voice=False
    p.session=NS(send_tool_response=AsyncMock());core.transition(State.connecting);core.transition(State.listening)
    session=p.session
    await p.handle(types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[types.FunctionCall(id='sleep',name='go_to_sleep',args={})])))
    task=p.sleep_task
    assert session.send_tool_response.await_count==1 and core.state==State.listening
    await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True)))
    await asyncio.wait_for(task,1)
    assert core.state==State.standby and p.session is None and core.audio.input is None

@pytest.mark.asyncio
async def test_model_sleep_times_out_if_provider_never_finishes(core,monkeypatch):
    monkeypatch.setattr('tony.provider.SLEEP_ACK_TIMEOUT',.01)
    core.transition(State.connecting);core.transition(State.listening)
    core.provider.queue_sleep()
    await asyncio.wait_for(core.provider.sleep_task,1)
    assert core.state==State.standby

def test_credential_cache_is_memory_only_and_invalidated(monkeypatch):
    c=Credentials();monkeypatch.setattr(c,'_check',lambda:None)
    reads=[];writes=[]
    monkeypatch.setattr('tony.security.keyring.get_password',lambda *args:reads.append(args) or 'test-credential')
    monkeypatch.setattr('tony.security.keyring.set_password',lambda *args:writes.append(args))
    monkeypatch.setattr('tony.security.keyring.delete_password',lambda *args:None)
    assert c.get()==c.get()=='test-credential' and len(reads)==1
    c.set('replacement-credential');assert c.get()=='replacement-credential' and len(reads)==1
    c.delete();assert c.get()=='test-credential' and len(reads)==2
    assert len(writes)==1

@pytest.mark.asyncio
async def test_startup_and_metadata_status_do_not_read_credentials(core,monkeypatch):
    def unexpected_read():raise AssertionError('Startup must not read a secret')
    monkeypatch.setattr(core.credentials,'get',unexpected_read)
    monkeypatch.setattr(core.credentials,'configured',lambda:True)
    await core.start()
    assert core.snapshot()['state']=='standby'
    assert await core.rpc(RPC(action='credential.status'))=={'configured':True,'available':True}

@pytest.mark.asyncio
async def test_sleep_cancels_activation_waiting_on_keychain(core,monkeypatch):
    waiting=asyncio.Event();authorized=asyncio.Event()
    client=NS(aio=NS(aclose=AsyncMock()))
    async def unlock():
        waiting.set();await authorized.wait();return client
    monkeypatch.setattr(core.provider,'make_client',unlock)
    activation=asyncio.create_task(core.activate())
    await waiting.wait();await core.sleep();authorized.set()
    with pytest.raises(asyncio.CancelledError):await activation
    assert core.state==State.standby and core.provider.task is None and core.audio.input is None
    client.aio.aclose.assert_awaited_once()
