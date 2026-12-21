import asyncio
from types import SimpleNamespace as NS
import numpy as np
import pytest
from tony.audio import AudioEngine

def render(audio,frames,now,dac=.08,status=False):
    block=bytearray(frames*2)
    audio._output_callback(block,frames,NS(currentTime=now,outputBufferDacTime=now+dac),status)
    return bytes(block)

@pytest.mark.asyncio
async def test_jittered_delivery_preserves_every_sample_without_mid_speech_silence(monkeypatch):
    clock=[10.];monkeypatch.setattr('tony.audio.time',NS(monotonic=lambda:clock[0]))
    a=AudioEngine()
    source=(np.arange(23040,dtype=np.int32)%16000+1000).astype('<i2').tobytes()
    chunks=[source[i:i+3840] for i in range(0,len(source),3840)]
    arrivals=[0,.08,.21,.24,.35,.40,.52,.56,.65,.76,.80,.90]
    emitted=[];blocks=[];index=0;now=0.;step=0
    while now<1.6:
        clock[0]=10+now
        while index<len(chunks) and arrivals[index]<=now:
            await a.play(chunks[index]);index+=1
            if index==len(chunks):a.finish_output_turn()
        frames=[480,256,1024,240][step%4]
        block=render(a,frames,clock[0]);blocks.append(block)
        emitted.append(a._meter_data)
        now+=frames/24000;step+=1
    assert b''.join(emitted)==source
    active=[i for i,b in enumerate(blocks) if any(b)]
    assert all(any(b) for b in blocks[active[0]:active[-1]+1])
    assert a.rebuffers==0 and not a.output_busy()

@pytest.mark.asyncio
async def test_short_reply_flushes_without_waiting_for_prefill_and_waits_for_dac(monkeypatch):
    clock=[10.];monkeypatch.setattr('tony.audio.time',NS(monotonic=lambda:clock[0]))
    a=AudioEngine();pcm=b'\x10\x01'*100
    await a.play(pcm)
    assert render(a,480,10)==bytes(960) and a.pending==pcm
    a.finish_output_turn()
    assert render(a,480,10)==pcm+bytes(760)
    assert a.output_busy()  # PCM has left Python, but has not reached the speaker.
    clock[0]=10.1
    assert not a.output_busy()

@pytest.mark.asyncio
async def test_starvation_rebuffers_then_resumes_without_replaying_samples(monkeypatch):
    clock=[10.];monkeypatch.setattr('tony.audio.time',NS(monotonic=lambda:clock[0]))
    a=AudioEngine();first=b'\x10\x01'*4320
    await a.play(first)
    played=b''.join(render(a,480,10+i*.02) for i in range(9))
    assert played==first
    assert render(a,480,10.18)==bytes(960)
    assert a.rebuffers==1 and a.prefill_ms==240
    await a.play(b'\x20\x01'*480)
    assert render(a,480,10.20)==bytes(960)
    a.finish_output_turn()
    assert render(a,480,10.22)==b'\x20\x01'*480

@pytest.mark.asyncio
async def test_interrupt_cancels_buffered_and_backpressured_old_audio():
    a=AudioEngine()
    for _ in range(100):a.playback.put_nowait(b'\x01\x00'*480)
    waiting=asyncio.create_task(a.play(b'\x02\x00'*480))
    await asyncio.sleep(.02);a.interrupt();await waiting
    assert render(a,480,10)==bytes(960) and a.playback.empty() and not a.pending
    with pytest.raises(ValueError):await a.play(b'\x01')

def test_output_uses_host_block_size_and_robust_latency(monkeypatch):
    streams=[]
    class Stream:
        def __init__(self,**kw):self.kw=kw;streams.append(self)
        def start(self):pass
        def abort(self):pass
        def close(self):pass
    monkeypatch.setattr('tony.audio.sd.RawOutputStream',Stream)
    a=AudioEngine();a.start_output()
    assert streams[0].kw['blocksize']==0 and streams[0].kw['latency']=='high'
    assert streams[0].kw['samplerate']==24000
    render(a,480,10,status=NS(output_underflow=True))
    assert a.output_status()['device_underflows']==1
    a.close()
