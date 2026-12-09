import { ArrowDown, ArrowUp } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { SimTrade, SymbolStats } from '../../shared/types.ts';
import { Button, Empty, Profit, Segmented, useLimit } from '../components/ui.tsx';
import {
  duration,
  formatDate,
  formatSeconds,
  money,
  number,
  percent,
  price,
  signedMoney,
  signedPercent,
} from '../lib/format.ts';
import { EXIT_LABELS } from './options.ts';

export interface Column<T> {
  id: string;
  label: string;
  /** Text columns start ascending, numbers start with the largest. */
  value: (row: T) => number | string;
  render: (row: T) => ReactNode;
  numeric?: boolean;
}

interface SortState {
  id: string;
  descending: boolean;
}

interface DataTableProps<T> {
  label: string;
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string | number;
  initial: SortState;
  onSelect?: (row: T) => void;
  selectLabel?: (row: T) => string;
}

const PAGE = 100;

export function DataTable<T>(props: DataTableProps<T>) {
  const { label, rows, columns, rowKey, initial, onSelect, selectLabel } = props;
  const [sort, setSort] = useState(initial);
  const [limit, showMore] = useLimit(PAGE);
  const sorted = useMemo(() => {
    const column = columns.find((item) => item.id === sort.id) ?? columns[0]!;
    const direction = sort.descending ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = column.value(a);
      const y = column.value(b);
      return direction * (x < y ? -1 : x > y ? 1 : 0);
    });
  }, [rows, columns, sort]);

  return (
    <>
      <div className="table-wrap">
        <table aria-label={label}>
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort.id === column.id;
                const Arrow = sort.descending ? ArrowDown : ArrowUp;
                return (
                  <th
                    key={column.id}
                    className={column.numeric ? 'right' : undefined}
                    aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSort({
                          id: column.id,
                          descending: active ? !sort.descending : Boolean(column.numeric),
                        })
                      }
                    >
                      {column.label}
                      {active && <Arrow size={12} aria-hidden />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, limit).map((row) => (
              <tr
                key={rowKey(row)}
                {...(onSelect && {
                  className: 'clickable',
                  tabIndex: 0,
                  'aria-label': selectLabel?.(row),
                  onClick: () => onSelect(row),
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    onSelect(row);
                  },
                })}
              >
                {columns.map((column) => (
                  <td key={column.id} className={column.numeric ? 'right num' : undefined}>
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > limit && (
        <div className="more">
          <Button size="small" onClick={showMore}>
            Show {number(Math.min(PAGE, sorted.length - limit), 0)} more
          </Button>
          <span>
            {number(limit, 0)} of {number(sorted.length, 0)}
          </span>
        </div>
      )}
    </>
  );
}

// --- trades --------------------------------------------------------------------------------------

const TRADE_COLUMNS: Column<SimTrade>[] = [
  {
    id: 'entry',
    label: 'Entry',
    value: (t) => t.entryTime,
    render: (t) => (
      <span className="num">
        <span className="muted">{formatDate(t.entryTime)}</span> {formatSeconds(t.entryTime)}
      </span>
    ),
  },
  { id: 'symbol', label: 'Market', value: (t) => t.symbol, render: (t) => <b>{t.symbol}</b> },
  {
    id: 'hold',
    label: 'Held',
    value: (t) => t.exitTime - t.entryTime,
    render: (t) => duration(t.exitTime - t.entryTime),
    numeric: true,
  },
  {
    id: 'size',
    label: 'Size',
    value: (t) => t.notional,
    render: (t) => money(t.notional),
    numeric: true,
  },
  {
    id: 'entryPrice',
    label: 'Entry price',
    value: (t) => t.entryPrice,
    render: (t) => price(t.entryPrice),
    numeric: true,
  },
  {
    id: 'exitPrice',
    label: 'Exit price',
    value: (t) => t.exitPrice,
    render: (t) => price(t.exitPrice),
    numeric: true,
  },
  {
    id: 'reason',
    label: 'Ended by',
    value: (t) => EXIT_LABELS[t.exitReason],
    render: (t) => EXIT_LABELS[t.exitReason],
  },
  {
    id: 'percent',
    label: 'Net %',
    value: (t) => t.netPercent,
    render: (t) => <Profit value={t.netPercent} text={signedPercent(t.netPercent)} />,
    numeric: true,
  },
  {
    id: 'profit',
    label: 'Net profit',
    value: (t) => t.netPnl,
    render: (t) => <Profit value={t.netPnl} text={signedMoney(t.netPnl)} />,
    numeric: true,
  },
];

type Outcome = 'all' | 'wins' | 'losses';

interface TradesTableProps {
  trades: readonly SimTrade[];
  onSelect: (trade: SimTrade) => void;
}

export function TradesTable({ trades, onSelect }: TradesTableProps) {
  const [outcome, setOutcome] = useState<Outcome>('all');
  const [search, setSearch] = useState('');
  const rows = useMemo(() => {
    const query = search.trim().toUpperCase();
    return trades.filter(
      (trade) =>
        (outcome === 'all' || trade.netPnl > 0 === (outcome === 'wins')) &&
        trade.symbol.includes(query),
    );
  }, [trades, outcome, search]);

  if (trades.length === 0) {
    return (
      <Empty title="No trades">
        <p>“Why it waited” shows what held the orders back.</p>
      </Empty>
    );
  }
  return (
    <>
      <div className="table-tools">
        <Segmented
          label="Outcome"
          value={outcome}
          options={[
            { value: 'all', label: 'All' },
            { value: 'wins', label: 'Successful' },
            { value: 'losses', label: 'Not successful' },
          ]}
          onChange={setOutcome}
        />
        <input
          className="input"
          type="search"
          aria-label="Search market"
          placeholder="Search market"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <small>Open a trade to see its chart.</small>
      </div>
      {rows.length === 0 ? (
        <Empty title="No trade matches" />
      ) : (
        <DataTable
          label="Trades"
          rows={rows}
          columns={TRADE_COLUMNS}
          rowKey={(trade) => trade.id}
          initial={{ id: 'entry', descending: false }}
          onSelect={onSelect}
          selectLabel={(trade) => `${trade.symbol}, ${signedMoney(trade.netPnl)}, show chart`}
        />
      )}
    </>
  );
}

// --- markets -------------------------------------------------------------------------------------

const SYMBOL_COLUMNS: Column<SymbolStats>[] = [
  { id: 'symbol', label: 'Market', value: (s) => s.symbol, render: (s) => <b>{s.symbol}</b> },
  {
    id: 'trades',
    label: 'Trades',
    value: (s) => s.trades,
    render: (s) => number(s.trades, 0),
    numeric: true,
  },
  {
    id: 'wins',
    label: 'Successful',
    value: (s) => s.wins,
    render: (s) => number(s.wins, 0),
    numeric: true,
  },
  {
    id: 'losses',
    label: 'Not successful',
    value: (s) => s.losses,
    render: (s) => number(s.losses, 0),
    numeric: true,
  },
  {
    id: 'rate',
    label: 'Win rate',
    value: (s) => (s.trades > 0 ? s.winRate : -1),
    render: (s) => (s.trades > 0 ? percent(s.winRate, 1) : '–'),
    numeric: true,
  },
  {
    id: 'active',
    label: 'Order allowed',
    value: (s) => s.activePercent,
    render: (s) => percent(s.activePercent, 1),
    numeric: true,
  },
  {
    id: 'profit',
    label: 'Net profit',
    value: (s) => s.netProfit,
    render: (s) =>
      s.trades > 0 ? <Profit value={s.netProfit} text={signedMoney(s.netProfit)} /> : '–',
    numeric: true,
  },
];

export const SymbolsTable = ({ symbols }: { symbols: readonly SymbolStats[] }) => (
  <DataTable
    label="Markets"
    rows={symbols}
    columns={SYMBOL_COLUMNS}
    rowKey={(row) => row.symbol}
    initial={{ id: 'trades', descending: true }}
  />
);
