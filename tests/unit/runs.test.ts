import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEnvironment, type Environment } from '../../src/server/runs/environment.ts';
import { executeRun } from '../../src/server/runs/execute.ts';
import { tradesToCsv } from '../../src/server/runs/export.ts';
import { resolveRange } from '../../src/server/runs/range.ts';
import { decimate, loadTickWindow } from '../../src/server/runs/ticks.ts';
import { selectUniverse } from '../../src/server/runs/universe.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import {
  DAY,
  HOUR,
  MINUTE,
  defaultExecution,
  type ExchangeId,
  type RunProgress,
  type RunRequest,
} from '../../src/shared/types.ts';
import { fakeFetch } from '../fake/exchange.ts';
import { symbolInfo } from './helpers.ts';

const NOW = Date.UTC(2026, 2, 10, 15, 30, 20);
const TODAY = Math.floor(NOW / DAY) * DAY;

describe('test period', () => {
  it('uses finished minutes only', () => {
    expect(resolveRange({ type: 'last', minutes: 60 }, NOW)).toEqual({
      from: TODAY + 14.5 * HOUR,
      to: TODAY + 15.5 * HOUR,
    });
    // One second into a minute, the candle before it may still change.
    const { to } = resolveRange({ type: 'last', minutes: 60 }, TODAY + HOUR + 1000);
    expect(to).toBe(TODAY + HOUR - MINUTE);
  });

  it('cuts a custom period at the present', () => {
    const range = { type: 'custom' as const, from: NOW - HOUR, to: NOW + HOUR };
    expect(resolveRange(range, NOW).to).toBe(TODAY + 15.5 * HOUR);
  });

  it('rejects periods without data', () => {
    const custom = (from: number, to: number) => () =>
      resolveRange({ type: 'custom', from, to }, NOW);
    expect(custom(NOW + HOUR, NOW + 2 * HOUR)).toThrow('future');
    expect(custom(NOW - 3 * MINUTE, NOW + HOUR)).toThrow('at least 5 finished minutes');
    expect(custom(NOW - 6 * 365 * DAY, NOW - 6 * 365 * DAY + DAY)).toThrow('too long ago');
  });
});

describe('choice of markets', () => {
  const markets = [
    symbolInfo({ symbol: 'AUSDT', base: 'A' }),
    symbolInfo({ symbol: 'BUSDT', base: 'B' }),
    symbolInfo({ symbol: 'AUSDC', base: 'A', quote: 'USDC' }),
    symbolInfo({ symbol: 'ABTC', base: 'A', quote: 'BTC' }),
    symbolInfo({ symbol: 'NEWUSDT', base: 'NEW', onboardDate: NOW }),
  ];
  const select = (settings: Partial<ReturnType<typeof defaultStrategy>['markets']>) => {
    const { markets: chosen, warnings } = selectUniverse(
      { ...defaultStrategy().markets, quoteAssets: [], whitelist: [], ...settings },
      markets,
      NOW,
    );
    return { symbols: chosen.map((item) => item.symbol), warnings };
  };

  it('takes every market of a quote asset except the blacklist and later listings', () => {
    expect(select({ quoteAssets: ['USDT'], blacklist: ['BUSDT'] }).symbols).toEqual(['AUSDT']);
  });

  it('prefers the whitelist and reports unknown markets', () => {
    const { symbols, warnings } = select({
      whitelist: ['BUSDT', 'XUSDT', 'BUSDT'],
      quoteAssets: ['USDT'],
    });
    expect(symbols).toEqual(['BUSDT']);
    expect(warnings.join(' ')).toMatch(/only the whitelist.*XUSDT/);
  });

  it('mixes dollar quotes but nothing else', () => {
    expect(select({ quoteAssets: ['USDT', 'USDC'] }).symbols).toHaveLength(3);
    expect(() => select({ quoteAssets: ['USDT', 'BTC'] })).toThrow('different assets (BTC, USDT)');
  });

  it('explains an empty choice', () => {
    expect(() => select({})).toThrow('Choose at least one market');
    expect(() => select({ whitelist: ['AUSDT'], blacklist: ['AUSDT'] })).toThrow('No market');
  });
});

describe('a whole test on the offline exchange', () => {
  let dir: string;
  let environment: Environment;
  const requests: string[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'shotlab-runs-'));
    environment = createEnvironment(dir);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    requests.length = 0;
    vi.stubGlobal('fetch', (url: string) => {
      requests.push(url);
      return fakeFetch(url);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const request = (change: (request: RunRequest) => void = () => undefined): RunRequest => {
    const exchange: ExchangeId = 'binance-usdm';
    const strategy = defaultStrategy();
    strategy.markets.whitelist = ['SOLUSDT', 'DOGEUSDT', 'CALMUSDT'];
    strategy.markets.quoteAssets = [];
    strategy.priceStep.enabled = false;
    const value: RunRequest = {
      exchange,
      range: { type: 'last', minutes: 120 },
      strategy,
      execution: defaultExecution(exchange),
      smartDownload: true,
      bybitRecent: 'binance',
    };
    change(value);
    return value;
  };
  const execute = (value: RunRequest, onProgress: (p: RunProgress) => void = () => undefined) =>
    executeRun({
      request: value,
      ...resolveRange(value.range, NOW),
      now: NOW,
      environment,
      onProgress,
    });

  it('trades the sharp drops and leaves the calm market alone', async () => {
    const progress: RunProgress[] = [];
    const result = await execute(request(), (item) => progress.push(item));
    const { summary, trades, data } = result;
    expect(summary.trades).toBeGreaterThan(15);
    expect(summary.wins).toBeGreaterThan(5);
    expect(summary.losses).toBeGreaterThan(2);
    expect(summary.wins + summary.losses).toBe(summary.trades);
    expect(summary.marketsTraded).toBe(2);
    expect(trades.every((trade) => trade.symbol !== 'CALMUSDT')).toBe(true);
    expect(trades.reduce((sum, trade) => sum + trade.netPnl, 0)).toBeCloseTo(summary.netProfit, 8);
    expect(data.replayedMinutes).toBeLessThan(data.marketMinutes);
    expect(progress.map((item) => item.fraction)).toEqual(
      progress.map((item) => item.fraction).toSorted((a, b) => a - b),
    );
    expect(new Set(progress.map((item) => item.stage)).size).toBe(5);
  });

  it('finds the same trades without fast mode and needs no download to repeat it', async () => {
    const fast = await execute(request());
    const full = await execute(request((value) => (value.smartDownload = false)));
    const outline = (result: typeof fast) =>
      result.trades.map((trade) => [trade.symbol, trade.entryTime, trade.exitReason]);
    expect(outline(full)).toEqual(outline(fast));
    // The waiting order can sit anywhere inside its buffer, half of which is 0.25 %.
    full.trades.forEach((trade, i) => {
      expect(Math.abs(trade.entryPrice / fast.trades[i]!.entryPrice - 1)).toBeLessThan(0.005);
    });
    expect(full.data.replayedMinutes).toBe(full.data.marketMinutes);
    requests.length = 0;
    const repeated = await execute(request());
    expect(repeated).toEqual(fast);
    expect(requests.filter((url) => /aggTrades|klines/.test(url))).toEqual([]);
  });

  it('tests a past day from the archive', async () => {
    const from = TODAY - 4 * DAY;
    const result = await execute(
      request((value) => (value.range = { type: 'custom', from, to: from + DAY })),
    );
    expect(result.summary.trades).toBeGreaterThan(200);
    expect(requests.some((url) => url.endsWith('.zip'))).toBe(true);
    expect(requests.some((url) => url.includes('aggTrades?'))).toBe(false);
  });

  it('uses the trades of Binance for a recent Bybit period and says so', async () => {
    const result = await execute(request((value) => (value.exchange = 'bybit-linear')));
    expect(result.data.tradeSource).toBe('binance-usdm');
    expect(result.warnings.join(' ')).toContain('Prices and trades come from Binance USDT-M');
    expect(result.summary.trades).toBeGreaterThan(5);
  });

  it('refuses a recent Bybit period when the stand-in is not wanted', async () => {
    const run = execute(
      request((value) => {
        value.exchange = 'bybit-linear';
        value.bybitRecent = 'block';
      }),
    );
    await expect(run).rejects.toThrow('has published its trades up to 2026-03-10 00:00 UTC');
  });

  it('uses the own trades of Bybit for a published day', async () => {
    const from = TODAY - 3 * DAY;
    const result = await execute(
      request((value) => {
        value.exchange = 'bybit-linear';
        value.range = { type: 'custom', from, to: from + 3 * HOUR };
      }),
    );
    expect(result.data.tradeSource).toBe('bybit-linear');
    expect(result.summary.trades).toBeGreaterThan(5);
    expect(requests.some((url) => url.startsWith('https://public.bybit.com/'))).toBe(true);
  });

  it('counts a spot market priced in bitcoin in bitcoin', async () => {
    const result = await execute(
      request((value) => {
        value.exchange = 'binance-spot';
        value.strategy.markets.whitelist = ['ETHBTC'];
        value.strategy.order.size = 0.01;
        value.execution = { ...defaultExecution('binance-spot'), balance: 1 };
      }),
    );
    expect(result.summary.currency).toBe('BTC');
  });

  it('refuses to sell short on spot', async () => {
    const run = execute(
      request((value) => {
        value.exchange = 'binance-spot';
        value.strategy.order.side = 'sell';
      }),
    );
    await expect(run).rejects.toThrow('cannot be sold short');
  });

  it('lets a reference coin block trading', async () => {
    const withReference = (min: number, max: number, symbol = 'BTCUSDT', timeframe = 60) =>
      request((value) => {
        const { otherDelta } = value.strategy;
        otherDelta.enabled = true;
        otherDelta.filters = [
          {
            enabled: true,
            relative: false,
            cancelIfOutOfRange: true,
            symbol,
            timeframe,
            range: { min, max },
          },
        ];
      });
    const open = await execute(withReference(0, 100));
    expect(open.summary.trades).toBeGreaterThan(5);
    const closed = await execute(withReference(50, 100));
    expect(closed.summary.trades).toBe(0);
    expect(closed.filters[0]!.blockedPercent).toBeGreaterThan(95);
    const unknown = await execute(withReference(0, 100, 'NOPEUSDT'));
    expect(unknown.summary.trades).toBe(0);
    expect(unknown.warnings.join(' ')).toContain('NOPEUSDT');
  });

  it('works with every filter switched on', async () => {
    const result = await execute(
      request((value) => {
        const { strategy } = value;
        for (const key of ['markPrice', 'fundingRate', 'maxLeverage', 'userLeverage'] as const) {
          strategy[key].enabled = true;
        }
        strategy.fundingTime.enabled = true;
        strategy.priceStep.enabled = true;
        strategy.activeMarkets.enabled = true;
      }),
    );
    expect(result.summary.marketsTested).toBe(3);
  });

  it('warns about settings that are easy to get wrong', async () => {
    const result = await execute(
      request((value) => {
        value.strategy.stopLoss.enabled = false;
        value.strategy.shot.buffer = 4;
      }),
    );
    const text = result.warnings.join(' ');
    expect(text).toContain('stop loss is off');
    expect(text).toContain('buffer is wider');
  });

  it('shows the trades around a position', async () => {
    const value = request();
    const { to } = resolveRange(value.range, NOW);
    const { trades } = await execute(value);
    const trade = trades[0]!;
    const window = await loadTickWindow(environment.trades, 'binance-usdm', trade, to);
    expect(window.symbol).toBe(trade.symbol);
    expect(window.time[0]).toBeLessThan(trade.entryTime);
    expect(window.time.at(-1)).toBeGreaterThanOrEqual(trade.exitTime);
    expect(Math.min(...window.price)).toBeLessThanOrEqual(trade.entryPrice);
  });

  it('writes a table any spreadsheet can read', async () => {
    const { trades } = await execute(request());
    const lines = tradesToCsv(trades).trimEnd().split('\r\n');
    expect(lines).toHaveLength(trades.length + 1);
    const columns = lines[0]!.split(',');
    const first = Object.fromEntries(lines[1]!.split(',').map((cell, i) => [columns[i], cell]));
    expect(first['symbol']).toBe(trades[0]!.symbol);
    expect(Date.parse(first['entry_time_utc']!)).toBe(trades[0]!.entryTime);
    expect(Number(first['net_profit'])).toBeCloseTo(trades[0]!.netPnl, 9);
  });
});

describe('thinning out a chart', () => {
  it('keeps every spike', () => {
    const count = 50_000;
    const time = Float64Array.from({ length: count }, (_, i) => i);
    const price = Float64Array.from({ length: count }, (_, i) => 100 + Math.sin(i / 900));
    price[12_345] = 50;
    price[40_001] = 200;
    const chunk = { time, price, qty: new Float32Array(count), buyerMaker: new Uint8Array(count) };
    const thin = decimate([chunk], 0, count, 1000);
    expect(thin.time.length).toBeLessThanOrEqual(1000);
    expect(Math.min(...thin.price)).toBe(50);
    expect(Math.max(...thin.price)).toBe(200);
    expect(thin.time).toEqual(thin.time.toSorted((a, b) => a - b));
  });

  it('changes nothing when there are few trades', () => {
    const chunk = {
      time: Float64Array.of(1, 2, 3),
      price: Float64Array.of(5, 6, 7),
      qty: new Float32Array(3),
      buyerMaker: new Uint8Array(3),
    };
    expect(decimate([chunk], 2, 3, 100)).toEqual({ time: [2, 3], price: [6, 7] });
  });
});
