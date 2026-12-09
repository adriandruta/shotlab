import type { TradeChunk } from '../../engine/types.ts';
import {
  HOUR,
  MINUTE,
  type ExchangeId,
  type SimTrade,
  type TickWindow,
} from '../../shared/types.ts';
import type { TradeStore } from '../store/trades.ts';

const MAX_POINTS = 4000;
const MIN_PADDING = 15_000;
const MAX_PADDING = 10 * MINUTE;

/** The trades around one position, for the trade chart. */
export async function loadTickWindow(
  store: TradeStore,
  source: ExchangeId,
  trade: Pick<SimTrade, 'symbol' | 'entryTime' | 'exitTime'>,
  testEnd: number,
): Promise<TickWindow> {
  const span = trade.exitTime - trade.entryTime;
  const padding = Math.min(MAX_PADDING, Math.max(MIN_PADDING, span * 0.3));
  const from = trade.entryTime - padding;
  const to = Math.min(testEnd, trade.exitTime + padding);
  const chunks: TradeChunk[] = [];
  for (let hour = Math.floor(from / HOUR) * HOUR; hour <= to; hour += HOUR) {
    const start = Math.max(hour, from);
    const end = Math.min(hour + HOUR, to);
    if (end > start) chunks.push(await store.load(source, trade.symbol, start, end));
  }
  return { symbol: trade.symbol, ...decimate(chunks, from, to, MAX_POINTS) };
}

/** Keeps the lowest and highest trade of every time slice, so no spike disappears. */
export function decimate(
  chunks: TradeChunk[],
  from: number,
  to: number,
  maxPoints: number,
): { time: number[]; price: number[] } {
  const time: number[] = [];
  const price: number[] = [];
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.time.length; i++) {
      const at = chunk.time[i]!;
      if (at < from || at > to) continue;
      time.push(at);
      price.push(chunk.price[i]!);
    }
  }
  if (time.length <= maxPoints) return { time, price };

  const slices = Math.floor(maxPoints / 2);
  const width = (to - from) / slices;
  const keep: number[] = [];
  let index = 0;
  for (let slice = 0; slice < slices && index < time.length; slice++) {
    const end = slice === slices - 1 ? Infinity : from + (slice + 1) * width;
    let low = -1;
    let high = -1;
    for (; index < time.length && time[index]! < end; index++) {
      if (low < 0 || price[index]! < price[low]!) low = index;
      if (high < 0 || price[index]! > price[high]!) high = index;
    }
    if (low < 0) continue;
    keep.push(Math.min(low, high));
    if (low !== high) keep.push(Math.max(low, high));
  }
  return { time: keep.map((i) => time[i]!), price: keep.map((i) => price[i]!) };
}
