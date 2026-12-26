// Runs the real Claude Agent SDK against a small local stand-in for the Messages API: no key, no network.
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClaudeSdkRunner } from '../src/engines/claude-sdk.js';
import { createTools } from '../src/tools.js';
import { testDb } from './helpers.js';

const requests = [];
let server;
let db;

function answer(res, block, stop) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  send({ type: 'message_start', message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  if (block.type === 'text') {
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } });
  } else {
    send({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: block.name, input: {} } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
  }
  send({ type: 'content_block_stop', index: 0 });
  send({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  send({ type: 'message_stop' });
  res.end();
}

beforeAll(async () => {
  db = await testDb();
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(404).end('{}');
      const body = JSON.parse(raw);
      requests.push(body);
      const gotResult = JSON.stringify(body.messages).includes('"tool_result"');
      if (gotResult) return answer(res, { type: 'text', text: 'Your desk lamp was delivered.' }, 'end_turn');
      return answer(res, { type: 'tool_use', name: 'mcp__helpdesk__get_order', input: { order_id: 106 } }, 'tool_use');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  server.close();
  await db.close();
});

describe('the real Claude Agent SDK', () => {
  it('runs a tool call end to end with only the shop tools', async () => {
    const config = { claudeSdk: { baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'test', model: 'stand-in' } };
    const tools = createTools({ db, rag: { search: async () => [] } });
    const result = await createClaudeSdkRunner(config)({ tools, ctx: { shop: 'shop-a', customerId: 'ali' }, system: 'You help shop customers.', userText: 'Where is order 106?' });
    expect(result.answer).toBe('Your desk lamp was delivered.');
    expect(result.used).toEqual([{ name: 'get_order', args: { order_id: 106 } }]);
    const offered = requests.at(-1).tools.map((t) => t.name).sort();
    expect(offered).toEqual(['create_ticket', 'get_order', 'refund_order', 'search_policies'].map((n) => `mcp__helpdesk__${n}`));
  }, 120000);
});
