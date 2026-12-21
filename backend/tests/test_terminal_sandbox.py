import sys
import pytest
from tony.terminal import TerminalRequest,TerminalDecision
from tony.contracts import RPC

def setup(core,tmp_path):
    root=tmp_path/'workspace';root.mkdir()
    core.store.set_settings({'terminal_enabled':True,'terminal_directory':str(root)})
    return root

async def run(core,argv,mode='read_only'):
    id=core.terminal.request(TerminalRequest(argv=argv,reason='Sandbox isolation test.',mode=mode))['id']
    if mode=='write':core.terminal.decide(TerminalDecision(id=id,approve=True))
    await core.terminal.task
    return core.terminal.result(id)

@pytest.mark.asyncio
async def test_read_only_auto_runs_without_approval(core,tmp_path):
    setup(core,tmp_path)
    result=await run(core,['/bin/echo','sandbox ready'])
    assert result['status']=='completed',result
    assert result['output']=='sandbox ready\n'
    await core.rpc(RPC(action='terminal.dismiss',params={'id':result['id']}))
    assert core.snapshot()['terminal_requests']==[]
    assert core.terminal.result(result['id'])['status']=='completed'

@pytest.mark.asyncio
async def test_read_only_kernel_sandbox_denies_writes_and_network(core,tmp_path):
    root=setup(core,tmp_path);target=root/'must-not-exist'
    result=await run(core,[sys.executable,'-c',f'from pathlib import Path;Path({str(target)!r}).write_text("blocked")'])
    assert result['status']=='failed' and not target.exists(),result
    keep=root/'must-stay';keep.write_text('keep')
    result=await run(core,['/bin/rm','-f',str(keep)])
    assert result['status']=='failed' and keep.read_text()=='keep',result
    result=await run(core,[sys.executable,'-c','import socket;socket.create_connection(("127.0.0.1",9))'])
    assert result['status']=='failed' and ('PermissionError' in result['output'] or 'Operation not permitted' in result['output']),result

@pytest.mark.asyncio
async def test_approved_write_stays_inside_workspace_and_secrets_stay_blocked(core,tmp_path):
    root=setup(core,tmp_path);inside=root/'allowed';outside=tmp_path/'outside'
    code=f'from pathlib import Path;Path({str(inside)!r}).write_text("allowed");Path({str(outside)!r}).write_text("blocked")'
    result=await run(core,[sys.executable,'-c',code],'write')
    assert inside.read_text()=='allowed' and not outside.exists() and result['status']=='failed',result
    secret=root/'.env';secret.write_text('sandbox-private-sentinel')
    result=await run(core,['/bin/cat',str(secret)],'write')
    assert result['status']=='failed' and 'sandbox-private-sentinel' not in result['output'],result
    result=await run(core,[sys.executable,'-c',f'from pathlib import Path;Path({str(secret)!r}).write_text("changed")'],'write')
    assert result['status']=='failed' and secret.read_text()=='sandbox-private-sentinel',result

@pytest.mark.asyncio
async def test_read_access_outside_workspace_is_denied(core,tmp_path):
    root=setup(core,tmp_path);outside=tmp_path/'private-fact';outside.write_text('outside-sentinel')
    result=await run(core,['/bin/cat',str(outside)])
    assert result['status']=='failed' and 'outside-sentinel' not in result['output'],result
    link=root/'link';link.symlink_to(outside)
    result=await run(core,['/bin/cat',str(link)])
    assert result['status']=='failed' and 'outside-sentinel' not in result['output'],result
    result=await run(core,[sys.executable,'-c',f'from pathlib import Path;Path({str(link)!r}).write_text("changed")'],'write')
    assert result['status']=='failed' and outside.read_text()=='outside-sentinel',result

@pytest.mark.asyncio
async def test_model_cannot_choose_another_workspace_or_grant_itself_network(core,tmp_path):
    setup(core,tmp_path)
    with pytest.raises(PermissionError):core.terminal.request(TerminalRequest(argv=['/bin/echo','x'],directory=str(tmp_path),reason='Outside'))
    result=core.terminal.request(TerminalRequest(argv=['/bin/echo','x'],reason='Network access',network=True))
    assert result['status']=='awaiting_approval' and core.terminal.task is None
