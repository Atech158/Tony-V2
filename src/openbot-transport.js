import { createInterface } from 'node:readline';

export function internalOpenBot(child) {
  const pending = new Map();
  let closed = false;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    try {
      const { id, status, body } = JSON.parse(line);
      pending.get(id)?.resolve(new Response(status === 204 ? null : body, { status }));
    } catch { /* Docker startup output is not a response. */ }
  });
  function close() {
    closed = true;
    for (const request of pending.values()) request.reject(new Error('OpenBot transport closed.'));
    child.stdin.destroy();
    lines.close();
  }
  child.once('exit', close);
  child.once('error', close);
  child.stdin.on('error', close);

  function transport(url, options) {
    if (closed) return Promise.reject(new Error('OpenBot transport closed.'));
    const id = crypto.randomUUID();
    const { pathname, search } = new URL(url);
    return new Promise((resolve, reject) => {
      const finish = (callback, value) => {
        clearTimeout(timer);
        pending.delete(id);
        callback(value);
      };
      const timer = setTimeout(() => finish(reject, new Error('OpenBot request timed out.')), 13000);
      pending.set(id, { resolve: value => finish(resolve, value), reject: error => finish(reject, error) });
      child.stdin.write(JSON.stringify({
        id, path: pathname + search, method: options.method, body: options.body,
        idempotencyKey: options.headers['Idempotency-Key']
      }) + '\n');
    });
  }
  return { transport, close };
}
