import path from 'node:path';
import type { CandleSeries } from '../../engine/types.ts';
import { DAY, MINUTE, type ExchangeId } from '../../shared/types.ts';
import type { CandleKind, CandleRow, ExchangeAdapter } from '../exchanges/types.ts';
import { ColumnReader, encodeColumns, readOptional, writeAtomic } from './files.ts';

interface DayMeta {
  /** Covered span of completed minutes, [from, to). */
  from: number;
  to: number;
  count: number;
}

interface Day {
  from: number;
  to: number;
  rows: CandleRow[];
}

const FIELDS = 7;

/** One-minute candles on disk, one file per market and UTC day. */
export class CandleStore {
  private readonly root: string;
  private readonly adapters: Record<ExchangeId, ExchangeAdapter>;

  constructor(root: string, adapters: Record<ExchangeId, ExchangeAdapter>) {
    this.root = root;
    this.adapters = adapters;
  }

  /** Returns gap-free candles for [from, to), or null when the market did not trade at all. */
  async load(
    exchange: ExchangeId,
    symbol: string,
    from: number,
    to: number,
    kind: CandleKind,
  ): Promise<CandleSeries | null> {
    const rows: CandleRow[] = [];
    for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
      const start = Math.max(from, day);
      const end = Math.min(to, day + DAY);
      const data = await this.loadDay(exchange, symbol, day, start, end, kind);
      for (const row of data.rows) if (row[0] >= start && row[0] < end) rows.push(row);
    }
    return rows.length > 0 ? toSeries(rows, from, to) : null;
  }

  private file(exchange: ExchangeId, symbol: string, day: number, kind: CandleKind): string {
    const name = `${new Date(day).toISOString().slice(0, 10)}.bin`;
    return path.join(this.root, exchange, kind, symbol, name);
  }

  private async loadDay(
    exchange: ExchangeId,
    symbol: string,
    day: number,
    from: number,
    to: number,
    kind: CandleKind,
  ): Promise<Day> {
    const file = this.file(exchange, symbol, day, kind);
    const known = await readDay(file);
    if (known && known.from <= from && known.to >= to) return known;

    const adapter = this.adapters[exchange];
    let next: Day;
    if (known && known.from <= from && known.to >= from) {
      const rows = await adapter.fetchCandles(symbol, known.to, to, kind);
      next = { from: known.from, to, rows: [...known.rows, ...rows] };
    } else {
      const start = known ? Math.min(from, known.from) : from;
      const end = known ? Math.max(to, known.to) : to;
      next = { from: start, to: end, rows: await adapter.fetchCandles(symbol, start, end, kind) };
    }
    const meta: DayMeta = { from: next.from, to: next.to, count: next.rows.length };
    await writeAtomic(file, encodeColumns(meta, [Float64Array.from(next.rows.flat())]));
    return next;
  }
}

async function readDay(file: string): Promise<Day | null> {
  const content = await readOptional(file);
  if (!content) return null;
  try {
    const reader = new ColumnReader<DayMeta>(content);
    const { from, to, count } = reader.meta;
    const values = reader.float64(count * FIELDS);
    const rows = Array.from(
      { length: count },
      (_, i) => Array.from(values.subarray(i * FIELDS, (i + 1) * FIELDS)) as CandleRow,
    );
    return { from, to, rows };
  } catch {
    return null; // A damaged cache file is simply downloaded again.
  }
}

/** Fills minutes without trades with the previous close and zero volume, as MoonTrader does. */
export function toSeries(rows: CandleRow[], from: number, to: number): CandleSeries {
  const size = Math.ceil((to - from) / MINUTE);
  const series = {
    start: from,
    open: new Float64Array(size),
    high: new Float64Array(size),
    low: new Float64Array(size),
    close: new Float64Array(size),
    volume: new Float64Array(size),
    trades: new Float64Array(size),
  };
  let last = rows[0]![1];
  let next = 0;
  for (let i = 0; i < size; i++) {
    const time = from + i * MINUTE;
    while (next < rows.length && rows[next]![0] < time) next++;
    const row = rows[next];
    if (row && row[0] === time) {
      series.open[i] = row[1];
      series.high[i] = row[2];
      series.low[i] = row[3];
      series.close[i] = last = row[4];
      series.volume[i] = row[5];
      series.trades[i] = row[6];
    } else {
      series.open[i] = series.high[i] = series.low[i] = series.close[i] = last;
    }
  }
  return series;
}
