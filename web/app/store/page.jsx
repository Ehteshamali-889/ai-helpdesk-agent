'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useCached } from '../../lib/cache.js';
import { useSession } from '../../lib/session.jsx';
import { SHOPS } from '../../lib/shops.js';
import { Card, Page } from '../../lib/ui.jsx';

export default function StorePage() {
  const { user } = useSession();
  const [products, setProducts] = useCached('products', null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    api('/api/products').then((data) => setProducts(data.products)).catch((e) => setNote(e.message));
  }, []);

  async function buy(product) {
    setBusy(product.id);
    setNote('');
    try {
      const { id } = await api('/api/orders', { body: { productId: product.id } });
      setNote(`Order #${id} placed: ${product.name}`);
    } catch (e) {
      setNote(e.message);
    }
    setBusy('');
  }

  return (
    <Page title="Store" about={`${SHOPS[user.shop]}: place an order, then track or refund it with the assistant.`} actions={<Link className="button" href="/orders">My orders</Link>}>
      {note && <p role="status" className="notice">{note}</p>}
      <Card>
        {!products && <p className="muted">Loading</p>}
        <div className="products">
          {products?.map((p) => (
            <article key={p.id} className="product">
              <strong>{p.name}</strong>
              <span className="price">Rs {p.price}</span>
              <button type="button" className="primary" disabled={Boolean(busy)} onClick={() => buy(p)} aria-label={`Order ${p.name}`}>
                {busy === p.id ? 'Placing order' : 'Order'}
              </button>
            </article>
          ))}
        </div>
      </Card>
    </Page>
  );
}
