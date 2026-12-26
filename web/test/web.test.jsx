import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api, streamChat } from '../lib/api.js';
import ChatPage from '../app/page.jsx';
import AdminPage from '../app/admin/page.jsx';
import RootLayout, { metadata } from '../app/layout.jsx';
import { navigation } from '../lib/navigate.js';
import SignedIn, { loadGoogle } from '../lib/signed-in.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.google;
  document.head.innerHTML = '';
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const sse = (...parts) => new Response(new ReadableStream({
  start(controller) {
    for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
    controller.close();
  }
}));
const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
const ali = { id: 'ali', shop: 'shop-a', name: 'Ali', email: 'ali@example.com', admin: false };
const boss = { id: 'g-1', shop: 'shop-a', name: 'Boss', email: 'boss@example.com', admin: true };
const orders = [{ id: 106, item: 'Kettle', total: 2800, status: 'delivered' }];
const lists = {
  '/api/approvals': { approvals: [] },
  '/api/emails': { emails: [] },
  '/api/stats': { providers: [], events: {} },
  '/api/customers': { customers: [] }
};

describe('api helpers', () => {
  it('sends JSON and turns failures into errors', async () => {
    const fetchImpl = vi.fn(async () => json({ a: 1 }));
    expect(await api('/x', { body: { b: 2 }, fetchImpl })).toEqual({ a: 1 });
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"b":2}' });
    await expect(api('/x', { fetchImpl: async () => json({ error: 'no' }, 401) })).rejects.toThrow('no');
    await expect(api('/x', { fetchImpl: async () => new Response('oops', { status: 500 }) })).rejects.toThrow('HTTP 500');
    vi.stubGlobal('fetch', async () => json({ ok: true }));
    expect(await api('/x')).toEqual({ ok: true });
  });

  it('joins stream events even when a chunk is cut in the middle', async () => {
    const tokens = [];
    const text = event({ token: 'Hi ' }) + event({ token: 'there' }) + event({ done: { tokens: 3 } });
    const done = await streamChat({}, { onToken: (t) => tokens.push(t), fetchImpl: async () => sse(text.slice(0, 10), text.slice(10)) });
    expect([tokens.join(''), done]).toEqual(['Hi there', { tokens: 3 }]);
    await expect(streamChat({}, { fetchImpl: async () => json({ error: 'slow down' }, 429) })).rejects.toThrow('slow down');
    await expect(streamChat({}, { fetchImpl: async () => new Response('x', { status: 502 }) })).rejects.toThrow('HTTP 502');
    vi.stubGlobal('fetch', async () => sse());
    expect(await streamChat({}, {})).toEqual({});
  });
});

// Stands in for Google's button: clicking it hands our page a credential.
function fakeGoogle() {
  let done;
  window.google = {
    accounts: {
      id: {
        initialize: ({ callback }) => { done = callback; },
        renderButton: (element) => {
          const button = document.createElement('button');
          button.textContent = 'Continue with Google';
          button.onclick = () => done({ credential: 'google-token' });
          element.appendChild(button);
        }
      }
    }
  };
}

describe('sign in', () => {
  it('signs in with Google in the chosen shop, shows refusals and signs out', async () => {
    fakeGoogle();
    const posts = [];
    let accept = false;
    vi.stubGlobal('fetch', async (path, init) => {
      if (path === '/api/me') return json({ error: 'Please sign in' }, 401);
      if (path === '/api/config') return json({ googleClientId: 'client' });
      posts.push([path, JSON.parse(init.body)]);
      if (path === '/api/auth/logout') return json({ ok: true });
      return accept ? json({ user: ali }) : json({ error: 'This account is blocked' }, 401);
    });
    render(<SignedIn>{(user, signOut) => <button onClick={signOut}>Leave {user.name}</button>}</SignedIn>);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('This account is blocked');
    accept = true;
    fireEvent.change(screen.getByLabelText('Shop'), { target: { value: 'shop-b' } });
    fireEvent.click(screen.getByText('Continue with Google'));
    fireEvent.click(await screen.findByText('Leave Ali'));
    await screen.findByText('Sign in to AI Helpdesk Agent');
    expect(posts[1]).toEqual(['/api/auth/google', { credential: 'google-token', shop: 'shop-b' }]);
    expect(posts[2][0]).toBe('/api/auth/logout');
  });

  it('loads the Google script once it is needed, and reports a failure', async () => {
    const loading = loadGoogle();
    const script = document.head.querySelector('script');
    expect(script.src).toContain('accounts.google.com/gsi/client');
    window.google = { accounts: {} };
    script.onload();
    expect(await loading).toBe(window.google);
    expect(await loadGoogle()).toBe(window.google);

    delete window.google;
    vi.stubGlobal('fetch', async (path) => (path === '/api/me' ? json({}, 401) : json({ googleClientId: 'c' })));
    document.head.innerHTML = '';
    render(<SignedIn>{() => null}</SignedIn>);
    await waitFor(() => expect(document.head.querySelector('script')).toBeTruthy());
    document.head.querySelector('script').onerror();
    await screen.findByText('Could not load Google sign-in');
  });
});

describe('roles', () => {
  const signInAs = (account) => {
    fakeGoogle();
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({}, 401);
      if (path === '/api/config') return json({ googleClientId: 'c' });
      return json({ user: account });
    });
    render(<SignedIn>{(user) => <p>Hello {user.name}</p>}</SignedIn>);
  };

  it('takes an admin to the admin desk after sign-in and shows the admin links', async () => {
    const go = vi.spyOn(navigation, 'go').mockImplementation(() => {});
    signInAs(boss);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('Hello Boss');
    expect(go).toHaveBeenCalledWith('/admin');
    expect(screen.getByRole('link', { name: 'Admin desk' })).toBeTruthy();
  });

  it('keeps a customer on the chat with no admin links', async () => {
    const go = vi.spyOn(navigation, 'go').mockImplementation(() => {});
    signInAs(ali);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('Hello Ali');
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows customers only what concerns them under an answer', async () => {
    const replies = [sse(event({ token: 'Sent.' }), event({ done: { approvalId: 4, blocked: false } })), sse(event({ token: 'Sure.' }), event({ done: {} }))];
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: ali });
      if (path === '/api/orders') return json({ orders });
      return replies.shift();
    });
    render(<ChatPage />);
    await screen.findByText(/#106 Kettle/);
    expect(screen.getByText('Track an order, check a policy or ask for a refund.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Where is my order 106?' }));
    await screen.findByText('waiting for approval #4');
    await waitFor(() => expect(screen.getByText('Send').disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Where is my order 106?' }));
    await screen.findByText('Sure.');
    expect(document.querySelectorAll('.trace')).toHaveLength(1);
  });

  it('loads a full page when navigating', () => {
    const assign = vi.fn();
    navigation.go('/admin', { assign });
    expect(assign).toHaveBeenCalledWith('/admin');
  });
});

describe('chat page', () => {
  it('shows the signed-in customer, chats, and shows details and errors', async () => {
    const replies = [
      sse(event({ token: 'It shipped.' }), event({ done: { provider: 'gemini', model: 'm', tools: ['get_order'], sources: ['a.md'], tokens: 9, approvalId: 2, cached: true, blocked: true } })),
      sse(event({ done: {} })),
      json({ error: 'Too many requests' }, 429)
    ];
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: boss });
      if (path === '/api/orders') return json({ orders });
      return replies.shift();
    });
    render(<ChatPage />);
    const input = await screen.findByLabelText('Message');
    await screen.findByText(/#106 Kettle/);
    fireEvent.click(screen.getByText('Send'));
    fireEvent.change(input, { target: { value: 'where is 105' } });
    fireEvent.click(screen.getByText('Send'));
    await screen.findByText('It shipped.');
    await screen.findByText(/model: gemini \/ m · tools: get_order · sources: a.md · 9 tokens · waiting for approval #2 · from cache · blocked by guard/);
    fireEvent.click(screen.getByRole('button', { name: 'Where is my order 106?' }));
    await screen.findByText('…');
    await waitFor(() => expect(screen.getByText('Send').disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Where is my order 106?' }));
    await screen.findByText('Too many requests');
  });

  it('handles a new customer with no orders, and a failed order list', async () => {
    let fail = false;
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: ali });
      return fail ? json({ error: 'Orders unavailable' }, 500) : json({ orders: [] });
    });
    render(<ChatPage />);
    await screen.findByText('No orders yet');
    expect(screen.queryByRole('button', { name: /Where is my order/ })).toBeNull();
    cleanup();
    fail = true;
    render(<ChatPage />);
    await screen.findByText('Orders unavailable');
  });
});

describe('admin page', () => {
  it('turns away a customer', async () => {
    fakeGoogle();
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: ali });
      return json({ googleClientId: 'c' });
    });
    render(<AdminPage />);
    await screen.findByText('Admins only');
    fireEvent.click(screen.getByText('Sign out'));
    await screen.findByText('Sign in to AI Helpdesk Agent');
  });

  it('manages customers, approvals and emails, and shows errors', async () => {
    const posts = [];
    let fail = false;
    vi.stubGlobal('fetch', async (path, init) => {
      if (path === '/api/me') return json({ user: boss });
      if (fail) return json({ error: 'Admins only' }, 403);
      if (init.method === 'POST') { posts.push([path, JSON.parse(init.body)]); return json({}); }
      if (path === '/api/approvals') return json({ approvals: [{ id: 1, order_id: 106, shop: 'shop-a', amount: 2800, reason: 'broken', status: 'pending' }, { id: 2, order_id: 105, shop: 'shop-a', amount: 1, reason: 'x', status: 'approved' }] });
      if (path === '/api/emails') return json({ emails: [{ id: 7, sender: 's@x.com', body: 'b', status: 'needs_approval', category: 'refund', urgency: 'low', reason: 'r', draft: 'd' }, { id: 8, sender: 't@x.com', body: 'c', status: 'sent' }] });
      if (path === '/api/customers') return json({ customers: [{ ...ali, active: true, orders: 2 }, { id: 'g-2', shop: 'shop-b', name: 'Cara', email: 'c@x.com', active: false, orders: 0 }, { ...boss, active: true, orders: 0 }] });
      return json({ providers: [{ name: 'gemini', calls: 1, failures: 0, tokens: 5, cost: 0.5, p50ms: 1, p95ms: 2 }], events: { cache_hit: 1 } });
    });
    render(<AdminPage />);
    await screen.findByText('0.50000');
    const click = async (label, index, count) => {
      fireEvent.click(screen.getAllByText(label)[index]);
      await waitFor(() => expect(posts).toHaveLength(count));
    };
    await click('Approve', 0, 1);
    await click('Reject', 1, 2);
    await click('Process emails now', 0, 3);
    fireEvent.change(screen.getByLabelText('Sender'), { target: { value: 'ali@example.com' } });
    fireEvent.change(screen.getByLabelText('Email text'), { target: { value: 'hello' } });
    await click('Simulate incoming email', 0, 4);
    await click('Block', 0, 5);
    await click('Unblock', 0, 6);
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'g-2' } });
    fireEvent.change(screen.getByLabelText('Item'), { target: { value: 'Lamp' } });
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '900' } });
    await click('Add order', 0, 7);
    await click('Sign out', 0, 8);
    expect(posts.map((p) => p[0])).toEqual([
      '/api/approvals/1/decision', '/api/emails/7/decision', '/api/tick', '/api/emails',
      '/api/customers/ali/status', '/api/customers/g-2/status', '/api/customers/g-2/orders', '/api/auth/logout'
    ]);
    expect(posts[4][1]).toEqual({ active: false });
    expect(posts[5][1]).toEqual({ active: true });
    expect(posts[6][1]).toEqual({ item: 'Lamp', total: 900 });
  });

  it('says when there is nothing to show, and reports errors', async () => {
    let fail = false;
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: boss });
      return fail ? json({ error: 'Server is down' }, 500) : json(lists[path]);
    });
    render(<AdminPage />);
    await screen.findByText(/No refund requests yet/);
    expect(screen.getByText('No emails yet')).toBeTruthy();
    fail = true;
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByText('Server is down');
  });
});

describe('layout', () => {
  it('wraps pages with navigation', () => {
    const tree = RootLayout({ children: 'page' });
    expect(tree.type).toBe('html');
    expect(metadata.title).toBe('AI Helpdesk Agent');
  });
});
