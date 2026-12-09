import { Download, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  EXCHANGES,
  type DataReport,
  type ExitStat,
  type FilterStat,
  type RunRecord,
  type RunResult,
  type RunSummary,
  type SimTrade,
} from '../../shared/types.ts';
import { TimeChart, type Series } from '../charts/TimeChart.tsx';
import { Button, Confirm, Empty, IconButton, Profit, Tabs } from '../components/ui.tsx';
import { api, messageOf } from '../lib/api.ts';
import {
  compact,
  duration,
  formatPeriod,
  money,
  number,
  percent,
  plural,
  signedMoney,
  signedPercent,
} from '../lib/format.ts';
import { CheckPanel } from './CheckView.tsx';
import { EXIT_LABELS } from './options.ts';
import { SymbolsTable, TradesTable } from './ResultTables.tsx';
import { TradeDialog } from './TradeDialog.tsx';

interface ResultViewProps {
  run: RunRecord;
  onReuse: (run: RunRecord) => void;
  onDelete: (run: RunRecord) => void;
}

/** Loads the stored result of a finished test and shows it. */
export function ResultView({ run, onReuse, onDelete }: ResultViewProps) {
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.runResult(run.id).then(
      (value) => current && setResult(value),
      (problem: unknown) => current && setError(messageOf(problem)),
    );
    return () => {
      current = false;
    };
  }, [run.id]);

  return (
    <article className="result">
      <ResultHeader run={run} onReuse={onReuse} onDelete={onDelete} />
      {error && <Empty title="The result could not be loaded">{<p>{error}</p>}</Empty>}
      {!error && !result && <div className="skeleton" aria-label="Loading the result" />}
      {result && <ResultBody run={run} result={result} />}
    </article>
  );
}

function ResultHeader({ run, onReuse, onDelete }: ResultViewProps) {
  const [confirming, setConfirming] = useState(false);
  const { strategy, exchange } = run.request;
  return (
    <header className="result-head">
      <div>
        <h1>{strategy.general.name}</h1>
        <p>
          {EXCHANGES[exchange].label}, {formatPeriod(run.from, run.to)} (
          {duration(run.to - run.from)})
        </p>
      </div>
      <div className="actions">
        <Button icon={<RotateCcw size={15} aria-hidden />} onClick={() => onReuse(run)}>
          Use these settings
        </Button>
        <a className="button button-secondary button-normal" href={api.csvUrl(run.id)} download>
          <Download size={15} aria-hidden />
          Export CSV
        </a>
        <IconButton label="Delete this test" onClick={() => setConfirming(true)}>
          <Trash2 size={16} aria-hidden />
        </IconButton>
      </div>
      {confirming && (
        <Confirm
          title="Delete this test?"
          action="Delete"
          onConfirm={() => onDelete(run)}
          onClose={() => setConfirming(false)}
        >
          The result and its trades are removed for good. Downloaded market data stays.
        </Confirm>
      )}
    </header>
  );
}

type View = 'trades' | 'markets' | 'filters' | 'data';

function ResultBody({ run, result }: { run: RunRecord; result: RunResult }) {
  const { summary, trades, symbols, filters, exits, data, warnings } = result;
  const [view, setView] = useState<View>(
    summary.trades + summary.openTrades > 0 ? 'trades' : 'filters',
  );
  const [selected, setSelected] = useState<SimTrade | null>(null);

  const equity = useMemo<Series[]>(
    () => [
      {
        label: 'Net profit',
        tone: 'main',
        step: true,
        area: true,
        points: [...result.equity, [run.to, result.equity.at(-1)?.[1] ?? 0]],
      },
    ],
    [result.equity, run.to],
  );

  return (
    <>
      {warnings.length > 0 && (
        <div className="callout callout-warning" role="note">
          <TriangleAlert size={16} aria-hidden />
          <ul>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {result.check && (
        <CheckPanel run={run} check={result.check} trades={trades} currency={summary.currency} />
      )}
      <Headline summary={summary} filters={filters} />
      {summary.trades > 0 && (
        <div className="panels">
          <section className="panel">
            <h2>Net profit over time</h2>
            <TimeChart
              label={`Net profit over time, ending at ${signedMoney(summary.netProfit)} ${summary.currency}`}
              height={236}
              domain={[run.from, run.to]}
              series={equity}
              baseline={0}
              formatValue={signedMoney}
            />
          </section>
          <section className="panel">
            <h2>How trades ended</h2>
            <Exits exits={exits} />
          </section>
        </div>
      )}
      <section className="panel panel-flush">
        <Tabs
          label="Result details"
          value={view}
          onChange={setView}
          tabs={[
            { value: 'trades', label: 'Trades', count: trades.length },
            { value: 'markets', label: 'Markets', count: summary.marketsTested },
            { value: 'filters', label: 'Why it waited' },
            { value: 'data', label: 'Test data' },
          ]}
        />
        <div role="tabpanel" className="tabpanel">
          {view === 'trades' && <TradesTable trades={trades} onSelect={setSelected} />}
          {view === 'markets' && <SymbolsTable symbols={symbols} />}
          {view === 'filters' && <Filters filters={filters} markets={summary.marketsTested} />}
          {view === 'data' && <DataTab data={data} />}
        </div>
      </section>
      {selected && (
        <TradeDialog
          runId={run.id}
          trades={trades}
          trade={selected}
          currency={summary.currency}
          onSelect={setSelected}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

// --- headline ------------------------------------------------------------------------------------

/** Share of the time, in percent, in which an order was allowed to wait. */
const allowedShare = (filters: FilterStat[]) =>
  Math.max(
    0,
    filters.reduce((rest, filter) => rest - filter.blockedPercent, 100),
  );

function Headline({ summary, filters }: { summary: RunSummary; filters: FilterStat[] }) {
  const { currency: unit, trades, wins, losses } = summary;
  if (trades === 0) {
    const [strictest] = filters;
    const advice =
      strictest && allowedShare(filters) < 0.05
        ? `Your settings never allowed an order in this period. What stopped it most: ${strictest.label}.`
        : 'No price move reached an order in this period. See below which filters held it back, try a smaller distance, or choose a livelier period.';
    return (
      <div className="panel headline-empty">
        <h2>No trade was completed</h2>
        <p>
          {summary.openTrades > 0
            ? `${plural(summary.openTrades, 'position')} opened and still running at the end, currently at ${signedMoney(summary.openPnl)} ${unit}.`
            : advice}
        </p>
      </div>
    );
  }
  return (
    <div className="panel headline">
      <div className="hero">
        <span>Net profit</span>
        <strong>
          <Profit value={summary.netProfit} text={signedMoney(summary.netProfit)} /> <em>{unit}</em>
        </strong>
        <small>
          {signedPercent(summary.netProfitPercent)} of the balance, after {money(summary.fees)}{' '}
          {unit} fees
          {Math.abs(summary.funding) > 0.0005 && ` and ${signedMoney(-summary.funding)} funding`}
        </small>
      </div>
      <div className="record">
        <div className="record-text">
          <span>
            <b className="num gain">{number(wins, 0)}</b> successful
          </span>
          <span>
            <b className="num loss">{number(losses, 0)}</b> not
          </span>
          <span>
            <b className="num">{percent(summary.winRate, 1)}</b> win rate
          </span>
        </div>
        <div className="record-bar" aria-hidden>
          {wins > 0 && <i className="gain" style={{ flexGrow: wins }} />}
          {losses > 0 && <i className="loss" style={{ flexGrow: losses }} />}
        </div>
        {summary.openTrades > 0 && (
          <small>
            {plural(summary.openTrades, 'more position')} still open at the end (
            {signedMoney(summary.openPnl)} {unit}, not counted)
          </small>
        )}
      </div>
      <dl className="figures">
        <Figure label="Profit factor">
          {summary.profitFactor === null ? 'No losses' : number(summary.profitFactor)}
        </Figure>
        <Figure label="Max drawdown">
          {money(summary.maxDrawdown)} <small>{percent(summary.maxDrawdownPercent)}</small>
        </Figure>
        <Figure label="Average per trade">
          <Profit value={summary.expectancy} text={signedMoney(summary.expectancy)} />
        </Figure>
        <Figure label="Average win / loss">
          {signedMoney(summary.averageWin)} / {signedMoney(summary.averageLoss)}
        </Figure>
        <Figure label="Best / worst">
          {signedMoney(summary.bestTrade)} / {signedMoney(summary.worstTrade)}
        </Figure>
        <Figure label="Longest losing streak">
          {plural(summary.longestLosingStreak, 'trade')}
        </Figure>
        <Figure label="Average time in trade">{duration(summary.averageHoldMs)}</Figure>
        <Figure label="Markets traded">
          {summary.marketsTraded} of {summary.marketsTested}
        </Figure>
      </dl>
    </div>
  );
}

const Figure = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd className="num">{children}</dd>
  </div>
);

// --- exits, filters, data ------------------------------------------------------------------------

function Exits({ exits }: { exits: ExitStat[] }) {
  const most = Math.max(...exits.map((exit) => exit.trades));
  return (
    <ul className="exits">
      {exits.map((exit) => (
        <li key={exit.reason}>
          <span>{EXIT_LABELS[exit.reason]}</span>
          <span className="num">{plural(exit.trades, 'trade')}</span>
          <div className="bar" aria-hidden>
            <i style={{ width: `${(exit.trades / most) * 100}%` }} />
          </div>
          <Profit value={exit.netProfit} text={signedMoney(exit.netProfit)} />
        </li>
      ))}
    </ul>
  );
}

function Filters({ filters, markets }: { filters: FilterStat[]; markets: number }) {
  if (filters.length === 0) {
    return (
      <Empty title="Nothing was held back">
        <p>Every market passed all filters for the whole test.</p>
      </Empty>
    );
  }
  return (
    <div className="waiting">
      <p>
        An order was allowed {percent(allowedShare(filters), 1)} of the time, across all markets.
        When several filters said no, the first one is counted.
      </p>
      <ul>
        {filters.map((filter) => (
          <li key={filter.id}>
            <span>{filter.label}</span>
            <div className="bar" aria-hidden>
              <i style={{ width: `${filter.blockedPercent}%` }} />
            </div>
            <span className="num">
              {filter.blockedPercent < 0.1 ? '<0.1%' : percent(filter.blockedPercent, 1)}
            </span>
            <small>
              {filter.markets} of {plural(markets, 'market')}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DataTab({ data }: { data: DataReport }) {
  const share = data.marketMinutes > 0 ? (data.replayedMinutes / data.marketMinutes) * 100 : 0;
  return (
    <dl className="facts">
      <Figure label="Trades from">{EXCHANGES[data.tradeSource].label}</Figure>
      <Figure label="Trades replayed">{number(data.ticksProcessed, 0)}</Figure>
      <Figure label="Replayed trade by trade">
        {percent(share, share < 10 ? 1 : 0)} of the time
      </Figure>
      <Figure label="Orders placed">{compact(data.orderPlacements)}</Figure>
      <Figure label="Orders moved">{compact(data.orderMoves)}</Figure>
      <Figure label="Busiest minute">
        {plural(data.peakOrderRequestsPerMinute, 'order request')}
      </Figure>
      {share < 99.5 && (
        <p>
          The rest of the time no price move was large enough to reach an order, so those trades
          were not needed. Orders placed and moved only count the replayed part.
        </p>
      )}
    </dl>
  );
}
