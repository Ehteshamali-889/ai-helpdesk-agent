'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { clearCache } from './cache.js';
import { navigation } from './navigate.js';
import { SHOPS } from './shops.js';
import { Icon } from './ui.jsx';

const CUSTOMER = [
  ['/', 'Home', 'home'], ['/chat', 'Assistant', 'chat'], ['/store', 'Store', 'store'], ['/orders', 'My orders', 'box']
];
const ADMIN = [
  ['Operations', [
    ['/admin', 'Overview', 'grid'], ['/admin/approvals', 'Refunds', 'refund'], ['/admin/orders', 'Orders', 'box'],
    ['/admin/customers', 'Customers', 'users'], ['/admin/inbox', 'Inbox', 'mail'], ['/admin/tickets', 'Tickets', 'ticket']
  ]],
  ['AI', [['/quality', 'Quality', 'check'], ['/admin/usage', 'Cost and speed', 'gauge'], ['/admin/traces', 'Traces', 'chat']]]
];
const clean = (path) => String(path).replace(/(?<=.)\/$/, '');

function Sidebar({ user, signOut }) {
  const here = clean(usePathname());
  const groups = user.admin ? [...ADMIN, ['Storefront', [['/', 'Customer view', 'store']]]] : [['', CUSTOMER]];
  return (
    <aside className="side">
      <span className="brand">AI Helpdesk Agent</span>
      <nav>
        {groups.map(([title, links]) => (
          <div key={title} className="nav-group">
            {title && <span className="nav-title">{title}</span>}
            {links.map(([href, label, icon]) => (
              <Link key={href} href={href} aria-current={here === href ? 'page' : undefined}>
                <Icon name={icon} />{label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="account">
        <strong>{user.name}</strong>
        <span className="muted small">{user.email}</span>
        <span className="muted small">{user.admin ? 'Administrator' : `${SHOPS[user.shop]} store`}</span>
        <button type="button" onClick={signOut}>Sign out</button>
      </div>
    </aside>
  );
}

export function loadGoogle() {
  if (window.google?.accounts) return Promise.resolve(window.google);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => resolve(window.google);
    script.onerror = () => reject(new Error('Could not load Google sign-in'));
    document.head.appendChild(script);
  });
}

const Context = createContext(null);
export const useSession = () => useContext(Context);

// Lives in the layout, so changing page does not ask who is signed in again.
// Shows "Sign in with Google" until there is a session, then the page for that user.
export default function Session({ children }) {
  const [user, setUser] = useState(undefined);
  const [error, setError] = useState('');
  const button = useRef(null);
  const shop = useRef('shop-a');

  useEffect(() => {
    api('/api/me').then((data) => setUser(data.user)).catch(() => setUser(null));
  }, []);

  useEffect(() => {
    if (user !== null) return;
    async function show() {
      const { googleClientId } = await api('/api/config');
      const google = await loadGoogle();
      google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async ({ credential }) => {
          try {
            const data = await api('/api/auth/google', { body: { credential, shop: shop.current } });
            setError('');
            setUser(data.user);
            // An admin who signs in on the home page starts at the admin desk.
            if (data.user.admin && window.location.pathname === '/') navigation.go('/admin/');
          } catch (e) {
            setError(e.message);
          }
        }
      });
      google.accounts.id.renderButton(button.current, { theme: 'outline', size: 'large', text: 'continue_with' });
    }
    show().catch((e) => setError(e.message));
  }, [user]);

  async function signOut() {
    await api('/api/auth/logout', { body: {} });
    clearCache();
    setUser(null);
  }

  if (user === undefined) return <p className="gate muted">Loading</p>;
  if (user) {
    return (
      <Context.Provider value={{ user, signOut }}>
        <div className="shell">
          <Sidebar user={user} signOut={signOut} />
          <main>{children}</main>
        </div>
      </Context.Provider>
    );
  }
  return (
    <main className="gate">
      <p className="brand">AI Helpdesk Agent</p>
      <h1>Sign in to AI Helpdesk Agent</h1>
      <p className="muted">New here? Your account is created the first time you sign in.</p>
      <label className="field">
        Store
        <select defaultValue="shop-a" onChange={(e) => { shop.current = e.target.value; }}>
          {Object.entries(SHOPS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <div className="google" ref={button} />
      {error && <p className="error">{error}</p>}
    </main>
  );
}
