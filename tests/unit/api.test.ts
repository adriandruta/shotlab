import type { FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { loadConfig, type AppConfig } from '../../src/server/config.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import {
  defaultExecution,
  type Preset,
  type RunRecord,
  type RunRequest,
  type RunResult,
  type TickWindow,
} from '../../src/shared/types.ts';
import type { OptimizeRecord, OptimizeRequest, OptimizeResult } from '../../src/shared/optimize.ts';
import { fakeFetch } from '../fake/exchange.ts';

const workers = {
  run: new URL('../fake/worker.ts', import.meta.url),
  search: new URL('../fake/search-worker.ts', import.meta.url),
  evaluator: new URL('../fake/evaluator.ts', import.meta.url),
};
let config: AppConfig;
let app: FastifyInstance;

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  const root = await mkdtemp(path.join(tmpdir(), 'shotlab-api-'));
  const webDir = path.join(root, 'web');
  await mkdir(webDir);
  await writeFile(path.join(webDir, 'index.html'), '<title>ShotLab</title>');
  const leftover = path.join(root, 'data', 'cache', 'x.bin.1.tmp');
  await mkdir(path.dirname(leftover), { recursive: true });
  await writeFile(leftover, 'half a file');
  config = { host: '127.0.0.1', port: 0, dataDir: path.join(root, 'data'), webDir };
  app = await createApp(config, workers);
  await expect(readFile(leftover)).rejects.toThrow('ENOENT');
});
afterAll(async () => {
  await app.close();
  await rm(path.dirname(config.dataDir), { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const request = (symbols: string[], change?: (value: RunRequest) => void): RunRequest => {
  const strategy = defaultStrategy();
  strategy.markets.whitelist = symbols;
  strategy.priceStep.enabled = false;
  const value: RunRequest = {
    exchange: 'binance-usdm',
    range: { type: 'last', minutes: 60 },
    strategy,
    execution: defaultExecution(),
    smartDownload: true,
    bybitRecent: 'binance',
  };
  change?.(value);
  return value;
};

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
async function call<T>(method: Method, url: string, payload?: object) {
  const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: (response.body ? response.json() : null) as T };
}
const start = async (value: RunRequest) =>
  (await call<RunRecord>('POST', '/api/runs', value)).body.id;
async function finished(id: string): Promise<RunRecord> {
  for (;;) {
    const { body } = await call<RunRecord>('GET', `/api/runs/${id}`);
    if (body.status !== 'queued' && body.status !== 'running') return body;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

describe('tests', () => {
  it('runs in the background and returns every part of the result', async () => {
    const id = await start(request(['SOLUSDT', 'DOGEUSDT']));
    const record = await finished(id);
    expect(record).toMatchObject({ status: 'done', error: null, progress: { fraction: 1 } });
    expect(record.summary!.trades).toBeGreaterThan(3);

    const { body: result } = await call<RunResult>('GET', `/api/runs/${id}/result`);
    expect(result.summary).toEqual(record.summary);
    const trade = result.trades[0]!;
    const ticks = await call<TickWindow>('GET', `/api/runs/${id}/trades/${trade.id}/ticks`);
    expect(ticks.body.symbol).toBe(trade.symbol);
    expect(ticks.body.time.length).toBe(ticks.body.price.length);
    expect((await call('GET', `/api/runs/${id}/trades/9999/ticks`)).status).toBe(404);

    const csv = await app.inject({ url: `/api/runs/${id}/trades.csv` });
    expect(csv.headers['content-disposition']).toContain(`shotlab-${id}.csv`);
    expect(csv.body.split('\r\n')).toHaveLength(result.trades.length + 2);

    const list = await call<RunRecord[]>('GET', '/api/runs');
    expect(list.body.map((item) => item.id)).toContain(id);
  });

  it('explains why a test could not be done', async () => {
    const record = await finished(await start(request(['NOPEUSDT'])));
    expect(record.status).toBe('failed');
    expect(record.error).toContain('No market is left');
    expect((await call('GET', `/api/runs/${record.id}/result`)).status).toBe(404);
  });

  it('runs one at a time and can cancel both the running and a waiting test', async () => {
    const slow = request(['SLOWUSDT'], (value) => (value.smartDownload = false));
    const first = await start(slow);
    const second = await start(slow);
    const status = async (id: string) =>
      (await call<RunRecord>('GET', `/api/runs/${id}`)).body.status;
    expect(await status(first)).toBe('running');
    expect(await status(second)).toBe('queued');
    expect((await call<{ error: string }>('DELETE', '/api/cache')).status).toBe(409);

    expect((await call('POST', `/api/runs/${second}/cancel`)).status).toBe(200);
    expect(await status(second)).toBe('cancelled');
    expect((await call('POST', `/api/runs/${first}/cancel`)).status).toBe(200);
    expect(await status(first)).toBe('cancelled');
    expect((await call('POST', `/api/runs/${first}/cancel`)).status).toBe(409);
    // The next test starts as usual.
    expect((await finished(await start(request(['SOLUSDT'])))).status).toBe('done');
  });

  it('deletes a test, even while it runs', async () => {
    const id = await start(request(['SLOWUSDT'], (value) => (value.smartDownload = false)));
    expect((await call('DELETE', `/api/runs/${id}`)).status).toBe(204);
    expect((await call('GET', `/api/runs/${id}`)).status).toBe(404);
    expect((await call('DELETE', `/api/runs/${id}`)).status).toBe(404);
  });

  it('limits how many tests wait', async () => {
    const slow = request(['SLOWUSDT'], (value) => (value.smartDownload = false));
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) ids.push(await start(slow));
    expect((await call('POST', '/api/runs', slow)).status).toBe(429);
    for (const id of ids.reverse()) await call('DELETE', `/api/runs/${id}`);
  });

  it('keeps finished tests and closes interrupted ones after a restart', async () => {
    const done = await start(request(['SOLUSDT']));
    await finished(done);
    const running = await start(request(['SLOWUSDT'], (value) => (value.smartDownload = false)));
    await app.close();
    app = await createApp(config, workers);
    const record = (await call<RunRecord>('GET', `/api/runs/${running}`)).body;
    expect(record).toMatchObject({
      status: 'failed',
      error: 'The app was closed before this test finished',
    });
    expect((await call('GET', `/api/runs/${done}/result`)).status).toBe(200);
  });
});

describe('searches', () => {
  const search = (
    symbols: string[],
    change: (value: OptimizeRequest) => void = () => undefined,
  ) => {
    const value: OptimizeRequest = {
      base: request(symbols),
      parameters: [
        { id: 'shot.distance', min: 0.6, max: 1.2, step: 0.3 },
        { id: 'stopLoss.percent', min: 0.5, max: 1, step: 0.5 },
      ],
      objective: 'profitFactor',
      minTrades: 1,
      validationPercent: 25,
      maxVariants: 100,
    };
    change(value);
    return value;
  };
  const startSearch = async (value: OptimizeRequest) =>
    (await call<OptimizeRecord>('POST', '/api/searches', value)).body.id;
  async function searchDone(id: string): Promise<OptimizeRecord> {
    for (;;) {
      const { body } = await call<OptimizeRecord>('GET', `/api/searches/${id}`);
      if (body.status !== 'queued' && body.status !== 'running') return body;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  it('runs on calculation threads and keeps its result', async () => {
    const id = await startSearch(search(['SOLUSDT', 'DOGEUSDT']));
    const record = await searchDone(id);
    expect(record).toMatchObject({ status: 'done', error: null, progress: { fraction: 1 } });
    expect(record.baseline).not.toBeNull();
    const { body: result } = await call<OptimizeResult>('GET', `/api/searches/${id}/result`);
    expect(result.variants).toHaveLength(6);
    expect(result.workers).toBeGreaterThanOrEqual(1);
    expect(record.best ?? null).toEqual(result.variants[0]!.eligible ? result.variants[0] : null);
    const list = await call<OptimizeRecord[]>('GET', '/api/searches');
    expect(list.body.map((item) => item.id)).toContain(id);
    expect((await call('DELETE', `/api/searches/${id}`)).status).toBe(204);
    expect((await call('GET', `/api/searches/${id}`)).status).toBe(404);
    expect((await call('GET', '/api/searches/nonsense/result')).status).toBe(404);
  });

  it('waits for a running test, and a test waits for a running search', async () => {
    const slow = request(['SLOWUSDT'], (value) => (value.smartDownload = false));
    const test = await start(slow);
    const id = await startSearch(search(['SOLUSDT']));
    expect((await call<OptimizeRecord>('GET', `/api/searches/${id}`)).body.status).toBe('queued');
    expect((await call('DELETE', '/api/cache')).status).toBe(409);
    expect((await finished(test)).status).toBe('done');
    const second = await start(slow);
    const running = (await call<OptimizeRecord>('GET', `/api/searches/${id}`)).body.status;
    const waiting = (await call<RunRecord>('GET', `/api/runs/${second}`)).body.status;
    expect([running, waiting]).toEqual(['running', 'queued']);
    expect((await searchDone(id)).status).toBe('done');
    expect((await finished(second)).status).toBe('done');
  });

  it('can be stopped with what it has, or cancelled while waiting', async () => {
    const slow = request(['SLOWUSDT'], (value) => (value.smartDownload = false));
    const test = await start(slow);
    const waiting = await startSearch(search(['SOLUSDT']));
    const stopped = (await call<OptimizeRecord>('POST', `/api/searches/${waiting}/stop`)).body;
    expect(stopped.status).toBe('cancelled');
    await finished(test);

    const id = await startSearch(
      search(['SOLUSDT', 'DOGEUSDT'], (value) => (value.maxVariants = 400)),
    );
    for (;;) {
      const { body } = await call<OptimizeRecord>('GET', `/api/searches/${id}`);
      if (body.progress.stage === 'Searching') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await call('POST', `/api/searches/${id}/stop`);
    const record = await searchDone(id);
    expect(record.status).toBe('done');
    const { body: result } = await call<OptimizeResult>('GET', `/api/searches/${id}/result`);
    expect(result.variants.length).toBeGreaterThan(0);
  });

  it('names what is wrong with a search', async () => {
    const bad = search(['SOLUSDT'], (value) => {
      value.parameters[0]!.step = 0;
      value.validationPercent = 80;
    });
    const { status, body } = await call<{ details: { path: string }[] }>(
      'POST',
      '/api/searches',
      bad,
    );
    expect(status).toBe(400);
    expect(body.details.map((item) => item.path)).toEqual([
      'parameters.0.step',
      'validationPercent',
    ]);
    const unknown = search(['NOPEUSDT']);
    const failed = await searchDone(await startSearch(unknown));
    expect(failed).toMatchObject({ status: 'failed', best: null });
    expect(failed.error).toContain('No market is left');
    expect((await call('GET', `/api/searches/${failed.id}/result`)).status).toBe(404);
  });
});

describe('input checks', () => {
  it('names every invalid field', async () => {
    const bad = request(['SOLUSDT'], (value) => {
      value.strategy.shot.buffer = 0;
      value.execution.leverage = 1000;
    });
    const { status, body } = await call<{ details: { path: string }[] }>('POST', '/api/runs', bad);
    expect(status).toBe(400);
    expect(body.details.map((item) => item.path)).toEqual([
      'strategy.shot.buffer',
      'execution.leverage',
    ]);
  });

  it('rejects a period in the future', async () => {
    const from = Date.now() + 3_600_000;
    const { status, body } = await call<{ error: string }>(
      'POST',
      '/api/runs',
      request(['SOLUSDT'], (value) => (value.range = { type: 'custom', from, to: from + 1e7 })),
    );
    expect(status).toBe(400);
    expect(body.error).toContain('in the future');
  });

  it('answers unknown addresses and broken requests politely', async () => {
    expect((await call('GET', '/api/nothing')).status).toBe(404);
    expect((await call('GET', '/api/runs/..%2F..%2Fsecret')).status).toBe(404);
    expect((await call('GET', '/api/markets?exchange=kraken')).status).toBe(400);
    const broken = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { 'content-type': 'application/json' },
      payload: '{"a":',
    });
    expect(broken.statusCode).toBe(400);
    const text = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify(request(['SOLUSDT'])),
    });
    expect(text.statusCode).toBe(415);
  });
});

describe('presets', () => {
  it('can be created, renamed, replaced and deleted', async () => {
    const strategy = defaultStrategy();
    strategy.general.name = 'Night 2';
    const created = await call<Preset>('POST', '/api/presets', strategy);
    expect(created.status).toBe(201);
    strategy.general.name = 'Night 10';
    const { id } = created.body;
    expect((await call<Preset>('POST', '/api/presets', strategy)).status).toBe(201);
    const names = async () =>
      (await call<Preset[]>('GET', '/api/presets')).body.map((preset) => preset.name);
    expect(await names()).toEqual(['Night 2', 'Night 10']);

    strategy.general.name = 'Day';
    expect((await call<Preset>('PUT', `/api/presets/${id}`, strategy)).body.name).toBe('Day');
    expect(await names()).toEqual(['Day', 'Night 10']);
    expect((await call('DELETE', `/api/presets/${id}`)).status).toBe(204);
    expect(await names()).toEqual(['Night 10']);
  });

  it('does not touch files that are not presets', async () => {
    expect((await call('DELETE', '/api/presets/..%2F..%2Frun')).status).toBe(404);
    expect((await call('PUT', '/api/presets/abc', defaultStrategy())).status).toBe(404);
    expect((await call('POST', '/api/presets', { general: {} })).status).toBe(400);
  });
});

describe('data and markets', () => {
  it('lists markets and how far trades reach', async () => {
    const markets = await call<{ symbol: string }[]>('GET', '/api/markets?exchange=bybit-linear');
    expect(markets.body.map((item) => item.symbol)).toContain('SOLUSDT');
    const { body } = await call<{ now: number; until: number }>(
      'GET',
      '/api/availability?exchange=binance-usdm',
    );
    expect(body.until).toBe(body.now);
  });

  it('reports and clears the stored market data', async () => {
    await finished(await start(request(['SOLUSDT'])));
    type Info = { trades: { files: number }; candles: { files: number } };
    const before = (await call<Info>('GET', '/api/cache')).body;
    expect(before.trades.files).toBeGreaterThan(0);
    expect(before.candles.files).toBeGreaterThan(0);
    expect((await call('DELETE', '/api/cache')).status).toBe(204);
    const after = (await call<Info>('GET', '/api/cache')).body;
    expect(after).toMatchObject({ trades: { files: 0 }, candles: { files: 0 } });
    // Results stay readable and a new test simply downloads again.
    expect((await finished(await start(request(['SOLUSDT'])))).status).toBe('done');
  });
});

describe('protection', () => {
  const get = (headers: Record<string, string>) =>
    app.inject({ url: '/api/runs', headers }).then((response) => response.statusCode);

  it('answers only to this computer', async () => {
    expect(await get({ host: '127.0.0.1:4780' })).toBe(200);
    expect(await get({ host: 'localhost:4780', origin: 'http://localhost:4780' })).toBe(200);
    expect(await get({ host: 'evil.example' })).toBe(403);
    expect(await get({ host: 'localhost:4780', origin: 'https://evil.example' })).toBe(403);
    expect(await get({ host: 'localhost:4780', origin: 'null' })).toBe(403);
  });

  it('serves the page with strict headers', async () => {
    const page = await app.inject({ url: '/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect((await app.inject({ url: '/..%2Fdata%2Fcache' })).statusCode).toBe(404);
  });
});

describe('configuration', () => {
  it('has sensible defaults and can be changed', () => {
    expect(loadConfig({})).toMatchObject({ host: '127.0.0.1', port: 4780 });
    expect(loadConfig({ SHOTLAB_PORT: '5000' }).port).toBe(5000);
    expect(() => loadConfig({ SHOTLAB_PORT: 'abc' })).toThrow('SHOTLAB_PORT');
  });
});
