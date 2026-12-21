const failure = (message, status = 502) => Object.assign(new Error(message), { status });

export function skydiveClient({ url, token, transport = fetch }) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' ||
      endpoint.username || endpoint.password || endpoint.pathname !== '/mcp' ||
      endpoint.search || endpoint.hash || !/^[!-~]{32,}$/.test(token || '')) {
    throw new Error('Configure the loopback Open Skydive /mcp URL and a token of at least 32 characters.');
  }

  async function rpc(method, params, notification = false) {
    const id = notification ? undefined : crypto.randomUUID();
    const response = await transport(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-03-26'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    });
    if (!response.ok) throw failure('Open Skydive returned HTTP ' + response.status + '.');
    if (notification) return;
    if (!response.headers.get('content-type')?.includes('text/event-stream')) return check(await response.json(), id);

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        if (buffer.length > 262144) throw failure('Open Skydive response is too large.');
        let boundary;
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const event = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
          if (!data) continue;
          const message = JSON.parse(data);
          if (message.id === id) return check(message, id);
        }
      }
    } finally { await reader.cancel().catch(() => {}); }
    throw failure('Open Skydive closed the response without a result.');
  }

  function check(message, id) {
    if (message.id !== id || message.error || !message.result) throw failure('Open Skydive rejected the request.');
    return message.result;
  }

  let initialized;
  async function ready() {
    initialized ??= (async () => {
      await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Jarvis', version: '0.1.0' } });
      await rpc('notifications/initialized', undefined, true);
    })().catch(error => { initialized = undefined; throw error; });
    await initialized;
  }

  async function call(name, args) {
    await ready();
    const result = await rpc('tools/call', { name, arguments: args });
    if (result.isError) throw failure('Open Skydive refused the tool request.');
    if (result.structuredContent) return result.structuredContent;
    const content = result.content?.find(part => part.type === 'text')?.text;
    if (!content) throw failure('Open Skydive returned no task information.');
    return JSON.parse(content);
  }

  return {
    ready,
    start: text => call('openskydive_run_task', { text, mode: 'background', check_steps: true }),
    status: id => call('openskydive_task_status', { id }),
    stop: () => call('openskydive_stop', {})
  };
}
