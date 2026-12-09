import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { StrategySchema } from '../shared/strategy.ts';
import { OptimizeRequestSchema } from '../shared/optimize.ts';
import { ExchangeIdSchema, RunRequestSchema, type CacheInfo } from '../shared/types.ts';
import { toFieldIssues } from '../shared/validation.ts';
import type { AppConfig } from './config.ts';
import { UserError, errorMessage } from './errors.ts';
import { cacheDirs, createEnvironment } from './runs/environment.ts';
import { tradesToCsv } from './runs/export.ts';
import { Gate } from './jobs/manager.ts';
import { OptimizeManager } from './optimize/manager.ts';
import { RunManager } from './runs/manager.ts';
import { TimeOffsetRequestSchema, findTimeOffset } from './runs/check.ts';
import { loadTickWindow } from './runs/ticks.ts';
import { TEMP_SUFFIX, directoryUsage } from './store/files.ts';
import { PresetStore } from './store/presets.ts';

const BODY_LIMIT = 2 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** Only this computer's own browser tab may use the app (guards against DNS rebinding and CSRF). */
function isLocalRequest(host: string | undefined, origin: string | undefined): boolean {
  try {
    if (!LOCAL_HOSTS.has(new URL(`http://${host}`).hostname)) return false;
    return origin === undefined || LOCAL_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** Removes files that were being written when the app was stopped. */
async function removeLeftovers(dataDir: string): Promise<void> {
  const names = await readdir(dataDir, { recursive: true }).catch(() => []);
  const leftovers = names.filter((name) => name.endsWith(TEMP_SUFFIX));
  await Promise.all(leftovers.map((name) => rm(path.join(dataDir, name), { force: true })));
}

const IdParams = z.object({ id: z.string() });
const TradeParams = IdParams.extend({ tradeId: z.coerce.number().int() });
const CheckRowParams = IdParams.extend({ row: z.coerce.number().int().min(0) });
const ExchangeQuery = z.object({ exchange: ExchangeIdSchema });

/** Entry points of the worker threads; the bundled build and the sources use different files. */
export interface WorkerUrls {
  run: URL;
  search: URL;
  evaluator: URL;
}

export async function createApp(config: AppConfig, workers: WorkerUrls): Promise<FastifyInstance> {
  await removeLeftovers(config.dataDir);
  const environment = createEnvironment(config.dataDir);
  const gate = new Gate();
  const runs = await RunManager.open(config.dataDir, workers.run, gate);
  const searches = await OptimizeManager.open(config.dataDir, workers, gate);
  const presets = new PresetStore(config.dataDir);
  const dirs = cacheDirs(config.dataDir);

  const app = Fastify({ bodyLimit: BODY_LIMIT, forceCloseConnections: true });
  app.removeContentTypeParser('text/plain');
  app.addHook('onClose', () => Promise.all([runs.close(), searches.close()]));

  app.addHook('onRequest', async (request, reply) => {
    reply.headers(SECURITY_HEADERS);
    if (!isLocalRequest(request.headers.host, request.headers.origin)) {
      throw new UserError('ShotLab only answers to this computer', 403);
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      const details = toFieldIssues(error);
      return reply.code(400).send({ error: 'Some settings are not valid', details });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error(`${request.method} ${request.url}: ${errorMessage(error)}`);
    return reply.code(status).send({ error: errorMessage(error) });
  });

  app.get('/api/health', () => ({ app: 'shotlab', status: 'ok' }));

  app.get('/api/markets', async (request) =>
    environment.markets.load(ExchangeQuery.parse(request.query).exchange),
  );

  app.get('/api/availability', async (request) => {
    const { exchange } = ExchangeQuery.parse(request.query);
    const now = Date.now();
    return { now, until: await environment.adapters[exchange].tradesAvailableUntil(now) };
  });

  app.post('/api/checks/time-offset', async (request) => {
    const body = TimeOffsetRequestSchema.parse(request.body);
    return findTimeOffset(
      body,
      (symbol, from, to) => environment.candles.load(body.exchange, symbol, from, to, 'last'),
      Date.now(),
    );
  });

  app.get('/api/runs', () => runs.list());

  app.post('/api/runs', async (request, reply) => {
    const record = await runs.start(RunRequestSchema.parse(request.body));
    return reply.code(201).send(record);
  });

  app.get('/api/runs/:id', async (request) => runs.get(IdParams.parse(request.params).id));

  app.get('/api/runs/:id/result', async (request) =>
    runs.result(IdParams.parse(request.params).id),
  );

  app.post('/api/runs/:id/cancel', async (request) =>
    runs.cancel(IdParams.parse(request.params).id),
  );

  app.delete('/api/runs/:id', async (request, reply) => {
    await runs.remove(IdParams.parse(request.params).id);
    return reply.code(204).send();
  });

  app.get('/api/runs/:id/trades.csv', async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const { trades } = await runs.result(id);
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="shotlab-${id}.csv"`)
      .send(tradesToCsv(trades));
  });

  app.get('/api/runs/:id/trades/:tradeId/ticks', async (request) => {
    const { id, tradeId } = TradeParams.parse(request.params);
    const result = await runs.result(id);
    const trade = result.trades.find((item) => item.id === tradeId);
    if (!trade) throw new UserError('This trade does not exist', 404);
    return loadTickWindow(environment.trades, result.data.tradeSource, trade, runs.get(id).to);
  });

  app.get('/api/runs/:id/check/:row/ticks', async (request) => {
    const { id, row: index } = CheckRowParams.parse(request.params);
    const result = await runs.result(id);
    const row = result.check?.rows[index];
    if (!row) throw new UserError('This trade does not exist', 404);
    const sim = row.simId === null ? undefined : result.trades.find((t) => t.id === row.simId);
    const times = [row.real?.entryTime, row.real?.exitTime, sim?.entryTime, sim?.exitTime];
    const known = times.filter((time): time is number => time !== undefined);
    const span = {
      symbol: row.symbol,
      entryTime: Math.min(...known),
      exitTime: Math.max(...known),
    };
    return loadTickWindow(environment.trades, result.data.tradeSource, span, runs.get(id).to);
  });

  app.get('/api/searches', () => searches.list());

  app.post('/api/searches', async (request, reply) => {
    const record = await searches.start(OptimizeRequestSchema.parse(request.body));
    return reply.code(201).send(record);
  });

  app.get('/api/searches/:id', async (request) => searches.get(IdParams.parse(request.params).id));

  app.get('/api/searches/:id/result', async (request) =>
    searches.result(IdParams.parse(request.params).id),
  );

  app.post('/api/searches/:id/cancel', async (request) =>
    searches.cancel(IdParams.parse(request.params).id),
  );

  app.post('/api/searches/:id/stop', async (request) =>
    searches.stop(IdParams.parse(request.params).id),
  );

  app.delete('/api/searches/:id', async (request, reply) => {
    await searches.remove(IdParams.parse(request.params).id);
    return reply.code(204).send();
  });

  app.get('/api/presets', () => presets.list());

  app.post('/api/presets', async (request, reply) =>
    reply.code(201).send(await presets.create(StrategySchema.parse(request.body))),
  );

  app.put('/api/presets/:id', async (request) =>
    presets.update(IdParams.parse(request.params).id, StrategySchema.parse(request.body)),
  );

  app.delete('/api/presets/:id', async (request, reply) => {
    await presets.remove(IdParams.parse(request.params).id);
    return reply.code(204).send();
  });

  app.get('/api/cache', async (): Promise<CacheInfo> => {
    const [trades, candles] = await Promise.all([
      directoryUsage(dirs.trades),
      directoryUsage(dirs.candles),
    ]);
    return { trades, candles, path: path.join(config.dataDir, 'cache') };
  });

  app.delete('/api/cache', async (_request, reply) => {
    if (runs.isBusy || searches.isBusy) {
      throw new UserError('A test or search is running; clear the data when it is done', 409);
    }
    await Promise.all(
      [dirs.trades, dirs.candles].map((dir) =>
        rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
    );
    return reply.code(204).send();
  });

  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0]!;
    return reply.code(404).send({ error: `Nothing here: ${request.method} ${path}` });
  });

  await app.register(fastifyStatic, { root: config.webDir });
  return app;
}
