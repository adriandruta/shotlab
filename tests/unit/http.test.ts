import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RateLimiter, fetchFile, fetchJson, forEachLimit } from '../../src/server/http.ts';

// Fake timers only replace the global ones.
vi.mock('node:timers/promises', () => ({
  setTimeout: (milliseconds: number) =>
    new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds)),
}));

beforeEach(() => void vi.useFakeTimers({ now: 60_000_000 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Resolves to the time at which the promise was settled. */
const settledAt = async (promise: Promise<unknown>) => {
  let at = NaN;
  void promise.then(() => (at = Date.now()));
  await vi.advanceTimersByTimeAsync(200_000);
  return at - 60_000_000;
};

describe('rate limiter', () => {
  it('waits for the next window when the weight is used up', async () => {
    const limiter = new RateLimiter({ capacity: 10, windowMs: 60_000 });
    await limiter.take(6);
    await limiter.take(4);
    expect(await settledAt(limiter.take(1))).toBe(60_050);
  });

  it('follows the usage reported by the exchange', async () => {
    const limiter = new RateLimiter({ capacity: 10, windowMs: 60_000, usedHeader: 'used' });
    await limiter.take(1);
    limiter.observe(new Headers({ used: '10' }));
    expect(await settledAt(limiter.take(1))).toBe(60_050);
  });

  it('lets a single oversized request through instead of waiting forever', async () => {
    const limiter = new RateLimiter({ capacity: 10, windowMs: 60_000 });
    expect(await settledAt(limiter.take(50))).toBe(0);
  });

  it('pauses when told to', async () => {
    const limiter = new RateLimiter({ capacity: 10, windowMs: 60_000 });
    limiter.pause(5000);
    expect(await settledAt(limiter.take(1))).toBe(5000);
  });
});

describe('requests', () => {
  const answers = (...list: (Response | Error)[]) => {
    const mock = vi.fn(async () => {
      const next = list.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const run = async <T>(promise: Promise<T>) => {
    const outcome = promise.then(
      (value) => ({ value }),
      (error: Error) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(400_000);
    return outcome;
  };

  it('tries again after a lost connection or a server error', async () => {
    const mock = answers(
      new TypeError('offline'),
      new Response('', { status: 502 }),
      Response.json(7),
    );
    expect(await run(fetchJson('https://a.example/x'))).toEqual({ value: 7 });
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('respects the waiting time of a rate limit answer', async () => {
    const limiter = new RateLimiter({ capacity: 100, windowMs: 60_000 });
    const mock = answers(
      new Response('', { status: 429, headers: { 'retry-after': '90' } }),
      Response.json(1),
    );
    void fetchJson('https://a.example/x', { limiter });
    await vi.advanceTimersByTimeAsync(89_000);
    expect(mock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('does not repeat a request the exchange rejects', async () => {
    const mock = answers(new Response('bad symbol', { status: 400 }));
    const outcome = await run(fetchJson('https://a.example/x'));
    expect(outcome).toMatchObject({ error: { message: 'a.example: 400 bad symbol' } });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('names the host when there is no connection at all', async () => {
    answers(...Array.from({ length: 6 }, () => new TypeError('offline')));
    const outcome = await run(fetchJson('https://a.example/x'));
    expect(outcome).toMatchObject({ error: { message: 'No connection to a.example (offline)' } });
  });

  it('treats a missing file as an answer', async () => {
    answers(new Response('', { status: 404 }), new Response('abc'));
    expect(await run(fetchFile('https://a.example/x'))).toEqual({ value: null });
    expect((await run(fetchFile('https://a.example/x'))) as { value: Buffer }).toMatchObject({
      value: Buffer.from('abc'),
    });
  });
});

describe('limited parallelism', () => {
  it('handles every item with at most the given number at once', async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    const task = forEachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running--;
      seen.push(item);
    });
    await vi.advanceTimersByTimeAsync(1000);
    await task;
    expect(peak).toBe(3);
    expect(seen).toHaveLength(7);
  });

  it('starts nothing new after a failure', async () => {
    const started: number[] = [];
    const task = forEachLimit([1, 2, 3, 4, 5], 1, async (item) => {
      started.push(item);
      if (item === 2) throw new Error('stop');
    });
    await expect(task).rejects.toThrow('stop');
    expect(started).toEqual([1, 2]);
  });
});
