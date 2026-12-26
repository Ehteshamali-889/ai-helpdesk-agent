import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptMessages, BudgetError, costOf, createLlm, LlmUnavailableError, parseJson } from '../src/llm.js';
import { call, completion, json, say, testDb } from './helpers.js';

const providers = [
  { name: 'gemini', baseURL: 'https://g', key: 'k1', model: 'g-model', priceIn: 1, priceOut: 2 },
  { name: 'groq', baseURL: 'https://q', key: 'k2', model: 'q-model', priceIn: 0, priceOut: 0 }
];
let db;
beforeAll(async () => { db = await testDb(); });
beforeEach(async () => { await db.query('DELETE FROM usage'); });

const make = (fetchImpl, extra = {}) => createLlm({ providers, db, timeoutMs: 1000, dailyTokenLimit: 1000, fetchImpl, ...extra });
const messages = [{ role: 'user', content: 'hi' }];
const rows = async () => (await db.query('SELECT provider, ok, error, prompt_tokens FROM usage ORDER BY id')).rows;

describe('model router', () => {
  it('answers with the first provider and records tokens and cost', async () => {
    const fetchImpl = vi.fn(async () => completion(say('hello')));
    const reply = await make(fetchImpl).chat({ messages, tools: [{ type: 'function' }] });
    expect(reply).toMatchObject({ provider: 'gemini', model: 'm-1', promptTokens: 100, completionTokens: 20, cost: 0.00014 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://g/chat/completions');
    expect(JSON.parse(init.body).tools).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ provider: 'gemini', ok: true, prompt_tokens: 100 });
  });

  it('copes with a reply that has no usage or model, and omits empty tools', async () => {
    const fetchImpl = vi.fn(async () => json({ choices: [{ message: say('x') }] }));
    const reply = await make(fetchImpl).chat({ messages });
    expect(reply).toMatchObject({ model: 'g-model', promptTokens: 0, completionTokens: 0 });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).tools).toBeUndefined();
  });

  it.each([
    ['a server error', async () => json({}, 500)],
    ['a network error', async () => { throw new Error('offline'); }],
    ['an empty answer', async () => json({ choices: [{ message: say('') }] })],
    ['no choices', async () => json({})],
    ['a long rate limit', async () => json({}, 429, { 'retry-after': '60' })]
  ])('falls back to the next provider on %s', async (name, first) => {
    const fetchImpl = vi.fn().mockImplementationOnce(first).mockImplementation(async () => completion(say('from groq')));
    const reply = await make(fetchImpl).chat({ messages });
    expect(reply.provider).toBe('groq');
    expect((await rows()).map((r) => r.ok)).toEqual([false, true]);
  });

  it('waits and retries once after a short rate limit', async () => {
    const sleep = vi.fn();
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => json({}, 429, { 'retry-after': '2' }))
      .mockImplementation(async () => completion(say('ok')));
    const reply = await make(fetchImpl, { sleep }).chat({ messages });
    expect(reply.provider).toBe('gemini');
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('has a real timer when no sleep is given', async () => {
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => json({}, 429, { 'retry-after': '0.01' }))
      .mockImplementation(async () => completion(say('ok')));
    expect((await make(fetchImpl).chat({ messages })).provider).toBe('gemini');
  });

  it('accepts a tool call without text', async () => {
    const reply = await make(async () => completion(call('get_order', { order_id: 1 }))).chat({ messages });
    expect(reply.message.tool_calls).toHaveLength(1);
  });

  it('says so when every provider fails, or none is configured', async () => {
    await expect(make(async () => json({}, 503)).chat({ messages })).rejects.toThrow(/gemini: HTTP 503; groq: HTTP 503/);
    const none = createLlm({ providers: [], db, timeoutMs: 1, dailyTokenLimit: 1 });
    await expect(none.chat({ messages })).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('stops at the daily token budget', async () => {
    const llm = make(async () => completion(say('a')), { dailyTokenLimit: 100 });
    await llm.chat({ messages });
    await expect(llm.chat({ messages })).rejects.toBeInstanceOf(BudgetError);
  });

  it('keeps or removes the Gemini thought signature as each provider needs', () => {
    const signed = call('a', {});
    signed.tool_calls[0].extra_content = { google: { thought_signature: 'real' } };
    const history = [{ role: 'user', content: 'u' }, signed, call('b', {})];
    const gemini = adaptMessages(history, 'gemini');
    expect(gemini[1].tool_calls[0].extra_content.google.thought_signature).toBe('real');
    expect(gemini[2].tool_calls[0].extra_content.google.thought_signature).toBe('skip_thought_signature_validator');
    expect(gemini[2].content).toBe('');
    expect(adaptMessages(history, 'groq')[1].tool_calls[0].extra_content).toBeUndefined();
  });

  it('calculates cost and reads JSON wrapped in other text', () => {
    expect(costOf({ priceIn: 1, priceOut: 2 }, 1_000_000, 1_000_000)).toBe(3);
    expect(parseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJson('nothing')).toBeNull();
    expect(parseJson('{bad}')).toBeNull();
    expect(parseJson(undefined)).toBeNull();
  });
});
