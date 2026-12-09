import { MINUTE, type SymbolInfo } from '../shared/types.ts';

/** Trades are loaded and replayed in blocks; blocks without a relevant move are skipped. */
export const BLOCK = 5 * MINUTE;

/** Trades in columnar form, sorted by time. */
export interface TradeChunk {
  /** Milliseconds since epoch. */
  time: Float64Array;
  price: Float64Array;
  qty: Float32Array;
  /** 1 when the buyer was the resting side, i.e. an aggressive sell. */
  buyerMaker: Uint8Array;
}

/** Gap-free one-minute candles starting at `start`. */
export interface CandleSeries {
  start: number;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  /** Volume in the quote asset. */
  volume: Float64Array;
  /** Number of trades, if the exchange tells; only used to estimate the download. */
  trades?: Float64Array;
}

export interface FundingPoint {
  time: number;
  /** Percent. */
  rate: number;
}

export interface MarketData {
  info: SymbolInfo;
  candles: CandleSeries;
  markCandles: CandleSeries | null;
  funding: FundingPoint[];
}

/** Loads the trades in [from, to), which always lie within one block. */
export type LoadTrades = (symbol: string, from: number, to: number) => Promise<TradeChunk | null>;
