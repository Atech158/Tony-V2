"""One native input/output owner. Fixed-size callback buffers; no raw audio persisted."""
import asyncio
import queue
import time
import threading
import numpy as np
import sounddevice as sd

class AudioEngine:
    def __init__(self):
        self.input=None;self.output=None;self.capture=asyncio.Queue(maxsize=25)
        self.playback=queue.Queue(maxsize=100);self.pending=b''
        self._output_lock=threading.Lock();self._output_generation=0
        self._buffering=True;self._turn_finished=False;self._meter_data=b''
        self.prefill_ms=180;self.rebuffers=0;self.output_underflows=0;self.audible_until=0.
        self.level_in=0.;self.level_out=0.;self.muted=False;self.echo_gate=True
        self.waveform_in=[0.]*41;self.waveform_out=[0.]*41
        self.last_output=0.;self.error=None;self.dropped=0;self.sample_rate=16000
        self.input_name=None;self.input_device=None;self.input_started=0.;self.input_callbacks=0;self.last_input_callback=0.;self.last_input_signal=0.
    @staticmethod
    def devices():
        devices=sd.query_devices();defaults=sd.default.device
        return [{'id':i,'name':d['name'],'input':d['max_input_channels'],'output':d['max_output_channels'],'sample_rate':d['default_samplerate'],'default_input':i==defaults[0],'virtual_input':any(term in d['name'].lower() for term in ('blackhole','loopback','soundflower','virtual'))} for i,d in enumerate(devices)]
    @staticmethod
    def amplitude(data):
        a=np.frombuffer(data,dtype='<i2').astype(np.float32)/32768.
        return min(1.,float(np.sqrt(np.mean(a*a)))*5) if len(a) else 0.
    @staticmethod
    def waveform(data):
        a=np.frombuffer(data,dtype='<i2')
        return (a[np.linspace(0,len(a)-1,41).astype(int)].astype(float)/32768.).tolist() if len(a) else [0.]*41
    def _enqueue(self,data):
        if self.capture.full(): self.capture.get_nowait();self.dropped+=1
        self.capture.put_nowait(data)
    def start_input(self,device=None,rate=16000,blocksize=0):
        self.stop_input();loop=asyncio.get_running_loop();self.sample_rate=rate
        self.input_callbacks=0;self.input_started=time.monotonic();self.last_input_signal=0.;self.last_input_callback=0.;self.error=None
        def callback(indata,frames,timing,status):
            if status: self.error='Microphone overflow or device warning.'
            data=bytes(indata)
            self.input_callbacks+=1;self.last_input_callback=time.monotonic()
            self.level_in=self.amplitude(data)
            self.waveform_in=self.waveform(data)
            if self.level_in>.005:self.last_input_signal=time.monotonic()
            if not self.muted:
                # Preserve the input clock/VAD stream while blocking speaker echo.
                gated=self.echo_gate and (self.output_busy() or time.monotonic()-self.last_output<.2)
                loop.call_soon_threadsafe(self._enqueue,b'\0'*len(data) if gated else data)
        try:
            info=sd.query_devices(device,kind='input')
            self.input_name=info['name'];self.input_device=int(info.get('index',device if device is not None else sd.default.device[0]))
            sd.check_input_settings(device=device,channels=1,dtype='int16',samplerate=rate)
            self.input=sd.RawInputStream(device=device,channels=1,samplerate=rate,blocksize=blocksize or int(rate*.02),dtype='int16',callback=callback)
            self.input.start()
        except Exception as e:
            self.stop_input();self.error='Microphone could not start: '+str(e).split('\n')[0][:180]
            raise RuntimeError(self.error+'. Select a physical microphone and check macOS System Settings → Privacy & Security → Microphone → TONY.') from None
    def input_status(self):
        capturing=bool(self.input and self.input.active)
        silent_for=max(0.,time.monotonic()-(self.last_input_signal or self.input_started)) if capturing else 0.
        virtual=bool(self.input_name and any(x in self.input_name.lower() for x in ('blackhole','loopback','soundflower','virtual')))
        return {'capturing':capturing,'device_name':self.input_name,'device_id':self.input_device,'sample_rate':self.sample_rate,'callbacks':self.input_callbacks,'level':self.level_in,'silent_for_seconds':round(silent_for,1),'virtual_input':virtual,'warning':('This is a virtual input. Select MacBook Pro Microphone or your physical microphone to hear your voice.' if virtual else 'No audio signal detected. Check the selected microphone and the macOS microphone permission.' if capturing and silent_for>=4 else None),'error':self.error}
    def start_output(self,device=None):
        self.stop_output()
        self.prefill_ms=180;self.rebuffers=0;self.output_underflows=0
        try:
            # Host-selected block sizes avoid an extra fixed-block adaptation
            # layer. Native high latency is more robust under host load.
            self.output=sd.RawOutputStream(device=device,channels=1,samplerate=24000,blocksize=0,latency='high',dtype='int16',callback=self._output_callback)
            self.output.start()
        except Exception:
            self.stop_output();raise RuntimeError('Speaker unavailable. Select a supported output device.') from None
    def _output_callback(self,outdata,frames,timing,status):
        needed=frames*2
        with self._output_lock:
            if getattr(status,'output_underflow',False):
                self.output_underflows+=1;self.error='Speaker underflow detected; playback buffering is active.'
            target=max(needed,int(48000*self.prefill_ms/1000)) if self._buffering and not self._turn_finished else needed
            while len(self.pending)<target:
                try:self.pending+=self.playback.get_nowait()
                except queue.Empty:break
            if self._buffering and len(self.pending)<target and not self._turn_finished:
                outdata[:]=b'\0'*needed
                self._meter_data=b''
                return
            self._buffering=False
            data=self.pending[:needed];self.pending=self.pending[needed:]
            outdata[:]=data+b'\0'*(needed-len(data))
            self._meter_data=data
            if data:
                now=time.monotonic();self.last_output=now
                dac=max(0.,getattr(timing,'outputBufferDacTime',0.)-getattr(timing,'currentTime',0.))
                self.audible_until=now+dac+len(data)/48000
            if len(data)<needed:
                if not self._turn_finished and data:
                    self.rebuffers+=1;self.prefill_ms=min(420,self.prefill_ms+60)
                elif not self._turn_finished and self.audible_until:
                    self.rebuffers+=1;self.prefill_ms=min(420,self.prefill_ms+60)
                self._buffering=True
            if self._turn_finished and not self.pending and self.playback.empty():
                self._turn_finished=False;self._buffering=True
    def update_output_meter(self):
        # UI analysis belongs on the event loop, not the real-time callback.
        data=self._meter_data
        self.level_out=self.amplitude(data);self.waveform_out=self.waveform(data)
    def output_busy(self):
        with self._output_lock:
            return bool(self.pending or not self.playback.empty() or time.monotonic()<self.audible_until)
    def finish_output_turn(self):
        with self._output_lock:self._turn_finished=True
    def output_status(self):
        with self._output_lock:
            return {'prefill_ms':self.prefill_ms,'rebuffer_events':self.rebuffers,'device_underflows':self.output_underflows,
                    'buffering':self._buffering,'speaker_drain_ms':max(0,round((self.audible_until-time.monotonic())*1000))}
    async def play(self,data):
        # Backpressure is bounded and cancellation-friendly. Do not silently drop response syllables.
        if len(data)%2:raise ValueError('Output PCM must contain complete 16-bit samples.')
        generation=self._output_generation
        for start in range(0,len(data),9600):
            while True:
                with self._output_lock:
                    if generation!=self._output_generation:return
                    if not self.playback.full():
                        self.playback.put_nowait(data[start:start+9600]);break
                await asyncio.sleep(.01)
    def interrupt(self):
        with self._output_lock:
            self._output_generation+=1
            while True:
                try:self.playback.get_nowait()
                except queue.Empty:break
            self.pending=b'';self._meter_data=b'';self._buffering=True;self._turn_finished=False;self.audible_until=0.
            self.level_out=0.;self.waveform_out=[0.]*41
    def stop_input(self):
        if self.input:
            self.input.abort();self.input.close();self.input=None
        self.level_in=0.;self.waveform_in=[0.]*41
        while not self.capture.empty(): self.capture.get_nowait()
    def stop_output(self):
        if self.output:
            self.output.abort();self.output.close();self.output=None
        self.interrupt()
    def close(self): self.stop_input();self.stop_output()
    async def speaker_test(self,device=None):
        self.start_output(device)
        tone=(np.sin(2*np.pi*440*np.arange(12000)/24000)*.12*32767).astype('<i2').tobytes()
        try:
            await self.play(tone);self.finish_output_turn()
            async with asyncio.timeout(5):
                while self.output_busy():await asyncio.sleep(.02)
        finally: self.stop_output()
