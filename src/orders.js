// Order numbers count up per store.
export const MAX_ORDERS_PER_CUSTOMER = 30;

export async function addOrder(db, { shop, customerId, item, total, status = 'processing' }) {
  const { rows } = await db.query(
    `INSERT INTO orders (id, shop, customer_id, item, total, cost_price, status, days_late)
     SELECT COALESCE(MAX(id), 100) + 1, $1::text, $2::text, $3::text, $4::int, 0, $5::text, 0
     FROM orders WHERE shop = $1::text
     RETURNING id`,
    [shop, customerId, item, total, status]
  );
  return rows[0];
}
