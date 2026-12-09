/**
 * Market Live metrics as documented by MoonTrader:
 *  - absolute delta = (max - min) / min over a rolling window
 *  - relative delta = (current - start) / start; from 15 minutes the start is the open of the
 *    oldest minute in the window, i.e. about one minute later
 *  - VSI = average volume per minute of a short window / of a long window
 *  - NATR = simple average of 14 true ranges / price, candles anchored to the current minute
 *
 * Nothing in here may look at data after the evaluation time.
 */
import type { NatrIndicatorId, VolumeIndicatorId } from '../shared/strategy.ts';
import { MINUTE } from '../shared/types.ts';
import { secondWindow, type SecondBuckets, type WindowStats } from './seconds.ts';
import type { CandleSeries } from './types.ts';

const NATR_PERIODS = 14;
const NATR_MINUTES: Record<NatrIndicatorId, number> = { M1: 1, M5: 5, M15: 15, H1: 60 };
const VSI_WINDOWS: Record<VolumeIndicatorId, { short: number; long: number }> = {
  M1: { short: 1, long: 180 },
  M5: { short: 5, long: 540 },
  H1: { short: 60, long: 1440 },
};
/** Windows up to this length are calculated from per-second data. */
export const SECOND_WINDOW_LIMIT = 300;

export const natrLookbackMinutes = (indicator: NatrIndicatorId): number =>
  NATR_MINUTES[indicator] * NATR_PERIODS + 1;
export const vsiLookbackMinutes = (indicator: VolumeIndicatorId): number =>
  VSI_WINDOWS[indicator].long;

/** Trade data that is available around the evaluation time, if any. */
export interface SecondsContext {
  current: SecondBuckets | null;
  previous: SecondBuckets | null;
}

interface PartialMinute {
  high: number;
  low: number;
  last: number;
  volume: number;
  /** Elapsed share of the current minute, 0..1. */
  elapsed: number;
}

export class SymbolMetrics {
  private readonly candles: CandleSeries;
  private readonly rollingHigh = new Map<number, Float64Array>();
  private readonly rollingLow = new Map<number, Float64Array>();
  private readonly volumePrefix: Float64Array;
  private readonly midPrefix: Float64Array;

  constructor(candles: CandleSeries) {
    this.candles = candles;
    const n = candles.close.length;
    this.volumePrefix = new Float64Array(n + 1);
    this.midPrefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      this.volumePrefix[i + 1] = this.volumePrefix[i]! + candles.volume[i]!;
      this.midPrefix[i + 1] = this.midPrefix[i]! + (candles.high[i]! + candles.low[i]!) / 2;
    }
  }

  private minuteIndex(time: number): number {
    return Math.floor((time - this.candles.start) / MINUTE);
  }

  /** Best known price at `time` without looking ahead. */
  priceAt(time: number, seconds?: SecondsContext): number {
    const index = this.minuteIndex(time);
    const partial = this.partialMinute(time, index, seconds);
    return partial.last;
  }

  private partialMinute(time: number, index: number, seconds?: SecondsContext): PartialMinute {
    const { open, close } = this.candles;
    const minuteStart = this.candles.start + index * MINUTE;
    const elapsedSeconds = Math.floor((time - minuteStart) / 1000);
    const elapsed = elapsedSeconds / 60;
    if (seconds && elapsedSeconds > 0) {
      const stats = secondWindow(seconds.current, seconds.previous, time, elapsedSeconds);
      if (stats) {
        return {
          high: stats.high,
          low: stats.low,
          last: stats.lastPrice,
          volume: stats.volume,
          elapsed,
        };
      }
    }
    // Nothing inside the unfinished minute is known yet, so the previous close is the latest price.
    const price = close[Math.min(index, close.length) - 1] ?? open[0] ?? 0;
    return { high: price, low: price, last: price, volume: 0, elapsed: 0 };
  }

  private shortWindow(time: number, span: number, seconds?: SecondsContext): WindowStats | null {
    if (span > SECOND_WINDOW_LIMIT || !seconds) return null;
    return secondWindow(seconds.current, seconds.previous, time, span);
  }

  absoluteDelta(time: number, span: number, seconds?: SecondsContext): number {
    const short = this.shortWindow(time, span, seconds);
    if (short) return percentRange(short.high, short.low);
    const index = this.minuteIndex(time);
    const partial = this.partialMinute(time, index, seconds);
    const completed = this.completedMinutes(span);
    const high = Math.max(partial.high, this.windowHigh(index, completed));
    const low = Math.min(partial.low, this.windowLow(index, completed));
    return percentRange(high, low);
  }

  relativeDelta(time: number, span: number, seconds?: SecondsContext): number {
    const short = this.shortWindow(time, span, seconds);
    if (short) return percentChange(short.startPrice, short.lastPrice);
    const index = this.minuteIndex(time);
    const startIndex = Math.max(0, index - this.completedMinutes(span));
    const start = this.candles.open[startIndex] ?? 0;
    return percentChange(start, this.partialMinute(time, index, seconds).last);
  }

  averagePrice(time: number, span: number, seconds?: SecondsContext): number {
    const short = this.shortWindow(time, span, seconds);
    if (short) return short.closeSum / span;
    const index = this.minuteIndex(time);
    const partial = this.partialMinute(time, index, seconds);
    const from = Math.max(0, index - this.completedMinutes(span));
    const sum = this.midPrefix[index]! - this.midPrefix[from]!;
    return (sum + (partial.high + partial.low) / 2) / (index - from + 1);
  }

  /** Traded value in the quote asset over the rolling window. */
  quoteVolume(time: number, span: number, seconds?: SecondsContext): number {
    const short = this.shortWindow(time, span, seconds);
    if (short) return short.volume;
    const minutes = Math.max(1, Math.round(span / 60));
    const index = this.minuteIndex(time);
    const partial = this.partialMinute(time, index, seconds);
    const recent = this.volumeBetween(index - minutes + 1, index);
    // The oldest minute is only partly inside the rolling window.
    const oldest = this.volumeBetween(index - minutes, index - minutes + 1);
    return partial.volume + recent + oldest * (1 - partial.elapsed);
  }

  volumeSpike(time: number, indicator: VolumeIndicatorId, seconds?: SecondsContext): number {
    const { short, long } = VSI_WINDOWS[indicator];
    const longAverage = this.quoteVolume(time, long * 60, seconds) / long;
    if (longAverage <= 0) return 0;
    return this.quoteVolume(time, short * 60, seconds) / short / longAverage;
  }

  natr(time: number, indicator: NatrIndicatorId, seconds?: SecondsContext): number {
    const size = NATR_MINUTES[indicator];
    const index = this.minuteIndex(time);
    const partial = this.partialMinute(time, index, seconds);
    let sum = 0;
    for (let period = 0; period < NATR_PERIODS; period++) {
      const end = index - period * size; // inclusive
      const start = end - size + 1;
      let high = period === 0 ? partial.high : -Infinity;
      let low = period === 0 ? partial.low : Infinity;
      for (let i = Math.max(0, start); i <= (period === 0 ? end - 1 : end); i++) {
        if (this.candles.high[i]! > high) high = this.candles.high[i]!;
        if (this.candles.low[i]! < low) low = this.candles.low[i]!;
      }
      // Minutes before the first known candle count as empty candles, which lowers the average.
      if (high === -Infinity) continue;
      const previousClose = start > 0 ? this.candles.close[start - 1]! : Number.NaN;
      let trueRange = high - low;
      if (!Number.isNaN(previousClose)) {
        trueRange = Math.max(
          trueRange,
          Math.abs(high - previousClose),
          Math.abs(low - previousClose),
        );
      }
      sum += trueRange;
    }
    return partial.last > 0 ? (sum / NATR_PERIODS / partial.last) * 100 : 0;
  }

  /** Largest fall in percent that can have ended in minute `index` and took up to `count`. */
  fallInto(index: number, count: number): number {
    const high = this.windowHigh(index + 1, count);
    return high > 0 ? ((high - this.candles.low[index]!) / high) * 100 : 0;
  }

  /** Largest rise in percent that can have ended in minute `index` and took up to `count`. */
  riseInto(index: number, count: number): number {
    return percentRange(this.candles.high[index]!, this.windowLow(index + 1, count));
  }

  indexOf(time: number): number {
    return this.minuteIndex(time);
  }

  get length(): number {
    return this.candles.close.length;
  }

  /** Completed minutes that belong to a window next to the running minute. */
  private completedMinutes(span: number): number {
    // Sub-window spans without per-second data use at least one full minute.
    return span <= SECOND_WINDOW_LIMIT
      ? Math.max(1, Math.ceil(span / 60))
      : Math.round(span / 60) - 1;
  }

  private volumeBetween(from: number, to: number): number {
    const last = this.volumePrefix.length - 1;
    const clamp = (value: number) => Math.min(last, Math.max(0, value));
    return this.volumePrefix[clamp(to)]! - this.volumePrefix[clamp(from)]!;
  }

  /** Highest high of the `count` minutes before `endIndex` (exclusive). */
  private windowHigh(endIndex: number, count: number): number {
    let values = this.rollingHigh.get(count);
    if (!values) {
      values = rollingExtreme(this.candles.high, count, (a, b) => a >= b);
      this.rollingHigh.set(count, values);
    }
    return endIndex > 0 ? values[Math.min(endIndex, values.length) - 1]! : -Infinity;
  }

  private windowLow(endIndex: number, count: number): number {
    let values = this.rollingLow.get(count);
    if (!values) {
      values = rollingExtreme(this.candles.low, count, (a, b) => a <= b);
      this.rollingLow.set(count, values);
    }
    return endIndex > 0 ? values[Math.min(endIndex, values.length) - 1]! : Infinity;
  }
}

function percentRange(high: number, low: number): number {
  return low > 0 && Number.isFinite(high) ? ((high - low) / low) * 100 : 0;
}

function percentChange(from: number, to: number): number {
  return from > 0 ? ((to - from) / from) * 100 : 0;
}

/** Sliding-window extreme in O(n) using a monotonic queue. */
function rollingExtreme(
  values: Float64Array,
  size: number,
  dominates: (a: number, b: number) => boolean,
): Float64Array {
  const result = new Float64Array(values.length);
  const queue = new Int32Array(values.length);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < values.length; i++) {
    while (tail > head && dominates(values[i]!, values[queue[tail - 1]!]!)) tail--;
    queue[tail++] = i;
    if (queue[head]! <= i - size) head++;
    result[i] = values[queue[head]!]!;
  }
  return result;
}
