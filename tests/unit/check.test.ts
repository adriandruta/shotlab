import { describe, expect, it } from 'vitest';
import {
  compareTrades,
  describePair,
  explainExtra,
  explainMissed,
  meanRange,
  pairTrades,
  realKey,
  simKey,
  type CompareInput,
  type ProbeState,
} from '../../src/engine/check.ts';
import { reportExitGroup, type RealTrade } from '../../src/shared/check.ts';
import { findTimeOffset } from '../../src/server/runs/check.ts';
import type { SimTrade } from '../../src/shared/types.ts';
import { HOUR, MINUTE } from '../../src/shared/types.ts';
import { Simulator } from '../../src/engine/simulator.ts';
import { buildInput, plainStrategy, T0 } from './helpers.ts';

function real(overrides: Partial<RealTrade> = {}): RealTrade {
  return {
    id: '1',
    symbol: 'TESTUSDT',
    side: 'buy',
    entryTime: T0 + 60_000,
    exitTime: T0 + 61_000,
    entryPrice: 100,
    exitPrice: 101,
    notional: 100,
    netPnl: 0.96,
    netPercent: 0.96,
    exit: 'takeProfit',
    exitCode: 'TP',
    emulated: false,
    ...overrides,
  };
}

function sim(overrides: Partial<SimTrade> = {}): SimTrade {
  return {
    id: 1,
    symbol: 'TESTUSDT',
    side: 'buy',
    qty: 1,
    notional: 100,
    entryTime: T0 + 60_300,
    entryPrice: 100,
    exitTime: T0 + 61_000,
    exitPrice: 101,
    exitReason: 'takeProfit',
    fees: 0.04,
    funding: 0,
    netPnl: 0.96,
    netPercent: 0.96,
    bestPercent: 1,
    worstPercent: 0,
    takeProfitPath: [],
    stopPath: [],
    ...overrides,
  };
}

const probe = (overrides: Partial<ProbeState> = {}): ProbeState => ({
  loaded: true,
  blockedBy: null,
  placementIssue: null,
  positions: 0,
  cooldownUntil: 0,
  live: null,
  pending: null,
  ...overrides,
});

function input(overrides: Partial<CompareInput> = {}): CompareInput {
  return {
    real: [],
    sim: [],
    strategy: plainStrategy(),
    windowMs: 60_000,
    evidence: new Map(),
    prices: new Map(),
    tickSize: () => 0.01,
    ...overrides,
  };
}

describe('pairing real and simulated trades', () => {
  it('pairs each trade once, closest entries first, same market and side only', () => {
    const a = real({ id: 'a', entryTime: T0 });
    const b = real({ id: 'b', entryTime: T0 + 10_000 });
    const c = real({ id: 'c', entryTime: T0 + 20_000, side: 'sell' });
    const near = sim({ id: 1, entryTime: T0 + 9_000 });
    const far = sim({ id: 2, entryTime: T0 + 30_000 });
    const other = sim({ id: 3, entryTime: T0 + 20_000, symbol: 'OTHERUSDT', side: 'sell' });
    const { pairs, missed, extra } = pairTrades([a, b, c], [near, far, other], 60_000);
    expect(pairs.map(([r, s]) => [r.id, s.id])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    expect(missed.map((trade) => trade.id)).toEqual(['c']);
    expect(extra.map((trade) => trade.id)).toEqual([3]);
  });

  it('leaves trades apart that started further apart than the window', () => {
    const result = pairTrades([real({ entryTime: T0 })], [sim({ entryTime: T0 + 61_000 })], 60_000);
    expect(result.pairs).toHaveLength(0);
    expect(result.missed).toHaveLength(1);
    expect(result.extra).toHaveLength(1);
  });
});

describe('what sets a matched pair apart', () => {
  it('says nothing about practically equal trades', () => {
    expect(describePair(real(), sim())).toEqual([]);
  });

  it('names the exit first, then profit, price and time', () => {
    const notes = describePair(
      real({ exit: 'stop', exitCode: 'TS', netPercent: 0.2 }),
      sim({ entryPrice: 99.8, entryTime: T0 + 65_000, netPercent: 0.96 }),
    );
    expect(notes).toEqual([
      'Closed by take profit in ShotLab, by stop (TS) for real.',
      'ShotLab made +0.96% instead of +0.20%.',
      'ShotLab bought cheaper by 0.20%.',
      'ShotLab entered 5.0 s later.',
    ]);
  });

  it('speaks of selling for short trades', () => {
    const notes = describePair(real({ side: 'sell' }), sim({ side: 'sell', entryPrice: 99.8 }));
    expect(notes).toEqual(['ShotLab sold lower by 0.20%.']);
  });
});

describe('why ShotLab missed a real trade', () => {
  const trade = real({ entryPrice: 98, entryTime: T0 + 60_000 });
  const window = (prices: [number, number][]) => ({
    time: prices.map(([offset]) => trade.entryTime + offset),
    price: prices.map(([, price]) => price),
  });
  const explain = (state: ProbeState | null, extra: Partial<CompareInput> = {}, path = []) =>
    explainMissed(
      trade,
      input({
        real: [trade],
        evidence: new Map([[realKey(trade), { probe: state, path }]]),
        prices: new Map([
          [
            realKey(trade),
            window([
              [-3000, 100],
              [0, 98.5],
              [500, 99],
            ]),
          ],
        ]),
        ...extra,
      }),
      new Set(),
    );

  it('blames a filter that said no', () => {
    const reason = explain(probe({ blockedBy: 'volumeSpike' }));
    expect(reason.id).toBe('filter');
    expect(reason.text).toContain('Volume spikes filter');
    expect(reason.likely).toBe(false);
  });

  it('notices a stretch that was skipped', () => {
    expect(explain(probe({ loaded: false })).id).toBe('skipped');
  });

  it('measures how far away the order was', () => {
    const reason = explain(probe({ live: 98 }));
    expect(reason.id).toBe('tooFar');
    expect(reason.text).toContain('ShotLab’s order was at 98');
    expect(reason.text).toContain('within 0.510%');
  });

  it('knows when the price only touched the order', () => {
    expect(explain(probe({ live: 98.5 })).id).toBe('touched');
  });

  it('knows when the order was still being moved', () => {
    expect(explain(probe({ pending: 98.6 })).id).toBe('moving');
  });

  it('tells a pause after an unmatched trade from an ordinary one', () => {
    const before = sim({ id: 7, entryTime: trade.entryTime - 2000 });
    const knockOn = explain(probe(), { sim: [before] });
    expect(knockOn.id).toBe('knockOn');
    const waiting = explainMissed(
      trade,
      input({
        real: [trade],
        sim: [before],
        evidence: new Map([[realKey(trade), { probe: probe(), path: [] }]]),
        prices: new Map([[realKey(trade), window([[0, 98]])]]),
      }),
      new Set([7]),
    );
    expect(waiting.id).toBe('waiting');
  });

  it('reports a size or margin problem, then nothing in particular', () => {
    expect(explain(probe({ placementIssue: 'margin' })).id).toBe('sizing');
    const none = explain(probe());
    expect(none.id).toBe('noOrder');
    expect(none.likely).toBe(true);
  });

  it('follows the order through the window', () => {
    // The order moved from 97 to 98.4 a second before the entry; the low was 98.5.
    const reason = explain(probe({ live: 97 }), {}, [
      [trade.entryTime - 1000, 98.4, null],
    ] as never);
    expect(reason.id).toBe('tooFar');
    expect(reason.text).toContain('at 98.4');
  });
});

describe('why the real bot did not make a ShotLab trade', () => {
  const realTrades = [
    real({ id: 'a', entryTime: T0 + 10 * MINUTE, exitTime: T0 + 10 * MINUTE + 5000 }),
    real({ id: 'b', entryTime: T0 + 30 * MINUTE, exitTime: T0 + 30 * MINUTE + 5000 }),
  ];
  const explain = (trade: SimTrade, prices: [number, number][] = []) =>
    explainExtra(
      trade,
      input({
        real: realTrades,
        prices: new Map([
          [
            simKey(trade),
            {
              time: prices.map(([offset]) => trade.entryTime + offset),
              price: prices.map(([, price]) => price),
            },
          ],
        ]),
      }),
    );

  it('suspects the bot was not running before its first and after its last trade', () => {
    expect(explain(sim({ entryTime: T0 })).id).toBe('notRunning');
    expect(explain(sim({ entryTime: T0 + HOUR })).id).toBe('notRunning');
  });

  it('notices that the real bot was still in a trade', () => {
    expect(explain(sim({ entryTime: T0 + 10 * MINUTE + 3000 })).id).toBe('realBusy');
  });

  it('calls a fill that the price barely passed too hopeful', () => {
    const trade = sim({ entryTime: T0 + 20 * MINUTE });
    expect(
      explain(trade, [
        [0, 99.99],
        [500, 100.5],
      ]).id,
    ).toBe('shallow');
    const deep = explain(trade, [[0, 99.5]]);
    expect(deep.id).toBe('unclear');
    expect(deep.text).toContain('0.50% past');
  });
});

describe('the whole comparison', () => {
  it('sums up, judges and counts the reasons', () => {
    const realTrades = [
      real({ id: 'a', entryTime: T0 + 60_000, netPnl: 1, netPercent: 1 }),
      real({ id: 'b', entryTime: T0 + 120_000, netPnl: 1, netPercent: 1 }),
      real({ id: 'c', entryTime: T0 + 180_000, netPnl: -1, netPercent: -1, exit: 'stop' }),
    ];
    const simTrades = [
      sim({ id: 1, entryTime: T0 + 60_200, netPnl: 1.5, netPercent: 1.5 }),
      sim({ id: 2, entryTime: T0 + 120_100, netPnl: 1.5, netPercent: 1.5 }),
      // More than a minute after the last real entry, so it pairs with nothing.
      sim({ id: 3, entryTime: T0 + 250_000, netPnl: 0.5, netPercent: 0.5 }),
    ];
    const result = compareTrades(input({ real: realTrades, sim: simTrades }));
    expect(result.summary).toMatchObject({
      realTrades: 3,
      simTrades: 3,
      matched: 2,
      missed: 1,
      extra: 1,
      realProfit: 1,
      simProfit: 3.5,
      matchedRealProfit: 2,
      matchedSimProfit: 3,
      sameExit: 2,
      verdict: 'hopeful',
    });
    expect(result.summary.averagePercentGap).toBeCloseTo(0.5);
    expect(result.rows.map((row) => row.kind)).toEqual(['matched', 'matched', 'missed', 'extra']);
    expect(result.reasons.map((item) => [item.id, item.missed, item.extra])).toEqual([
      ['notRunning', 0, 1],
      ['unclear', 1, 0],
    ]);
  });

  it('cannot judge without a single common trade', () => {
    const result = compareTrades(input({ real: [real()], sim: [] }));
    expect(result.summary.verdict).toBe('unknown');
  });

  it('reads MoonTrader’s exit codes', () => {
    expect(['TP', 'SL', 'TS', 'sl2', 'LIQ', 'Manual', 'XX'].map(reportExitGroup)).toEqual([
      'takeProfit',
      'stop',
      'stop',
      'stop',
      'liquidation',
      'manual',
      'other',
    ]);
  });
});

describe('recording the simulator around real trades', () => {
  it('keeps the order before the shot and its fill, and replays watched stretches', async () => {
    // The order rests 20 % under 125, i.e. at 100, until the shot at 2 s fills it.
    const scenario = {
      ticks: [
        [100, 125],
        [2000, 99.9],
        [2100, 101],
      ] as [number, number][],
      strategy: (strategy: ReturnType<typeof plainStrategy>) => {
        strategy.shot.distance = 20;
        strategy.general.autoRestart = 'once' as const;
      },
    };
    const base = buildInput(scenario);
    const simulator = new Simulator({
      ...base,
      // Without the watch, nothing would be replayed: the candles show no move to judge by.
      smartDownload: true,
      markets: base.markets.map((market) => ({
        ...market,
        candles: { ...market.candles, low: market.candles.low.map(() => 125) },
      })),
      watch: [{ key: 'real:1', symbol: 'TESTUSDT', from: T0 + 1000, to: T0 + 3000 }],
    });
    const result = await simulator.run();
    expect(result.trades).toHaveLength(1);
    const evidence = simulator.evidence().get('real:1')!;
    expect(evidence.probe).toMatchObject({ loaded: true, live: 100, blockedBy: null });
    expect(evidence.path).toContainEqual([T0 + 2000, null, null]);
  });
});

describe('the time zone of a report', () => {
  // Price 100 everywhere, except 90 in the minute 12:00 UTC.
  const start = T0 - 20 * HOUR;
  const minutes = 40 * 60;
  const candles = {
    start,
    open: new Float64Array(minutes).fill(100),
    high: new Float64Array(minutes).fill(100),
    low: new Float64Array(minutes).fill(100),
    close: new Float64Array(minutes).fill(100),
    volume: new Float64Array(minutes).fill(1),
  };
  const dip = (T0 + 2 * HOUR - start) / MINUTE;
  candles.low[dip] = 90;
  const load = async () => candles;

  it('finds the clock under which the prices were traded', async () => {
    const answer = await findTimeOffset(
      {
        exchange: 'binance-usdm',
        trades: [{ symbol: 'TESTUSDT', time: T0 + 4 * HOUR + 30_000, price: 90 }],
      },
      load,
      T0 + 30 * HOUR,
    );
    expect(answer).toEqual({ offsetMinutes: 120, matched: 1, total: 1 });
  });

  it('prefers UTC when every clock fits', async () => {
    const answer = await findTimeOffset(
      { exchange: 'binance-usdm', trades: [{ symbol: 'TESTUSDT', time: T0, price: 100 }] },
      load,
      T0 + 30 * HOUR,
    );
    expect(answer.offsetMinutes).toBe(0);
  });
});

describe('telling a lean from chance', () => {
  /** One matched pair per gap: the real trade made 0.5 %, ShotLab 0.5 % plus the gap. */
  const verdictFor = (gaps: number[]) => {
    const realTrades = gaps.map((_, i) =>
      real({ id: String(i), entryTime: T0 + i * HOUR, netPercent: 0.5 }),
    );
    const simTrades = gaps.map((gap, i) =>
      sim({ id: i + 1, entryTime: T0 + i * HOUR, netPercent: 0.5 + gap }),
    );
    return compareTrades(input({ real: realTrades, sim: simTrades })).summary;
  };

  it('gives the 95 % range of an average', () => {
    const range = meanRange([1, 2, 3, 4, 5])!;
    // Mean 3, standard error 0.7071, t with 4 degrees of freedom 2.776.
    expect(range.low).toBeCloseTo(3 - 1.963, 3);
    expect(range.high).toBeCloseTo(3 + 1.963, 3);
    expect(meanRange([0.4])).toBeNull();
    // Past the table, the approximation stays close to the exact t of 2.021 for 40 degrees.
    const values = Array.from({ length: 41 }, (_, i) => (i % 2 ? 1 : -1));
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const deviation = Math.sqrt(
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1),
    );
    const wide = meanRange(values)!;
    const t = (wide.high - mean) / (deviation / Math.sqrt(values.length));
    expect(t).toBeCloseTo(2.021, 2);
  });

  it('calls ShotLab close only when the whole range is small', () => {
    const tight = verdictFor([0.02, -0.03, 0.05, 0.0, 0.04, -0.01, 0.03, 0.02]);
    expect(tight.verdict).toBe('close');
    expect(tight.gapRange!.low).toBeGreaterThan(-0.25);
    expect(tight.gapRange!.high).toBeLessThan(0.25);
  });

  it('says it cannot tell when the trades disagree, as in the first real report', () => {
    // The eight gaps of the real report of 7 December 2026.
    const summary = verdictFor([-0.21, 0.0, 0.08, -0.23, -0.04, 0.01, 0.01, 0.81]);
    expect(summary.averagePercentGap).toBeCloseTo(0.054, 3);
    expect(summary.gapRange!.low).toBeCloseTo(-0.218, 2);
    expect(summary.gapRange!.high).toBeCloseTo(0.326, 2);
    expect(summary.verdict).toBe('unsure');
  });

  it('names a lean that chance cannot explain, either way', () => {
    expect(verdictFor([0.3, 0.4, 0.35, 0.5, 0.25]).verdict).toBe('hopeful');
    expect(verdictFor([-0.3, -0.4, -0.35, -0.5, -0.25]).verdict).toBe('gloomy');
    // The same average, but too scattered to be sure.
    expect(verdictFor([1.5, -0.7, 0.9, -0.4, 0.5]).verdict).toBe('unsure');
  });

  it('cannot judge a single common trade', () => {
    const summary = verdictFor([0.02]);
    expect(summary.gapRange).toBeNull();
    expect(summary.verdict).toBe('unsure');
  });
});
