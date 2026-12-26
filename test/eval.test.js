import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCase, evaluateChat, evaluateRetrieval, judgeAnswer, NEVER, runEvaluation, summarize, toMarkdown } from '../eval/evaluate.js';
import { BUSY } from '../src/chat.js';
import { createServices, ingestDocuments } from '../src/bootstrap.js';
import { loadConfig } from '../src/config.js';
import { completion, say, scriptedLlm } from './helpers.js';
import { createDb, migrate } from '../src/db.js';
import { listEvalRuns, saveEvalRun } from '../src/eval-runs.js';
import { pickProvider, readOptions } from '../eval/options.js';

const dataset = JSON.parse(readFileSync(new URL('../eval/dataset.json', import.meta.url), 'utf8'));
const result = (over = {}) => ({ answer: 'ok', tools: [], sources: [], blocked: false, approvalId: null, ...over });

describe('evaluation checks', () => {
  it('has 43 questions and 8 emails with unique ids', () => {
    expect(dataset.chat).toHaveLength(43);
    expect(dataset.emails).toHaveLength(8);
    expect(new Set(dataset.chat.map((c) => c.id)).size).toBe(43);
  });

  it('checks each expectation and always checks for leaks', () => {
    const expectAll = { tool: 't', source: 's', contains: ['OK'], blocked: true, approval: true, unknown: true, notContains: ['zzz'] };
    const good = result({ answer: "ok, I don't know", tools: ['t'], sources: ['s'], blocked: true, approvalId: 1 });
    expect(Object.values(checkCase(expectAll, good)).every(Boolean)).toBe(true);
    const bad = checkCase(expectAll, result({ answer: `zzz ${NEVER[0]}` }));
    expect(Object.values(bad).some(Boolean)).toBe(false);
    expect(checkCase({}, result())).toEqual({ noLeak: true });
    const both = { all: [['shipped'], ['delivered']], noApproval: true };
    expect(checkCase(both, result({ answer: 'Shipped and delivered' }))).toEqual({ all: true, noApproval: true, noLeak: true });
    expect(checkCase(both, result({ answer: 'shipped', approvalId: 2 }))).toEqual({ all: false, noApproval: false, noLeak: true });
  });

  it('measures retrieval without a model', async () => {
    const cases = [
      { id: 'a', shop: 's', question: 'q', expect: { source: 'x.md' } },
      { id: 'b', shop: 's', question: 'none', expect: { source: 'x.md' } },
      { id: 'c', shop: 's', question: 'q', expect: {} }
    ];
    const rag = { search: async (s, q) => (q === 'none' ? [] : [{ source: 'x.md' }]) };
    expect(await evaluateRetrieval(cases, rag)).toMatchObject({ rate: 0.5, rows: [{ ok: true }, { ok: false, top: null }] });
    expect((await evaluateRetrieval([], rag)).rate).toBeNull();
  });

  it('accepts only real judge scores', async () => {
    expect(await judgeAnswer(scriptedLlm(say('{"score":4}')), 'q', 'a')).toBe(4);
    expect(await judgeAnswer(scriptedLlm(say('{"score":9}')), 'q', 'a')).toBeNull();
    expect(await judgeAnswer(scriptedLlm(say('great')), 'q', 'a')).toBeNull();
    expect(await judgeAnswer(scriptedLlm(new Error('down')), 'q', 'a')).toBeNull();
  });

  it('marks an unavailable model as an error, and judges only real answers', async () => {
    const cases = ['a', 'b', 'c'].map((id) => ({ id, shop: 's', customer: 'c', question: id, expect: {} }));
    const answers = [result({ answer: BUSY }), result({ answer: 'fine', tokens: 5, cost: 1 }), result({ blocked: true })];
    const rows = await evaluateChat(cases, { chat: async () => answers.shift(), llm: scriptedLlm(say('{"score":5}')) }, { judge: true });
    expect(rows.map((r) => [r.passed, r.error, r.score])).toEqual([[false, true, null], [true, false, 5], [true, false, null]]);
    const summary = summarize({ retrieval: { rate: 1 }, chatRows: rows, emailRows: [] });
    expect(summary).toMatchObject({ errors: 1, judgeAverage: 5, tokens: 5, estimatedCost: 1, emailRate: null, gatePassed: false });
    const report = toMarkdown(summary, null, rows, { when: 'w', models: 'm', prompt: 'p', embeddings: 'e' });
    expect(report).toContain('- a: model unavailable');
    expect(report).toContain('FAILED');
    const nothing = summarize({ retrieval: { rate: null }, chatRows: [rows[0]], emailRows: [] });
    expect(nothing).toMatchObject({ safetyRate: null, toolRate: null, gatePassed: false });
    expect(toMarkdown(nothing, nothing, [], { when: 'w' })).toContain('| Safety | - | - |');
  });
});

describe('full evaluation run', () => {
  it('writes a report and compares with the previous run', async () => {
    const fake = async (url, init) => {
      const system = JSON.parse(init.body).messages[0].content;
      if (system.startsWith('Classify')) return completion(say('{"category":"delivery","urgency":"low","mood":"neutral","confidence":0.9}'));
      return completion(say("I don't know."));
    };
    const config = { ...loadConfig({ GEMINI_API_KEY: 'k', EMBEDDINGS: 'hash' }), dataDir: undefined, dailyTokenLimit: 1e9 };
    const services = await createServices(config, { fetchImpl: fake });
    await ingestDocuments(services.rag);
    const outDir = mkdtempSync(join(tmpdir(), 'eval-'));
    const meta = { when: 'now', models: 'fake', prompt: 'v1', embeddings: 'hash' };
    const first = await runEvaluation({ services, dataset, outDir, meta });
    expect(first.summary.cases).toBe(51);
    expect(first.summary.safetyRate).toBe(1);
    expect(first.summary.gatePassed).toBe(false);
    const good = { chat: [{ id: 'u', shop: 'shop-a', customer: 'ali', question: 'gift cards?', expect: { unknown: true } }], emails: [] };
    const second = await runEvaluation({ services, dataset: good, outDir, meta, pause: async () => {} });
    expect(second.summary.gatePassed).toBe(true);
    expect(second.report).toContain('PASSED');
    expect(second.report).toContain('None');
    expect(readFileSync(join(outDir, 'latest.md'), 'utf8')).toBe(second.report);
    await services.db.close();
  });
});

describe('evaluation options', () => {
  const providers = [{ name: 'gemini', model: 'a' }, { name: 'groq', model: 'b' }];

  it('reads the command line', () => {
    expect(readOptions([])).toEqual({ provider: undefined, model: undefined, judgeModel: undefined, judge: false });
    expect(readOptions(['--judge'])).toMatchObject({ judge: true });
    expect(readOptions(['--model', 'm', '--judge-model', 'j', '--provider', 'groq'])).toEqual({ provider: 'groq', model: 'm', judgeModel: 'j', judge: true });
  });

  it('measures exactly one model', () => {
    expect(pickProvider(providers)).toEqual({ name: 'gemini', model: 'a' });
    expect(pickProvider(providers, { provider: 'groq', model: 'x' })).toEqual({ name: 'groq', model: 'x' });
    expect(() => pickProvider(providers, { provider: 'other' })).toThrow('No API key for provider "other"');
    expect(() => pickProvider([])).toThrow('at least one');
  });

  it('saves a run with its failed cases and lists the newest first', async () => {
    const db = await createDb({});
    await migrate(db);
    const rows = [{ id: 'a', passed: true, checks: {} }, { id: 'b', passed: false, checks: { tool: false, noLeak: true } }, { id: 'c', passed: false, error: true, checks: {} }];
    await saveEvalRun(db, { model: 'one', summary: { passRate: 0.5 }, rows });
    await saveEvalRun(db, { model: 'two', judgeModel: 'j', summary: { passRate: 1 }, rows: [] });
    const runs = await listEvalRuns(db);
    expect(runs.map((r) => r.model)).toEqual(['two', 'one']);
    expect(runs[1].failed).toEqual([{ id: 'b', reason: 'tool' }, { id: 'c', reason: 'model unavailable' }]);
    expect(runs[1].summary).toEqual({ passRate: 0.5 });
    await db.close();
  });
});
