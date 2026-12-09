import type { TradeChunk } from './types.ts';

/** Per-second price and volume buckets, used for windows of up to five minutes. */
export class SecondBuckets {
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  readonly volume: Float64Array;
  readonly start: number;
  readonly length: number;

  constructor(start: number, length: number) {
    this.start = start;
    this.length = length;
    this.high = new Float64Array(length);
    this.low = new Float64Array(length);
    this.close = new Float64Array(length);
    this.volume = new Float64Array(length);
  }

  static fromTrades(
    start: number,
    length: number,
    chunk: TradeChunk,
    previousClose: number,
  ): SecondBuckets {
    const buckets = new SecondBuckets(start, length);
    const { time, price, qty } = chunk;
    let last = previousClose > 0 ? previousClose : (price[0] ?? 0);
    let i = 0;
    for (let second = 0; second < length; second++) {
      const end = start + (second + 1) * 1000;
      let high = last;
      let low = last;
      let volume = 0;
      if (i < time.length && time[i]! < end) {
        high = -Infinity;
        low = Infinity;
        while (i < time.length && time[i]! < end) {
          last = price[i]!;
          if (last > high) high = last;
          if (last < low) low = last;
          volume += last * qty[i]!;
          i++;
        }
      }
      buckets.high[second] = high;
      buckets.low[second] = low;
      buckets.close[second] = last;
      buckets.volume[second] = volume;
    }
    return buckets;
  }

  /** Multiplies all prices, e.g. to bring spot prices to the level of the future. */
  scale(factor: number): void {
    for (const prices of [this.high, this.low, this.close]) {
      for (let i = 0; i < prices.length; i++) prices[i]! *= factor;
    }
  }

  /** Gives buckets that were copied to another thread their methods back. */
  static restore(copy: SecondBuckets): SecondBuckets {
    return Object.setPrototypeOf(copy, SecondBuckets.prototype) as SecondBuckets;
  }

  contains(time: number): boolean {
    return time >= this.start && time < this.start + this.length * 1000;
  }
}

export interface WindowStats {
  high: number;
  low: number;
  /** Last price at or before the window start. */
  startPrice: number;
  lastPrice: number;
  /** Sum of the per-second closes, for the simple average price. */
  closeSum: number;
  volume: number;
}

/**
 * Aggregates the full seconds in [end - seconds, end). Returns null when the window reaches
 * further back than the loaded buckets, so that the caller can fall back to candles.
 */
export function secondWindow(
  current: SecondBuckets | null,
  previous: SecondBuckets | null,
  end: number,
  seconds: number,
): WindowStats | null {
  const lastSecond = Math.floor(end / 1000) - 1;
  const firstSecond = lastSecond - seconds + 1;
  const anchor = firstSecond - 1;
  const bucketFor = (second: number): SecondBuckets | null => {
    const time = second * 1000;
    if (current?.contains(time)) return current;
    if (previous?.contains(time)) return previous;
    return null;
  };
  const anchorBucket = bucketFor(anchor);
  if (!anchorBucket || !bucketFor(lastSecond)) return null;

  const stats: WindowStats = {
    high: -Infinity,
    low: Infinity,
    startPrice: anchorBucket.close[anchor - anchorBucket.start / 1000]!,
    lastPrice: 0,
    closeSum: 0,
    volume: 0,
  };
  for (let second = firstSecond; second <= lastSecond; second++) {
    const bucket = bucketFor(second);
    if (!bucket) return null;
    const index = second - bucket.start / 1000;
    if (bucket.high[index]! > stats.high) stats.high = bucket.high[index]!;
    if (bucket.low[index]! < stats.low) stats.low = bucket.low[index]!;
    stats.lastPrice = bucket.close[index]!;
    stats.closeSum += stats.lastPrice;
    stats.volume += bucket.volume[index]!;
  }
  return stats;
}
