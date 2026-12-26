// The HTTP layer: validate, check keys and limits, call a service.
import { existsSync } from 'node:fs';
import { timingSafeEqual, createHash } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { createShared } from './shared.js';
import { inboundEmails } from './mail.js';
import { feedbackCases, listTraces, rateTrace } from './trace.js';
import { decideApproval } from './tools.js';
import { getStats } from './stats.js';
import { SESSION_DAYS } from './auth.js';
import { securityHeaders } from './security.js';
import { logEvent } from './db.js';
import { CATALOG } from './catalog.js';
import { addOrder, MAX_ORDERS_PER_CUSTOMER } from './orders.js';
import { listEvalRuns } from './eval-runs.js';

export function sameKey(given, expected) {
  const hash = (v) => createHash('sha256').update(String(v)).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

const SHOPS = ['shop-a', 'shop-b'];
// What the customer sees while the answer is being prepared.
const PROGRESS = new Map([
  ['search_policies', 'Reading shop policies'],
  ['get_order', 'Looking up your order'],
  ['refund_order', 'Preparing your refund request'],
  ['create_ticket', 'Creating a support ticket']
]);
const loginBody = z.object({ credential: z.string().min(1).max(5000), shop: z.enum(SHOPS) });
const statusBody = z.object({ active: z.boolean() });
const orderBody = z.object({ item: z.string().trim().min(1).max(100), total: z.number().int().positive().max(10_000_000) });
// Who is asking comes from the signed-in session, never from the request body.
const chatBody = z.object({
  sessionId: z.string().min(1).max(80),
  message: z.string().max(4000)
});
const emailBody = z.object({
  messageId: z.string().min(1).max(200),
  shop: z.enum(SHOPS),
  sender: z.string().email(),
  body: z.string().min(1).max(10000)
});
const decisionBody = z.object({ approve: z.boolean() });
const feedbackBody = z.object({ traceId: z.number().int().positive(), rating: z.union([z.literal(1), z.literal(-1)]) });
const buyBody = z.object({ productId: z.string().max(50) });
const progressBody = z.object({ status: z.enum(['processing', 'shipped', 'delivered']) });

export function createApp({ db, auth, chat, automation, config, webDir, shared = createShared() }) {
  const app = express();
  app.set('trust proxy', 1); // Cloud Run sits behind one proxy
  app.disable('x-powered-by');
  app.use(securityHeaders({ webDir, production: config.production }));
  const smallBody = express.json({ limit: '50kb' });
  app.use((req, res, next) => (req.path === '/internal/inbound' ? next() : smallBody(req, res, next)));

  const tooMany = (res) => res.status(429).json({ error: 'Too many requests' });
  const limit = (keyOf) => async (req, res, next) =>
    (await shared.allow(keyOf(req), config.ratePerMinute)) ? next() : tooMany(res);
  const limited = limit((req) => `ip:${req.ip}`);
  // Also per account, so changing IP address does not let one user spend the shared model budget.
  const limitedAccount = limit((req) => `user:${req.user.id}`);

  const valid = (schema) => (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request', fields: parsed.error.issues.map((i) => i.path.join('.')) });
    req.data = parsed.data;
    next();
  };

  app.get('/health', (req, res) => res.json({ ok: true }));

  const token = (req) => /(?:^|;\s*)session=([a-f0-9]+)/.exec(req.get('cookie') ?? '')?.[1];
  const cookie = { httpOnly: true, sameSite: 'strict', secure: config.production, path: '/' };

  const user = async (req, res, next) => {
    req.user = await auth.userFor(token(req));
    return req.user ? next() : res.status(401).json({ error: 'Please sign in' });
  };
  const adminOnly = [user, async (req, res, next) => {
    if (req.user.admin) return next();
    await logEvent(db, 'access_denied', `${req.user.id} ${req.method} ${req.path}`);
    res.status(403).json({ error: 'Admins only' });
  }];
  // A scheduler has no Google account, so /internal also accepts the ADMIN_KEY header.
  const scheduler = (req, res, next) =>
    config.adminKey && sameKey(req.get('x-access-key') ?? '', config.adminKey) ? next() : res.status(401).json({ error: 'Wrong or missing key' });

  app.get('/api/config', (req, res) => res.json({ googleClientId: config.googleClientId }));

  app.post('/api/auth/google', limited, valid(loginBody), async (req, res) => {
    let session;
    try {
      session = await auth.login(req.data.credential, req.data.shop);
    } catch (error) {
      // Keep only the first part: the rest of a Google library message can contain the token itself.
      const reason = error.message.split(':')[0].slice(0, 80);
      console.error(`Sign-in refused: ${reason}`);
      await logEvent(db, 'sign_in_refused', reason);
      return res.status(401).json({ error: 'Google sign-in was not accepted' });
    }
    res.cookie('session', session.token, { ...cookie, maxAge: SESSION_DAYS * 86_400_000 });
    res.json({ user: session.user });
  });

  app.post('/api/auth/logout', async (req, res) => {
    await auth.logout(token(req));
    res.clearCookie('session', cookie).json({ ok: true });
  });

  app.get('/api/me', user, (req, res) => res.json({ user: req.user }));

  app.get('/api/orders', user, async (req, res) => {
    const { rows } = await db.query(
      `SELECT o.id, o.item, o.total, o.status,
         (SELECT a.status FROM approvals a WHERE a.shop = o.shop AND a.order_id = o.id ORDER BY a.id DESC LIMIT 1) AS refund
       FROM orders o WHERE o.shop=$1 AND o.customer_id=$2 ORDER BY o.id DESC`,
      [req.user.shop, req.user.id]
    );
    res.json({ orders: rows });
  });

  app.get('/api/products', user, (req, res) => res.json({ products: CATALOG[req.user.shop] }));

  app.post('/api/orders', limited, user, valid(buyBody), async (req, res) => {
    const product = CATALOG[req.user.shop].find((p) => p.id === req.data.productId);
    if (!product) return res.status(404).json({ error: 'This store does not sell that product' });
    const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM orders WHERE shop=$1 AND customer_id=$2', [req.user.shop, req.user.id]);
    if (rows[0].n >= MAX_ORDERS_PER_CUSTOMER) return res.status(409).json({ error: 'Order limit reached for this account' });
    const order = await addOrder(db, { shop: req.user.shop, customerId: req.user.id, item: product.name, total: product.price });
    res.status(201).json(order);
  });

  app.post('/api/chat', limited, user, limitedAccount, valid(chatBody), async (req, res) => {
    const streaming = req.accepts(['json', 'text/event-stream']).includes('event-stream');
    const send = (data) => {
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const live = streaming
      ? {
          onStep: (tool) => send({ status: PROGRESS.get(tool) ?? 'Working' }),
          // STREAM_ANSWERS=false waits for the whole answer, should a provider's streaming misbehave.
          ...(config.streamAnswers && { onToken: (token) => send({ token }), onReset: () => send({ reset: true }) })
        }
      : {};
    let full;
    try {
      full = await chat({ ...req.data, shop: req.user.shop, customerId: req.user.id }, live);
    } catch (error) {
      if (!res.headersSent) throw error;
      // The stream has started, so the failure has to travel inside it.
      console.error(error.message);
      send({ error: 'Something went wrong' });
      return res.end();
    }
    // Model, tools, sources and cost are internal: only admins receive them.
    const { answer, blocked, approvalId, traceId } = full;
    const result = req.user.admin ? full : { answer, blocked, approvalId, traceId };
    if (!streaming) return res.json(result);
    // Sentences were already streamed after their checks; "done" carries the final checked answer.
    send({ done: result });
    res.end();
  });

  app.post('/api/feedback', limited, user, valid(feedbackBody), async (req, res) => {
    const saved = await rateTrace(db, { id: req.data.traceId, customerId: req.user.id, rating: req.data.rating });
    return saved ? res.json({ ok: true }) : res.status(404).json({ error: 'Answer not found' });
  });

  app.get('/api/traces', adminOnly, async (req, res) => res.json({ traces: await listTraces(db) }));
  app.get('/api/feedback/cases', adminOnly, async (req, res) => res.json({ cases: await feedbackCases(db) }));

  app.get('/api/customers', adminOnly, async (req, res) => {
    const { rows } = await db.query(
      `SELECT c.id, c.shop, c.name, c.email, c.active, COUNT(o.id)::int AS orders
       FROM customers c LEFT JOIN orders o ON o.shop = c.shop AND o.customer_id = c.id
       GROUP BY c.id ORDER BY c.name`
    );
    res.json({ customers: rows.map((c) => ({ ...c, admin: auth.isAdmin(c.email) })) });
  });

  const audit = (req, action) => logEvent(db, 'admin_action', `${req.user.id} ${action}`);
  const findCustomer = async (id) => (await db.query('SELECT * FROM customers WHERE id=$1', [id])).rows[0];

  app.post('/api/customers/:id/status', adminOnly, valid(statusBody), async (req, res) => {
    const customer = await findCustomer(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found' });
    if (auth.isAdmin(customer.email)) return res.status(409).json({ error: 'An admin cannot be blocked' });
    await db.query('UPDATE customers SET active=$2 WHERE id=$1', [customer.id, req.data.active]);
    // A blocked account must sign in again after it is unblocked.
    if (!req.data.active) await db.query('DELETE FROM sessions WHERE customer_id=$1', [customer.id]);
    await audit(req, `${req.data.active ? 'unblocked' : 'blocked'} ${customer.id}`);
    res.json({ id: customer.id, active: req.data.active });
  });

  app.post('/api/customers/:id/orders', adminOnly, valid(orderBody), async (req, res) => {
    const customer = await findCustomer(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found' });
    const order = await addOrder(db, { shop: customer.shop, customerId: customer.id, item: req.data.item, total: req.data.total });
    await audit(req, `added order ${order.id} for ${customer.id}`);
    res.status(201).json(order);
  });

  app.get('/api/admin/orders', adminOnly, async (req, res) => {
    const { rows } = await db.query(
      `SELECT o.shop, o.id, o.item, o.total, o.status, c.name AS customer
       FROM orders o LEFT JOIN customers c ON c.id = o.customer_id AND c.shop = o.shop
       ORDER BY o.id DESC, o.shop LIMIT 100`
    );
    res.json({ orders: rows });
  });

  app.post('/api/admin/orders/:shop/:id/status', adminOnly, valid(progressBody), async (req, res) => {
    const id = Number(req.params.id);
    // A refunded order is finished and stays that way.
    const { rows } = Number.isInteger(id)
      ? await db.query(`UPDATE orders SET status=$3 WHERE shop=$1 AND id=$2 AND status <> 'refunded' RETURNING id, status`, [req.params.shop, id, req.data.status])
      : { rows: [] };
    if (!rows[0]) return res.status(409).json({ error: 'Order not found or already refunded' });
    await audit(req, `set order ${req.params.shop}/${id} to ${req.data.status}`);
    res.json(rows[0]);
  });

  app.get('/api/tickets', adminOnly, async (req, res) => {
    const { rows } = await db.query(
      `SELECT t.id, t.shop, t.subject, c.name AS customer
       FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id ORDER BY t.id DESC LIMIT 50`
    );
    res.json({ tickets: rows });
  });

  app.post('/api/emails', limited, adminOnly, valid(emailBody), async (req, res) => {
    const result = await automation.ingest(req.data);
    res.status(result.duplicate ? 200 : 202).json(result);
  });

  app.get('/api/emails', adminOnly, async (req, res) => {
    const { rows } = await db.query('SELECT * FROM emails ORDER BY id DESC LIMIT 50');
    res.json({ emails: rows });
  });

  app.get('/api/approvals', adminOnly, async (req, res) => {
    const { rows } = await db.query('SELECT * FROM approvals ORDER BY id DESC LIMIT 50');
    res.json({ approvals: rows });
  });

  const decision = (kind, apply) => async (req, res) => {
    const id = Number(req.params.id);
    const done = Number.isInteger(id) ? await apply(id, req.data.approve) : null;
    if (!done) return res.status(409).json({ error: 'Not found or already decided' });
    await logEvent(db, 'admin_action', `${req.user.id} ${req.data.approve ? 'approved' : 'rejected'} ${kind} ${id}`);
    res.json(done);
  };
  app.post('/api/approvals/:id/decision', adminOnly, valid(decisionBody), decision('refund', (id, ok) => decideApproval(db, id, ok)));
  app.post('/api/emails/:id/decision', adminOnly, valid(decisionBody), decision('email', (id, ok) => automation.decideEmail(id, ok)));

  app.get('/api/evals', adminOnly, async (req, res) => res.json({ runs: await listEvalRuns(db) }));

  app.get('/api/stats', adminOnly, async (req, res) => res.json(await getStats(db)));

  // The same actions for a signed-in admin.
  app.post('/api/tick', adminOnly, async (req, res) => res.json({ processed: await automation.tick() }));

  // Incoming mail from the provider's webhook. It must send the ADMIN_KEY, like the scheduler.
  app.post('/internal/inbound', express.json({ limit: '200kb' }), scheduler, async (req, res) => {
    const shop = SHOPS.includes(req.query.shop) ? req.query.shop : SHOPS[0];
    const emails = inboundEmails(req.body, shop);
    let accepted = 0;
    for (const email of emails) accepted += (await automation.ingest(email)).duplicate ? 0 : 1;
    res.status(202).json({ received: emails.length, accepted });
  });

  // A scheduler calls these, because a serverless app sleeps between requests.
  app.post('/internal/tick', scheduler, async (req, res) => res.json({ processed: await automation.tick() }));
  app.post('/internal/report', scheduler, async (req, res) => res.json(await automation.dailyReport()));

  if (webDir && existsSync(webDir)) app.use(express.static(webDir, { extensions: ['html'] }));

  // Never send internal error text to the browser.
  app.use((error, req, res, next) => {
    const status = error.status ?? 500;
    if (status === 500) console.error(error.message);
    res.status(status).json({ error: status === 500 ? 'Something went wrong' : 'Invalid request' });
  });

  return app;
}
