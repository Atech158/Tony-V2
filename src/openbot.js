export function openBotClient({ url, organization = 'default', key, installToken, transport }) {
  const endpoint = url && new URL(url);
  if (endpoint && (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)) {
    throw new Error('Use an HTTP or HTTPS OpenBot URL without credentials.');
  }
  if (installToken && (endpoint?.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1')) {
    throw new Error('OpenBot install authentication requires a loopback OpenBot URL.');
  }
  const configured = Boolean(transport || (endpoint && (key || installToken)));

  async function request(path, method = 'GET', body) {
    if (!configured) throw Object.assign(new Error('Configure OpenBot to use this feature.'), { status: 503 });
    let response;
    try {
      response = await (transport || fetch)(new URL('/api/v2/organizations/' + encodeURIComponent(organization) + path, endpoint || 'http://server:3001'), {
        method,
        headers: {
          ...(installToken ? { 'X-OpenBot-Install-Token': installToken } : { ...(key && { Authorization: 'Bearer ' + key }) }),
          ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() })
        },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(12000)
      });
    } catch {
      throw Object.assign(new Error('Could not reach OpenBot.'), { status: 502 });
    }
    if (!response.ok) {
      throw Object.assign(new Error('OpenBot returned HTTP ' + response.status + '.'), { status: response.status });
    }
    return response.status === 204 ? null : response.json();
  }

  async function list(resource) {
    const results = [];
    let cursor;
    const seen = new Set();
    do {
      const page = await request('/' + resource + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      results.push(...page[resource]);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('OpenBot returned a repeated cursor.');
      seen.add(cursor);
    } while (cursor);
    return results;
  }
  return { configured, endpoint, request, list };
}
