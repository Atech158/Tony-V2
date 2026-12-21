import asyncio
from unittest.mock import Mock
import pytest
from tony.wakeword import BUILTIN_MODEL, WakeWordEngine, phrase_score

def test_phrase_requires_consecutive_words_and_both_confidences():
    assert phrase_score({'result':[{'word':'hey','conf':.9},{'word':'tony','conf':.8}]})==.8
    for words in [['tony'],['hey','tommy'],['hey','there','tony']]:
        assert phrase_score({'result':[{'word':w,'conf':1} for w in words]})==0

def test_installer_model_is_available_without_user_manifest(core):
    assert core.wake.setup_status()['engine']=='vosk'
    assert not (core.wake.directory/'manifest.json').exists()

@pytest.mark.asyncio
async def test_stop_releases_local_model_and_capture(core):
    core.wake.model=object();core.wake.recognizer=object()
    core.wake.task=asyncio.create_task(asyncio.sleep(60))
    core.wake.audio.stop_input=Mock()
    await core.wake.stop()
    assert core.wake.model is None and core.wake.recognizer is None
    core.wake.audio.stop_input.assert_called_once()

@pytest.mark.asyncio
async def test_local_detection_does_not_stop_new_live_capture(tmp_path):
    class Audio:
        capture=asyncio.Queue()
        stop_input=Mock()
    class Recognizer:
        def AcceptWaveform(self,data):return True
        def Result(self):return '{"result":[{"word":"hey","conf":1},{"word":"tony","conf":1}]}'
    audio=Audio()
    async def activate():
        # The wake stream must close BEFORE handing input ownership to live audio.
        audio.stop_input.assert_called_once()
    engine=WakeWordEngine(audio,tmp_path,activate)
    engine.recognizer=Recognizer()
    await audio.capture.put(b'pcm')
    engine.task=asyncio.create_task(engine._run_vosk(.5))
    await asyncio.wait_for(engine.task,2)
    audio.stop_input.assert_called_once()

@pytest.mark.asyncio
async def test_real_vosk_silence_never_detects(core):
    assert BUILTIN_MODEL.is_dir()
    core.wake.configure()
    for _ in range(30):
        assert not core.wake.recognizer.AcceptWaveform(bytes(2560)) or phrase_score(__import__('json').loads(core.wake.recognizer.Result()))==0
    await core.wake.stop()

@pytest.mark.asyncio
async def test_test_timeout_closes_capture_without_provider(core):
    core.wake.test_only=True;core.wake.test_timeout=.01
    core.wake.audio.stop_input=Mock()
    core.wake.task=asyncio.create_task(core.wake._run_vosk(.5))
    await asyncio.wait_for(core.wake.task,1)
    assert '20 seconds' in core.wake.status
    core.wake.audio.stop_input.assert_called_once()
    assert core.provider.task is None and core.wake.task is None
