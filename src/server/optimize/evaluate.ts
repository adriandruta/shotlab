/** Simulates one variant of the settings and splits its trades into the search and check part. */
import type { Parts } from '../../engine/search.ts';
import { SecondBuckets } from '../../engine/seconds.ts';
import type { ReferenceData } from '../../engine/simulator.ts';
import type { CandleSeries, LoadTrades } from '../../engine/types.ts';
import type { PartResult } from '../../shared/optimize.ts';
import type { Strategy } from '../../shared/strategy.ts';
import type { RunRequest, SimTrade } from '../../shared/types.ts';
import { createSimulator, type PreparedData } from '../runs/execute.ts';

export interface VariantContext {
  prepared: PreparedData;
  request: RunRequest;
  from: number;
  to: number;
  /** Trades entered from here on belong to the check part. */
  splitAt: number;
  loadTrades: LoadTrades;
}

export async function evaluateStrategy(
  context: VariantContext,
  strategy: Strategy,
): Promise<Parts> {
  const { prepared, request, from, to, loadTrades } = context;
  const simulator = createSimulator(prepared, request, strategy, from, to, { loadTrades });
  const { trades } = await simulator.run();
  return splitParts(trades, context.splitAt, to);
}

export function splitParts(trades: SimTrade[], splitAt: number, to: number): Parts {
  const closed = trades.filter((trade) => trade.exitReason !== 'open');
  return {
    search: partResult(closed.filter((trade) => trade.entryTime < splitAt)),
    check: splitAt < to ? partResult(closed.filter((trade) => trade.entryTime >= splitAt)) : null,
  };
}

export function partResult(trades: SimTrade[]): PartResult {
  const ordered = [...trades].sort((a, b) => a.exitTime - b.exitTime || a.id - b.id);
  let equity = 0;
  let peak = 0;
  const part: PartResult = {
    trades: ordered.length,
    wins: 0,
    netProfit: 0,
    grossProfit: 0,
    grossLoss: 0,
    maxDrawdown: 0,
  };
  for (const { netPnl } of ordered) {
    if (netPnl > 0) {
      part.wins++;
      part.grossProfit += netPnl;
    } else {
      part.grossLoss -= netPnl;
    }
    equity += netPnl;
    peak = Math.max(peak, equity);
    part.maxDrawdown = Math.max(part.maxDrawdown, peak - equity);
  }
  part.netProfit = equity;
  return part;
}

// --- handing the data to other threads ---------------------------------------------------------

/** Prepared data without functions, so that it can be copied to a worker thread. */
export interface PreparedCopy extends Omit<PreparedData, 'references'> {
  references: [symbol: string, candles: CandleSeries, hours: Map<number, SecondBuckets> | null][];
}

/** Loads every hour of per-second reference prices up front; the copies cannot ask for more. */
export async function copyPrepared(prepared: PreparedData, hours: number[]): Promise<PreparedCopy> {
  const references: PreparedCopy['references'] = [];
  for (const [symbol, { candles, loadSeconds }] of prepared.references) {
    let loaded: Map<number, SecondBuckets> | null = null;
    if (loadSeconds) {
      loaded = new Map();
      for (const hour of hours) {
        const seconds = await loadSeconds(hour);
        if (seconds) loaded.set(hour, seconds);
      }
    }
    references.push([symbol, candles, loaded]);
  }
  return { ...prepared, references };
}

export function restorePrepared(copy: PreparedCopy): PreparedData {
  const references = new Map<string, ReferenceData>();
  for (const [symbol, candles, hours] of copy.references) {
    const loadSeconds = hours
      ? async (hour: number) => {
          const seconds = hours.get(hour);
          return seconds ? SecondBuckets.restore(seconds) : null;
        }
      : null;
    references.set(symbol, { candles, loadSeconds });
  }
  return { ...copy, references };
}
