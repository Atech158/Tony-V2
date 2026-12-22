"""Bundled local phrase detection, with optional custom ONNX model override.

Vosk performs offline English decoding; only the exact Hey Tony word pair is
acted on. Transient standby text is never stored or sent to a provider.
"""
import asyncio
import base64
import os
import shutil
import tempfile
import uuid
import json
import time
import sys
from pathlib import Path
import numpy as np

BUILTIN_MODEL = (Path(sys._MEIPASS) if getattr(sys, 'frozen', False) else Path(__file__).resolve().parents[1]) / 'models' / 'vosk-model-small-en-us-0.15'

def phrase_score(result):
    """Accept consecutive actual decoded words, never a forced keyword grammar."""
    words=result.get('result', [])
    for a,b in zip(words,words[1:]):
        if a.get('word')=='hey' and b.get('word')=='tony':
            return min(float(a.get('conf',0)),float(b.get('conf',0)))
    return 0.

class WakeWordEngine:
    def __init__(self,audio,directory:Path,on_detect,builtin_model=BUILTIN_MODEL):
        self.audio=audio;self.directory=directory;self.on_detect=on_detect
        self.task=None;self.status='Not configured: install a custom Hey Tony model bundle.'
        self.score=0.;self.last_detected=0.;self.sessions=None;self.test_only=False;self.on_test=None
        self.builtin_model=Path(builtin_model);self.recognizer=None;self.model=None
        self.test_timeout=20
        self.status=self.setup_status()['message']
    def setup_status(self):
        path=self.directory/'manifest.json'
        if not path.is_file():
            required=['am/final.mdl','conf/model.conf','graph/HCLr.fst','graph/Gr.fst','graph/phones/word_boundary.int']
            if all((self.builtin_model/p).is_file() for p in required):
                return {'configured':True,'code':'builtin_ready','engine':'vosk','message':'Built-in offline Hey Tony detection is ready. Run the microphone test, then say Hey Tony.'}
            return {'configured':False,'code':'model_missing','message':'The built-in Hey Tony model is missing. Restart a source build with npm start to prepare it, or reinstall the packaged app. Manual activation remains available.'}
        try:
            manifest=json.loads(path.read_text())
            if not isinstance(manifest,dict) or manifest.get('phrase')!='Hey Tony':raise ValueError('The manifest must declare the phrase Hey Tony.')
            for key in ['melspectrogram','embedding','classifier']:
                name=manifest.get(key)
                if not isinstance(name,str) or Path(name).name!=name or not name.endswith('.onnx'):raise ValueError('Model filenames must be plain .onnx filenames inside the bundle.')
                candidate=(self.directory/name).resolve()
                if not candidate.is_relative_to(self.directory.resolve()) or not candidate.is_file():raise ValueError('A required model file is missing. Re-import the complete bundle.')
            return {'configured':True,'code':'ready','message':'Hey Tony model bundle installed. Run the local test to verify detection.'}
        except (ValueError,OSError,KeyError):
            return {'configured':False,'code':'invalid_bundle','message':'The Hey Tony bundle is incomplete or invalid. Import manifest.json and all three referenced ONNX files.'}
    def install_bundle(self,manifest,files):
        # Explicitly supplied model files only. Fixed sizes, no arbitrary paths,
        # URLs, archive extraction, scripts or provider calls.
        if self.task:raise ValueError('Stop wake-word detection before importing another bundle.')
        if self.directory.is_symlink():raise ValueError('The wake-word directory must not be a symbolic link.')
        if manifest.get('phrase')!='Hey Tony':raise ValueError('The bundle must declare phrase Hey Tony.')
        names=[manifest.get(k) for k in ['melspectrogram','embedding','classifier']]
        if any(not isinstance(n,str) or Path(n).name!=n or '/' in n or '\\' in n or not n.endswith('.onnx') for n in names):raise ValueError('Only plain ONNX filenames are accepted.')
        if len(set(names))!=3 or set(files)!=set(names):raise ValueError('Choose manifest.json and exactly the three ONNX files referenced by it.')
        decoded={}
        for name in names:
            try:data=base64.b64decode(files[name],validate=True)
            except (ValueError,TypeError):raise ValueError('Invalid model file encoding.') from None
            if not 1<=len(data)<=12_000_000:raise ValueError('Each ONNX model must be between 1 byte and 12 MB.')
            decoded[name]=data
        if sum(map(len,decoded.values()))>14_000_000:raise ValueError('Model bundle exceeds 14 MB.')
        self.directory.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        stage=Path(tempfile.mkdtemp(prefix='.wake-import-',dir=self.directory.parent))
        previous=self.directory.with_name('.wake-previous-'+uuid.uuid4().hex)
        try:
            for name,data in decoded.items():
                target=stage/name;target.write_bytes(data);target.chmod(0o600)
            (stage/'manifest.json').write_text(json.dumps(manifest));(stage/'manifest.json').chmod(0o600)
            if self.directory.exists():os.replace(self.directory,previous)
            try:os.replace(stage,self.directory)
            except BaseException:
                if previous.exists():os.replace(previous,self.directory)
                raise
            if previous.exists():shutil.rmtree(previous)
            self.sessions=None;self.status='Hey Tony model bundle installed — local test required.'
            return self.setup_status()
        finally:
            if stage.exists():shutil.rmtree(stage)
    def configure(self):
        status=self.setup_status()
        if not status['configured']:raise ValueError(status['message'])
        if status.get('engine')=='vosk':
            from vosk import Model, KaldiRecognizer, SetLogLevel
            SetLogLevel(-1)
            # Explicit path prevents Vosk's optional automatic network download.
            self.model=Model(str(self.builtin_model))
            self.recognizer=KaldiRecognizer(self.model,16000)
            self.recognizer.SetWords(True)
            return
        import onnxruntime as ort
        manifest=json.loads((self.directory/'manifest.json').read_text())
        files=[self.directory/manifest[key] for key in ['melspectrogram','embedding','classifier']]
        ort.disable_telemetry_events()
        opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1
        self.sessions=[ort.InferenceSession(str(p),opts,providers=['CPUExecutionProvider']) for p in files]
        self.status='Configured — hardware test required'
    async def start(self,device,sensitivity):
        if self.task:return
        setup=self.setup_status()
        if not setup['configured']:
            self.status=setup['message'];return
        try:
            self.configure();self.audio.start_input(device,16000,1280)
        except Exception:
            self.recognizer=None;self.model=None
            self.status='Could not start Hey Tony. Check the selected microphone, microphone permission and installed detection model.';return
        self.status='Listening locally for Hey Tony'
        self.score=0.
        self.task=asyncio.create_task(self._run_vosk(sensitivity) if self.recognizer else self._run(sensitivity))
    async def _run_vosk(self,sensitivity):
        deadline=time.monotonic()+self.test_timeout if self.test_only else None
        recognizer=self.recognizer
        model=self.model  # Keep native resources alive until any worker finishes.
        try:
            while True:
                remaining=deadline-time.monotonic() if deadline else None
                data=await asyncio.wait_for(self.audio.capture.get(),remaining)
                if await asyncio.to_thread(recognizer.AcceptWaveform,data):
                    # Standby text is transient: no events, files, history or provider.
                    result=json.loads(recognizer.Result())
                    self.score=phrase_score(result)
                    if self.score>=max(.55,.8-sensitivity*.25) and time.monotonic()-self.last_detected>5:
                        self.last_detected=time.monotonic();self.status='Hey Tony detected locally'
                        self.audio.stop_input();self.task=None
                        self.recognizer=None;self.model=None
                        if self.test_only:
                            if self.on_test:self.on_test()
                        else:await self.on_detect()
                        return
        except asyncio.TimeoutError:
            self.status='No Hey Tony detected in 20 seconds. Check your microphone and try again.'
        except asyncio.CancelledError:raise
        except Exception:
            self.status='Offline detection stopped. Check the selected microphone and retry.'
        finally:
            if self.task is asyncio.current_task():
                self.audio.stop_input();self.task=None
            if self.recognizer is recognizer:self.recognizer=None
            if self.model is model:self.model=None
    @staticmethod
    def _run_model(session,value):
        return session.run(None,{session.get_inputs()[0].name:value})[0]
    async def _run(self,sensitivity):
        waveform=np.empty(0,dtype=np.float32)
        mel=np.empty((0,32),dtype=np.float32);embeddings=np.empty((0,96),dtype=np.float32);hits=0
        try:
            while True:
                data=await self.audio.capture.get()
                samples=np.frombuffer(data,dtype='<i2').astype(np.float32)
                if len(samples)!=1280: continue
                waveform=np.concatenate([waveform,samples])[-1760:]
                # Inference runs off the event loop. 80 ms cadence, one inference worker.
                features=await asyncio.to_thread(self._run_model,self.sessions[0],waveform[None,:])
                features=np.squeeze(features)/10+2
                if features.ndim!=2 or features.shape[-1]!=32: raise ValueError('Unsupported mel frontend output shape.')
                mel=np.concatenate([mel,features],axis=0)[-76:]
                if len(mel)<76:continue
                embedded=await asyncio.to_thread(self._run_model,self.sessions[1],mel[None,:,:,None])
                embeddings=np.concatenate([embeddings,np.reshape(embedded,(-1,96))],axis=0)[-16:]
                if len(embeddings)<16:continue
                prediction=await asyncio.to_thread(self._run_model,self.sessions[2],embeddings[None,:,:])
                self.score=float(np.max(prediction));hits=hits+1 if self.score>=1-sensitivity else 0
                if hits>=2 and time.monotonic()-self.last_detected>5:
                    self.last_detected=time.monotonic();self.status='Hey Tony detected';self.audio.stop_input()
                    self.task=None
                    if self.test_only:
                        if self.on_test:self.on_test()
                    else:await self.on_detect()
                    return
        except asyncio.CancelledError: raise
        except Exception:
            self.status='Wake model incompatible or audio device disconnected.';self.audio.stop_input()
        finally: self.task=None
    async def stop(self):
        task=self.task;self.task=None
        if task and task is not asyncio.current_task():
            task.cancel()
            try: await task
            except asyncio.CancelledError: pass
        if task:self.audio.stop_input()
        self.recognizer=None;self.model=None
        if task:self.status='Stopped'
        if self.sessions: self.status='Stopped'
