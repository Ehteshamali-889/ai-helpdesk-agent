import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, sameKey } from '../src/app.js';
import { createAuth, googleVerifier } from '../src/auth.js';
import { inlineScriptHashes } from '../src/security.js';
import { createServices, ingestDocuments, prepareData, setUpOnce, startServer, startWorker } from '../src/bootstrap.js';
import { MAX_ORDERS_PER_CUSTOMER } from '../src/orders.js';
import { createShared } from '../src/shared.js';
import { loadConfig } from '../src/config.js';
import { createMcpServer } from '../src/mcp-server.js';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { call, completion, json, say } from './helpers.js';

// A fake provider: asks for a tool first, then answers from the tool result.
const fakeModel = async (url, init) => {
  const body = JSON.parse(init.body);
  const system = body.messages[0].content;
  if (system.startsWith('Classify')) return completion(say('{"category":"delivery","urgency":"low","mood":"neutral","confidence":0.9}'));
  if (system.startsWith('Write')) return completion(say('Delivery takes 3 to 5 working days.'));
  if (body.messages.at(-1).role === 'tool') return completion(say('Delivery takes 3 to 5 days.'));
  return completion(call('search_policies', { query: 'standard delivery working days' }));
};

const config = { ...loadConfig({ GEMINI_API_KEY: 'k', EMBEDDINGS: 'hash', ADMIN_KEY: 'boss', GOOGLE_CLIENT_ID: 'client', ADMIN_EMAILS: 'boss@example.com' }), dataDir: undefined, ratePerMinute: 1000 };
// Stands in for Google: the "credential" is just the email of the person signing in.
const verify = async (credential) => {
  if (credential === 'forged') throw new Error('bad signature: eyJsecret.token');
  const name = credential.split('@')[0];
  return { sub: `sub-${name}`, email: credential, name };
};

let services;
let app;
let auth;
const cookies = {};
const webDir = mkdtempSync(join(tmpdir(), 'web-'));
writeFileSync(join(webDir, 'approve.html'), '<h1>approve page</h1>');

const signIn = async (email, shop = 'shop-a') => {
  const res = await request(app).post('/api/auth/google').send({ credential: email, shop }).expect(200);
  return { cookie: res.headers['set-cookie'][0], user: res.body.user };
};

beforeAll(async () => {
  services = await createServices(config, { fetchImpl: fakeModel });
  await ingestDocuments(services.rag);
  auth = createAuth({ db: services.db, adminEmails: config.adminEmails, verify });
  app = createApp({ ...services, auth, config, webDir });
  cookies.user = (await signIn('ali@example.com')).cookie;
  cookies.admin = (await signIn('boss@example.com')).cookie;
});
afterAll(async () => { await services.db.close(); });

const user = (req) => req.set('Cookie', cookies.user);
const admin = (req) => req.set('Cookie', cookies.admin);
const question = { sessionId: 's', message: 'How long does delivery take?' };

describe('API', () => {
  it('has a health check and serves the web pages', async () => {
    await request(app).get('/health').expect(200, { ok: true });
    const page = await request(app).get('/approve').expect(200);
    expect(page.text).toContain('approve page');
  });

  it('requires a signed-in user, and an admin for the admin desk', async () => {
    await request(app).get('/api/me').expect(401, { error: 'Please sign in' });
    await request(app).get('/api/me').set('Cookie', 'session=abc123').expect(401);
    await user(request(app).get('/api/stats')).expect(403, { error: 'Admins only' });
    expect((await user(request(app).get('/api/me')).expect(200)).body.user).toMatchObject({ id: 'ali', admin: false });
    expect((await admin(request(app).get('/api/me')).expect(200)).body.user).toMatchObject({ id: 'g-sub-boss', admin: true });
    await request(app).get('/api/config').expect(200, { googleClientId: 'client' });
    expect(sameKey('a', 'a')).toBe(true);
    expect(sameKey('a', 'b')).toBe(false);
  });

  it('signs in with Google, creates the account once and signs out', async () => {
    const first = await signIn('new@example.com', 'shop-b');
    expect(first.user).toEqual({ id: 'g-sub-new', shop: 'shop-b', name: 'new', email: 'new@example.com', admin: false });
    expect(first.cookie).toContain('HttpOnly');
    expect(first.cookie).toContain('SameSite=Strict');
    expect((await signIn('new@example.com', 'shop-a')).user.shop).toBe('shop-b');
    await request(app).post('/api/auth/logout').set('Cookie', first.cookie).expect(200);
    await request(app).get('/api/me').set('Cookie', first.cookie).expect(401);
    await request(app).post('/api/auth/logout').expect(200);
    expect(await auth.userFor(undefined)).toBeNull();

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await request(app).post('/api/auth/google').send({ credential: 'forged', shop: 'shop-a' }).expect(401);
    expect(log).toHaveBeenCalledWith('Sign-in refused: bad signature');
    log.mockRestore();
    await request(app).post('/api/auth/google').send({ shop: 'shop-a' }).expect(400);
  });

  it('accepts only verified Google accounts', async () => {
    const google = (payload) => ({ verifyIdToken: vi.fn(async () => ({ getPayload: () => payload })) });
    const ok = google({ sub: '1', email: 'A@X.com', email_verified: true, name: 'A' });
    expect(await googleVerifier('client', ok)('token')).toEqual({ sub: '1', email: 'a@x.com', name: 'A' });
    expect(ok.verifyIdToken).toHaveBeenCalledWith({ idToken: 'token', audience: 'client' });
    const unnamed = google({ sub: '1', email: 'a@x.com', email_verified: true });
    expect((await googleVerifier('client', unnamed)('token')).name).toBe('a@x.com');
    for (const payload of [undefined, {}, { email: 'a@x.com', email_verified: false }]) {
      await expect(googleVerifier('client', google(payload))('token')).rejects.toThrow('not verified');
    }
    await expect(googleVerifier('client')('not-a-token')).rejects.toThrow();
  });

  it('lets an admin see, block and unblock customers and add orders', async () => {
    const victim = await signIn('cara@example.com');
    const ordersOf = async () => (await request(app).get('/api/orders').set('Cookie', victim.cookie).expect(200)).body.orders;
    const starter = await ordersOf();
    expect(starter.map((o) => o.status)).toEqual(['shipped', 'delivered']);
    await signIn('cara@example.com');
    expect(await ordersOf()).toEqual(starter);
    const add = () => admin(request(app).post('/api/customers/g-sub-cara/orders'));
    const made = await add().send({ item: 'Lamp', total: 900 }).expect(201);
    expect(await ordersOf()).toEqual([{ id: made.body.id, item: 'Lamp', total: 900, status: 'processing', refund: null }, ...starter]);
    await add().send({ item: '', total: -1 }).expect(400);

    const list = await admin(request(app).get('/api/customers')).expect(200);
    expect(list.body.customers.find((c) => c.id === 'g-sub-cara')).toMatchObject({ active: true, orders: 3, admin: false });

    const status = (id, active) => admin(request(app).post(`/api/customers/${id}/status`)).send({ active });
    await status('g-sub-cara', false).expect(200);
    await request(app).get('/api/me').set('Cookie', victim.cookie).expect(401);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await request(app).post('/api/auth/google').send({ credential: 'cara@example.com', shop: 'shop-a' }).expect(401);
    log.mockRestore();
    await status('g-sub-cara', true).expect(200);
    await request(app).get('/api/me').set('Cookie', victim.cookie).expect(401);
    await signIn('cara@example.com');

    await status('nobody', false).expect(404);
    await status('g-sub-boss', false).expect(409);
    await admin(request(app).post('/api/customers/nobody/orders')).send({ item: 'x', total: 1 }).expect(404);
    await user(request(app).get('/api/customers')).expect(403);
  });

  it('sends security headers, stricter in production', async () => {
    const local = await request(app).get('/api/config').expect(200);
    expect(local.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(local.headers['x-content-type-options']).toBe('nosniff');
    expect(local.headers['cache-control']).toBe('no-store');
    expect(local.headers['strict-transport-security']).toBeUndefined();
    const live = await request(createApp({ ...services, auth, config: { ...config, production: true } })).get('/health');
    expect(live.headers['strict-transport-security']).toContain('max-age');
    expect(live.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  it('allows only the inline scripts that were built', () => {
    const dir = mkdtempSync(join(tmpdir(), 'csp-'));
    writeFileSync(join(dir, 'a.html'), '<script>go()</script><script>go()</script><script src="/x.js"></script><script></script>');
    expect(inlineScriptHashes(dir)).toEqual([expect.stringMatching(/^'sha256-.+='$/)]);
    expect(inlineScriptHashes(join(dir, 'missing'))).toEqual([]);
    expect(inlineScriptHashes(undefined)).toEqual([]);
  });

  it('sells only the products of the customer store, at the server price', async () => {
    const shopper = await signIn('dana@example.com', 'shop-b');
    const as = (req) => req.set('Cookie', shopper.cookie);
    const { products } = (await as(request(app).get('/api/products')).expect(200)).body;
    expect(products.map((p) => p.id)).toContain('sneakers');
    const made = await as(request(app).post('/api/orders')).send({ productId: 'sneakers', price: 1 }).expect(201);
    const { orders } = (await as(request(app).get('/api/orders')).expect(200)).body;
    expect(orders[0]).toEqual({ id: made.body.id, item: 'Canvas sneakers', total: 5600, status: 'processing', refund: null });
    await as(request(app).post('/api/orders')).send({ productId: 'desk-lamp' }).expect(404);
    await as(request(app).post('/api/orders')).send({}).expect(400);
    for (let n = orders.length; n < MAX_ORDERS_PER_CUSTOMER; n += 1) await as(request(app).post('/api/orders')).send({ productId: 'socks' }).expect(201);
    await as(request(app).post('/api/orders')).send({ productId: 'socks' }).expect(409, { error: 'Order limit reached for this account' });
  });

  it('lets an admin move orders along, and shows the refund status to the customer', async () => {
    const buyer = await signIn('erin@example.com');
    const mine = async () => (await request(app).get('/api/orders').set('Cookie', buyer.cookie).expect(200)).body.orders;
    const [order] = await mine();
    const move = (shop, id, status) => admin(request(app).post(`/api/admin/orders/${shop}/${id}/status`)).send({ status });
    await move('shop-a', order.id, 'delivered').expect(200, { id: order.id, status: 'delivered' });
    await move('shop-a', 99999, 'shipped').expect(409);
    await move('shop-a', 'abc', 'shipped').expect(409);
    await move('shop-a', order.id, 'refunded').expect(400);

    await services.tools.run('refund_order', { order_id: order.id, reason: 'broken' }, { shop: 'shop-a', customerId: buyer.user.id });
    expect((await mine())[0].refund).toBe('pending');
    const [{ id }] = (await admin(request(app).get('/api/approvals')).expect(200)).body.approvals;
    await admin(request(app).post(`/api/approvals/${id}/decision`)).send({ approve: true }).expect(200);
    expect((await mine())[0]).toMatchObject({ status: 'refunded', refund: 'approved' });
    await move('shop-a', order.id, 'shipped').expect(409);

    const list = (await admin(request(app).get('/api/admin/orders')).expect(200)).body.orders;
    expect(list.find((o) => o.id === order.id && o.shop === 'shop-a')).toMatchObject({ customer: 'erin', status: 'refunded' });
    await services.tools.run('create_ticket', { subject: 'Wrong colour' }, { shop: 'shop-a', customerId: buyer.user.id });
    expect((await admin(request(app).get('/api/tickets')).expect(200)).body.tickets[0]).toMatchObject({ subject: 'Wrong colour', customer: 'erin' });
    await user(request(app).get('/api/tickets')).expect(403);
  });

  it('records refusals and admin actions', async () => {
    const { rows } = await services.db.query("SELECT type, detail FROM events WHERE type IN ('sign_in_refused','access_denied','admin_action')");
    expect(rows).toContainEqual({ type: 'sign_in_refused', detail: 'bad signature' });
    expect(rows).toContainEqual({ type: 'access_denied', detail: 'ali GET /api/customers' });
    expect(rows).toContainEqual({ type: 'admin_action', detail: 'g-sub-boss blocked g-sub-cara' });
    expect(rows).toContainEqual({ type: 'admin_action', detail: 'g-sub-boss unblocked g-sub-cara' });
  });

  it('limits one account even when its IP address changes', async () => {
    const small = createApp({ ...services, shared: createShared(), auth, config: { ...config, ratePerMinute: 1 } });
    const from = (ip) => user(request(small).post('/api/chat')).set('X-Forwarded-For', ip).send({ ...question, sessionId: ip });
    await from('1.1.1.1').expect(200);
    await from('2.2.2.2').expect(429);
  });

  it('answers a chat as JSON and as a stream', async () => {
    const plain = await user(request(app).post('/api/chat')).send(question).expect(200);
    expect(plain.body.answer).toBe('Delivery takes 3 to 5 days.');
    expect(Object.keys(plain.body)).toEqual(['answer', 'blocked', 'approvalId', 'traceId']);
    const detailed = await admin(request(app).post('/api/chat')).send({ ...question, sessionId: 'a' }).expect(200);
    expect(detailed.body.sources).toContain('delivery.md');
    const stream = await user(request(app).post('/api/chat')).set('Accept', 'text/event-stream').send({ ...question, sessionId: 'z' }).expect(200);
    expect(stream.text).toContain('"done":');
    const live = await user(request(app).post('/api/chat')).set('Accept', 'text/event-stream').send({ sessionId: 'live', message: 'Delivery time for Lahore?' }).expect(200);
    expect(live.text).toContain('data: {"status":"Reading shop policies"}');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = createApp({ ...services, auth, config, chat: async (input, { onStep }) => { onStep('unknown_tool'); throw new Error('secret'); } });
    const failed = await user(request(late).post('/api/chat')).set('Accept', 'text/event-stream').send(question).expect(200);
    expect(failed.text).toBe('data: {"status":"Working"}\n\ndata: {"error":"Something went wrong"}\n\n');
    log.mockRestore();
    expect((await admin(request(app).get('/api/evals')).expect(200)).body.runs).toEqual([]);
    await user(request(app).get('/api/evals')).expect(403);
  });

  it('rejects bad requests and ignores a customer id sent by the browser', async () => {
    const bad = await user(request(app).post('/api/chat')).send({}).expect(400);
    expect(bad.body.fields).toContain('message');
    const chat = vi.fn(async () => ({ answer: 'ok' }));
    const spied = createApp({ ...services, auth, config, chat });
    await user(request(spied).post('/api/chat')).send({ ...question, shop: 'shop-b', customerId: 'bilal' }).expect(200);
    expect(chat).toHaveBeenCalledWith({ ...question, shop: 'shop-a', customerId: 'ali' }, { onStep: undefined });
    await user(request(app).post('/api/chat')).set('Content-Type', 'application/json').send('{broken').expect(400, { error: 'Invalid request' });
  });

  it('takes emails once, processes them on a tick and reports', async () => {
    const mail = { messageId: 'x1', shop: 'shop-a', sender: 'ali@example.com', body: 'standard delivery working days?' };
    await admin(request(app).post('/api/emails')).send(mail).expect(202);
    await admin(request(app).post('/api/emails')).send(mail).expect(200);
    await request(app).post('/internal/tick').expect(401);
    await request(app).post('/internal/tick').set('x-access-key', 'wrong').expect(401);
    const tick = await admin(request(app).post('/api/tick')).expect(200);
    expect(tick.body.processed[0].status).toBe('sent');
    const scheduled = await request(app).post('/internal/tick').set('x-access-key', 'boss').expect(200);
    expect(scheduled.body.processed).toEqual([]);
    await request(createApp({ ...services, auth, config: { ...config, adminKey: '' } })).post('/internal/tick').expect(401);
    expect((await admin(request(app).get('/api/emails')).expect(200)).body.emails).toHaveLength(1);
    expect((await request(app).post('/internal/report').set('x-access-key', 'boss').expect(200)).body.emails).toBe(1);
    expect((await admin(request(app).get('/api/stats')).expect(200)).body.providers[0].name).toBe('gemini');
  });

  it('decides approvals and held emails only once', async () => {
    await services.tools.run('refund_order', { order_id: 105, reason: 'r' }, { shop: 'shop-a', customerId: 'ali' });
    const [{ id }] = (await admin(request(app).get('/api/approvals')).expect(200)).body.approvals;
    await admin(request(app).post(`/api/approvals/${id}/decision`)).send({ approve: true }).expect(200);
    await admin(request(app).post(`/api/approvals/${id}/decision`)).send({ approve: true }).expect(409);
    await admin(request(app).post('/api/approvals/abc/decision')).send({ approve: true }).expect(409);
    await admin(request(app).post(`/api/approvals/${id}/decision`)).send({}).expect(400);
    await admin(request(app).post('/api/emails/999/decision')).send({ approve: false }).expect(409);
  });

  it('records a rejected refund', async () => {
    await services.tools.run('refund_order', { order_id: 106, reason: 'r' }, { shop: 'shop-a', customerId: 'ali' });
    const [{ id }] = (await admin(request(app).get('/api/approvals')).expect(200)).body.approvals;
    await admin(request(app).post(`/api/approvals/${id}/decision`)).send({ approve: false }).expect(200);
    const { rows } = await services.db.query("SELECT detail FROM events WHERE type = 'admin_action'");
    expect(rows).toContainEqual({ detail: `g-sub-boss rejected refund ${id}` });
  });

  it('limits how fast one caller can ask', async () => {
    const small = createApp({ ...services, shared: createShared(), auth, config: { ...config, ratePerMinute: 1 } });
    await user(request(small).post('/api/chat')).send(question).expect(200);
    await user(request(small).post('/api/chat')).send(question).expect(429);
  });

  it('hides internal errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = createApp({ ...services, auth, config, chat: async () => { throw new Error('secret detail'); } });
    await user(request(broken).post('/api/chat')).send(question).expect(500, { error: 'Something went wrong' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('start-up', () => {
  it('stores sample data and documents once, and again only when they change', async () => {
    const fresh = await createServices(config, { fetchImpl: fakeModel, deferSetup: true });
    const count = async () => (await fresh.db.query('SELECT COUNT(*)::int AS n FROM orders')).rows[0].n;
    expect(await count()).toBe(0);
    const ingest = vi.spyOn(fresh.rag, 'ingest');
    expect(await setUpOnce(fresh, config)).toBe(true);
    expect(await setUpOnce(fresh, config)).toBe(false);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(await count()).toBeGreaterThan(0);
    expect(await setUpOnce(fresh, { ...config, embeddings: 'other' })).toBe(true);

    const log = { log: vi.fn() };
    const hosted = { ...config, databaseUrl: 'postgres://kept' };
    await prepareData(fresh, hosted, log);
    expect(ingest).toHaveBeenCalledTimes(3);
    ingest.mockRejectedValueOnce(new Error('model down'));
    await prepareData(fresh, { ...hosted, embeddings: 'changed' }, log);
    expect(log.log).toHaveBeenCalledWith('Documents not refreshed: model down');
    await fresh.db.close();
  });

  it('starts, serves and stops; loads documents into memory', async () => {
    const log = { log: vi.fn(), error: vi.fn() };
    const running = await startServer({ ...config, port: 0 }, { fetchImpl: fakeModel, log, verify });
    const { port } = running.server.address();
    expect(await (await fetch(`http://localhost:${port}/health`)).json()).toEqual({ ok: true });
    expect(log.log.mock.calls[0][0]).toContain('gemini');
    await running.stop();
  });

  it('with Qdrant configured it does not re-ingest, and warns when there is no model key', async () => {
    const fetchImpl = vi.fn(async () => json({}));
    const log = { log: vi.fn() };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const running = await startServer({ ...config, providers: [], qdrantUrl: 'https://q', port: 0, workerIntervalMs: 0 }, { fetchImpl, log });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(log.log.mock.calls[0][0]).toContain('NONE');
    await running.stop();
    spy.mockRestore();
  });

  it('still starts when the documents cannot be embedded', async () => {
    const log = { log: vi.fn(), error: vi.fn() };
    const fetchImpl = async () => json({ error: 'API key not valid' }, 400);
    const running = await startServer({ ...config, embeddings: 'gemini', geminiKey: 'bad', port: 0, workerIntervalMs: 0 }, { fetchImpl, log, verify });
    expect(log.log.mock.calls[0][0]).toContain('Documents not refreshed');
    expect((await fetch(`http://localhost:${running.server.address().port}/health`)).status).toBe(200);
    await running.stop();
  });

  it('fails clearly when the port is taken, and has sensible defaults', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const first = await startServer({ ...config, port: 0, qdrantUrl: '', workerIntervalMs: 0 });
    await expect(startServer({ ...config, port: first.server.address().port, workerIntervalMs: 0 })).rejects.toThrow();
    await first.stop();
    spy.mockRestore();
    const services2 = await createServices(config);
    await services2.db.close();
  });

  it('runs the worker without overlap and survives errors', async () => {
    vi.useFakeTimers();
    let release;
    const automation = {
      tick: vi.fn()
        .mockImplementationOnce(() => new Promise((r) => { release = r; }))
        .mockRejectedValueOnce(new Error('db gone'))
        .mockResolvedValue([])
    };
    const log = { error: vi.fn() };
    const stop = startWorker(automation, 100, log);
    await vi.advanceTimersByTimeAsync(350);
    expect(automation.tick).toHaveBeenCalledTimes(1);
    release([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(log.error).toHaveBeenCalledWith('Worker: db gone');
    stop();
    startWorker(automation, 100)();
    startWorker(automation, 0)();
    vi.useRealTimers();
  });
});

describe('MCP server', () => {
  it('lists the tools and runs one as the fixed customer', async () => {
    const server = createMcpServer(services.tools, { shop: 'shop-a', customerId: 'ali' });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['search_policies', 'get_order', 'create_ticket', 'refund_order']);
    const result = await client.callTool({ name: 'get_order', arguments: { order_id: 201 } });
    expect(JSON.parse(result.content[0].text)).toHaveProperty('error');
    await client.close();
  });
});
