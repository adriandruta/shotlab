/**
 * Reads the trade report that MoonTrader exports from its Reports tab, and the one of the text
 * client. Both are CSV files with one closed trade per row; their column names differ a little.
 */
import { MAX_REAL_TRADES, reportExitGroup, type RealTrade } from './check.ts';

export interface ReportRow extends RealTrade {
  /** The algorithm part of the "Opened" column: "d1.50 WL" in "SG: d1.50 WL"; empty if manual. */
  algorithm: string;
  /** Its signature, e.g. "SG" for Shots Group. */
  signature: string;
  market: 'futures' | 'spot' | 'other';
  leverage: number | null;
}

export interface ParsedReport {
  rows: ReportRow[];
  /** Rows that could not be read, with the reason. */
  problems: string[];
  /** How the dates were read, e.g. "yy/MM/dd". */
  dateOrder: string;
}

export class ReportError extends Error {}

/** Every column the app needs, with the names the app and the text client give it. */
const COLUMNS = {
  id: ['Id'],
  closeTime: ['Date/Time', 'CloseTime'],
  openTime: ['OpenTime'],
  market: ['MarketType'],
  symbol: ['Symbol'],
  side: ['SideType', 'Side'],
  entryPrice: ['OpenPrice', 'EntryPrice'],
  exitPrice: ['ClosePrice', 'ExitPrice'],
  qty: ['ExecutedQty', 'Qty'],
  notional: ['ExecutedQtyUSDT', 'SizeUSDT'],
  pnl: ['PNLUSDT', 'PnLUSDT'],
  fee: ['FeeUSDT'],
  net: ['TotalUSDT', 'GrossUSDT'],
  closedBy: ['Closed', 'ClosedBy'],
  source: ['Opened', 'AlgoSource'],
  emulated: ['IsEmulated'],
  leverage: ['Leverage'],
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = [
  'closeTime',
  'openTime',
  'symbol',
  'side',
  'entryPrice',
  'exitPrice',
  'closedBy',
  'source',
];

export function parseReport(input: string, now = Date.now()): ParsedReport {
  const text = input.replace(/^\uFEFF/, '');
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delimiter = count(firstLine, ';') > count(firstLine, ',') ? ';' : ',';
  const table = parseCsv(text, delimiter).filter((row) => row.some((cell) => cell.trim() !== ''));
  const header = table[0];
  if (!header) throw new ReportError('The report is empty.');
  const index = new Map(header.map((name, i) => [name.trim().toLowerCase(), i]));
  const columns = {} as Record<Column, number>;
  const missing: string[] = [];
  for (const [column, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    const found = names.map((name) => index.get(name.toLowerCase())).find((i) => i !== undefined);
    columns[column] = found ?? -1;
    if (found === undefined && REQUIRED.includes(column)) missing.push(names[0]!);
  }
  if (missing.length > 0) {
    throw new ReportError(
      `This is not a MoonTrader trade report: the columns ${missing.join(', ')} are missing.`,
    );
  }
  const body = table.slice(1);
  if (body.length === 0) throw new ReportError('The report has no trades.');
  if (body.length > MAX_REAL_TRADES) {
    throw new ReportError(
      `The report has ${body.length} trades; at most ${MAX_REAL_TRADES} can be checked at once. ` +
        'Export a shorter period.',
    );
  }

  const cell = (row: string[], column: Column) =>
    columns[column] < 0 ? '' : unquote(row[columns[column]] ?? '');
  const dates = body.flatMap((row) => [cell(row, 'openTime'), cell(row, 'closeTime')]);
  const order = chooseDateOrder(dates, now);
  if (!order) throw new ReportError('The dates in this report could not be read.');

  const decimalComma = delimiter === ';';
  const value = (row: string[], column: Column) => toNumber(cell(row, column), decimalComma);
  const rows: ReportRow[] = [];
  const problems: string[] = [];
  body.forEach((row, i) => {
    const line = i + 2;
    const entryTime = parseDate(cell(row, 'openTime'), order);
    const exitTime = parseDate(cell(row, 'closeTime'), order);
    const entryPrice = value(row, 'entryPrice');
    const exitPrice = value(row, 'exitPrice');
    const side = cell(row, 'side').toUpperCase();
    const symbol = cell(row, 'symbol').toUpperCase();
    if (
      entryTime === null ||
      exitTime === null ||
      !(entryPrice > 0) ||
      !(exitPrice > 0) ||
      (side !== 'BUY' && side !== 'SELL') ||
      symbol === ''
    ) {
      problems.push(`Row ${line} could not be read.`);
      return;
    }
    const qty = Math.abs(value(row, 'qty'));
    const notional = Math.abs(value(row, 'notional')) || qty * entryPrice || 0;
    const pnl = value(row, 'pnl');
    const fee = Math.abs(value(row, 'fee')) || 0;
    const net = Number.isFinite(value(row, 'net')) ? value(row, 'net') : (pnl || 0) - fee;
    const exitCode = cell(row, 'closedBy');
    const source = cell(row, 'source');
    const [signature, algorithm] = splitSource(source);
    const market = cell(row, 'market').toUpperCase();
    const leverage = value(row, 'leverage');
    rows.push({
      id: cell(row, 'id') || String(line),
      symbol,
      side: side === 'BUY' ? 'buy' : 'sell',
      entryTime,
      exitTime: Math.max(exitTime, entryTime),
      entryPrice,
      exitPrice,
      notional,
      netPnl: net,
      netPercent: notional > 0 ? (net / notional) * 100 : 0,
      exit: reportExitGroup(exitCode),
      exitCode: exitCode.slice(0, 20),
      emulated: /^true$/i.test(cell(row, 'emulated')),
      algorithm,
      signature,
      market: market.startsWith('FUT') ? 'futures' : market === 'SPOT' ? 'spot' : 'other',
      leverage: leverage > 0 ? leverage : null,
    });
  });
  if (rows.length === 0) throw new ReportError('None of the trades in this report could be read.');
  rows.sort((a, b) => a.entryTime - b.entryTime || a.id.localeCompare(b.id));
  return { rows, problems, dateOrder: order };
}

/** "SG: d1.50 WL" → ["SG", "d1.50 WL"]; manual trades have no algorithm. */
function splitSource(source: string): [string, string] {
  const match = /^([A-Za-z0-9]{1,6}):\s*(.*)$/.exec(source.trim());
  if (match) return [match[1]!.toUpperCase(), match[2]!.trim()];
  if (source.trim() === '' || /^manual$/i.test(source.trim())) return ['', ''];
  return ['', source.trim()];
}

const count = (text: string, char: string) => text.split(char).length - 1;

/** The app writes some cells as `"TS"` inside an already quoted field. */
const unquote = (cell: string) => cell.trim().replace(/^"(.*)"$/s, '$1');

function toNumber(cell: string, decimalComma: boolean): number {
  const clean = decimalComma ? cell.replace(',', '.') : cell;
  if (clean.trim() === '') return NaN;
  const result = Number(clean);
  return Number.isFinite(result) ? result : NaN;
}

/** RFC 4180: quoted cells may contain the delimiter, line breaks and doubled quotes. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// --- dates ---------------------------------------------------------------------------------------

type DateOrder = 'yyyy-MM-dd' | 'yy/MM/dd' | 'dd/MM/yy' | 'MM/dd/yy' | 'dd/MM/yyyy' | 'MM/dd/yyyy';
const DATE =
  /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?/;
/** Nothing in a report can be older than the first crypto futures with these features. */
const EARLIEST = Date.UTC(2017, 0, 1);

/** Picks the first reading of the dates under which every one of them is plausible. */
function chooseDateOrder(dates: string[], now: number): DateOrder | null {
  const sample = dates.find((date) => DATE.test(date.trim()));
  if (!sample) return null;
  const [, first, , last] = DATE.exec(sample.trim())!;
  const candidates: DateOrder[] =
    first!.length === 4
      ? ['yyyy-MM-dd']
      : last!.length === 4
        ? ['dd/MM/yyyy', 'MM/dd/yyyy']
        : ['yy/MM/dd', 'dd/MM/yy', 'MM/dd/yy'];
  const latest = now + 2 * 86_400_000;
  return (
    candidates.find((order) =>
      dates.every((date) => {
        const time = parseDate(date, order);
        return time !== null && time >= EARLIEST && time <= latest;
      }),
    ) ?? null
  );
}

/** Reads a date as UTC; the time zone of the report is applied later. */
export function parseDate(text: string, order: DateOrder): number | null {
  const match = DATE.exec(text.trim());
  if (!match) return null;
  const [, a, b, c, hour, minute, second = '0', fraction = '0'] = match;
  const parts = { a: Number(a), b: Number(b), c: Number(c) };
  let year: number;
  let month: number;
  let day: number;
  if (order === 'yyyy-MM-dd' || order === 'yy/MM/dd')
    [year, month, day] = [parts.a, parts.b, parts.c];
  else if (order === 'dd/MM/yy' || order === 'dd/MM/yyyy')
    [day, month, year] = [parts.a, parts.b, parts.c];
  else [month, day, year] = [parts.a, parts.b, parts.c];
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const time = Date.UTC(
    year,
    month - 1,
    day,
    Number(hour),
    Number(minute),
    Number(second),
    Math.round(Number(`0.${fraction}`) * 1000),
  );
  // Rejects 31 February and the like, which Date.UTC would quietly move into March.
  return new Date(time).getUTCDate() === day ? time : null;
}
