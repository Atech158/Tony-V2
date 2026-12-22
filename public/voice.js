export async function startVoice({ credentials, onState, onText, onMacRequest }) {
  const capture = new AudioContext({ sampleRate: 16000 });
  const playback = new AudioContext({ sampleRate: 24000 });
  let stream, socket, processor, readyTimer;
  let stopped = false;
  let ready = false;
  let nextAudio = 0;
  const playing = new Set();
  const requests = new Map();

  function interrupt() {
    for (const source of playing) source.stop();
    playing.clear();
    nextAudio = 0;
  }

  function stop(message = 'Voice stopped.') {
    if (stopped) return;
    stopped = true;
    clearTimeout(readyTimer);
    stream?.getTracks().forEach(track => track.stop());
    processor?.disconnect();
    socket?.close();
    for (const controller of requests.values()) controller.abort();
    requests.clear();
    interrupt();
    void capture.close();
    void playback.close();
    onState(message);
  }

  function play(data) {
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const samples = playback.createBuffer(1, Math.floor(bytes.length / 2), 24000);
    const channel = samples.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
    const source = playback.createBufferSource();
    source.buffer = samples;
    source.connect(playback.destination);
    nextAudio = Math.max(nextAudio, playback.currentTime + 0.025);
    source.start(nextAudio);
    nextAudio += samples.duration;
    playing.add(source);
    source.onended = () => playing.delete(source);
  }

  try {
    await Promise.all([capture.resume(), playback.resume()]);
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
    await capture.audioWorklet.addModule('/audio-worklet.js');
    const { token, model, macTools } = await credentials();
    const endpoint = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';
    socket = new WebSocket(endpoint + '?access_token=' + encodeURIComponent(token));
    const send = data => socket.send(JSON.stringify(data));
    socket.onopen = () => send({ setup: {
      model: 'models/' + model,
      generationConfig: { responseModalities: ['AUDIO'] },
      inputAudioTranscription: {}, outputAudioTranscription: {},
      ...(macTools && { tools: [{ functionDeclarations: [{
        name: 'request_mac_task',
        description: 'Request a native Mac task. Recognized app launches can run immediately. Routine actions run when requested. Sensitive steps ask for confirmation. Browser and Bot tasks belong in the OpenBot composer.',
        parameters: { type: 'OBJECT', properties: { text: { type: 'STRING', description: 'One concise task explicitly requested by the user.' } }, required: ['text'] }
      }] }] }),
      systemInstruction: { parts: [{ text: macTools
        ? 'You are Jarvis. Only request a Mac task when the user explicitly asks. The tool starts the requested Mac task. Sensitive steps use native confirmation. Report the returned state and never claim a pending action ran. Direct browser and Bot tasks to the OpenBot composer.'
        : 'You are Jarvis. For actions, direct the user to the task composer. Never claim to have executed an action.' }] }
    } });
    socket.onmessage = async event => {
      try {
        const message = JSON.parse(typeof event.data === 'string' ? event.data : await event.data.text());
        if ('setupComplete' in message && !ready) {
          ready = true;
          clearTimeout(readyTimer);
          processor = new AudioWorkletNode(capture, 'jarvis-pcm', { numberOfOutputs: 0 });
          capture.createMediaStreamSource(stream).connect(processor);
          processor.port.onmessage = ({ data }) => {
            if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 262144) return;
            const audio = btoa(String.fromCharCode(...new Uint8Array(data)));
            send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: audio } } });
          };
          onState('Gemini Live connected.');
        }
        for (const id of message.toolCallCancellation?.ids || []) {
          requests.get(id)?.abort();
          requests.delete(id);
        }
        for (const call of message.toolCall?.functionCalls || []) {
          if (!macTools || call.name !== 'request_mac_task' || typeof call.id !== 'string' || requests.has(call.id)) continue;
          // Report the local result or the pending approval receipt to Gemini.
          if (requests.size >= 64) {
            send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { state: 'unavailable' } }] } });
            continue;
          }
          const controller = new AbortController();
          requests.set(call.id, controller);
          void Promise.resolve().then(() => onMacRequest(call.args?.text, controller.signal))
            .catch(() => ({ state: 'unavailable' }))
            .then(response => {
              if (!stopped && !controller.signal.aborted && socket.readyState === WebSocket.OPEN) {
                send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response }] } });
              }
            }).catch(() => {});
        }
        const content = message.serverContent;
        if (!content) return;
        if (content.interrupted) interrupt();
        if (content.outputTranscription?.text) onText(content.outputTranscription.text);
        for (const part of content.modelTurn?.parts || []) {
          if (part.inlineData?.data) play(part.inlineData.data);
        }
      } catch { stop('Voice stream could not be read.'); }
    };
    socket.onclose = () => stop('Gemini Live disconnected.');
    socket.onerror = () => stop('Gemini Live connection failed.');
    readyTimer = setTimeout(() => stop('Gemini Live did not respond.'), 12000);
    return stop;
  } catch (error) {
    stop('Voice could not start.');
    throw error;
  }
}
