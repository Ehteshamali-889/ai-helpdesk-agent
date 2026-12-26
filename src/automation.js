// Automation: an email is queued, classified, answered from facts, then sent or held for a person.
// The queue is the emails table itself; SKIP LOCKED lets many workers share it safely.
import { z } from 'zod';
import { parseJson, BudgetError } from './llm.js';
import { checkOutput, looksLikeInjection, redact } from './guards.js';
import { findOrder } from './tools.js';
import { classifyPrompt, draftPrompt } from './prompts/v2.js';

export const MAX_ATTEMPTS = 3;
const STALE_MINUTES = 5;

// Models vary the format slightly ("Delivery", "0.9", "#105"). Tidy that up, but never guess the category.
const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const numeric = (value) => (typeof value === 'string' && /^\s*#?\d+(\.\d+)?\s*$/.test(value) ? Number(value.replace('#', '')) : value);

export const classificationSchema = z.object({
  category: z.preprocess(lower, z.enum(['delivery', 'refund', 'product', 'complaint', 'other'])),
  // An unknown urgency counts as high, so a person looks at it.
  urgency: z.preprocess(lower, z.enum(['low', 'medium', 'high']).catch('high')),
  mood: z.preprocess(lower, z.enum(['happy', 'neutral', 'unhappy']).catch('neutral')),
  confidence: z.preprocess(numeric, z.number().min(0).max(1)),
  order_id: z.preprocess(numeric, z.number().int().nullable().default(null))
});

// Rules for what may be sent without a person. Money, anger and doubt always wait.
export function decide({ classification, hasFacts, safe }) {
  if (!safe) return 'reply failed the output check';
  if (!['delivery', 'product'].includes(classification.category)) return `${classification.category} needs a person`;
  if (classification.urgency === 'high') return 'high urgency';
  if (classification.confidence < 0.7) return 'low confidence';
  if (!hasFacts) return 'no matching facts';
  return null;
}

export function createAutomation({ db, llm, rag, retrySeconds = 30, mailer = null, guard }) {
  const deliver = (email, draft) => mailer?.({ to: email.sender, subject: 'Re: your message to our support team', text: draft });

  async function ingest({ messageId, shop, sender, body }) {
    const { rows } = await db.query(
      `INSERT INTO emails (message_id, shop, sender, body) VALUES ($1,$2,$3,$4)
       ON CONFLICT (message_id) DO NOTHING RETURNING id`,
      [messageId, shop, sender, body.slice(0, 4000)]
    );
    return { id: rows[0]?.id ?? null, duplicate: !rows[0] };
  }

  async function claim() {
    // A worker that died leaves a job "processing"; give it back after a few minutes.
    await db.query(
      `UPDATE emails SET status='queued' WHERE status='processing' AND locked_at < now() - ($1 || ' minutes')::interval`,
      [String(STALE_MINUTES)]
    );
    const { rows } = await db.query(
      `UPDATE emails SET status='processing', locked_at=now(), attempts=attempts+1
       WHERE id = (SELECT id FROM emails WHERE status='queued' AND run_after <= now()
                   ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`
    );
    return rows[0] ?? null;
  }

  async function finish(id, fields) {
    await db.query(
      'UPDATE emails SET status=$2, category=$3, urgency=$4, mood=$5, draft=$6, reason=$7 WHERE id=$1',
      [id, fields.status, fields.category ?? null, fields.urgency ?? null, fields.mood ?? null, fields.draft ?? null, fields.reason ?? null]
    );
    return { id, ...fields };
  }

  async function classify(body) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const reply = await llm.chat({
        purpose: 'classify',
        temperature: 0,
        messages: [{ role: 'system', content: classifyPrompt }, { role: 'user', content: body }]
      });
      const parsed = classificationSchema.safeParse(parseJson(reply.message.content));
      if (parsed.success) return parsed.data;
    }
    return null;
  }

  async function handle(email) {
    const held = (reason, extra = {}) => finish(email.id, { status: 'needs_approval', reason, ...extra });
    if (looksLikeInjection(email.body)) return held('possible prompt injection');

    const customer = (await db.query('SELECT id FROM customers WHERE shop=$1 AND email=$2', [email.shop, email.sender])).rows[0];
    if (!customer) return held('unknown sender');

    const body = redact(email.body);
    if (guard && (await guard(body))) return held('possible prompt injection');
    const classification = await classify(body);
    if (!classification) return held('could not classify');

    const ctx = { shop: email.shop, customerId: customer.id };
    const order = classification.order_id ? await findOrder(db, ctx, classification.order_id) : null;
    const policies = await rag.search(email.shop, body);
    const facts = JSON.stringify({ order, policies: policies.map((p) => p.text) });
    const reply = await llm.chat({
      purpose: 'draft',
      messages: [{ role: 'system', content: draftPrompt }, { role: 'user', content: `Email:\n${body}\n\nFacts:\n${facts}` }]
    });
    const output = checkOutput(reply.message.content);
    const missingOrder = Boolean(classification.order_id) && !order;
    const reason = missingOrder
      ? 'order not found'
      : decide({ classification, hasFacts: Boolean(order) || policies.length > 0, safe: output.ok });
    const fields = { category: classification.category, urgency: classification.urgency, mood: classification.mood, draft: output.text };
    if (reason) return held(reason, fields);
    // Without a mail service configured, "sent" only records the reply.
    await deliver(email, output.text);
    return finish(email.id, { status: 'sent', ...fields });
  }

  async function processOne() {
    const email = await claim();
    if (!email) return null;
    try {
      return await handle(email);
    } catch (error) {
      const giveUp = email.attempts >= MAX_ATTEMPTS;
      const delay = error instanceof BudgetError ? 3600 : retrySeconds * 2 ** (email.attempts - 1);
      await db.query(
        `UPDATE emails SET status=$2, reason=$3, run_after = now() + ($4 || ' seconds')::interval WHERE id=$1`,
        [email.id, giveUp ? 'failed' : 'queued', error.message.slice(0, 300), String(delay)]
      );
      return { id: email.id, status: giveUp ? 'failed' : 'queued', reason: error.message };
    }
  }

  async function tick(max = 5) {
    const results = [];
    while (results.length < max) {
      const result = await processOne();
      if (!result) break;
      results.push(result);
    }
    return results;
  }

  async function decideEmail(id, approve) {
    const { rows } = await db.query(
      `UPDATE emails SET status=$2 WHERE id=$1 AND status='needs_approval' AND ($2 = 'rejected' OR draft IS NOT NULL) RETURNING *`,
      [id, approve ? 'sent' : 'rejected']
    );
    const email = rows[0] ?? null;
    if (email && approve) {
      try {
        await deliver(email, email.draft);
      } catch (error) {
        // Not delivered, so it goes back to the person who approved it.
        await db.query(`UPDATE emails SET status='needs_approval', reason=$2 WHERE id=$1`, [id, error.message.slice(0, 300)]);
        throw error;
      }
    }
    return email;
  }

  async function dailyReport() {
    const emails = await db.query(
      `SELECT status, COUNT(*)::int AS count FROM emails WHERE created >= date_trunc('day', now()) GROUP BY status`
    );
    const usage = await db.query(
      `SELECT COALESCE(SUM(prompt_tokens + completion_tokens),0)::int AS tokens, COALESCE(SUM(cost),0) AS cost
       FROM usage WHERE created >= date_trunc('day', now())`
    );
    const byStatus = Object.fromEntries(emails.rows.map((r) => [r.status, r.count]));
    const report = {
      emails: emails.rows.reduce((sum, r) => sum + r.count, 0),
      byStatus,
      tokens: usage.rows[0].tokens,
      estimatedCost: Number(usage.rows[0].cost)
    };
    await db.query(
      `INSERT INTO reports (day, body) VALUES (current_date, $1)
       ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body`,
      [JSON.stringify(report)]
    );
    return report;
  }

  return { ingest, processOne, tick, decideEmail, dailyReport };
}
