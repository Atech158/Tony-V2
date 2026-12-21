import asyncio
import base64
from types import SimpleNamespace as NS
from unittest.mock import Mock
import numpy as np
import pytest
from tony.audio import AudioEngine
from tony.contracts import RPC

@pytest.fixture
def fake_input(monkeypatch):
    streams=[]
    class Stream:
        active=False
        def __init__(self,**kwargs):self.kwargs=kwargs;streams.append(self)
        def start(self):self.active=True
        def abort(self):self.active=False
        def close(self):self.active=False
    monkeypatch.setattr('tony.audio.sd.query_devices',lambda *a,**kw:{'name':'Physical microphone','index':1,'max_input_channels':1,'default_samplerate':48000})
    monkeypatch.setattr('tony.audio.sd.check_input_settings',lambda **kw:None)
    monkeypatch.setattr('tony.audio.sd.RawInputStream',Stream)
    return streams

@pytest.mark.asyncio
async def test_actual_callback_updates_level_meter_and_device(fake_input):
    a=AudioEngine();a.start_input(1)
    stream=fake_input[0];pcm=(np.ones(320)*4000).astype('<i2').tobytes()
    stream.kwargs['callback'](pcm,320,None,False)
    await asyncio.sleep(0)
    assert a.level_in>0 and a.input_status()['callbacks']==1
    assert a.input_status()['device_name']=='Physical microphone'
    assert a.capture.get_nowait()==pcm
    a.stop_input();assert not a.input_status()['capturing'] and a.level_in==0

def test_virtual_input_and_silence_warning():
    a=AudioEngine();a.input=NS(active=True);a.input_name='BlackHole 2ch'
    assert a.input_status()['virtual_input'] and 'virtual input' in a.input_status()['warning']
    a.input_name='Physical microphone';a.input_started=1
    assert 'No audio signal' in a.input_status()['warning']

@pytest.mark.asyncio
async def test_start_failure_does_not_claim_mic_test_started(core,monkeypatch):
    core.store.set_settings({'microphone_allowed':True})
    fail=Mock(side_effect=RuntimeError('device unavailable'))
    monkeypatch.setattr(core.audio,'start_input',fail)
    for _ in range(2):
        with pytest.raises(RuntimeError):await core.rpc(RPC(action='audio.mic_test'))
        assert not core.mic_test
    assert fail.call_count==2

@pytest.mark.asyncio
async def test_mic_test_clears_prior_mute_and_stops(core,fake_input):
    core.store.set_settings({'microphone_allowed':True,'microphone':1})
    core.audio.muted=True
    status=await core.rpc(RPC(action='audio.mic_test'))
    assert status['capturing'] and not core.audio.muted and core.mic_test
    events=await core.rpc(RPC(action='events'))
    assert events['microphone']['device_name']=='Physical microphone'
    status=await core.rpc(RPC(action='audio.mic_test'))
    assert not status['capturing'] and not core.mic_test

def bundle():
    manifest={'phrase':'Hey Tony','melspectrogram':'mel.onnx','embedding':'embedding.onnx','classifier':'hey_tony.onnx'}
    files={n:base64.b64encode(b'fixture-not-an-acoustic-model').decode() for n in ['mel.onnx','embedding.onnx','hey_tony.onnx']}
    return manifest,files

@pytest.mark.asyncio
async def test_missing_wake_bundle_is_actionable_not_raw_exception(core):
    core.wake.builtin_model=core.wake.directory/'absent-builtin'
    status=await core.rpc(RPC(action='wake.test'))
    assert status['code']=='model_missing' and not status['configured']
    assert 'Import' in status['message'] and 'Errno' not in status['status']
    assert core.audio.input is None and core.provider.task is None

@pytest.mark.asyncio
async def test_import_bundle_and_status_no_inference_or_provider(core):
    manifest,files=bundle()
    result=await core.rpc(RPC(action='wake.install',params={'manifest':manifest,'files':files}))
    assert result['configured'] and (core.wake.directory/'manifest.json').is_file()
    assert core.wake.sessions is None and core.provider.task is None and core.audio.input is None
    assert (await core.rpc(RPC(action='wake.status')))['configured']

@pytest.mark.parametrize('badname',['../escape.onnx','/tmp/escape.onnx','..\\escape.onnx'])
def test_model_import_rejects_traversal(core,badname):
    manifest,files=bundle();manifest['classifier']=badname
    with pytest.raises(ValueError):core.wake.install_bundle(manifest,files)
    assert not core.wake.directory.exists()

def test_invalid_model_import_preserves_existing_bundle(core):
    manifest,files=bundle();core.wake.install_bundle(manifest,files)
    existing=(core.wake.directory/'manifest.json').read_bytes()
    with pytest.raises(ValueError):core.wake.install_bundle(manifest,{**files,'hey_tony.onnx':'not-base64!'})
    assert (core.wake.directory/'manifest.json').read_bytes()==existing

def test_device_list_marks_virtual_default(monkeypatch):
    monkeypatch.setattr('tony.audio.sd.query_devices',lambda:[{'name':'BlackHole 2ch','max_input_channels':2,'max_output_channels':2,'default_samplerate':48000},{'name':'Physical microphone','max_input_channels':1,'max_output_channels':0,'default_samplerate':48000}])
    monkeypatch.setattr('tony.audio.sd.default',NS(device=[0,0]))
    devices=AudioEngine.devices()
    assert devices[0]['default_input'] and devices[0]['virtual_input']
    assert not devices[1]['default_input'] and not devices[1]['virtual_input']

@pytest.mark.asyncio
async def test_echo_gate_keeps_input_clock_with_silence_and_resumes_after_output(fake_input):
    a=AudioEngine();a.start_input(1)
    pcm=(np.ones(320)*4000).astype('<i2').tobytes()
    await a.play(b'\x01\x00'*480)
    fake_input[0].kwargs['callback'](pcm,320,None,False)
    await asyncio.sleep(0)
    assert a.capture.get_nowait()==bytes(len(pcm))
    assert a.level_in>0  # The local microphone meter still reflects the device.
    a.interrupt()
    fake_input[0].kwargs['callback'](pcm,320,None,False)
    await asyncio.sleep(0)
    assert a.capture.get_nowait()==pcm
    a.close()
