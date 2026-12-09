import { describe, expect, it } from 'vitest';
import { isWorkingTime } from '../../src/engine/schedule.ts';
import { SecondBuckets } from '../../src/engine/seconds.ts';
import { Simulator } from '../../src/engine/simulator.ts';
import type { MarketData } from '../../src/engine/types.ts';
import { defaultStrategy, type Strategy } from '../../src/shared/strategy.ts';
import { MINUTE } from '../../src/shared/types.ts';
import {
  buildInput,
  candlesFrom,
  simulate,
  symbolInfo,
  T0,
  toChunk,
  type Tick,
} from './helpers.ts';

/** One shot at minute 5 that always wins when an order is allowed to rest. */
const shot: Tick[] = [
  [100, 100],
  [300_000, 100],
  [300_500, 97.9],
  [301_000, 99.2],
  [302_000, 100],
];

async function outcome(
  change: (strategy: Strategy) => void,
  extra: Partial<Parameters<typeof simulate>[0]> = {},
) {
  const result = await simulate({ ticks: shot, strategy: change, ...extra });
  return { traded: result.trades.length > 0, blockedBy: result.filters[0]?.id ?? null };
}

const PASS = { traded: true, blockedBy: null };
const blocked = (blockedBy: string) => ({ traded: false, blockedBy });

describe('static filters', () => {
  it('passes without filters', async () => {
    expect(await outcome(() => undefined)).toEqual(PASS);
  });

  it('types', async () => {
    expect(await outcome((s) => (s.markets.types = ['Crypto', 'Meme']))).toEqual(PASS);
    expect(await outcome((s) => (s.markets.types = ['Meme']))).toEqual(blocked('types'));
  });

  it('exchange max leverage', async () => {
    const set = (min: number) => (s: Strategy) => {
      s.maxLeverage = { enabled: true, min, max: 200 };
    };
    expect(await outcome(set(50))).toEqual(PASS);
    expect(await outcome(set(51))).toEqual(blocked('maxLeverage'));
  });

  it('user set leverage', async () => {
    const set = (min: number, max: number) => (s: Strategy) => {
      s.userLeverage = { enabled: true, min, max };
    };
    expect(await outcome(set(1, 10))).toEqual(PASS);
    expect(await outcome(set(11, 20))).toEqual(blocked('userLeverage'));
  });

  it('latency limits compare with the configured latency', async () => {
    const set = (s: Strategy) => {
      s.general.orderLatency = { enabled: true, min: 0, max: 0.5 };
    };
    expect(await outcome(set)).toEqual(PASS);
    expect(await outcome(set, { execution: { orderLatencyMs: 600 } })).toEqual(blocked('latency'));
  });
});

describe('market filters', () => {
  it('price step', async () => {
    const set = (s: Strategy) => (s.priceStep = { enabled: true, min: 0, max: 0.25 });
    expect(await outcome(set, { info: { tickSize: 0.1 } })).toEqual(PASS);
    expect(await outcome(set, { info: { tickSize: 0.5 } })).toEqual(blocked('priceStep'));
  });

  it('mark price deviation', async () => {
    const set = (s: Strategy) => (s.markPrice = { enabled: true, min: -0.5, max: 0.5 });
    const mark = (price: number): Partial<MarketData> => ({
      markCandles: candlesFrom([[0, price]], T0, 10),
    });
    expect(await outcome(set, { market: mark(100.4) })).toEqual(PASS);
    expect(await outcome(set, { market: mark(100.6) })).toEqual(blocked('markPrice'));
    expect(await outcome(set, { market: { markCandles: null } })).toEqual(blocked('markPrice'));
  });

  it('funding rate', async () => {
    const set = (s: Strategy) => (s.fundingRate = { enabled: true, min: -0.1, max: 0.1 });
    const funding = (rate: number) => ({ market: { funding: [{ time: T0 + 3_600_000, rate }] } });
    expect(await outcome(set, funding(0.05))).toEqual(PASS);
    expect(await outcome(set, funding(0.2))).toEqual(blocked('fundingRate'));
  });

  it('funding time window pauses or runs around the payment', async () => {
    const set = (action: 'run' | 'pause') => (s: Strategy) => {
      s.fundingTime = {
        enabled: true,
        action,
        rate: { enabled: false, min: 0, max: 0 },
        time: { enabled: true, before: 60, after: 60 },
      };
    };
    const at = (minute: number) => ({
      market: { funding: [{ time: T0 + minute * MINUTE, rate: 0.01 }] },
    });
    expect((await outcome(set('pause'), at(5))).traded).toBe(false);
    expect((await outcome(set('pause'), at(8))).traded).toBe(true);
    expect((await outcome(set('run'), at(5))).traded).toBe(true);
    expect((await outcome(set('run'), at(8))).traded).toBe(false);
  });

  it('quote volume', async () => {
    const set = (min: number) => (s: Strategy) => {
      s.qav = {
        enabled: true,
        filters: [{ enabled: true, timeframe: 60, range: { min, max: 1e9 } }],
      };
    };
    const busy: Tick[] = Array.from({ length: 300 }, (_, i) => [i * 1000 + 50, 100] as Tick);
    const ticks = [...busy, ...shot.slice(1)];
    expect((await outcome(set(5_900), { ticks })).traded).toBe(true);
    expect((await outcome(set(6_100), { ticks })).traded).toBe(false);
  });

  const delta = (overrides: object) => ({
    enabled: true,
    relative: false,
    timeframe: 60,
    cancelIfOutOfRange: true,
    range: { min: 0, max: 0.4 },
    ...overrides,
  });
  /** Price jumps by 0.5 % right before the shot. */
  const nervous: Tick[] = [
    [100, 100],
    [290_000, 100.45],
    [300_000, 100.45],
    [300_500, 97.9],
    [301_000, 99.9],
  ];

  it('symbol delta cancels the resting order only when asked to', async () => {
    const set = (cancelIfOutOfRange: boolean) => (s: Strategy) => {
      s.symbolDelta = { enabled: true, filters: [delta({ cancelIfOutOfRange })] };
    };
    expect((await outcome(set(true), { ticks: nervous })).traded).toBe(false);
    expect((await outcome(set(false), { ticks: nervous })).traded).toBe(true);
    expect((await outcome(set(true))).traded).toBe(true);
  });

  it('relative delta is signed', async () => {
    const set = (min: number, max: number) => (s: Strategy) => {
      s.symbolDelta = {
        enabled: true,
        filters: [delta({ relative: true, range: { min, max } })],
      };
    };
    expect((await outcome(set(-5, 0), { ticks: nervous })).traded).toBe(false);
    expect((await outcome(set(0, 5), { ticks: nervous })).traded).toBe(true);
  });

  it('other symbols delta watches the reference coin', async () => {
    const set = (s: Strategy) => {
      s.otherDelta = { enabled: true, filters: [{ ...delta({}), symbol: 'BTCUSDT' }] };
    };
    const reference = (ticks: Tick[]) => ({
      input: {
        references: new Map([
          [
            'BTCUSDT',
            {
              candles: candlesFrom(ticks, T0, 10),
              loadSeconds: async (hour: number) =>
                SecondBuckets.fromTrades(hour, 3600, toChunk(ticks, T0), 100),
            },
          ],
        ]),
      },
    });
    expect((await outcome(set, reference([[0, 100]]))).traded).toBe(true);
    const moving: Tick[] = [
      [0, 100],
      [295_000, 101],
    ];
    expect((await outcome(set, reference(moving))).traded).toBe(false);
    expect(await outcome(set)).toEqual(blocked('otherDelta'));
  });

  it('long windows of a reference coin include the running minute', async () => {
    const lateShot: Tick[] = [
      [100, 100],
      [340_000, 100],
      [340_500, 97.9],
      [341_000, 99.2],
      [342_000, 100],
    ];
    const tradedWith = async (bitcoin: Tick[]) => {
      const result = await simulate({
        ticks: lateShot,
        strategy: (s) => {
          s.otherDelta = {
            enabled: true,
            filters: [{ ...delta({ timeframe: 3600 }), symbol: 'BTCUSDT' }],
          };
        },
        input: {
          references: new Map([
            [
              'BTCUSDT',
              {
                candles: candlesFrom(bitcoin, T0, 10),
                loadSeconds: async (hour: number) =>
                  SecondBuckets.fromTrades(hour, 3600, toChunk(bitcoin, T0), 100),
              },
            ],
          ]),
        },
      });
      return result.trades.length > 0;
    };
    expect(await tradedWith([[0, 100]])).toBe(true);
    // Bitcoin falls by 1 % in the same minute, 15 seconds before the shot.
    expect(
      await tradedWith([
        [0, 100],
        [325_000, 99],
      ]),
    ).toBe(false);
    // Nothing is known in advance: a fall after the shot does not block it.
    expect(
      await tradedWith([
        [0, 100],
        [350_000, 99],
      ]),
    ).toBe(true);
  });

  it('brings the per-second prices of another market to the same level', () => {
    const buckets = SecondBuckets.fromTrades(T0, 2, toChunk([[0, 100]], T0), 100);
    buckets.scale(1.01);
    expect([buckets.high[1], buckets.low[1], buckets.close[1]]).toEqual([101, 101, 101]);
    expect(buckets.volume[0]).toBeGreaterThan(0);
  });

  it('volume spike and NATR', async () => {
    const spike = (min: number) => (s: Strategy) => {
      s.volumeSpike = {
        enabled: true,
        filters: [
          { enabled: true, indicator: 'M1', cancelIfOutOfRange: true, range: { min, max: 1e6 } },
        ],
      };
    };
    const steady: Tick[] = Array.from({ length: 300 }, (_, i) => [i * 1000 + 50, 100] as Tick);
    const ticks = [...steady, ...shot.slice(1)];
    expect((await outcome(spike(2), { ticks })).traded).toBe(true);
    expect((await outcome(spike(200), { ticks })).traded).toBe(false);

    const natr = (min: number) => (s: Strategy) => {
      s.natr = {
        enabled: true,
        filters: [
          { enabled: true, indicator: 'M1', cancelIfOutOfRange: true, range: { min, max: 50 } },
        ],
      };
    };
    expect((await outcome(natr(0))).traded).toBe(true);
    expect(await outcome(natr(0.5))).toMatchObject({ traded: false });
  });

  it('listing filter in both modes', async () => {
    const set = (mode: 'only' | 'exclude') => (s: Strategy) => {
      s.listing = { enabled: true, mode, duration: 600 };
    };
    const fresh = { info: { onboardDate: T0 } };
    expect((await outcome(set('only'), fresh)).traded).toBe(true);
    expect((await outcome(set('only'))).traded).toBe(false);
    expect((await outcome(set('exclude'), fresh)).traded).toBe(false);
    expect((await outcome(set('exclude'))).traded).toBe(true);
  });

  it('working hours with permanent stop', async () => {
    const set = (from: string, to: string, stopOutside: boolean) => (s: Strategy) => {
      s.workingHours = {
        ...s.workingHours,
        enabled: true,
        weekly: [
          { from, to },
          { from: '10:04', to: '10:10' },
        ],
        stopOutside,
      };
    };
    // The test runs from 10:00, the shot happens at 10:05.
    expect((await outcome(set('10:00', '10:02', false))).traded).toBe(true);
    expect((await outcome(set('10:00', '10:02', true))).traded).toBe(false);
  });
});

describe('active markets filter', () => {
  /** Three markets that all receive the same shot; volatility decides who holds the slots. */
  const build = (change: (strategy: Strategy) => void) => {
    const input = buildInput({
      ticks: shot,
      strategy: (s) => {
        s.activeMarkets = {
          enabled: true,
          maxActive: 1,
          ignoreFirst: 0,
          sortFrequency: 60,
          noSlotBackfill: true,
          sorts: [{ enabled: true, metric: 'absoluteDelta', timeframe: 3600, direction: 'desc' }],
        };
        change(s);
      },
    });
    input.markets = [
      ['AUSDT', 1, 0.001],
      ['BUSDT', 3, 1],
      ['CUSDT', 2, 0.001],
    ].map(([symbol, move, tickSize]) => {
      const candles = candlesFrom(shot, T0, 10);
      candles.high[40] = 100 + (move as number);
      return {
        info: symbolInfo({ symbol: symbol as string, tickSize: tickSize as number }),
        candles,
        markCandles: null,
        funding: [],
      };
    });
    return new Simulator(input).run();
  };
  const traded = async (change: (strategy: Strategy) => void) =>
    (await build(change)).trades.map((trade) => trade.symbol).sort();

  it('trades only the top markets', async () => {
    expect(await traded(() => undefined)).toEqual(['BUSDT']);
    expect(await traded((s) => (s.activeMarkets.maxActive = 2))).toEqual(['BUSDT', 'CUSDT']);
  });

  it('can ignore the first markets of the list', async () => {
    expect(await traded((s) => (s.activeMarkets.ignoreFirst = 1))).toEqual(['CUSDT']);
  });

  it('fills a slot with the next market unless backfilling is off', async () => {
    const coarseStep = (s: Strategy) => (s.priceStep = { enabled: true, min: 0, max: 0.25 });
    expect(await traded(coarseStep)).toEqual([]);
    expect(
      await traded((s) => {
        coarseStep(s);
        s.activeMarkets.noSlotBackfill = false;
      }),
    ).toEqual(['CUSDT']);
  });

  it('plans exactly the stretches that are needed', () => {
    const planned = (ticks: Tick[], change: (s: Strategy) => void = () => undefined) =>
      new Simulator(
        buildInput({ ticks, minutes: 120, strategy: change, input: { smartDownload: true } }),
      )
        .plan()
        .map(({ from, to }) => [(from - T0) / MINUTE, (to - T0) / MINUTE]);
    const dropAt = (minute: number): Tick[] => [
      [0, 100],
      [minute * MINUTE, 100],
      [minute * MINUTE + 1000, 97.5],
    ];
    expect(planned(dropAt(12))).toEqual([[10, 15]]);
    // A move in the first minute may have started in the block before.
    expect(planned(dropAt(10))).toEqual([[5, 15]]);
    // Requests never cross an hour, because every hour has its own file.
    expect(planned(dropAt(60))).toEqual([
      [55, 60],
      [60, 65],
    ]);
    // Buy orders lie below the price: a rise cannot fill them, but it fills sell orders.
    const rise: Tick[] = [
      [0, 100],
      [12 * MINUTE, 102.5],
      [40 * MINUTE, 102.5],
    ];
    expect(planned(rise)).toEqual([]);
    expect(planned(rise, (s) => (s.order.side = 'sell'))).toEqual([[10, 15]]);
    // Short filter windows look back into the block before.
    const shortWindow = (s: Strategy) => {
      s.symbolDelta = {
        enabled: true,
        filters: [
          {
            enabled: true,
            relative: false,
            timeframe: 15,
            cancelIfOutOfRange: true,
            range: { min: 0, max: 50 },
          },
        ],
      };
    };
    expect(planned(dropAt(12), shortWindow)).toEqual([[5, 15]]);
    const calm = buildInput({ ticks: [[0, 100]], input: { smartDownload: true } });
    expect(new Simulator(calm).plan()).toEqual([]);
  });
});

describe('performance filter', () => {
  /** A losing shot every minute. */
  const losses: Tick[] = [[100, 100]];
  for (let i = 1; i < 10; i++) {
    const at = i * MINUTE;
    losses.push([at, 100], [at + 100, 97.9], [at + 200, 92], [at + 300, 92], [at + 5000, 100]);
  }
  const rule = (overrides: object) => (s: Strategy) => {
    s.performance = {
      enabled: true,
      filters: [
        {
          enabled: true,
          source: 'algoSymbol',
          symbols: [],
          quotes: [],
          timeframeMs: 3_600_000,
          metric: 'profit',
          isRange: false,
          min: -10,
          max: 0,
          action: 'stop',
          sleepTime: 120,
          ...overrides,
        },
      ],
    };
  };
  const count = async (change: (strategy: Strategy) => void) =>
    (await simulate({ ticks: losses, strategy: change })).trades.length;

  it('stops after the allowed loss', async () => {
    // Every trade loses about 6.1 USDT, so the second one crosses -10.
    expect(await count(() => undefined)).toBe(9);
    expect(await count(rule({}))).toBe(2);
  });

  it('pauses for the sleep time and then checks again', async () => {
    const paused = await count(rule({ action: 'pause', timeframeMs: 60_000, min: -5 }));
    expect(paused).toBeGreaterThan(2);
    expect(paused).toBeLessThan(9);
  });

  it('supports ranges, price delta and profit factor', async () => {
    expect(await count(rule({ isRange: true, min: -7, max: 5 }))).toBe(2);
    expect(await count(rule({ metric: 'priceDelta', min: -7 }))).toBe(2);
    expect(await count(rule({ metric: 'profitFactor', min: 1 }))).toBe(1);
  });

  it('custom rules only look at the chosen symbols and quotes', async () => {
    expect(await count(rule({ source: 'custom', symbols: ['OTHERUSDT'] }))).toBe(9);
    expect(await count(rule({ source: 'custom', quotes: ['USDT'] }))).toBe(2);
    expect(await count(rule({ source: 'algoTotal' }))).toBe(2);
  });
});

describe('schedule', () => {
  const hours = (change: Partial<Strategy['workingHours']>) => ({
    ...defaultStrategy().workingHours,
    enabled: true,
    ...change,
  });
  const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 0, day, hour, minute);

  it('weekly plan with selected days', () => {
    const plan = hours({ days: [1], weekly: [{ from: '09:00', to: '18:00' }] });
    expect(isWorkingTime(plan, at(5, 9))).toBe(true);
    expect(isWorkingTime(plan, at(5, 18))).toBe(false);
    expect(isWorkingTime(plan, at(6, 12))).toBe(false);
  });

  it('daily plan', () => {
    const daily = defaultStrategy().workingHours.daily.map(() => [] as never[]);
    const plan = hours({
      type: 'daily',
      daily: daily.map((list, day) => (day === 2 ? [{ from: '01:00', to: '02:00' }] : list)),
    });
    expect(isWorkingTime(plan, at(6, 1, 30))).toBe(true);
    expect(isWorkingTime(plan, at(5, 1, 30))).toBe(false);
  });

  it('runs past midnight and respects the time zone', () => {
    const night = hours({ days: [1], weekly: [{ from: '22:00', to: '02:00' }] });
    expect(isWorkingTime(night, at(5, 23))).toBe(true);
    expect(isWorkingTime(night, at(6, 1))).toBe(true);
    expect(isWorkingTime(night, at(5, 1))).toBe(false);
    const shifted = hours({
      days: [1],
      weekly: [{ from: '09:00', to: '10:00' }],
      utcOffsetMinutes: 120,
    });
    expect(isWorkingTime(shifted, at(5, 7, 30))).toBe(true);
    expect(isWorkingTime(shifted, at(5, 9, 30))).toBe(false);
  });
});
