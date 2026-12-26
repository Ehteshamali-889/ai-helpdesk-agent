import { rateLimiter } from './guards.js';

// Rate limits and the answer cache. With Upstash Redis (free, no card) every server instance shares them;
// without it, or if it is unreachable, each instance keeps its own in memory.
export function createShared({ url, token, fetchImpl = fetch, clock = Date.now, log = console } = {}) {
  const cache = new Map();
  const limiters = new Map();

  async function redis(commands) {
    const response = await fetchImpl(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(2000)
    });
    if (!response.ok) throw new Error(`Redis HTTP ${response.status}`);
    const results = await response.json();
    const failed = results.find((r) => r.error);
    if (failed) throw new Error(failed.error);
    return results.map((r) => r.result);
  }

  async function remote(work, local) {
    if (!url || !token) return local();
    try {
      return await work();
    } catch (error) {
      log.error(`Redis unavailable: ${error.message}`);
      return local();
    }
  }

  function localAllow(key, perMinute) {
    if (!limiters.has(perMinute)) limiters.set(perMinute, rateLimiter(perMinute, clock));
    return limiters.get(perMinute)(key);
  }

  return {
    // Redis counts in fixed one-minute windows; memory uses a sliding minute.
    allow: (key, perMinute) =>
      remote(async () => {
        const window = `rate:${key}:${Math.floor(clock() / 60_000)}`;
        const [count] = await redis([['INCR', window], ['EXPIRE', window, '60']]);
        return count <= perMinute;
      }, () => localAllow(key, perMinute)),
    get: (key) =>
      remote(async () => {
        const [stored] = await redis([['GET', `cache:${key}`]]);
        return stored ? JSON.parse(stored) : null;
      }, () => {
        const entry = cache.get(key);
        return entry && clock() < entry.until ? entry.value : null;
      }),
    set: (key, value, ttlMs) =>
      remote(async () => {
        await redis([['SET', `cache:${key}`, JSON.stringify(value), 'PX', String(ttlMs)]]);
      }, () => {
        cache.set(key, { value, until: clock() + ttlMs });
      })
  };
}
