import { describe, expect, it } from 'vitest';
import { Simulator } from '../../src/engine/simulator.ts';
import { buildInput, random, simulate, T0, type Tick } from './helpers.ts';

/** Price sits at 100, so a BUY order with distance 2 rests at 98. */
const calm: Tick[] = [
  [100, 100],
  [500, 100],
];

describe('entry order', () => {
  it('buys a fast spike at the limit price and takes profit on the pullback', async () => {
    const result = await simulate({
      ticks: [...calm, [2000, 97.9], [2500, 98.5], [3000, 99.1]],
    });
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0]!;
    expect(trade.entryPrice).toBe(98);
    expect(trade.entryTime).toBe(T0 + 2000);
    expect(trade.exitReason).toBe('takeProfit');
    expect(trade.exitPrice).toBeCloseTo(98.98, 6);
    // 100 USDT / 98 = 1.020 units (rounded down to the step), 0.98 USDT each.
    expect(trade.qty).toBe(1.02);
    expect(trade.netPnl).toBeCloseTo(1.02 * 0.98, 6);
    expect(result.summary).toMatchObject({ trades: 1, wins: 1, losses: 0, winRate: 100 });
  });

  it('mirrors everything for SELL', async () => {
    const result = await simulate({
      ticks: [...calm, [2000, 102.1, false], [3000, 100.9, true]],
      strategy: (s) => (s.order.side = 'sell'),
    });
    const trade = result.trades[0]!;
    expect(trade.side).toBe('sell');
    expect(trade.entryPrice).toBe(102);
    expect(trade.exitPrice).toBeCloseTo(100.98, 6);
    expect(trade.netPnl).toBeGreaterThan(0);
  });

  it('never fills when price drifts slowly, because the order moves away', async () => {
    const ticks: Tick[] = [];
    for (let i = 0; i < 400; i++) ticks.push([100 + i * 1000, 100 - i * 0.02]);
    const result = await simulate({ ticks });
    expect(result.trades).toHaveLength(0);
    expect(result.data.orderMoves).toBeGreaterThan(5);
  });

  it('keeps the order in place while price stays inside the buffer', async () => {
    // Buffer 1 % means 0.5 % to each side of the anchor.
    const inside = await simulate({ ticks: [...calm, [1000, 100.49], [2000, 99.51]] });
    expect(inside.data.orderMoves).toBe(0);
    const outside = await simulate({ ticks: [...calm, [1000, 100.51]] });
    expect(outside.data.orderMoves).toBe(1);
  });

  it('waits for the follow delay and cancels it when price returns into the buffer', async () => {
    const strategy = (s: { shot: { followPriceDelay: number } }) => {
      s.shot.followPriceDelay = 2;
    };
    const returned = await simulate({
      ticks: [...calm, [1000, 101], [2000, 100], [5000, 100]],
      strategy,
    });
    expect(returned.data.orderMoves).toBe(0);
    const stayed = await simulate({ ticks: [...calm, [1000, 101], [5000, 101]], strategy });
    expect(stayed.data.orderMoves).toBe(1);
  });

  it('moves at once when price crosses the whole buffer during a running delay', async () => {
    const result = await simulate({
      ticks: [...calm, [1000, 101], [1100, 99.2], [1200, 98.5], [1300, 97.1]],
      strategy: (s) => {
        s.shot.followPriceDelay = 60;
        s.shot.replaceDelay = 60;
      },
    });
    // At 1100 the order re-anchors to 99.2 => 97.216; 97.1 then trades through it.
    expect(result.data.orderMoves).toBe(1);
    expect(result.trades[0]!.entryPrice).toBeCloseTo(97.216, 6);
  });

  it('a replace delay lets a slower move reach the order', async () => {
    const slide: Tick[] = [...calm, [2000, 99.4], [2500, 98.6], [3000, 97.9], [4000, 99.2]];
    expect((await simulate({ ticks: slide })).trades).toHaveLength(0);
    const delayed = await simulate({ ticks: slide, strategy: (s) => (s.shot.replaceDelay = 5) });
    expect(delayed.trades[0]!.entryPrice).toBe(98);
  });

  it('latency keeps the old order exposed while a move is travelling', async () => {
    const slide: Tick[] = [...calm, [2000, 99.4], [2050, 97.9], [4000, 99.2]];
    expect((await simulate({ ticks: slide })).trades).toHaveLength(0);
    const slow = await simulate({ ticks: slide, execution: { orderLatencyMs: 100 } });
    expect(slow.trades[0]!.entryPrice).toBe(98);
  });

  it('distinguishes trading through the price from merely touching it', async () => {
    const touch: Tick[] = [...calm, [2000, 98, true], [3000, 99.2]];
    expect((await simulate({ ticks: touch })).trades).toHaveLength(0);
    const optimistic = await simulate({ ticks: touch, execution: { fillModel: 'touch' } });
    expect(optimistic.trades).toHaveLength(1);
  });

  it('a negative distance opens immediately at the market price', async () => {
    const result = await simulate({
      ticks: [...calm, [2000, 100]],
      strategy: (s) => {
        s.shot.distance = -1;
        s.general.autoRestart = 'once';
      },
    });
    expect(result.trades[0]!.entryPrice).toBe(100);
  });

  it('samples price only twice a second with the ticker source', async () => {
    const wiggle: Tick[] = [...calm, [1010, 100.6], [1020, 100], [1600, 100]];
    expect((await simulate({ ticks: wiggle })).data.orderMoves).toBe(2);
    const ticker = await simulate({
      ticks: wiggle,
      strategy: (s) => (s.shot.dataSource = 'ticker'),
    });
    expect(ticker.data.orderMoves).toBe(0);
  });
});

describe('restart behaviour', () => {
  const twoSpikes: Tick[] = [
    ...calm,
    [2000, 97.9],
    [2500, 99.1],
    [2600, 100],
    [8000, 100],
    [8100, 97.9],
    [8200, 99.1],
  ];

  it('places a new order after the restart delay', async () => {
    const result = await simulate({ ticks: twoSpikes });
    expect(result.trades).toHaveLength(2);
  });

  it('run once trades a market a single time', async () => {
    const result = await simulate({
      ticks: twoSpikes,
      strategy: (s) => (s.general.autoRestart = 'once'),
    });
    expect(result.trades).toHaveLength(1);
  });

  it('does not place during the restart delay', async () => {
    const result = await simulate({
      ticks: twoSpikes,
      strategy: (s) => (s.general.restartDelay = 30),
    });
    expect(result.trades).toHaveLength(1);
  });

  /** The first position stays open, and a second spike hits the next order. */
  const stacking: Tick[] = [
    ...calm,
    [2000, 97.9],
    [4000, 97.9],
    [5000, 97.9],
    [5100, 95.8],
    [5200, 95.9],
  ];

  it('stacks trades on one market unless the trade limit forbids it', async () => {
    const noTakeProfit = (
      s: Parameters<NonNullable<Parameters<typeof simulate>[0]['strategy']>>[0],
    ) => {
      s.takeProfit.enabled = false;
      s.stopLoss.enabled = false;
    };
    const free = await simulate({ ticks: stacking, strategy: noTakeProfit });
    expect(free.summary.openTrades).toBe(2);
    const limited = await simulate({
      ticks: stacking,
      strategy: (s) => {
        noTakeProfit(s);
        s.shot.tradeLimit = { enabled: true, maxOpen: 1 };
      },
    });
    expect(limited.summary.openTrades).toBe(1);
  });
});

describe('order size', () => {
  const spike: Tick[] = [...calm, [2000, 97.9], [3000, 99.1]];

  it('raises small orders to the exchange minimum only when asked to', async () => {
    const small = { info: { minNotional: 20 }, ticks: spike };
    const raised = await simulate({ ...small, strategy: (s) => (s.order.size = 6) });
    expect(raised.trades[0]!.notional).toBeGreaterThanOrEqual(20);
    const refused = await simulate({
      ...small,
      strategy: (s) => {
        s.order.size = 6;
        s.order.enforceMinimum = false;
      },
    });
    expect(refused.trades).toHaveLength(0);
    expect(refused.filters[0]!.id).toBe('minimumSize');
  });

  it('sizes by percent of the balance', async () => {
    const result = await simulate({
      ticks: spike,
      strategy: (s) => {
        s.order.sizeType = 'percent';
        s.order.size = 5;
      },
    });
    expect(result.trades[0]!.notional).toBeCloseTo(500, 0);
  });

  it('refuses orders that exceed the free margin', async () => {
    const result = await simulate({
      ticks: spike,
      execution: { balance: 5, leverage: 10 },
      strategy: (s) => (s.order.size = 100),
    });
    expect(result.trades).toHaveLength(0);
    expect(result.filters[0]!.id).toBe('margin');
  });
});

describe('smart download', () => {
  it('finds the same trades as a full replay of random markets', async () => {
    let compared = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const next = random(seed);
      const ticks: Tick[] = [];
      let price = 100;
      for (let time = 100; time < 5 * 3_600_000; time += 200 + next() * 1800) {
        price *= 1 + (next() - 0.5) * 0.0004;
        // A few violent spikes, concentrated in some of the hours.
        const spike = next() < 0.0004 && Math.floor(time / 3_600_000) % 2 === 1;
        ticks.push([time, price]);
        if (spike) {
          ticks.push([time + 20, price * 0.975], [time + 120, price * 0.99]);
        }
      }
      const scenario = { ticks, minutes: 300 };
      const full = new Simulator(buildInput(scenario));
      const smart = new Simulator(buildInput({ ...scenario, input: { smartDownload: true } }));
      const fullResult = await full.run();
      const smartResult = await smart.run();
      expect(smartResult.trades.map((t) => t.entryTime)).toEqual(
        fullResult.trades.map((t) => t.entryTime),
      );
      expect(smartResult.data.replayedMinutes).toBeLessThan(fullResult.data.replayedMinutes / 2);
      compared += fullResult.trades.length;
    }
    expect(compared).toBeGreaterThan(20);
  });
});
