import pytest
from tony.tools import ToolRegistry
from tony.security import Credentials,redact
from tony.contracts import RPC,MemoryInput
from tony.server import create_app
from aiohttp.test_utils import TestClient,TestServer

def test_tools_validation_permissions_idempotency(store):
 r=ToolRegistry(store)
 assert not r.execute('unknown',{})['ok']
 assert not r.execute('save_memory',{'title':'T'})['ok']
 assert not r.execute('save_memory',{'title':'T','content':'X','extra':1})['ok']
 a=r.execute('save_memory',{'title':'T','content':'X'},'same')
 b=r.execute('save_memory',{'title':'T','content':'X'},'same')
 assert a==b and len(store.search())==1
 assert not r.execute('save_memory',{'title':'T','content':'Y'},'same')['ok']
 id=a['data']['id']
 assert not r.execute('delete_memory',{'id':id},confirmed=True,origin='provider')['ok']
 assert r.execute('delete_memory',{'id':id},confirmed=True,origin='user')['ok']
 assert store.search()==[]

def test_automatic_writes_disabled(store):
 store.set_settings({'auto_extract':False});r=ToolRegistry(store)
 assert not r.execute('save_memory',{'title':'T','content':'X'})['ok']
 assert r.execute('save_memory',{'title':'T','content':'X'},origin='user')['ok']

def test_no_plaintext_fallback(monkeypatch):
 class Plaintext:pass
 monkeypatch.setattr('keyring.get_keyring',lambda:Plaintext())
 with pytest.raises(RuntimeError,match='plaintext'):Credentials().set('not-a-real-api-key')

def test_redaction():
 assert redact('api_key=private')=='[REDACTED]'
 assert 'secret' not in redact('password: secret')

@pytest.mark.asyncio
async def test_authenticated_ipc_and_origin(core):
 token='x'*64
 async with TestClient(TestServer(create_app(core,token))) as client:
  response=await client.post('/rpc',json={'action':'snapshot'});assert response.status==401
  response=await client.post('/rpc',json={'action':'snapshot'},headers={'Authorization':'Bearer '+token,'Origin':'https://evil.example'});assert response.status==403
  response=await client.post('/rpc',json={'action':'snapshot'},headers={'Authorization':'Bearer '+token});assert response.status==200
  body=await response.json();assert body['ok'] and not body['data']['memories']
  response=await client.post('/rpc',json={'action':'credential.set','params':{'value':'sensitive','oops':'never-echo-me'}},headers={'Authorization':'Bearer '+token})
  assert response.status==400 and 'never-echo-me' not in await response.text()

@pytest.mark.asyncio
async def test_settings_validation_and_deletion_confirmation(core):
 with pytest.raises(Exception):await core.rpc(RPC(action='settings',params={'unknown':True}))
 with pytest.raises(PermissionError):await core.rpc(RPC(action='data.clear',params={'scope':'memory'}))
 await core.rpc(RPC(action='settings',params={'reduced_motion':True,'user_name':'Tester'}))
 assert core.snapshot()['settings']['reduced_motion']
 with pytest.raises(ValueError):await core.rpc(RPC(action='run_shell',params={'command':'whoami'}))

def test_backup_path_traversal_rejected(store):
 with pytest.raises(ValueError):store.restore({'format':'tony-backup','version':1,'tables':{'../../etc/passwd':[]}})


def test_mac_tool_only_proposes_a_task(tmp_path, monkeypatch):
    from tony.core import Core

    monkeypatch.setenv('TONY_WORKSPACE_ENABLED', '1')
    core = Core(tmp_path)
    result = core.tools.execute('request_mac_task', {'text': 'Open Calculator'})
    assert result['ok']
    assert result['data']['state'] == 'proposed'
    assert core.events[-1]['kind'] == 'mac_task_proposed'
    assert core.events[-1]['data'] == {'text': 'Open Calculator', 'conversation_id': None}
    assert not core.tools.execute('request_mac_task', {'text': '  '})['ok']
    assert not core.tools.execute('request_mac_task', {'text': 'Open\nCalculator'})['ok']


@pytest.mark.asyncio
@pytest.mark.parametrize('text', [
    'Open chrome and check the insights in my yt studio tab that is open',
    'Open Chrome and check the insights from my open YouTube Studio.',
])
async def test_open_chrome_tab_request_and_worker_result_appear_in_chat(tmp_path, monkeypatch, text):
    from tony.core import Core

    monkeypatch.setenv('TONY_WORKSPACE_ENABLED', '1')
    core = Core(tmp_path)
    await core.rpc(RPC(action='text', params={'text': text}))
    event = core.events[-1]
    assert event['kind'] == 'mac_task_proposed'
    assert event['data'] == {'text': text, 'conversation_id': core.provider.cid}

    params = {'conversation_id': core.provider.cid, 'task_id': 'worker-task'}
    await core.rpc(RPC(action='mac.receipt', params={**params, 'state': 'running'}))
    result = RPC(action='mac.receipt', params={**params, 'state': 'done', 'detail': 'Studio showed 123 views.'})
    await core.rpc(result)
    await core.rpc(result)
    messages = core.store.conversation(core.provider.cid)['messages']
    assert [(message['role'], message['content']) for message in messages] == [
        ('user', text),
        ('assistant', 'Mac task started.'),
        ('assistant', 'Mac task finished. Studio showed 123 views.'),
    ]


def test_workspace_capabilities_distinguish_mac_tasks_and_openbot_setup(tmp_path, monkeypatch):
    from tony.core import Core

    monkeypatch.setenv('TONY_WORKSPACE_ENABLED', '1')
    core = Core(tmp_path)
    monkeypatch.setattr(core.credentials, 'configured', lambda name: False)
    capabilities = core.tools.execute('get_workspace_capabilities', {})['data']
    assert capabilities['mac_control']['entry'] == 'request_mac_task'
    assert capabilities['openbot']['setup'] == 'intelligence_key_required'
    assert 'create and manage bots' in capabilities['openbot']['features']
