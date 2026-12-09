import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitParts, partResult, type VariantContext } from '../../src/server/optimize/evaluate.ts';
import { executeOptimization } from '../../src/server/optimize/execute.ts';
import { localPool } from '../../src/server/optimize/pool.ts';
import { createEnvironment, type Environment } from '../../src/server/runs/environment.ts';
import { executeRun, prepareData } from '../../src/server/runs/execute.ts';
import { resolveRange } from '../../src/server/runs/range.ts';
import { applyValues, type OptimizeRequest } from '../../src/shared/optimize.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import {
  MINUTE,
  defaultExecution,
  type RunProgress,
  type SimTrade,
} from '../../src/shared/types.ts';
import { fakeFetch } from '../fake/exchange.ts';

const NOW = Date.UTC(2026, 2, 10, 15, 30, 20);

const trade = (
  entryTime: number,
  netPnl: number,
  exitReason: SimTrade['exitReason'] = 'takeProfit',
) => ({ id: entryTime, entryTime, exitTime: entryTime + 1, netPnl, exitReason }) as SimTrade;

describe('splitting a test', () => {
  it('counts trades by their entry and leaves open positions out', () => {
    const trades = [trade(1, 5), trade(2, -2), trade(3, 4), trade(10, 1), trade(11, 9, 'open')];
    const { search, check } = splitParts(trades, 10, 20);
    expect(search).toEqual({
      trades: 3,
      wins: 2,
      netProfit: 7,
      grossProfit: 9,
      grossLoss: 2,
      maxDrawdown: 2,
    });
    expect(check).toMatchObject({ trades: 1, netProfit: 1 });
    expect(splitParts(trades, 20, 20).check).toBeNull();
    expect(partResult([])).toMatchObject({ trades: 0, netProfit: 0, maxDrawdown: 0 });
  });
});

describe('a search', () => {
  let dir: string;
  let environment: Environment;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'shotlab-search-'));
    environment = createEnvironment(dir);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.stubGlobal('fetch', fakeFetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const request = (change: (value: OptimizeRequest) => void = () => undefined) => {
    const strategy = defaultStrategy();
    strategy.markets.whitelist = ['SOLUSDT', 'DOGEUSDT'];
    strategy.markets.quoteAssets = [];
    strategy.priceStep.enabled = false;
    const value: OptimizeRequest = {
      base: {
        exchange: 'binance-usdm',
        range: { type: 'last', minutes: 180 },
        strategy,
        execution: defaultExecution(),
        smartDownload: true,
        bybitRecent: 'binance',
      },
      parameters: [
        { id: 'shot.distance', min: 0.6, max: 1.4, step: 0.4 },
        { id: 'takeProfit.percent', min: 0.3, max: 0.9, step: 0.3 },
      ],
      objective: 'netProfit',
      minTrades: 1,
      validationPercent: 30,
      maxVariants: 50,
    };
    change(value);
    return value;
  };

  const optimize = async (
    value: OptimizeRequest,
    options: { stopAfter?: number; progress?: RunProgress[] } = {},
  ) => {
    const { from, to } = resolveRange(value.base.range, NOW);
    let evaluations = 0;
    return executeOptimization({
      request: value,
      from,
      to,
      now: NOW,
      environment,
      onProgress: (progress) => options.progress?.push(progress),
      shouldStop: () => options.stopAfter !== undefined && evaluations >= options.stopAfter,
      createPool: async ({ prepared, splitAt, loadTrades }) => {
        const context: VariantContext = {
          prepared,
          request: value.base,
          from,
          to,
          splitAt,
          loadTrades,
        };
        const pool = localPool(context, 3);
        return {
          ...pool,
          evaluate: (strategy) => {
            evaluations++;
            return pool.evaluate(strategy);
          },
        };
      },
    });
  };

  it('evaluates every combination, and each adds up to a normal test', async () => {
    const value = request();
    const progress: RunProgress[] = [];
    const result = await optimize(value, { progress });
    const { from, to } = resolveRange(value.base.range, NOW);

    expect(result.grid).toEqual([
      [0.6, 1, 1.4],
      [0.3, 0.6, 0.9],
    ]);
    expect(result.combinations).toBe(9);
    expect(result.variants).toHaveLength(9);
    expect(result.splitAt).toBe(to - 54 * MINUTE);
    expect(result.stoppedEarly).toBe(false);
    expect(progress.at(-1)).toMatchObject({ stage: 'Searching', detail: '9 of 9 variants' });
    expect(result.variants.some((variant) => variant.search.trades > 0)).toBe(true);
    const ranked = result.variants.map((variant) => variant.stability);
    expect(ranked).toEqual([...ranked].sort((a, b) => b - a));

    // The best variant, simulated as an ordinary test, gives the same trades in total.
    const best = result.variants[0]!;
    const strategy = applyValues(
      value.base.strategy,
      ['shot.distance', 'takeProfit.percent'],
      best.values,
    );
    const run = await executeRun({
      request: { ...value.base, strategy },
      from,
      to,
      now: NOW,
      environment,
      onProgress: () => undefined,
    });
    expect(best.search.trades + best.check!.trades).toBe(run.summary.trades);
    expect(best.search.netProfit + best.check!.netProfit).toBeCloseTo(run.summary.netProfit, 9);
  });

  it('compares with the starting settings', async () => {
    const value = request((change) => {
      change.validationPercent = 0;
      change.base.strategy.shot.distance = 0.75; // not on the grid
    });
    const result = await optimize(value);
    const { from, to } = resolveRange(value.base.range, NOW);
    const run = await executeRun({
      ...{ request: value.base, from, to, now: NOW, environment },
      onProgress: () => undefined,
    });
    expect(result.baseline.values).toEqual([0.75, value.base.strategy.takeProfit.percent]);
    expect(result.baseline.check).toBeNull();
    expect(result.baseline.search.trades).toBe(run.summary.trades);
    expect(result.baseline.neighbours).toBe(0);
  });

  it('stops early and keeps what it has', async () => {
    const result = await optimize(request(), { stopAfter: 4 });
    expect(result.stoppedEarly).toBe(true);
    expect(result.variants.length).toBeLessThan(9);
  });

  it('refuses too many markets before loading them', async () => {
    const value = request();
    const { from, to } = resolveRange(value.base.range, NOW);
    const prepare = prepareData(
      { request: value.base, from, to, now: NOW, environment },
      () => undefined,
      1,
    );
    await expect(prepare).rejects.toThrow('a search can include at most 1');
  });

  it('refuses a search part that is too short', async () => {
    const value = request((change) => {
      change.base.range = { type: 'custom', from: NOW - 8 * MINUTE, to: NOW };
      change.validationPercent = 50;
    });
    await expect(optimize(value)).rejects.toThrow('shorter than 5 minutes');
  });
});
