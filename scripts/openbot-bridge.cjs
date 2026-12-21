const { createInterface } = require('node:readline');

const lines = createInterface({ input: process.stdin });
lines.on('line', async line => {
  let id;
  try {
    const { id: requestId, path, method, body, idempotencyKey } = JSON.parse(line);
    id = requestId;
    const url = new URL('http://server:3001' + path);
    if (url.origin !== 'http://server:3001' || !url.pathname.startsWith('/api/v2/organizations/default/') ||
        !['GET', 'POST'].includes(method)) throw new Error('Invalid internal route');
    const response = await fetch(url, {
      method, body, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {
        'X-OpenBot-Install-Token': process.env.OPENBOT_INSTALL_TOKEN,
        ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey })
      }
    });
    process.stdout.write(JSON.stringify({ id, status: response.status, body: await response.text() }) + '\n');
  } catch {
    if (id) process.stdout.write(JSON.stringify({ id, status: 502, body: '' }) + '\n');
  }
});
