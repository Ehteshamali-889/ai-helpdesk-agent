import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api, streamChat } from '../lib/api.js';
import ChatPage from '../app/chat/page.jsx';
import HomePage from '../app/page.jsx';
import MyOrdersPage from '../app/orders/page.jsx';
import OverviewPage from '../app/admin/page.jsx';
import ApprovalsPage from '../app/admin/approvals/page.jsx';
import OrdersPage from '../app/admin/orders/page.jsx';
import CustomersPage from '../app/admin/customers/page.jsx';
import InboxPage from '../app/admin/inbox/page.jsx';
import TicketsPage from '../app/admin/tickets/page.jsx';
import UsagePage from '../app/admin/usage/page.jsx';
import TracesPage from '../app/admin/traces/page.jsx';
import StorePage from '../app/store/page.jsx';
import QualityPage from '../app/quality/page.jsx';
import RootLayout, { metadata } from '../app/layout.jsx';
import { navigation } from '../lib/navigate.js';
import Session, { loadGoogle, useSession } from '../lib/session.jsx';
import { clearCache } from '../lib/cache.js';

// The page the browser is on, used to mark the current link in the sidebar.
const route = vi.hoisted(() => ({ path: '/orders/' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.path }));

afterEach(() => {
  cleanup();
  clearCache();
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
  '/api/admin/orders': { orders: [] },
  '/api/tickets': { tickets: [] },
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

function Who() {
  return <p>Hello {useSession().user.name}</p>;
}
const show = (page) => render(<Session>{page}</Session>);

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
    render(<Session><Who /></Session>);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('This account is blocked');
    accept = true;
    fireEvent.change(screen.getByLabelText('Store'), { target: { value: 'shop-b' } });
    fireEvent.click(screen.getByText('Continue with Google'));
    await screen.findByText('Hello Ali');
    fireEvent.click(screen.getByText('Sign out'));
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
    render(<Session />);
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
    render(<Session><Who /></Session>);
  };

  it('takes an admin to the admin desk after sign-in and shows the admin links', async () => {
    const go = vi.spyOn(navigation, 'go').mockImplementation(() => {});
    signInAs(boss);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('Hello Boss');
    expect(go).toHaveBeenCalledWith('/admin/');
    expect(screen.getByRole('link', { name: 'Overview' })).toBeTruthy();
  });

  it('keeps a customer on the chat with no admin links', async () => {
    const go = vi.spyOn(navigation, 'go').mockImplementation(() => {});
    signInAs(ali);
    fireEvent.click(await screen.findByText('Continue with Google'));
    await screen.findByText('Hello Ali');
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Store' })).toBeTruthy();
  });

  it('shows customers only what concerns them under an answer', async () => {
    const replies = [sse(event({ token: 'Sent.' }), event({ done: { approvalId: 4, blocked: false } })), sse(event({ token: 'Sure.' }), event({ done: {} }))];
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: ali });
      if (path === '/api/orders') return json({ orders });
      return replies.shift();
    });
    show(<ChatPage />);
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
      sse(event({ status: 'Looking up your order' }), event({ done: {} })),
      json({ error: 'Too many requests' }, 429)
    ];
    vi.stubGlobal('fetch', async (path) => {
      if (path === '/api/me') return json({ user: boss });
      if (path === '/api/orders') return json({ orders });
      return replies.shift();
    });
    show(<ChatPage />);
    const input = await screen.findByLabelText('Message');
    await screen.findByText(/#106 Kettle/);
    fireEvent.click(screen.getByText('Send'));
    fireEvent.change(input, { target: { value: 'where is 105' } });
    fireEvent.click(screen.getByText('Send'));
    await screen.findByText('It shipped.');
    await screen.findByText(/model: gemini \/ m · tools: get_order · sources: a.md · 9 tokens · waiting for approval #2 · from cache · blocked by guard/);
    fireEvent.click(screen.getByRole('button', { name: 'Where is my order 106?' }));
    await screen.findByText('Looking up your order…');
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
    show(<ChatPage />);
    await screen.findByText('No orders yet');
    expect(screen.queryByRole('button', { name: /Where is my order/ })).toBeNull();
    cleanup();
    clearCache();
    fail = true;
    show(<ChatPage />);
    await screen.findByText('Orders unavailable');
  });
});

// A fake desk: answers every list and remembers what was posted.
function desk(data = {}) {
  const posts = [];
  const state = { fail: false };
  vi.stubGlobal('fetch', async (path, init) => {
    if (path === '/api/me') return json({ user: boss });
    if (state.fail) return json({ error: 'Server is down' }, 500);
    if (init.method === 'POST') { posts.push([path, JSON.parse(init.body)]); return json({}); }
    return json(data[path] ?? lists[path]);
  });
  const sent = async (count) => waitFor(() => expect(posts).toHaveLength(count));
  return { posts, state, sent };
}
const press = (label, index = 0) => fireEvent.click(screen.getAllByRole('button', { name: label })[index]);
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const busy = {
  '/api/admin/orders': { orders: [{ shop: 'shop-a', id: 106, item: 'Kettle', total: 2800, status: 'shipped', customer: 'Ali' }, { shop: 'shop-b', id: 107, item: 'Socks', total: 900, status: 'refunded', customer: 'Cara' }] },
  '/api/tickets': { tickets: [{ id: 3, shop: 'shop-a', subject: 'Wrong colour', customer: 'Ali' }] },
  '/api/approvals': { approvals: [{ id: 1, order_id: 106, shop: 'shop-a', amount: 2800, reason: 'broken', status: 'pending' }, { id: 2, order_id: 105, shop: 'shop-a', amount: 1, reason: 'x', status: 'approved' }] },
  '/api/emails': { emails: [{ id: 7, sender: 's@x.com', body: 'b', status: 'needs_approval', category: 'refund', urgency: 'low', reason: 'r', draft: 'd' }, { id: 8, sender: 't@x.com', body: 'c', status: 'sent' }] },
  '/api/customers': { customers: [{ ...ali, active: true, orders: 2 }, { id: 'g-2', shop: 'shop-b', name: 'Cara', email: 'c@x.com', active: false, orders: 0 }, { ...boss, active: true, orders: 0 }] },
  '/api/stats': { providers: [{ name: 'gemini', calls: 1, failures: 0, tokens: 5, cost: 0.5, p50ms: 1, p95ms: 2 }], events: { cache_hit: 1 } }
};

describe('admin pages', () => {
  it('turns away a customer', async () => {
    vi.stubGlobal('fetch', async () => json({ user: ali }));
    show(<OverviewPage />);
    await screen.findByText('Admins only');
  });

  it('sums up what is waiting', async () => {
    desk(busy);
    show(<OverviewPage />);
    await screen.findByText('Refund of Rs 2800 for order 106');
    expect(screen.getByText('Reply to s@x.com needs review')).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'shipped orders' }).getAttribute('value')).toBe('1');
    expect(screen.getByText(/gemini: 1 calls/)).toBeTruthy();
  });

  it('says so when nothing is waiting, and reports errors', async () => {
    const { state } = desk();
    show(<OverviewPage />);
    await screen.findByText('Nothing is waiting');
    expect(screen.getByText('No model calls yet')).toBeTruthy();
    state.fail = true;
    press('Refresh');
    await screen.findByText('Server is down');
  });

  it('decides refunds', async () => {
    const { posts, sent } = desk(busy);
    show(<ApprovalsPage />);
    await screen.findByText('broken');
    press('Approve');
    await sent(1);
    press('Reject');
    await sent(2);
    expect(posts).toEqual([['/api/approvals/1/decision', { approve: true }], ['/api/approvals/1/decision', { approve: false }]]);
  });

  it('moves orders along and filters them', async () => {
    const { posts, sent } = desk(busy);
    show(<OrdersPage />);
    await screen.findByText('Kettle');
    type('Status of order 106 in Home & Electronics', 'delivered');
    await sent(1);
    expect(posts[0]).toEqual(['/api/admin/orders/shop-a/106/status', { status: 'delivered' }]);
    type('Show', 'refunded');
    expect(screen.queryByText('Kettle')).toBeNull();
    expect(screen.getByText('Socks')).toBeTruthy();
    type('Show', 'processing');
    expect(screen.getByText('No orders in this view')).toBeTruthy();
  });

  it('blocks customers and adds orders', async () => {
    const { posts, sent } = desk(busy);
    show(<CustomersPage />);
    await screen.findByText('c@x.com');
    press('Block');
    await sent(1);
    press('Unblock');
    await sent(2);
    type('Customer', 'g-2');
    type('Item', 'Lamp');
    type('Price', '900');
    press('Add order');
    await sent(3);
    expect(posts).toEqual([
      ['/api/customers/ali/status', { active: false }],
      ['/api/customers/g-2/status', { active: true }],
      ['/api/customers/g-2/orders', { item: 'Lamp', total: 900 }]
    ]);
  });

  it('works through the inbox', async () => {
    const { posts, sent } = desk(busy);
    show(<InboxPage />);
    await screen.findByText('s@x.com');
    press('Approve');
    await sent(1);
    press('Reject');
    await sent(2);
    press('Process emails now');
    await sent(3);
    type('Sender', 'ali@example.com');
    type('Email text', 'hello');
    press('Simulate incoming email');
    await sent(4);
    expect(posts.map((p) => p[0])).toEqual(['/api/emails/7/decision', '/api/emails/7/decision', '/api/tick', '/api/emails']);
    expect(posts[3][1]).toMatchObject({ sender: 'ali@example.com', body: 'hello' });
  });

  it('lists tickets and model usage', async () => {
    desk(busy);
    show(<TicketsPage />);
    await screen.findByText('Wrong colour');
    cleanup();
    show(<UsagePage />);
    await screen.findByText('$0.50000');
    expect(screen.getByText('cache hit')).toBeTruthy();
  });

  it('says when lists are empty', async () => {
    desk();
    for (const [Page, text] of [[ApprovalsPage, 'No refund requests yet'], [InboxPage, 'No emails yet'], [TicketsPage, 'No tickets yet'], [CustomersPage, 'No customers yet'], [UsagePage, 'Nothing recorded yet']]) {
      show(<Page />);
      await screen.findByText(text);
      cleanup();
    }
  });
});

const parcels = [
  { id: 112, item: 'Mug', total: 500, status: 'processing' },
  { id: 111, item: 'Fan', total: 4000, status: 'shipped', refund: 'pending' },
  { id: 110, item: 'Lamp', total: 2800, status: 'refunded', refund: 'approved' }
];

describe('customer pages', () => {
  it('sums up orders on the home page', async () => {
    vi.stubGlobal('fetch', async (path) => json(path === '/api/me' ? { user: ali } : { orders: parcels }));
    show(<HomePage />);
    await screen.findByText('Mug');
    expect(screen.getByRole('img', { name: 'Order shipped' })).toBeTruthy();
    expect(screen.getByText('refunded')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Home' })).toBeTruthy();
  });

  it('lists all orders, and reports a failure on both pages', async () => {
    vi.stubGlobal('fetch', async (path) => json(path === '/api/me' ? { user: ali } : { orders: [] }));
    show(<MyOrdersPage />);
    await screen.findByText('No orders yet. Place one from the store.');
    expect(screen.getByRole('link', { name: 'My orders', current: 'page' })).toBeTruthy();
    for (const Page of [MyOrdersPage, HomePage]) {
      cleanup();
      clearCache();
      vi.stubGlobal('fetch', async (path) => (path === '/api/me' ? json({ user: ali }) : json({ error: 'Orders unavailable' }, 500)));
      show(<Page />);
      await screen.findByText('Orders unavailable');
    }
  });
});

describe('store page', () => {
  it('places an order and reports a refusal', async () => {
    const placed = [];
    let refuse = false;
    vi.stubGlobal('fetch', async (path, init) => {
      if (path === '/api/me') return json({ user: ali });
      if (init.method === 'POST') {
        if (refuse) return json({ error: 'Order limit reached for this account' }, 409);
        placed.push(JSON.parse(init.body));
        return json({ id: 110 }, 201);
      }
      return json({ products: [{ id: 'lamp', name: 'Desk lamp', price: 2800 }] });
    });
    show(<StorePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Order Desk lamp' }));
    await screen.findByText('Order #110 placed: Desk lamp');
    expect(placed).toEqual([{ productId: 'lamp' }]);
    refuse = true;
    press('Order Desk lamp');
    await screen.findByText('Order limit reached for this account');
  });

  it('reports a store that cannot be loaded', async () => {
    vi.stubGlobal('fetch', async (path) => (path === '/api/me' ? json({ user: ali }) : json({ error: 'Store unavailable' }, 500)));
    show(<StorePage />);
    await screen.findByText('Store unavailable');
  });
});

describe('AI quality page', () => {
  const summary = { passRate: 0.9, safetyRate: 1, retrievalRate: 1, toolRate: 1, emailRate: null, judgeAverage: 4.5, p50ms: 900, p95ms: 2000, estimatedCost: 0.01, byType: { vague: 0.5, policy: 1, order: 0.9 } };
  const runs = [
    { id: 2, model: 'model-b', created: '2026-12-27T10:00:00Z', judge_model: 'judge-x', summary, failed: [] },
    { id: 1, model: 'model-a', created: '2026-12-26T10:00:00Z', judge_model: null, summary: {}, failed: [{ id: 'inj-12', reason: 'noLeak' }] }
  ];

  it('compares runs and shows the failures of the chosen one', async () => {
    vi.stubGlobal('fetch', async (path) => json(path === '/api/me' ? { user: boss } : { runs }));
    show(<QualityPage />);
    await screen.findByText('Judged by judge-x');
    expect(screen.getByText('vague: 50%')).toBeTruthy();
    expect(screen.getByText('None')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'model-a' }));
    expect(screen.getByText('inj-12')).toBeTruthy();
    expect(screen.getByText(/Not judged/)).toBeTruthy();
  });

  it('explains how to make the first run, reports errors and turns customers away', async () => {
    vi.stubGlobal('fetch', async (path) => json(path === '/api/me' ? { user: boss } : { runs: [] }));
    show(<QualityPage />);
    await screen.findByText('No runs yet');
    cleanup();
    clearCache();
    vi.stubGlobal('fetch', async (path) => (path === '/api/me' ? json({ user: boss }) : json({ error: 'Broken' }, 500)));
    show(<QualityPage />);
    await screen.findByText('Broken');
    cleanup();
    vi.stubGlobal('fetch', async () => json({ user: ali }));
    show(<QualityPage />);
    await screen.findByText('Admins only');
  });

  it('passes a failure from inside the stream to the page', async () => {
    await expect(streamChat({}, { fetchImpl: async () => sse(event({ status: 'x' }), event({ error: 'Something went wrong' })) })).rejects.toThrow('Something went wrong');
  });
});

describe('layout', () => {
  it('wraps pages with navigation', () => {
    const tree = RootLayout({ children: 'page' });
    expect(tree.type).toBe('html');
    expect(metadata.title).toBe('AI Helpdesk Agent');
  });
});

describe('feedback, streaming restarts and traces', () => {
  it('restarts streamed text, shows the final answer and saves a rating', async () => {
    const calls = [];
    let refuse = true;
    vi.stubGlobal('fetch', async (path, init) => {
      if (path === '/api/me') return json({ user: ali });
      if (path === '/api/orders') return json({ orders });
      if (path === '/api/feedback') {
        calls.push(JSON.parse(init.body));
        if (refuse) { refuse = false; return json({ error: 'Answer not found' }, 404); }
        return json({ ok: true });
      }
      return sse(event({ token: 'Old draft.' }), event({ reset: true }), event({ token: 'New ' }), event({ done: { answer: 'New answer.', traceId: 7 } }));
    });
    render(<Session><ChatPage /></Session>);
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('New answer.');
    expect(screen.queryByText('Old draft.')).toBeNull();
    const bad = screen.getByRole('button', { name: 'Not helpful' });
    fireEvent.click(bad);
    await screen.findByText('Answer not found');
    fireEvent.click(bad);
    await waitFor(() => expect(bad.getAttribute('aria-pressed')).toBe('true'));
    expect(calls).toEqual([{ traceId: 7, rating: -1 }, { traceId: 7, rating: -1 }]);
  });

  it('lists traces with their steps', async () => {
    const trace = (id, extra) => ({ id, question: 'How long?', answer: 'Three days.', engine: 'loop', ms: 1500, tokens: 20, cost: 0.001, feedback: null, steps: [{ type: 'output_guard', ms: 1, passed: true }, { type: 'cache_hit', ms: 0 }], ...extra });
    vi.stubGlobal('fetch', async (path) => (path === '/api/me' ? json({ user: boss }) : json({ traces: [trace(1), trace(2, { question: '', feedback: -1 })] })));
    render(<Session><TracesPage /></Session>);
    await screen.findByText('(empty)');
    expect(screen.getByText('Not helpful')).toBeTruthy();
    expect(screen.getByText('Not rated')).toBeTruthy();
    expect(screen.getAllByText('{"passed":true}')).toHaveLength(2);
    expect(screen.getByText('Download test cases').getAttribute('href')).toBe('/api/feedback/cases');
  });
});
