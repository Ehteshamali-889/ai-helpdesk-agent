// Sign in with Google. Google proves who the person is; we keep our own session in the database,
// so blocking a customer takes effect on their very next request.
import { createHash, randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { CATALOG } from './catalog.js';
import { addOrder } from './orders.js';

export const SESSION_DAYS = 7;
const hash = (token) => createHash('sha256').update(token).digest('hex');

export function googleVerifier(clientId, client = new OAuth2Client()) {
  return async (credential) => {
    // Checks Google's signature, the expiry and that the token was issued for this app.
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    const profile = ticket.getPayload();
    if (!profile?.email || !profile.email_verified) throw new Error('Google email is not verified');
    return { sub: profile.sub, email: profile.email.toLowerCase(), name: profile.name || profile.email };
  };
}

export function createAuth({ db, adminEmails, verify }) {
  const isAdmin = (email) => adminEmails.includes(email.toLowerCase());
  const publicUser = (c) => ({ id: c.id, shop: c.shop, name: c.name, email: c.email, admin: isAdmin(c.email) });

  // First sign-in creates the account in the chosen shop.
  async function accountFor({ sub, email, name }, shop) {
    const bySub = await db.query('SELECT * FROM customers WHERE google_sub=$1', [sub]);
    if (bySub.rows[0]) return bySub.rows[0];
    // Google verified the address, so an existing record with the same email belongs to this person.
    const linked = await db.query(
      'UPDATE customers SET google_sub=$1 WHERE lower(email)=$2 AND shop=$3 AND google_sub IS NULL RETURNING *',
      [sub, email, shop]
    );
    if (linked.rows[0]) return linked.rows[0];
    const created = await db.query(
      'INSERT INTO customers (id, shop, name, email, google_sub) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [`g-${sub}`, shop, name, email, sub]
    );
    // Two orders from the start, so tracking and refunds work from the first visit.
    for (const [index, status] of ['delivered', 'shipped'].entries()) {
      const product = CATALOG[shop][index];
      await addOrder(db, { shop, customerId: `g-${sub}`, item: product.name, total: product.price, status });
    }
    return created.rows[0];
  }

  return {
    isAdmin,
    async login(credential, shop) {
      const account = await accountFor(await verify(credential), shop);
      if (!account.active) throw new Error('This account is blocked');
      const token = randomBytes(32).toString('hex');
      await db.query('DELETE FROM sessions WHERE expires <= now()');
      // Only a hash is stored: a leaked database does not give anyone a working session.
      await db.query(
        `INSERT INTO sessions (token_hash, customer_id, expires) VALUES ($1,$2, now() + ($3 || ' days')::interval)`,
        [hash(token), account.id, String(SESSION_DAYS)]
      );
      return { token, user: publicUser(account) };
    },
    async userFor(token) {
      if (!token) return null;
      const { rows } = await db.query(
        `SELECT c.* FROM sessions s JOIN customers c ON c.id = s.customer_id
         WHERE s.token_hash=$1 AND s.expires > now() AND c.active`,
        [hash(token)]
      );
      return rows[0] ? publicUser(rows[0]) : null;
    },
    async logout(token) {
      if (token) await db.query('DELETE FROM sessions WHERE token_hash=$1', [hash(token)]);
    }
  };
}
