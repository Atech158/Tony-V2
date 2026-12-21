import asyncio
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
import numpy as np
import pytest
from google.genai import types
from tony.contracts import State, RPC
from tony.provider import GeminiLive
from tony.audio import AudioEngine

def test_audio_pcm_levels_and_bounded_buffers():
 a=AudioEngine();assert a.amplitude(b'\0'*960)==0
 assert a.amplitude((np.ones(100)*10000).astype('<i2').tobytes())>0
 for _ in range(100):a._enqueue(b'\0'*640)
 assert a.capture.qsize()==25 and a.dropped==75
 a.playback.put(b'1234');a.pending=b'12';a.interrupt()
 assert a.playback.empty() and not a.pending

@pytest.mark.parametrize('message,classification',[('401 api key invalid','authentication'),('429 quota exhausted','quota'),('404 model unavailable','model'),('microphone permission denied','permission'),('network closed','network')])
def test_error_classification(message,classification):
 assert GeminiLive.classify_error(RuntimeError(message))==classification

def test_state_machine(core):
 core.transition(State.unlocking);core.transition(State.connecting);core.transition(State.listening)
 core.transition(State.speaking);core.transition(State.interrupted);core.transition(State.listening)
 with pytest.raises(ValueError):core.transition(State.unlocking)

@pytest.mark.asyncio
async def test_transcripts_tool_calls_interruption(core):
 p=core.provider;p.cid=core.store.create_conversation();p.session=NS(send_tool_response=AsyncMock())
 core.transition(State.connecting);core.transition(State.listening)
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(input_transcription=types.Transcription(text='Remember short replies'))))
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(output_transcription=types.Transcription(text='Saved.'))))
 await p.handle(types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[types.FunctionCall(id='t1',name='save_memory',args={'title':'Style','content':'Short replies'})])))
 assert p.session.send_tool_response.await_count==1 and len(core.store.search())==1
 core.audio.playback.put(b'\0'*960)
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(interrupted=True)))
 assert core.audio.playback.empty() and core.state==State.listening
 p.voice=False
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True)))
 assert len(core.store.conversation(p.cid)['messages'])==1  # interrupted output is discarded

@pytest.mark.asyncio
async def test_resumption_and_cancelled_tool(core):
 p=core.provider;p.cid=core.store.create_conversation();p.session=NS(send_tool_response=AsyncMock())
 await p.handle(types.LiveServerMessage(session_resumption_update=types.LiveServerSessionResumptionUpdate(resumable=True,new_handle='test-handle')))
 assert p.resume_handle=='test-handle'
 await p.handle(types.LiveServerMessage(tool_call_cancellation=types.LiveServerToolCallCancellation(ids=['cancelled'])))
 await p.handle(types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[types.FunctionCall(id='cancelled',name='save_memory',args={'title':'No','content':'Cancelled'})])))
 assert not core.store.search() and not p.session.send_tool_response.await_count

@pytest.mark.asyncio
async def test_config_and_missing_credential(core,monkeypatch):
 monkeypatch.setattr(core.credentials,'get',lambda:None)
 with pytest.raises(ValueError,match='missing'):await core.provider.connect()
 assert core.audio.input is None
 config=core.provider.config();assert config.response_modalities==['AUDIO']
 assert len(config.tools[0].function_declarations)>=20
 assert 'untrusted' in str(config.system_instruction)

@pytest.mark.asyncio
async def test_wake_missing_and_privacy(core):
 core.wake.builtin_model=core.wake.directory/"absent-builtin"
 await core.wake.start(None,.6)
 assert core.wake.task is None and core.audio.input is None and 'not configured' in core.wake.status
 with pytest.raises(PermissionError):await core.rpc(RPC(action='audio.mic_test'))

@pytest.mark.asyncio
async def test_shutdown_cancels_pending_session(core):
 core.provider.task=asyncio.create_task(asyncio.sleep(30))
 await core.provider.disconnect()
 assert core.provider.task is None and core.audio.input is None

@pytest.mark.asyncio
async def test_outgoing_native_pcm_and_cancellation(core):
 p=core.provider;p.session=NS(send_realtime_input=AsyncMock())
 chunk=b'\x01\x00'*320;core.audio._enqueue(chunk)
 task=asyncio.create_task(p._capture_sender())
 await asyncio.sleep(.01);task.cancel()
 with pytest.raises(asyncio.CancelledError):await task
 blob=p.session.send_realtime_input.call_args.kwargs['audio']
 assert blob.data==chunk and blob.mime_type=='audio/pcm;rate=16000'

@pytest.mark.asyncio
async def test_incoming_audio_and_local_stop(core):
 p=core.provider;p.cid=core.store.create_conversation()
 core.transition(State.connecting);core.transition(State.listening)
 audio=types.LiveServerMessage(server_content=types.LiveServerContent(model_turn=types.Content(role='model',parts=[types.Part(inline_data=types.Blob(data=b'\0'*960,mime_type='audio/pcm;rate=24000'))])))
 await p.handle(audio)
 assert core.state==State.speaking and core.audio.playback.qsize()==1
 await p.interrupt();await p.handle(audio)
 assert core.audio.playback.empty()  # stale audio suppressed until next user input/turn

@pytest.mark.parametrize('error',['401 invalid key','429 quota','404 model unavailable'])
@pytest.mark.asyncio
async def test_terminal_provider_errors_do_not_retry(core,error):
 class FailingConnection:
  async def __aenter__(self):raise RuntimeError(error)
  async def __aexit__(self,*args):return False
 connect=lambda **_:FailingConnection()
 from unittest.mock import Mock
 mock_connect=Mock(side_effect=connect)
 core.provider.client=NS(aio=NS(live=NS(connect=mock_connect),aclose=AsyncMock()))
 core.provider.cid=core.store.create_conversation();core.provider.voice=False
 await core.provider._run()
 assert mock_connect.call_count==1 and core.state==State.error and core.provider.ready.is_set()
 assert core.audio.input is None

@pytest.mark.asyncio
async def test_device_loss_detected(core,monkeypatch):
 async def no_chunk(*args,**kwargs):
  args[0].close()
  raise TimeoutError
 monkeypatch.setattr('tony.provider.asyncio.wait_for',no_chunk)
 with pytest.raises(RuntimeError,match='disconnected'):await core.provider._capture_sender()

@pytest.mark.asyncio
async def test_final_input_provenance(core):
 p=core.provider;p.cid=core.store.create_conversation();p.session=NS(send_tool_response=AsyncMock());p.voice=False
 core.transition(State.connecting);core.transition(State.listening)
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(input_transcription=types.Transcription(text='Keep replies short.',finished=True))))
 await p.handle(types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[types.FunctionCall(id='source',name='save_memory',args={'title':'Reply style','content':'Short replies'})])))
 m=core.store.search()[0]
 assert m['source_message_id']==core.last_message and m['source_conversation_id']==p.cid
 await p.handle(types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True)))
 assert len(core.store.conversation(p.cid)['messages'])==1

@pytest.mark.asyncio
async def test_wake_local_threshold_and_debounce(core,monkeypatch):
 # Synthetic inference outputs verify lifecycle only, never acoustic accuracy.
 core.wake.sessions=[object(),object(),object()]
 core.wake.on_detect=AsyncMock()
 def infer(session,value):
  if session is core.wake.sessions[0]:return np.ones((1,8,32),dtype=np.float32)
  if session is core.wake.sessions[1]:return np.ones((1,96),dtype=np.float32)
  return np.array([[.99]],dtype=np.float32)
 monkeypatch.setattr(core.wake,'_run_model',infer)
 task=asyncio.create_task(core.wake._run(.6));core.wake.task=task
 for _ in range(40):
  core.audio._enqueue(b'\0'*2560)
  await asyncio.sleep(.001)
  if task.done():break
 await asyncio.wait_for(task,2)
 assert core.wake.on_detect.await_count==1 and core.wake.task is None
 assert core.wake.status=='Hey Tony detected'

@pytest.mark.asyncio
async def test_wake_test_does_not_open_provider(core,monkeypatch):
 core.wake.sessions=[object(),object(),object()];core.wake.test_only=True
 core.wake.on_detect=AsyncMock()
 def infer(session,value):
  if session is core.wake.sessions[0]:return np.ones((1,8,32),dtype=np.float32)
  if session is core.wake.sessions[1]:return np.ones((1,96),dtype=np.float32)
  return np.array([[.99]],dtype=np.float32)
 monkeypatch.setattr(core.wake,'_run_model',infer)
 task=asyncio.create_task(core.wake._run(.6));core.wake.task=task
 for _ in range(40):
  core.audio._enqueue(b'\0'*2560);await asyncio.sleep(.001)
  if task.done():break
 await asyncio.wait_for(task,2)
 assert core.wake.on_detect.await_count==0 and core.provider.task is None
 assert core.events[-1]['kind']=='wake_test'
