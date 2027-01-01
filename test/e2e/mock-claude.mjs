// Stands in for the Claude API so the whole app can be tested without an account or a cent.
// It streams replies in the same event format, from a script that reads the request it was sent.
import { createServer } from 'node:http';

export function mockClaude(script) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"type":"error","error":{"type":"not_found_error","message":"mock"}}');
    }
    const q = JSON.parse(body);
    if (req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"input_tokens":1000}');
    }
    calls.push({ at: Date.now(), headers: req.headers, q });
    const r = await script(q, calls.length, req.headers);
    if (r.error) {
      res.writeHead(r.status ?? 400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: r.error } }));
    }
    const usage = { input_tokens: 1500, output_tokens: 90, cache_read_input_tokens: 5200, cache_creation_input_tokens: 0, ...r.usage };
    const stop = r.blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    const head = { id: `msg_${calls.length}`, type: 'message', role: 'assistant', model: q.model, stop_sequence: null };
    const extra = r.headers ?? {};
    if (!q.stream) {
      res.writeHead(200, { 'content-type': 'application/json', ...extra });
      return res.end(JSON.stringify({ ...head, content: r.blocks, stop_reason: stop, usage }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', ...extra });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const nap = (ms) => new Promise((k) => setTimeout(k, ms));
    send('message_start', { message: { ...head, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } });
    for (const [index, b] of r.blocks.entries()) {
      if (res.destroyed) return;
      if (b.type === 'text') {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } });
        for (const w of b.text.match(/\S+\s*/g) ?? []) {
          send('content_block_delta', { index, delta: { type: 'text_delta', text: w } });
          await nap(r.wordMs ?? 12);
        }
      } else {
        send('content_block_start', { index, content_block: { ...b, input: {} } });
        send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
        await nap(20);
      }
      send('content_block_stop', { index });
    }
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage });
    send('message_stop', {});
    res.end();
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ calls, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
