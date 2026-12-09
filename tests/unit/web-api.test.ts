import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, OUTDATED_SERVER } from '../../src/web/lib/api.ts';

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('talking to the server', () => {
  it('asks for a restart when the running server predates the page', async () => {
    vi.stubGlobal('fetch', answer(404, { error: 'Nothing here: POST /api/checks/time-offset' }));
    await expect(api.timeOffset({ exchange: 'binance-usdm', trades: [] })).rejects.toThrow(
      OUTDATED_SERVER,
    );
  });

  it('passes on the server’s own explanations, also for things that are gone', async () => {
    vi.stubGlobal('fetch', answer(404, { error: 'This test does not exist.' }));
    await expect(api.timeOffset({ exchange: 'binance-usdm', trades: [] })).rejects.toThrow(
      'This test does not exist.',
    );
  });

  it('says when ShotLab is not running at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(api.timeOffset({ exchange: 'binance-usdm', trades: [] })).rejects.toThrow(
      'ShotLab is not running',
    );
  });
});
