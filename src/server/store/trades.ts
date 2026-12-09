import path from 'node:path';
import { lowerBound } from '../../engine/market-sim.ts';
import type { TradeChunk } from '../../engine/types.ts';
import { DAY, HOUR, type ExchangeId } from '../../shared/types.ts';
import type { ExchangeAdapter, TradeColumns } from '../exchanges/types.ts';
import { ColumnReader, encodeColumns, readOptional, writeAtomic } from './files.ts';
import { mergeSpans, missingSpans, type Span } from './spans.ts';

interface HourMeta {
  /** Stretches of this hour whose trades are completely stored. */
  spans: Span[];
  count: number;
}

interface StoredHour {
  spans: Span[];
  chunk: TradeChunk;
}

export class MissingTradesError extends Error {}

/** Decoded hours kept in memory, because a test reads them block by block. */
const MEMORY_LIMIT_TRADES = 15_000_000;

const floorHour = (time: number) => Math.floor(time / HOUR) * HOUR;

/** Trades on disk, one file per market and UTC hour. */
export class TradeStore {
  private readonly root: string;
  private readonly adapters: Record<ExchangeId, ExchangeAdapter>;
  /** Ensures that parallel requests for one market and day share a single download. */
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly missingArchives = new Set<string>();
  private readonly memory = new Map<string, StoredHour>();
  private memoryTrades = 0;
  private readonly memoryLimit: number;

  constructor(
    root: string,
    adapters: Record<ExchangeId, ExchangeAdapter>,
    memoryLimit = MEMORY_LIMIT_TRADES,
  ) {
    this.root = root;
    this.adapters = adapters;
    this.memoryLimit = memoryLimit;
  }

  /** Drops what is kept in memory of one hour, after another thread has written its file. */
  invalidate(exchange: ExchangeId, symbol: string, time: number): void {
    this.forget(this.file(exchange, symbol, floorHour(time)));
  }

  /**
   * Returns the trades in [from, to), which must lie within one hour. If something has to be
   * downloaded, the request may reach on to `fetchTo` to save requests for what follows.
   */
  async load(
    exchange: ExchangeId,
    symbol: string,
    from: number,
    to: number,
    fetchTo = to,
  ): Promise<TradeChunk> {
    const hour = floorHour(from);
    const file = this.file(exchange, symbol, hour);
    let stored = await this.read(file);
    if (missingSpans(stored.spans, [from, to]).length > 0) {
      const wanted: Span = [from, Math.max(to, Math.min(fetchTo, hour + HOUR))];
      await this.download(exchange, symbol, hour, wanted);
      stored = await this.read(file);
    }
    return between(stored.chunk, from, to);
  }

  /** Whether [from, to) can be loaded without a download. */
  async isStored(exchange: ExchangeId, symbol: string, from: number, to: number): Promise<boolean> {
    const stored = await this.read(this.file(exchange, symbol, floorHour(from)));
    return missingSpans(stored.spans, [from, to]).length === 0;
  }

  // --- downloading ---------------------------------------------------------------------------

  private download(
    exchange: ExchangeId,
    symbol: string,
    hour: number,
    wanted: Span,
  ): Promise<void> {
    const day = Math.floor(hour / DAY) * DAY;
    return this.exclusive(`${exchange}:${symbol}:${day}`, async () => {
      const file = this.file(exchange, symbol, hour);
      const stored = await this.read(file);
      const missing = missingSpans(stored.spans, wanted);
      if (missing.length === 0 || (await this.downloadDay(exchange, symbol, day))) return;

      const { fetchTrades } = this.adapters[exchange];
      if (!fetchTrades) {
        const date = new Date(hour).toISOString().slice(0, 10);
        throw new MissingTradesError(`No trades of ${symbol} have been published for ${date}`);
      }
      const parts: { span: Span; chunk: TradeChunk }[] = [];
      for (const span of missing) {
        const columns = await fetchTrades(symbol, span[0], span[1] - 1);
        parts.push({ span, chunk: slice(columns, 0, columns.length) });
      }
      for (const [from, to] of stored.spans) {
        parts.push({ span: [from, to], chunk: between(stored.chunk, from, to) });
      }
      parts.sort((a, b) => a.span[0] - b.span[0]);
      await this.write(file, {
        spans: mergeSpans(parts.map((part) => part.span)),
        chunk: concat(parts.map((part) => part.chunk)),
      });
    });
  }

  private async exclusive(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.pending.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    this.pending.set(key, current);
    try {
      await current;
    } finally {
      if (this.pending.get(key) === current) this.pending.delete(key);
    }
  }

  /** Tries the public archive of a finished day and splits it into hours. */
  private async downloadDay(exchange: ExchangeId, symbol: string, day: number): Promise<boolean> {
    const key = `${exchange}:${symbol}:${day}`;
    if (Date.now() < day + DAY || this.missingArchives.has(key)) return false;
    const columns = await this.adapters[exchange].fetchTradeDay(symbol, day);
    if (!columns) {
      this.missingArchives.add(key);
      return false;
    }
    const sorted = sortByTime(columns);
    for (let hour = day; hour < day + DAY; hour += HOUR) {
      await this.write(this.file(exchange, symbol, hour), {
        spans: [[hour, hour + HOUR]],
        chunk: between(sorted, hour, hour + HOUR),
      });
    }
    return true;
  }

  // --- files ---------------------------------------------------------------------------------

  private file(exchange: ExchangeId, symbol: string, hour: number): string {
    const iso = new Date(hour).toISOString();
    return path.join(this.root, exchange, symbol, `${iso.slice(0, 10)}T${iso.slice(11, 13)}.bin`);
  }

  private async read(file: string): Promise<StoredHour> {
    const known = this.memory.get(file);
    if (known) {
      this.memory.delete(file); // Re-inserting marks it as recently used.
      this.memory.set(file, known);
      return known;
    }
    const stored = await readHour(file);
    if (!stored) return { spans: [], chunk: concat([]) };
    this.remember(file, stored);
    return stored;
  }

  private async write(file: string, stored: StoredHour): Promise<void> {
    const { time, price, qty, buyerMaker } = stored.chunk;
    const meta: HourMeta = { spans: stored.spans, count: time.length };
    await writeAtomic(file, encodeColumns(meta, [time, price, qty, buyerMaker]));
    this.forget(file);
  }

  private remember(file: string, stored: StoredHour): void {
    this.forget(file);
    this.memory.set(file, stored);
    this.memoryTrades += stored.chunk.time.length;
    for (const oldest of this.memory.keys()) {
      if (this.memoryTrades <= this.memoryLimit || oldest === file) break;
      this.forget(oldest);
    }
  }

  private forget(file: string): void {
    const known = this.memory.get(file);
    if (!known) return;
    this.memory.delete(file);
    this.memoryTrades -= known.chunk.time.length;
  }
}

async function readHour(file: string): Promise<StoredHour | null> {
  const content = await readOptional(file);
  if (!content) return null;
  try {
    const reader = new ColumnReader<HourMeta>(content);
    const { count, spans } = reader.meta;
    const chunk = {
      time: reader.float64(count),
      price: reader.float64(count),
      qty: reader.float32(count),
      buyerMaker: reader.uint8(count),
    };
    return { spans, chunk };
  } catch {
    return null; // A damaged cache file is simply downloaded again.
  }
}

// --- columns -----------------------------------------------------------------------------------

function slice(source: TradeColumns | TradeChunk, start: number, end: number): TradeChunk {
  return {
    time: source.time.slice(start, end),
    price: source.price.slice(start, end),
    qty: source.qty.slice(start, end),
    buyerMaker: source.buyerMaker.slice(start, end),
  };
}

/** The trades in [from, to) as views on the same memory. */
function between(chunk: TradeChunk, from: number, to: number): TradeChunk {
  const start = lowerBound(chunk.time, from);
  const end = lowerBound(chunk.time, to, start);
  return {
    time: chunk.time.subarray(start, end),
    price: chunk.price.subarray(start, end),
    qty: chunk.qty.subarray(start, end),
    buyerMaker: chunk.buyerMaker.subarray(start, end),
  };
}

function concat(chunks: TradeChunk[]): TradeChunk {
  const size = chunks.reduce((sum, chunk) => sum + chunk.time.length, 0);
  const result: TradeChunk = {
    time: new Float64Array(size),
    price: new Float64Array(size),
    qty: new Float32Array(size),
    buyerMaker: new Uint8Array(size),
  };
  let offset = 0;
  for (const chunk of chunks) {
    result.time.set(chunk.time, offset);
    result.price.set(chunk.price, offset);
    result.qty.set(chunk.qty, offset);
    result.buyerMaker.set(chunk.buyerMaker, offset);
    offset += chunk.time.length;
  }
  return result;
}

/** Archives are normally ordered; older Bybit files are newest first. */
export function sortByTime(columns: TradeColumns): TradeChunk {
  const { length } = columns;
  let ascending = true;
  let descending = true;
  for (let i = 1; i < length; i++) {
    if (columns.time[i]! < columns.time[i - 1]!) ascending = false;
    if (columns.time[i]! > columns.time[i - 1]!) descending = false;
  }
  const chunk = slice(columns, 0, length);
  if (ascending) return chunk;
  if (descending) {
    for (const column of [chunk.time, chunk.price, chunk.qty, chunk.buyerMaker]) column.reverse();
    return chunk;
  }
  const order = Array.from({ length }, (_, i) => i).sort(
    (a, b) => columns.time[a]! - columns.time[b]! || a - b,
  );
  order.forEach((from, to) => {
    chunk.time[to] = columns.time[from]!;
    chunk.price[to] = columns.price[from]!;
    chunk.qty[to] = columns.qty[from]!;
    chunk.buyerMaker[to] = columns.buyerMaker[from]!;
  });
  return chunk;
}
