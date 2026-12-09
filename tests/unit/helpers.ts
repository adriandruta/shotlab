import { Simulator, type SimulationInput } from '../../src/engine/simulator.ts';
import type { CandleSeries, MarketData, TradeChunk } from '../../src/engine/types.ts';
import { defaultStrategy, type Strategy } from '../../src/shared/strategy.ts';
import {
  MINUTE,
  defaultExecution,
  type Execution,
  type RunResult,
  type SymbolInfo,
} from '../../src/shared/types.ts';

/** Monday, 2026-01-05 10:00:00 UTC. */
export const T0 = Date.UTC(2026, 0, 5, 10);

/** [milliseconds after the start, price, buyerMaker?] */
export type Tick = [number, number, boolean?];

export function symbolInfo(overrides: Partial<SymbolInfo> = {}): SymbolInfo {
  return {
    symbol: 'TESTUSDT',
    base: 'TEST',
    quote: 'USDT',
    tickSize: 0.001,
    stepSize: 0.001,
    minQty: 0.001,
    minNotional: 5,
    maxLeverage: 50,
    maintenanceRate: 0.005,
    onboardDate: 0,
    types: ['Crypto'],
    ...overrides,
  };
}

export function toChunk(ticks: Tick[], start: number, qty = 1): TradeChunk {
  return {
    time: Float64Array.from(ticks, ([offset]) => start + offset),
    price: Float64Array.from(ticks, ([, price]) => price),
    qty: Float32Array.from(ticks, () => qty),
    buyerMaker: Uint8Array.from(ticks, ([, , maker]) => (maker === false ? 0 : 1)),
  };
}

/** Builds gap-free minute candles from ticks; `lookback` flat minutes precede the first tick. */
export function candlesFrom(
  ticks: Tick[],
  start: number,
  minutes: number,
  lookback = 60,
  qty = 1,
): CandleSeries {
  const size = lookback + minutes;
  const series: CandleSeries = {
    start: start - lookback * MINUTE,
    open: new Float64Array(size),
    high: new Float64Array(size),
    low: new Float64Array(size),
    close: new Float64Array(size),
    volume: new Float64Array(size),
  };
  let last = ticks[0]?.[1] ?? 100;
  let i = 0;
  for (let minute = 0; minute < size; minute++) {
    const end = (minute - lookback + 1) * MINUTE;
    let open = last;
    let high = last;
    let low = last;
    let volume = 0;
    let first = true;
    while (i < ticks.length && ticks[i]![0] < end) {
      last = ticks[i]![1];
      if (first) {
        open = high = low = last;
        first = false;
      }
      high = Math.max(high, last);
      low = Math.min(low, last);
      volume += last * qty;
      i++;
    }
    series.open[minute] = open;
    series.high[minute] = high;
    series.low[minute] = low;
    series.close[minute] = last;
    series.volume[minute] = volume;
  }
  return series;
}

export interface Scenario {
  ticks: Tick[];
  minutes?: number;
  strategy?: (strategy: Strategy) => void;
  execution?: Partial<Execution>;
  info?: Partial<SymbolInfo>;
  market?: Partial<MarketData>;
  input?: Partial<SimulationInput>;
}

/** Ideal conditions: no latency, fees or slippage, so expected numbers can be worked out by hand. */
export const IDEAL: Partial<Execution> = {
  makerFee: 0,
  takerFee: 0,
  orderLatencyMs: 0,
  dataLatencyMs: 0,
  slippage: 0,
  leverage: 10,
  balance: 10_000,
};

export function plainStrategy(): Strategy {
  const strategy = defaultStrategy();
  strategy.priceStep.enabled = false;
  strategy.shot = {
    distance: 2,
    buffer: 1,
    followPriceDelay: 0,
    replaceDelay: 0,
    dataSource: 'trades',
    tradeLimit: { enabled: false, maxOpen: 1 },
  };
  strategy.general.filterCheckFrequency = 1;
  strategy.general.restartDelay = 1;
  strategy.takeProfit.percent = 1;
  strategy.takeProfit.autoPriceDown.enabled = false;
  strategy.stopLoss.percent = 5;
  strategy.stopLoss.delay = 0;
  return strategy;
}

export function buildInput(scenario: Scenario): SimulationInput {
  const minutes = scenario.minutes ?? 10;
  const strategy = plainStrategy();
  scenario.strategy?.(strategy);
  const info = symbolInfo(scenario.info);
  const market: MarketData = {
    info,
    candles: candlesFrom(scenario.ticks, T0, minutes),
    markCandles: null,
    funding: [],
    ...scenario.market,
  };
  return {
    from: T0,
    to: T0 + minutes * MINUTE,
    strategy,
    execution: { ...defaultExecution(), ...IDEAL, ...scenario.execution },
    futures: true,
    tradeSource: 'binance-usdm',
    markets: [market],
    references: new Map(),
    smartDownload: false,
    loadTrades: async (_symbol, from, to) =>
      toChunk(
        scenario.ticks.filter(([offset]) => T0 + offset >= from && T0 + offset < to),
        T0,
      ),
    ...scenario.input,
  };
}

export const simulate = (scenario: Scenario): Promise<RunResult> =>
  new Simulator(buildInput(scenario)).run();

/** Small deterministic random generator, so that failures can be reproduced. */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}
