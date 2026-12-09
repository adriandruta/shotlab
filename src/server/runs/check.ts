/** Compares a finished test with the real trades it was asked to check. */
import { z } from 'zod';
import {
  FILL_LOOK_MS,
  WATCH_AFTER_MS,
  WATCH_BEFORE_MS,
  compareTrades,
  pairTrades,
  realKey,
  simKey,
  type PriceWindow,
  type WatchEvidence,
} from '../../engine/check.ts';
import type { WatchWindow } from '../../engine/simulator.ts';
import type { CandleSeries } from '../../engine/types.ts';
import { MATCH_WINDOW_MS, type CheckInput, type CheckResult } from '../../shared/check.ts';
import type { Strategy } from '../../shared/strategy.ts';
import {
  ExchangeIdSchema,
  HOUR,
  MINUTE,
  type ExchangeId,
  type SimTrade,
  type SymbolInfo,
} from '../../shared/types.ts';
import { MissingTradesError, type TradeStore } from '../store/trades.ts';

/** The moments around every real entry in which the simulator records its order. */
export function watchWindows(check: CheckInput): WatchWindow[] {
  return check.trades.map((trade) => ({
    key: realKey(trade),
    symbol: trade.symbol,
    from: trade.entryTime - WATCH_BEFORE_MS,
    to: trade.entryTime + WATCH_AFTER_MS,
  }));
}

export interface CheckContext {
  check: CheckInput;
  strategy: Strategy;
  trades: SimTrade[];
  evidence: Map<string, WatchEvidence>;
  markets: SymbolInfo[];
  store: TradeStore;
  source: ExchangeId;
  from: number;
  to: number;
}

export async function buildCheck(context: CheckContext): Promise<CheckResult> {
  const { check, strategy, trades, evidence, markets, store, source } = context;
  const real = check.trades.filter(
    (trade) => trade.entryTime >= context.from && trade.entryTime < context.to,
  );
  const tested = new Set(markets.map((market) => market.symbol));
  const { missed, extra } = pairTrades(real, trades, MATCH_WINDOW_MS);
  const prices = new Map<string, PriceWindow>();
  const load = async (key: string, symbol: string, from: number, to: number) => {
    if (!tested.has(symbol)) return;
    const window = await loadPrices(store, source, symbol, from, to);
    if (window) prices.set(key, window);
  };
  for (const trade of missed) {
    await load(
      realKey(trade),
      trade.symbol,
      trade.entryTime - WATCH_BEFORE_MS,
      trade.entryTime + WATCH_AFTER_MS,
    );
  }
  for (const trade of extra) {
    await load(simKey(trade), trade.symbol, trade.entryTime, trade.entryTime + FILL_LOOK_MS);
  }
  const ticks = new Map(markets.map((market) => [market.symbol, market.tickSize]));
  const comparison = compareTrades({
    real,
    sim: trades,
    strategy,
    windowMs: MATCH_WINDOW_MS,
    evidence,
    prices,
    tickSize: (symbol) => ticks.get(symbol) ?? 0,
  });
  return {
    fileName: check.fileName,
    algorithm: check.algorithm,
    timeOffsetMinutes: check.timeOffsetMinutes,
    leftOut: check.leftOut + (check.trades.length - real.length),
    windowMs: MATCH_WINDOW_MS,
    ...comparison,
  };
}

/** Exchange trades in [from, to]; null when the exchange published none for that time. */
async function loadPrices(
  store: TradeStore,
  source: ExchangeId,
  symbol: string,
  from: number,
  to: number,
): Promise<PriceWindow | null> {
  const window: PriceWindow = { time: [], price: [] };
  try {
    for (let hour = Math.floor(from / HOUR) * HOUR; hour <= to; hour += HOUR) {
      const start = Math.max(hour, from);
      const end = Math.min(hour + HOUR, to + 1);
      if (end <= start) continue;
      const chunk = await store.load(source, symbol, start, end);
      for (let i = 0; i < chunk.time.length; i++) {
        window.time.push(chunk.time[i]!);
        window.price.push(chunk.price[i]!);
      }
    }
  } catch (error) {
    if (error instanceof MissingTradesError) return null;
    throw error;
  }
  return window;
}

// --- the report's time zone ----------------------------------------------------------------------

export const MAX_OFFSET_SAMPLES = 40;

export const TimeOffsetRequestSchema = z.object({
  exchange: ExchangeIdSchema,
  trades: z
    .array(
      z.object({
        symbol: z.string().trim().min(1).max(40).toUpperCase(),
        /** The report's time read as if it were UTC. */
        time: z.number().int(),
        price: z.number().finite().positive(),
      }),
    )
    .min(1)
    .max(MAX_OFFSET_SAMPLES),
});
export type TimeOffsetRequest = z.infer<typeof TimeOffsetRequestSchema>;

export interface TimeOffsetAnswer {
  /** How far the report's clock is ahead of UTC. */
  offsetMinutes: number;
  matched: number;
  total: number;
}

/** Every time zone in use lies between these, in steps of a quarter hour. */
const OFFSETS: number[] = [];
for (let minutes = -12 * 60; minutes <= 14 * 60; minutes += 15) OFFSETS.push(minutes);
/** Prices may round differently between a report and the candles. */
const PRICE_TOLERANCE = 0.0005;

/**
 * Finds the clock of a report: the offset from UTC under which most of its entry prices were
 * actually traded in the minute the report names.
 */
export async function findTimeOffset(
  request: TimeOffsetRequest,
  loadCandles: (symbol: string, from: number, to: number) => Promise<CandleSeries | null>,
  now: number,
): Promise<TimeOffsetAnswer> {
  const bySymbol = new Map<string, TimeOffsetRequest['trades']>();
  for (const trade of request.trades) {
    bySymbol.set(trade.symbol, [...(bySymbol.get(trade.symbol) ?? []), trade]);
  }
  const counts = new Map(OFFSETS.map((offset) => [offset, 0]));
  for (const [symbol, trades] of bySymbol) {
    const times = trades.map((trade) => trade.time);
    const from = Math.floor((Math.min(...times) - 14 * HOUR) / MINUTE) * MINUTE - MINUTE;
    const to = Math.min(now, Math.max(...times) + 12 * HOUR + 2 * MINUTE);
    if (to <= from) continue;
    const candles = await loadCandles(symbol, from, to);
    if (!candles) continue;
    for (const trade of trades) {
      for (const offset of OFFSETS) {
        if (tradedNear(candles, trade.time - offset * MINUTE, trade.price)) {
          counts.set(offset, counts.get(offset)! + 1);
        }
      }
    }
  }
  // Ties go to UTC, then to the smallest offset.
  const [offsetMinutes, matched] = [...counts].sort(
    (a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0],
  )[0]!;
  return { offsetMinutes, matched, total: request.trades.length };
}

/** Whether the price traded in the minute of `time` or the one before or after it. */
function tradedNear(candles: CandleSeries, time: number, price: number): boolean {
  const minute = Math.floor((time - candles.start) / MINUTE);
  for (let i = minute - 1; i <= minute + 1; i++) {
    const low = candles.low[i];
    const high = candles.high[i];
    if (low === undefined || high === undefined || !(high > 0)) continue;
    if (price >= low * (1 - PRICE_TOLERANCE) && price <= high * (1 + PRICE_TOLERANCE)) return true;
  }
  return false;
}
