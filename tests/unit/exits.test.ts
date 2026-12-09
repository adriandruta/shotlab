import { describe, expect, it } from 'vitest';
import type { Strategy } from '../../src/shared/strategy.ts';
import { simulate, T0, type Tick } from './helpers.ts';

/** Opens a long at exactly 100: price sits at 125 and spikes through an order 20 % below. */
const entry: Tick[] = [
  [100, 125],
  [2000, 99.9],
];
const at100 =
  (change?: (strategy: Strategy) => void) =>
  (strategy: Strategy): void => {
    strategy.shot.distance = 20;
    strategy.general.autoRestart = 'once';
    strategy.takeProfit.enabled = false;
    strategy.stopLoss.percent = 50;
    change?.(strategy);
  };
const prices = (path: [number, number][]) => path.map(([, price]) => price);

describe('take profit', () => {
  it('steps down as in the guide: 1.5 -> 1 -> 0.5 -> 0.2 and stays there', async () => {
    const result = await simulate({
      ticks: [...entry, [2100, 100], [9000, 100.1], [9500, 100.3]],
      strategy: at100((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 1.5;
        s.takeProfit.autoPriceDown = {
          enabled: true,
          timer: 1,
          step: 0.5,
          limit: 0.2,
          afterSecondStop: 'continue',
        };
      }),
    });
    const trade = result.trades[0]!;
    expect(trade.entryPrice).toBe(100);
    expect(prices(trade.takeProfitPath)).toEqual([101.5, 101, 100.5, 100.2]);
    expect(trade.takeProfitPath.map(([time]) => time - T0)).toEqual([2000, 3000, 4000, 5000]);
    expect(trade.exitPrice).toBe(100.2);
  });

  it('can be lowered below the entry with a negative limit', async () => {
    const result = await simulate({
      ticks: [...entry, [2100, 99.9], [9000, 99.9]],
      strategy: at100((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 0.5;
        s.takeProfit.autoPriceDown = {
          enabled: true,
          timer: 1,
          step: 0.5,
          limit: -0.5,
          afterSecondStop: 'continue',
        };
      }),
    });
    const trade = result.trades[0]!;
    expect(trade.exitReason).toBe('takeProfit');
    expect(trade.exitPrice).toBe(99.9);
    expect(trade.netPnl).toBeLessThan(0);
  });

  it('fills at its own price when the pullback is faster than the order', async () => {
    // MoonTrader's take profit rests before the rebound reaches it: in a real report, every take
    // profit that ShotLab found overtaken filled at exactly its limit price, with maker fee.
    const result = await simulate({
      ticks: [...entry, [2040, 103], [2500, 103]],
      execution: { orderLatencyMs: 100, makerFee: 0.02, takerFee: 0.05 },
      strategy: at100((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 1;
      }),
    });
    const trade = result.trades[0]!;
    expect(trade.exitReason).toBe('takeProfit');
    expect(trade.exitPrice).toBe(101);
    expect(trade.exitTime).toBe(T0 + 2100);
    expect(trade.fees).toBeCloseTo(100 * 0.0002 + 101 * 0.0002, 9);
  });

  it('a lowered take profit that lands beyond the price still sells at the market', async () => {
    // Moving an order across the price makes it a taker, at the price of the book.
    const result = await simulate({
      ticks: [...entry, [2100, 100.2], [3500, 100.2]],
      execution: { makerFee: 0.02, takerFee: 0.05 },
      strategy: at100((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 0.5;
        s.takeProfit.autoPriceDown = {
          enabled: true,
          timer: 1,
          step: 0.4,
          limit: 0.1,
          afterSecondStop: 'continue',
        };
      }),
    });
    const trade = result.trades[0]!;
    expect(prices(trade.takeProfitPath)).toEqual([100.5, 100.1]);
    expect(trade.exitPrice).toBe(100.2);
    expect(trade.fees).toBeCloseTo(100 * 0.0002 + 100.2 * 0.0005, 9);
  });

  it('a market take profit triggers on touch and pays slippage', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 101], [4000, 101]],
      execution: { slippage: 0.1 },
      strategy: at100((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 1;
        s.takeProfit.type = 'market';
      }),
    });
    expect(result.trades[0]!.exitPrice).toBeCloseTo(101 * 0.999, 9);
  });
});

describe('stop loss', () => {
  it('closes at market after the trigger', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 98.5], [3500, 97.9], [4000, 97.5]],
      strategy: at100((s) => (s.stopLoss.percent = 2)),
    });
    const trade = result.trades[0]!;
    expect(trade.exitReason).toBe('stopLoss');
    expect(trade.exitPrice).toBe(97.9);
    expect(trade.stopPath[0]![1]).toBe(98);
  });

  it('ignores price while the delay runs, then judges the current price', async () => {
    const strategy = at100((s) => {
      s.stopLoss.percent = 2;
      s.stopLoss.delay = 1;
    });
    const recovered = await simulate({
      ticks: [...entry, [2200, 95], [2800, 99], [4000, 99]],
      strategy,
    });
    expect(recovered.trades[0]!.exitReason).toBe('open');
    const stuck = await simulate({ ticks: [...entry, [2200, 95], [4000, 96]], strategy });
    expect(stuck.trades[0]!.exitReason).toBe('stopLoss');
    expect(stuck.trades[0]!.exitTime).toBe(T0 + 3000);
    expect(stuck.trades[0]!.exitPrice).toBe(95);
  });

  it('a limit stop is pushed further every 60 ms until it fills', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 97.9], [3010, 96], [3100, 95.8], [5000, 95.8]],
      execution: { orderLatencyMs: 20 },
      strategy: at100((s) => {
        s.stopLoss.percent = 2;
        s.stopLoss.type = 'limit';
        s.stopLoss.spread = 0.5;
      }),
    });
    // 97.9 - 0.5 % is above 96 when the order arrives, so it is placed again from 96 60 ms later.
    expect(result.trades[0]!.exitTime).toBe(T0 + 3080);
    expect(result.trades[0]!.exitPrice).toBe(96);
  });

  it('a stop limit order rests on the exchange and reacts without latency', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 97.9], [3500, 90]],
      execution: { orderLatencyMs: 200, dataLatencyMs: 50 },
      strategy: at100((s) => {
        s.stopLoss.percent = 2;
        s.stopLoss.type = 'stopLimit';
      }),
    });
    expect(result.trades[0]!.exitTime).toBe(T0 + 3000);
    expect(result.trades[0]!.exitPrice).toBe(97.9);
  });

  it('trails as in the guide: 98 -> 99 -> 100 -> 101', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 101], [4000, 102], [5000, 103], [6000, 102], [7000, 100.9]],
      strategy: at100((s) => {
        s.stopLoss.percent = 2;
        s.stopLoss.trailing = { enabled: true, spread: 1 };
      }),
    });
    const trade = result.trades[0]!;
    expect(prices(trade.stopPath)).toEqual([98, 99, 100, 101]);
    expect(trade.exitPrice).toBe(100.9);
    expect(trade.bestPercent).toBeCloseTo(3, 9);
  });

  it('a negative stop sits on the profit side and closes right after the delay', async () => {
    const result = await simulate({
      ticks: [...entry, [2500, 100.05], [4000, 100.05]],
      strategy: at100((s) => {
        s.stopLoss.percent = -0.1;
        s.stopLoss.delay = 0.8;
      }),
    });
    expect(result.trades[0]!.exitTime).toBe(T0 + 2800);
    expect(result.trades[0]!.stopPath[0]![1]).toBe(100.1);
  });
});

describe('second stop loss', () => {
  const second = (change?: (strategy: Strategy) => void) =>
    at100((s) => {
      s.stopLoss.percent = 2;
      s.stopLoss.second = {
        enabled: true,
        trigger: 3,
        percent: 2,
        ignoreFirstDelay: false,
        trailing: { enabled: false, spread: 1 },
      };
      change?.(s);
    });

  it('moves the stop to trigger minus percentage', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 103], [4000, 100.9]],
      strategy: second(),
    });
    expect(result.trades[0]!.exitReason).toBe('secondStop');
    expect(prices(result.trades[0]!.stopPath)).toEqual([98, 101]);
  });

  it('trails from its own trigger level', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 103], [4000, 105], [5000, 102.5]],
      strategy: second((s) => (s.stopLoss.second.trailing.enabled = true)),
    });
    expect(prices(result.trades[0]!.stopPath)).toEqual([98, 101, 103]);
  });

  it('waits for the first delay unless told to ignore it', async () => {
    const ticks: Tick[] = [...entry, [2500, 103], [3000, 100.5], [6000, 100.5]];
    const waiting = await simulate({ ticks, strategy: second((s) => (s.stopLoss.delay = 3)) });
    expect(waiting.trades[0]!.exitTime).toBe(T0 + 5000);
    const immediate = await simulate({
      ticks,
      strategy: second((s) => {
        s.stopLoss.delay = 3;
        s.stopLoss.second.ignoreFirstDelay = true;
      }),
    });
    expect(immediate.trades[0]!.exitTime).toBe(T0 + 3000);
  });

  it.each([
    ['freeze', 105],
    ['reset', 106],
  ] as const)('can %s the take profit when it triggers', async (mode, expected) => {
    const result = await simulate({
      ticks: [...entry, [3500, 103.2], [9000, 103.2]],
      strategy: second((s) => {
        s.takeProfit.enabled = true;
        s.takeProfit.percent = 6;
        s.takeProfit.autoPriceDown = {
          enabled: true,
          timer: 1,
          step: 1,
          limit: 0.2,
          afterSecondStop: mode,
        };
      }),
    });
    expect(prices(result.trades[0]!.takeProfitPath).at(-1)).toBe(expected);
  });
});

describe('leverage', () => {
  it('liquidates at the maintenance level and loses exactly the margin', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 90]],
      execution: { leverage: 20 },
      info: { maintenanceRate: 0.01 },
      strategy: at100((s) => (s.stopLoss.enabled = false)),
    });
    const trade = result.trades[0]!;
    expect(trade.exitReason).toBe('liquidation');
    expect(trade.exitPrice).toBeCloseTo(96, 9);
    expect(trade.netPnl).toBeCloseTo(-trade.notional / 20, 9);
  });

  it('the liquidation offset keeps the stop in front of the liquidation price', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 96.3], [4000, 96.3]],
      execution: { leverage: 20 },
      info: { maintenanceRate: 0.01 },
      strategy: at100((s) => {
        s.stopLoss.percent = 10;
        s.stopLoss.liquidationOffset = { enabled: true, distance: 0.5 };
      }),
    });
    expect(result.trades[0]!.exitReason).toBe('stopLoss');
    expect(result.trades[0]!.stopPath[0]![1]).toBeCloseTo(96.48, 6);
  });

  it('never uses more leverage than the exchange allows', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 85]],
      execution: { leverage: 100 },
      info: { maxLeverage: 10, maintenanceRate: 0 },
      strategy: at100((s) => (s.stopLoss.enabled = false)),
    });
    expect(result.trades[0]!.netPnl).toBeCloseTo(-result.trades[0]!.notional / 10, 9);
  });
});

describe('costs', () => {
  it('charges maker on limit fills, taker on market closes and funding while open', async () => {
    const result = await simulate({
      ticks: [...entry, [3000, 100], [6000, 100], [7000, 97]],
      execution: { makerFee: 0.02, takerFee: 0.05, leverage: 5 },
      market: { funding: [{ time: T0 + 5000, rate: 0.1 }] },
      strategy: at100((s) => (s.stopLoss.percent = 2)),
    });
    const trade = result.trades[0]!;
    expect(trade.fees).toBeCloseTo(100 * 0.0002 + 97 * 0.0005, 9);
    // Longs pay a positive rate.
    expect(trade.funding).toBeCloseTo(-0.1, 9);
    expect(trade.netPnl).toBeCloseTo(-3 - trade.fees - 0.1, 9);
  });

  it('reports trades that are still open separately', async () => {
    const result = await simulate({ ticks: [...entry, [3000, 101]], strategy: at100() });
    expect(result.summary).toMatchObject({ trades: 0, openTrades: 1, netProfit: 0 });
    expect(result.summary.openPnl).toBeCloseTo(1, 9);
    expect(result.exits).toEqual([expect.objectContaining({ reason: 'open', trades: 1 })]);
  });
});
