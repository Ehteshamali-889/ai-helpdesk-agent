'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { navigation } from './navigate.js';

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

// Shows "Sign in with Google" until there is a session, then renders the page for that user.
export default function SignedIn({ children }) {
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
            if (data.user.admin && window.location.pathname === '/') navigation.go('/admin');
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
    setUser(null);
  }

  function content() {
    if (user === undefined) return <p className="muted">Loading</p>;
    if (user) return children(user, signOut);
    return (
      <div className="gate">
        <h1>Sign in to AI Helpdesk Agent</h1>
        <p className="muted">New here? Your account is created the first time you sign in.</p>
        <label className="field">
          Shop
          <select defaultValue="shop-a" onChange={(e) => { shop.current = e.target.value; }}>
            <option value="shop-a">Shop A</option>
            <option value="shop-b">Shop B</option>
          </select>
        </label>
        <div className="google" ref={button} />
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <>
      <header className="top">
        <span className="brand">AI Helpdesk Agent</span>
        {user?.admin && (
          <nav>
            <a href="/admin">Admin desk</a>
            <a href="/">Customer chat</a>
          </nav>
        )}
      </header>
      <main>{content()}</main>
    </>
  );
}
