import type { FundingPoint } from '../../engine/types.ts';
import type { ExchangeId, SymbolInfo } from '../../shared/types.ts';

/** Growable columnar trade buffer. */
export class TradeColumns {
  time: Float64Array;
  price: Float64Array;
  qty: Float32Array;
  buyerMaker: Uint8Array;
  length = 0;

  constructor(capacity = 4096) {
    this.time = new Float64Array(capacity);
    this.price = new Float64Array(capacity);
    this.qty = new Float32Array(capacity);
    this.buyerMaker = new Uint8Array(capacity);
  }

  push(time: number, price: number, qty: number, buyerMaker: boolean): void {
    if (this.length === this.time.length) this.grow();
    this.time[this.length] = time;
    this.price[this.length] = price;
    this.qty[this.length] = qty;
    this.buyerMaker[this.length] = buyerMaker ? 1 : 0;
    this.length++;
  }

  private grow(): void {
    const capacity = this.time.length * 2;
    const copy = <T extends Float64Array | Float32Array | Uint8Array>(target: T, source: T): T => {
      target.set(source);
      return target;
    };
    this.time = copy(new Float64Array(capacity), this.time);
    this.price = copy(new Float64Array(capacity), this.price);
    this.qty = copy(new Float32Array(capacity), this.qty);
    this.buyerMaker = copy(new Uint8Array(capacity), this.buyerMaker);
  }
}

/** [minute start, open, high, low, close, quote volume, number of trades or 0 if unknown] */
export type CandleRow = [number, number, number, number, number, number, number];
export type CandleKind = 'last' | 'mark';

export interface ExchangeAdapter {
  id: ExchangeId;
  loadMarkets(): Promise<SymbolInfo[]>;
  /** Latest price of every market. */
  fetchPrices(): Promise<Map<string, number>>;
  /** Completed one-minute candles with start times in [from, to). */
  fetchCandles(symbol: string, from: number, to: number, kind: CandleKind): Promise<CandleRow[]>;
  fetchFunding(symbols: string[], from: number, to: number): Promise<Map<string, FundingPoint[]>>;
  /** Trades in [from, to], at most one hour; null when the exchange has no such API. */
  fetchTrades: ((symbol: string, from: number, to: number) => Promise<TradeColumns>) | null;
  /** A whole UTC day from the public archive; null when it has not been published. */
  fetchTradeDay(symbol: string, dayStart: number): Promise<TradeColumns | null>;
  /** The point in time up to which trades can be obtained. */
  tradesAvailableUntil(now: number): Promise<number>;
}
