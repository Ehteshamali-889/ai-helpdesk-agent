import { describe, expect, it, vi } from 'vitest';
import { serverless } from '../src/serverless.js';

const response = () => ({ statusCode: 200, end: vi.fn() });

describe('serverless entry', () => {
  it('builds the app once and passes every request to it', async () => {
    const app = vi.fn();
    const load = vi.fn(async () => ({ app }));
    const handle = serverless(load);
    await handle('first', response());
    await handle('second', response());
    expect(load).toHaveBeenCalledTimes(1);
    expect(app.mock.calls.map((c) => c[0])).toEqual(['first', 'second']);
  });

  it('answers 503 without details when start-up fails, then tries again', async () => {
    const app = vi.fn();
    const load = vi.fn().mockRejectedValueOnce(new Error('database down')).mockResolvedValue({ app });
    const log = { error: vi.fn() };
    const handle = serverless(load, log);
    const failed = response();
    await handle('first', failed);
    expect(failed.statusCode).toBe(503);
    expect(failed.end.mock.calls[0][0]).not.toContain('database');
    expect(log.error).toHaveBeenCalledWith('Start-up failed: database down');
    await handle('second', response());
    expect(app).toHaveBeenCalledTimes(1);
  });
});
