import type { SimTrade } from '../../shared/types.ts';

const COLUMNS: [string, (trade: SimTrade) => string | number][] = [
  ['id', (t) => t.id],
  ['symbol', (t) => t.symbol],
  ['side', (t) => t.side],
  ['entry_time_utc', (t) => new Date(t.entryTime).toISOString()],
  ['exit_time_utc', (t) => new Date(t.exitTime).toISOString()],
  ['hold_seconds', (t) => (t.exitTime - t.entryTime) / 1000],
  ['quantity', (t) => t.qty],
  ['size_quote', (t) => t.notional],
  ['entry_price', (t) => t.entryPrice],
  ['exit_price', (t) => t.exitPrice],
  ['exit_reason', (t) => t.exitReason],
  ['fees', (t) => t.fees],
  ['funding', (t) => t.funding],
  ['net_profit', (t) => t.netPnl],
  ['net_profit_percent', (t) => t.netPercent],
  ['best_move_percent', (t) => t.bestPercent],
  ['worst_move_percent', (t) => t.worstPercent],
];

/** Long decimals from floating-point arithmetic only distract in a spreadsheet. */
const cell = (value: string | number) =>
  typeof value === 'number' ? String(Number(value.toPrecision(12))) : value;

export function tradesToCsv(trades: readonly SimTrade[]): string {
  const lines = [COLUMNS.map(([name]) => name).join(',')];
  for (const trade of trades) lines.push(COLUMNS.map(([, read]) => cell(read(trade))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
