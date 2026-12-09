import { describe, expect, it } from 'vitest';
import { SymbolMetrics } from '../../src/engine/metrics.ts';
import { rankMarkets } from '../../src/engine/ranking.ts';
import { SecondBuckets, secondWindow } from '../../src/engine/seconds.ts';
import type { CandleSeries } from '../../src/engine/types.ts';
import { HOUR, MINUTE } from '../../src/shared/types.ts';
import { T0, toChunk, type Tick } from './helpers.ts';

/** Builds candles from [open, high, low, close, volume] rows. */
function series(rows: number[][], start = T0): CandleSeries {
  const column = (index: number) => Float64Array.from(rows, (row) => row[index]!);
  return {
    start,
    open: column(0),
    high: column(1),
    low: column(2),
    close: column(3),
    volume: column(4),
  };
}
const flat = (count: number, price = 100, volume = 0) =>
  Array.from({ length: count }, () => [price, price, price, price, volume]);

describe('second based windows', () => {
  const ticks: Tick[] = [
    [0, 100],
    [58_000, 98],
    [59_500, 100.45],
    [61_000, 100],
  ];
  const buckets = SecondBuckets.fromTrades(T0, 3600, toChunk(ticks, T0, 10), 100);
  const metrics = new SymbolMetrics(series(flat(120), T0 - HOUR));
  const seconds = { current: buckets, previous: null };

  it('uses (max - min) / min for the absolute delta, as in the guide', () => {
    expect(metrics.absoluteDelta(T0 + 62_000, 60, seconds)).toBeCloseTo(2.5, 9);
  });

  it('compares with the price exactly N seconds ago for the relative delta', () => {
    expect(metrics.relativeDelta(T0 + 59_000, 10, seconds)).toBeCloseTo(-2, 9);
  });

  it('averages the last price of every second', () => {
    // Seconds 57..61 close at 100, 98, 100.45, 100.45, 100.
    expect(metrics.averagePrice(T0 + 62_000, 5, seconds)).toBeCloseTo(99.78, 9);
  });

  it('sums traded value', () => {
    expect(metrics.quoteVolume(T0 + 62_000, 5, seconds)).toBeCloseTo(10 * (98 + 100.45 + 100), 3);
  });

  it('does not see trades of the running second', () => {
    expect(metrics.absoluteDelta(T0 + 58_000, 5, seconds)).toBe(0);
  });

  it('reports a missing hour instead of guessing', () => {
    expect(secondWindow(buckets, null, T0 + 30_000, 60)).toBeNull();
  });
});

describe('candle based windows', () => {
  it('uses the highs and lows of one-minute candles from 15 minutes', () => {
    const rows = flat(30);
    rows[20] = [100, 104, 99, 101, 0];
    const metrics = new SymbolMetrics(series(rows));
    expect(metrics.absoluteDelta(T0 + 25 * MINUTE, 900)).toBeCloseTo((5 / 99) * 100, 9);
    // 15 minutes later the candle has left the window.
    expect(metrics.absoluteDelta(T0 + 20 * MINUTE, 900)).toBe(0);
  });

  it('starts the 15m relative delta at the open of the oldest minute', () => {
    const rows = flat(40).map((_, i) => [100 + i, 101 + i, 100 + i, 101 + i, 0]);
    const metrics = new SymbolMetrics(series(rows));
    // At minute 20 the window covers minutes 6..20; minute 6 opened at 106, the last close is 120.
    expect(metrics.relativeDelta(T0 + 20 * MINUTE, 900)).toBeCloseTo((14 / 106) * 100, 9);
  });

  it('never looks at the running minute', () => {
    const rows = flat(30);
    rows[25] = [100, 200, 50, 150, 9_999];
    const metrics = new SymbolMetrics(series(rows));
    const time = T0 + 25 * MINUTE + 30_000;
    expect(metrics.absoluteDelta(time, 900)).toBe(0);
    expect(metrics.quoteVolume(time, 900)).toBe(0);
    expect(metrics.priceAt(time)).toBe(100);
  });

  it('calculates the volume spike example of the guide', () => {
    const rows = flat(541, 100, 0);
    // 9 hours average 40,000 per minute in total, the last five minutes average 100,000.
    const recent = [80_000, 100_000, 120_000, 90_000, 110_000];
    const rest = (540 * 40_000 - 500_000) / 535;
    for (let i = 0; i < 540; i++) rows[i]![4] = i >= 535 ? recent[i - 535]! : rest;
    const metrics = new SymbolMetrics(series(rows));
    expect(metrics.volumeSpike(T0 + 540 * MINUTE, 'M5')).toBeCloseTo(2.5, 6);
  });

  it('calculates NATR as a simple average over 14 periods including the running one', () => {
    const rows = flat(40).map(() => [100, 101, 99, 100, 0]);
    const metrics = new SymbolMetrics(series(rows));
    // 13 completed candles with a range of 2 and a running candle without any movement yet.
    expect(metrics.natr(T0 + 30 * MINUTE, 'M1')).toBeCloseTo((13 * 2) / 14, 9);
  });

  it('includes gaps to the previous close in the true range', () => {
    const rows = flat(40);
    rows[29] = [110, 110, 110, 110, 0];
    const metrics = new SymbolMetrics(series(rows));
    expect(metrics.natr(T0 + 30 * MINUTE, 'M1')).toBeCloseTo((10 / 14 / 110) * 100, 9);
  });
});

describe('active market ranking', () => {
  const market = (symbol: string, move: number, volume: number) => {
    const rows = flat(120, 100, volume);
    rows[110] = [100, 100 + move, 100, 100, volume];
    return { info: { symbol }, metrics: new SymbolMetrics(series(rows)) };
  };
  const markets = [market('A', 1, 30), market('B', 3, 10), market('C', 2, 20)];
  const sort = (metric: 'absoluteDelta' | 'qav24h', direction: 'asc' | 'desc') => ({
    enabled: true,
    metric,
    timeframe: 3600,
    direction,
  });
  const names = (...sorts: ReturnType<typeof sort>[]) =>
    rankMarkets(markets, sorts, T0 + 115 * MINUTE).map((item) => item.info.symbol);

  it('sorts in both directions', () => {
    expect(names(sort('absoluteDelta', 'desc'))).toEqual(['B', 'C', 'A']);
    expect(names(sort('absoluteDelta', 'asc'))).toEqual(['A', 'C', 'B']);
    expect(names(sort('qav24h', 'desc'))).toEqual(['A', 'C', 'B']);
  });

  it('adds up the positions of several criteria', () => {
    // Every market scores 2, so the names decide; the third criterion breaks the tie.
    const both = [sort('absoluteDelta', 'desc'), sort('qav24h', 'desc')];
    expect(names(...both)).toEqual(['A', 'B', 'C']);
    expect(names(...both, sort('absoluteDelta', 'desc'))).toEqual(['B', 'C', 'A']);
  });
});
