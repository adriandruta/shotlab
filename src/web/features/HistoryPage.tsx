import { GitCompareArrows, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { EXCHANGES, type RunRecord, type RunSummary } from '../../shared/types.ts';
import { Button, Confirm, Dialog, Empty, IconButton, Profit } from '../components/ui.tsx';
import {
  duration,
  formatDateTime,
  formatPeriod,
  money,
  number,
  percent,
  plural,
  signedMoney,
} from '../lib/format.ts';
import { navigate } from '../lib/hooks.ts';
import { settingDifferences } from './compare.ts';

const MAX_COMPARE = 4;
const STATUS = {
  queued: 'Waiting',
  running: 'Running',
  done: 'Done',
  failed: 'Stopped',
  cancelled: 'Cancelled',
};

interface HistoryPageProps {
  runs: RunRecord[];
  onDelete: (run: RunRecord) => void;
}

export function HistoryPage({ runs, onDelete }: HistoryPageProps) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState<RunRecord | null>(null);
  const selected = runs.filter((run) => chosen.includes(run.id) && run.summary);

  if (runs.length === 0) {
    return (
      <Empty title="No tests yet">
        <p>Every test you run is kept here, so you can come back to it and compare settings.</p>
      </Empty>
    );
  }
  const toggle = (id: string) =>
    setChosen((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>History</h1>
          <p>Tick two to four finished tests to compare them.</p>
        </div>
        <Button
          variant="primary"
          icon={<GitCompareArrows size={15} aria-hidden />}
          disabled={selected.length < 2}
          onClick={() => setComparing(true)}
        >
          Compare {selected.length >= 2 ? selected.length : ''}
        </Button>
      </header>
      <div className="panel panel-flush table-wrap">
        <table aria-label="Tests">
          <thead>
            <tr>
              <th className="narrow" aria-label="Compare" />
              <th>Settings</th>
              <th>Period</th>
              <th className="right">Trades</th>
              <th className="right">Win rate</th>
              <th className="right">Profit factor</th>
              <th className="right">Net profit</th>
              <th className="narrow" aria-label="Delete" />
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => {
              const { summary } = run;
              const { name } = run.request.strategy.general;
              const isChosen = chosen.includes(run.id);
              return (
                <tr key={run.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Compare ${name} from ${formatDateTime(run.createdAt)}`}
                      checked={isChosen}
                      disabled={!summary || (!isChosen && selected.length >= MAX_COMPARE)}
                      onChange={() => toggle(run.id)}
                    />
                  </td>
                  <td>
                    <a href={`#/test/${run.id}`}>{name}</a>
                    <small>Run {formatDateTime(run.createdAt)}</small>
                  </td>
                  <td>
                    {formatPeriod(run.from, run.to)}
                    <small>
                      {EXCHANGES[run.request.exchange].label}, {duration(run.to - run.from)}
                    </small>
                  </td>
                  {summary ? (
                    <>
                      <td className="right num">{number(summary.trades, 0)}</td>
                      <td className="right num">
                        {summary.trades > 0 ? percent(summary.winRate, 1) : '–'}
                      </td>
                      <td className="right num">{profitFactor(summary)}</td>
                      <td className="right">
                        <Profit value={summary.netProfit} text={signedMoney(summary.netProfit)} />{' '}
                        <small className="inline">{summary.currency}</small>
                      </td>
                    </>
                  ) : (
                    <td className="right" colSpan={4}>
                      <span className="status" data-status={run.status}>
                        {STATUS[run.status]}
                      </span>
                    </td>
                  )}
                  <td>
                    <IconButton
                      label={`Delete ${name} from ${formatDateTime(run.createdAt)}`}
                      onClick={() => setDeleting(run)}
                    >
                      <Trash2 size={15} aria-hidden />
                    </IconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {comparing && selected.length >= 2 && (
        <CompareDialog runs={selected} onClose={() => setComparing(false)} />
      )}
      {deleting && (
        <Confirm
          title="Delete this test?"
          action="Delete"
          onConfirm={() => onDelete(deleting)}
          onClose={() => setDeleting(null)}
        >
          The result and its trades are removed for good. Downloaded market data stays.
        </Confirm>
      )}
    </section>
  );
}

const profitFactor = ({ trades, profitFactor: value }: RunSummary) =>
  trades === 0 ? '–' : value === null ? 'No losses' : number(value);

interface Metric {
  label: string;
  /** Higher is better unless stated otherwise; null has no ranking. */
  rank: ((summary: RunSummary) => number) | null;
  render: (summary: RunSummary) => ReactNode;
}

const METRICS: Metric[] = [
  {
    label: 'Net profit',
    rank: (s) => s.netProfit,
    render: (s) => <Profit value={s.netProfit} text={signedMoney(s.netProfit)} />,
  },
  { label: 'Trades', rank: null, render: (s) => number(s.trades, 0) },
  { label: 'Successful', rank: null, render: (s) => number(s.wins, 0) },
  { label: 'Not successful', rank: null, render: (s) => number(s.losses, 0) },
  {
    label: 'Win rate',
    rank: (s) => (s.trades > 0 ? s.winRate : -1),
    render: (s) => (s.trades > 0 ? percent(s.winRate, 1) : '–'),
  },
  {
    label: 'Profit factor',
    rank: (s) => (s.trades > 0 ? (s.profitFactor ?? Infinity) : -1),
    render: profitFactor,
  },
  {
    label: 'Average per trade',
    rank: (s) => s.expectancy,
    render: (s) => <Profit value={s.expectancy} text={signedMoney(s.expectancy)} />,
  },
  { label: 'Max drawdown', rank: (s) => -s.maxDrawdown, render: (s) => money(s.maxDrawdown) },
  { label: 'Fees', rank: null, render: (s) => money(s.fees) },
  { label: 'Average time in trade', rank: null, render: (s) => duration(s.averageHoldMs) },
];

function CompareDialog({ runs, onClose }: { runs: RunRecord[]; onClose: () => void }) {
  const differences = settingDifferences(runs);
  const samePeriod = runs.every((run) => run.from === runs[0]!.from && run.to === runs[0]!.to);
  return (
    <Dialog title={`Compare ${plural(runs.length, 'test')}`} onClose={onClose} wide>
      {!samePeriod && (
        <p className="callout callout-warning">
          These tests cover different periods, so part of the difference comes from the market. Use
          a custom period to repeat a test on exactly the same time.
        </p>
      )}
      <div className="table-wrap">
        <table className="compare" aria-label="Comparison">
          <thead>
            <tr>
              <th>Result</th>
              {runs.map((run) => (
                <th key={run.id}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onClose();
                      navigate(`test/${run.id}`);
                    }}
                  >
                    {run.request.strategy.general.name}
                  </button>
                  <small>{formatPeriod(run.from, run.to)}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {METRICS.map(({ label, rank, render }) => {
              const ranks = rank ? runs.map((run) => rank(run.summary!)) : [];
              const best = Math.max(...ranks);
              const decided = ranks.some((value) => value !== best);
              return (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {runs.map((run, index) => (
                    <td key={run.id} className="num">
                      {render(run.summary!)}
                      {decided && ranks[index] === best && <small className="best">Best</small>}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          <thead>
            <tr>
              <th colSpan={runs.length + 1}>
                {differences.length > 0 ? 'Settings that differ' : 'All settings are the same'}
              </th>
            </tr>
          </thead>
          <tbody>
            {differences.map((item) => (
              <tr key={item.path}>
                <th scope="row">{item.label}</th>
                {item.values.map((value, index) => (
                  <td key={runs[index]!.id}>{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
