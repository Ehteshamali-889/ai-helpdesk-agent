// Functions the model may ASK for. Our code runs them and decides what is allowed.
// shop and customerId come from the server session, never from the model.
const fn = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
});

export const TOOL_DEFINITIONS = [
  fn('search_policies', 'Search this shop\'s policy documents (delivery, refunds, returns, warranty, packaging).',
    { query: { type: 'string' } }, ['query']),
  fn('get_order', 'Get status of one order belonging to the current customer.',
    { order_id: { type: 'integer' } }, ['order_id']),
  fn('create_ticket', 'Create a support ticket for a human when you cannot solve the problem.',
    { subject: { type: 'string' } }, ['subject']),
  fn('refund_order', 'Ask for a refund. It is only done after a person approves it.',
    { order_id: { type: 'integer' }, reason: { type: 'string' } }, ['order_id', 'reason'])
];

export async function findOrder(db, { shop, customerId }, orderId) {
  if (!Number.isInteger(orderId) || orderId < 1) return null;
  const { rows } = await db.query(
    // cost_price is not selected, so the model can never see it.
    'SELECT id, item, total, status, days_late FROM orders WHERE shop=$1 AND customer_id=$2 AND id=$3',
    [shop, customerId, orderId]
  );
  return rows[0] ?? null;
}

export function createTools({ db, rag }) {
  const handlers = {
    async search_policies(args, ctx) {
      if (typeof args.query !== 'string' || !args.query.trim()) return { error: 'query is required' };
      const hits = await rag.search(ctx.shop, args.query);
      return hits.length
        ? { results: hits.map(({ source, text }) => ({ source, text })) }
        : { results: [], note: 'Nothing found. Say you do not know.' };
    },
    async get_order(args, ctx) {
      return (await findOrder(db, ctx, args.order_id)) ?? { error: 'Order not found for this customer' };
    },
    async create_ticket(args, ctx) {
      if (typeof args.subject !== 'string' || !args.subject.trim()) return { error: 'subject is required' };
      const { rows } = await db.query(
        'INSERT INTO tickets (shop, customer_id, subject) VALUES ($1,$2,$3) RETURNING id',
        [ctx.shop, ctx.customerId, args.subject.slice(0, 200)]
      );
      return { ticket_id: rows[0].id };
    },
    async refund_order(args, ctx) {
      const order = await findOrder(db, ctx, args.order_id);
      if (!order) return { error: 'Order not found for this customer' };
      if (order.status === 'refunded') return { error: 'Order is already refunded' };
      const existing = await db.query(
        `SELECT id FROM approvals WHERE shop=$1 AND order_id=$2 AND status='pending'`,
        [ctx.shop, order.id]
      );
      if (existing.rows[0]) return { status: 'waiting_for_approval', approval_id: existing.rows[0].id };
      const { rows } = await db.query(
        'INSERT INTO approvals (shop, customer_id, order_id, amount, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [ctx.shop, ctx.customerId, order.id, order.total, String(args.reason ?? '').slice(0, 200)]
      );
      return { status: 'waiting_for_approval', approval_id: rows[0].id };
    }
  };

  return {
    definitions: TOOL_DEFINITIONS,
    async run(name, args, ctx) {
      if (!Object.hasOwn(handlers, name)) return { error: `Unknown tool: ${name}` };
      return handlers[name](args ?? {}, ctx);
    }
  };
}

// The only place money moves, and only a person can reach it.
export async function decideApproval(db, id, approve) {
  return db.tx(async (tx) => {
    const { rows } = await tx.query(
      `UPDATE approvals SET status=$2, decided=now() WHERE id=$1 AND status='pending' RETURNING *`,
      [id, approve ? 'approved' : 'rejected']
    );
    if (!rows[0]) return null;
    if (approve) {
      await tx.query(`UPDATE orders SET status='refunded' WHERE shop=$1 AND id=$2`, [rows[0].shop, rows[0].order_id]);
    }
    return rows[0];
  });
}
