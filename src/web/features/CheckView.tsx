import { CircleCheck, CircleHelp, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CHECK_REASONS,
  EXIT_GROUP_LABELS,
  type CheckResult,
  type CheckRow,
  type CheckRowKind,
} from '../../shared/check.ts';
import type { RunRecord, SimTrade, TickWindow } from '../../shared/types.ts';
import { TimeChart, type Marker, type Series } from '../charts/TimeChart.tsx';
import { Dialog, Empty, Profit, Segmented } from '../components/ui.tsx';
import { api, messageOf } from '../lib/api.ts';
import { offsetLabel } from '../lib/check.ts';
import {
  formatDate,
  formatMillis,
  formatSeconds,
  number,
  percent,
  plural,
  price,
  signedMoney,
  signedPercent,
} from '../lib/format.ts';
import { DataTable, type Column } from './ResultTables.tsx';
import { EXIT_LABELS } from './options.ts';

const KIND_LABELS: Record<CheckRowKind, string> = {
  matched: 'Both',
  missed: 'Missed',
  extra: 'Extra',
};

type Filter = 'all' | 'differences' | CheckRowKind;

interface CheckPanelProps {
  run: RunRecord;
  check: CheckResult;
  trades: SimTrade[];
  currency: string;
}

/** How the test compares with the real trades of the report. */
export function CheckPanel({ run, check, trades, currency }: CheckPanelProps) {
  const { summary } = check;
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<number | null>(null);
  const simById = useMemo(() => new Map(trades.map((trade) => [trade.id, trade])), [trades]);
  const indexed = useMemo(() => check.rows.map((row, index) => ({ row, index })), [check.rows]);
  const shown = indexed.filter(({ row }) =>
    filter === 'all'
      ? true
      : filter === 'differences'
        ? row.kind !== 'matched' || row.notes.length > 0
        : row.kind === filter,
  );
  const differences = indexed.filter(
    ({ row }) => row.kind !== 'matched' || row.notes.length > 0,
  ).length;
  const columns = useMemo(() => checkColumns(simById), [simById]);

  return (
    <section className="panel check-panel" aria-label="Comparison with real trades">
      <header className="check-head">
        <div>
          <h2>Compared with real trades</h2>
          <p className="muted">
            {check.algorithm} from {check.fileName}, report times in{' '}
            {offsetLabel(check.timeOffsetMinutes)}
            {check.leftOut > 0 && `, ${plural(check.leftOut, 'other row')} left out`}
          </p>
        </div>
      </header>
      <p className="check-hero">
        ShotLab made <b>{number(summary.matched, 0)}</b> of the bot’s{' '}
        <b>{plural(summary.realTrades, 'trade')}</b>
        {summary.extra > 0 && (
          <>
            , and <b>{number(summary.extra, 0)}</b> {summary.extra === 1 ? 'trade' : 'trades'} the
            bot did not make
          </>
        )}
        .
      </p>
      <Verdict check={check} />
      <dl className="figures check-figures">
        <Figure label={`Real profit, ${currency}`}>
          <Profit value={summary.realProfit} text={signedMoney(summary.realProfit)} />
        </Figure>
        <Figure label={`ShotLab profit, ${currency}`}>
          <Profit value={summary.simProfit} text={signedMoney(summary.simProfit)} />
        </Figure>
        <Figure label="Same trades, real">
          <Profit value={summary.matchedRealProfit} text={signedMoney(summary.matchedRealProfit)} />
        </Figure>
        <Figure label="Same trades, ShotLab">
          <Profit value={summary.matchedSimProfit} text={signedMoney(summary.matchedSimProfit)} />
        </Figure>
        <Figure label="ShotLab per trade">{summary.matched > 0 ? gapFigure(summary) : '–'}</Figure>
        <Figure label="Closed the same way">
          {summary.matched > 0 ? `${summary.sameExit} of ${summary.matched}` : '–'}
        </Figure>
        <Figure label="ShotLab’s entry price">
          {summary.matched > 0 ? entryGapText(summary.averageEntryPriceGap) : '–'}
        </Figure>
        <Figure label="ShotLab’s entry time">
          {summary.matched > 0 ? timeGapText(summary.medianEntryGapMs) : '–'}
        </Figure>
      </dl>
      {check.reasons.length > 0 && (
        <div className="check-reasons">
          <h3>Why trades differ</h3>
          <ul>
            {check.reasons.map((reason) => (
              <li key={reason.id}>
                <span>{reason.label}</span>
                <span className="num">
                  {[
                    reason.missed > 0 && `${reason.missed} missed`,
                    reason.extra > 0 && `${reason.extra} extra`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="check-table-head">
        <h3>Trade by trade</h3>
        <Segmented
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All ${check.rows.length}` },
            { value: 'differences', label: `Differences ${differences}` },
            { value: 'missed', label: `Missed ${summary.missed}` },
            { value: 'extra', label: `Extra ${summary.extra}` },
          ]}
        />
      </div>
      {shown.length === 0 ? (
        <Empty title="Nothing to show">
          <p>No trade falls under this choice.</p>
        </Empty>
      ) : (
        <DataTable
          label="Real and simulated trades"
          rows={shown}
          columns={columns}
          rowKey={({ index }) => index}
          initial={{ id: 'time', descending: false }}
          onSelect={({ index }) => setSelected(index)}
          selectLabel={({ row }) =>
            `${KIND_LABELS[row.kind]} trade on ${row.symbol} at ${formatSeconds(row.time)}`
          }
        />
      )}
      <p className="note">
        Trades count as the same when they are on the same market and side and started at most{' '}
        {check.windowMs / 1000} s apart. Real times have whole seconds only. Times are shown in your
        computer’s time zone.
      </p>
      {selected !== null && check.rows[selected] && (
        <CheckDialog
          runId={run.id}
          rows={check.rows}
          index={selected}
          simById={simById}
          currency={currency}
          onSelect={setSelected}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}

/** "between −0.22% and +0.33%", or nothing for checks made before the range existed. */
function rangeText(summary: CheckResult['summary']): string {
  const range = summary.gapRange;
  return range ? `between ${signedPercent(range.low)} and ${signedPercent(range.high)}` : '';
}

function Verdict({ check }: { check: CheckResult }) {
  const { summary } = check;
  const gap = signedPercent(summary.averagePercentGap);
  const range = rangeText(summary);
  const likely = range ? ` The true difference very likely lies ${range} per trade.` : '';
  const content = {
    close: {
      tone: 'good',
      Icon: CircleCheck,
      title: 'Close to real',
      text: `On the trades both made, ShotLab's result differed by ${gap} per trade on average.${likely}`,
    },
    hopeful: {
      tone: 'warning',
      Icon: TriangleAlert,
      title: 'ShotLab looks too hopeful',
      text: `On the trades both made, ShotLab's result was ${gap} per trade better than real on average.${likely} Expect less than its tests show.`,
    },
    gloomy: {
      tone: 'warning',
      Icon: TriangleAlert,
      title: 'ShotLab looks too gloomy',
      text: `On the trades both made, ShotLab's result was ${gap} per trade worse than real on average.${likely}`,
    },
    unsure: {
      tone: 'neutral',
      Icon: CircleHelp,
      title: 'No clear lean yet',
      text: range
        ? `On the trades both made, ShotLab averaged ${gap} per trade against real, but with these trades the true difference could lie anywhere ${range}. A report with more trades narrows this down.`
        : 'A single common trade cannot show whether ShotLab leans one way. A report with more trades can.',
    },
    unknown: {
      tone: 'warning',
      Icon: CircleHelp,
      title: 'Nothing to compare',
      text: 'ShotLab made none of the real trades, so their results cannot be compared. The reasons below say why.',
    },
  }[summary.verdict];
  // Checks made before the range existed still get a word of caution.
  const few = summary.gapRange === undefined && summary.matched > 0 && summary.matched < 10;
  return (
    <p className="verdict" data-tone={content.tone}>
      <content.Icon size={17} aria-hidden />
      <span>
        <b>{content.title}.</b> {content.text}
        {few && ` With ${plural(summary.matched, 'trade')} this is only a first impression.`}
      </span>
    </p>
  );
}

const Figure = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd className="num">{children}</dd>
  </div>
);

function gapFigure(summary: CheckResult['summary']): ReactNode {
  const range = summary.gapRange;
  return (
    <>
      {signedPercent(summary.averagePercentGap)}
      {range && (
        <small>
          {' '}
          {signedPercent(range.low)} to {signedPercent(range.high)}
        </small>
      )}
    </>
  );
}

function entryGapText(gap: number): ReactNode {
  if (Math.abs(gap) < 0.005) return 'same';
  return (
    <>
      {percent(Math.abs(gap), 2)} <small>{gap > 0 ? 'better' : 'worse'}</small>
    </>
  );
}

function timeGapText(ms: number): ReactNode {
  if (Math.abs(ms) < 1000) return '< 1 s';
  return (
    <>
      {number(Math.abs(ms) / 1000, 1)} s <small>{ms > 0 ? 'later' : 'earlier'}</small>
    </>
  );
}

// --- table ---------------------------------------------------------------------------------------

interface IndexedRow {
  row: CheckRow;
  index: number;
}

function checkColumns(simById: Map<number, SimTrade>): Column<IndexedRow>[] {
  const simOf = (row: CheckRow) => (row.simId === null ? undefined : simById.get(row.simId));
  return [
    {
      id: 'time',
      label: 'Entry',
      value: ({ row }) => row.time,
      render: ({ row }) => (
        <span className="num">
          <span className="muted">{formatDate(row.time)}</span> {formatSeconds(row.time)}
        </span>
      ),
    },
    {
      id: 'symbol',
      label: 'Market',
      value: ({ row }) => row.symbol,
      render: ({ row }) => row.symbol,
    },
    {
      id: 'kind',
      label: 'Made by',
      value: ({ row }) => row.kind,
      render: ({ row }) => (
        <span className="check-kind" data-kind={row.kind}>
          {row.kind === 'matched' ? 'Both' : row.kind === 'missed' ? 'Only real' : 'Only ShotLab'}
        </span>
      ),
    },
    {
      id: 'real',
      label: 'Real',
      numeric: true,
      value: ({ row }) => row.real?.netPercent ?? -Infinity,
      render: ({ row }) =>
        row.real ? (
          <span>
            <Profit value={row.real.netPercent} text={signedPercent(row.real.netPercent)} />{' '}
            <small className="muted">{row.real.exitCode || EXIT_GROUP_LABELS[row.real.exit]}</small>
          </span>
        ) : (
          <span className="muted">–</span>
        ),
    },
    {
      id: 'sim',
      label: 'ShotLab',
      numeric: true,
      value: ({ row }) => simOf(row)?.netPercent ?? -Infinity,
      render: ({ row }) => {
        const sim = simOf(row);
        return sim ? (
          <span>
            <Profit value={sim.netPercent} text={signedPercent(sim.netPercent)} />{' '}
            <small className="muted">{EXIT_LABELS[sim.exitReason]}</small>
          </span>
        ) : (
          <span className="muted">–</span>
        );
      },
    },
    {
      id: 'why',
      label: 'Difference',
      value: ({ row }) => row.reason?.id ?? (row.notes.length > 0 ? 'z' : ''),
      render: ({ row }) => {
        if (row.reason) {
          return (
            <span className="check-why">
              {row.reason.likely ? 'Probably: ' : ''}
              {reasonLabel(row)}
            </span>
          );
        }
        if (row.notes.length === 0) return <span className="muted">Practically the same</span>;
        return <span className="check-why">{row.notes[0]}</span>;
      },
    },
  ];
}

function reasonLabel(row: CheckRow): string {
  const text = row.reason?.text ?? '';
  const first = text.split(/(?<=\.)\s/)[0] ?? text;
  return first.length > 90 ? `${first.slice(0, 88)}…` : first;
}

// --- one trade -----------------------------------------------------------------------------------

interface CheckDialogProps {
  runId: string;
  rows: CheckRow[];
  index: number;
  simById: Map<number, SimTrade>;
  currency: string;
  onSelect: (index: number) => void;
  onClose: () => void;
}

function CheckDialog({
  runId,
  rows,
  index,
  simById,
  currency,
  onSelect,
  onClose,
}: CheckDialogProps) {
  const row = rows[index]!;
  const sim = row.simId === null ? undefined : simById.get(row.simId);
  const { real } = row;
  const title = `${row.symbol}, ${row.kind === 'matched' ? 'made by both' : row.kind === 'missed' ? 'made only by the real bot' : 'made only by ShotLab'}`;
  return (
    <Dialog
      wide
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="button button-secondary button-normal"
            disabled={index === 0}
            onClick={() => onSelect(index - 1)}
          >
            Previous
          </button>
          <span className="muted">
            {index + 1} of {rows.length}
          </span>
          <button
            type="button"
            className="button button-secondary button-normal"
            disabled={index >= rows.length - 1}
            onClick={() => onSelect(index + 1)}
          >
            Next
          </button>
        </>
      }
    >
      {row.reason && (
        <p className="verdict" data-tone="warning">
          <TriangleAlert size={17} aria-hidden />
          <span>
            <b>
              {row.reason.likely ? 'Probably' : 'Why'}: {reasonTitle(row)}.
            </b>{' '}
            {row.reason.text}
          </span>
        </p>
      )}
      {row.notes.length > 0 && (
        <ul className="check-notes">
          {row.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <CheckChart key={index} runId={runId} index={index} row={row} sim={sim} />
      <div className="table-wrap">
        <table className="check-facts" aria-label="Real and ShotLab side by side">
          <thead>
            <tr>
              <th />
              <th className="right">Real</th>
              <th className="right">ShotLab</th>
            </tr>
          </thead>
          <tbody>
            <FactRow
              label="Entry"
              real={real && `${price(real.entryPrice)} at ${formatSeconds(real.entryTime)}`}
              sim={sim && `${price(sim.entryPrice)} at ${formatMillis(sim.entryTime)}`}
            />
            <FactRow
              label="Exit"
              real={real && `${price(real.exitPrice)} at ${formatSeconds(real.exitTime)}`}
              sim={sim && `${price(sim.exitPrice)} at ${formatMillis(sim.exitTime)}`}
            />
            <FactRow
              label="Ended by"
              real={
                real &&
                `${EXIT_GROUP_LABELS[real.exit]}${real.exitCode ? ` (${real.exitCode})` : ''}`
              }
              sim={sim && EXIT_LABELS[sim.exitReason]}
            />
            <FactRow
              label="Net"
              real={
                real &&
                `${signedPercent(real.netPercent, 3)}, ${signedMoney(real.netPnl)} ${currency}`
              }
              sim={
                sim && `${signedPercent(sim.netPercent, 3)}, ${signedMoney(sim.netPnl)} ${currency}`
              }
            />
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}

const reasonTitle = (row: CheckRow) => {
  const label = row.reason ? CHECK_REASONS[row.reason.id] : '';
  return label.charAt(0).toLowerCase() + label.slice(1);
};

function FactRow({ label, real, sim }: { label: string; real: ReactNode; sim: ReactNode }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className="right num">{real || <span className="muted">did not trade</span>}</td>
      <td className="right num">{sim || <span className="muted">did not trade</span>}</td>
    </tr>
  );
}

function CheckChart({
  runId,
  index,
  row,
  sim,
}: {
  runId: string;
  index: number;
  row: CheckRow;
  sim: SimTrade | undefined;
}) {
  const [ticks, setTicks] = useState<TickWindow | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.checkTicks(runId, index).then(
      (value) => current && setTicks(value),
      (problem: unknown) => current && setError(messageOf(problem)),
    );
    return () => {
      current = false;
    };
  }, [runId, index]);

  const { real } = row;
  const markers: Marker[] = [];
  if (real) {
    markers.push(
      {
        time: real.entryTime,
        value: real.entryPrice,
        label: 'Real entry',
        tone: 'real',
        shape: 'square',
      },
      {
        time: real.exitTime,
        value: real.exitPrice,
        label: 'Real exit',
        tone: 'real',
        shape: 'square',
      },
    );
  }
  if (sim) {
    markers.push(
      { time: sim.entryTime, value: sim.entryPrice, label: 'ShotLab entry', tone: 'entry' },
      {
        time: sim.exitTime,
        value: sim.exitPrice,
        label: 'ShotLab exit',
        tone: sim.netPnl > 0 ? 'gain' : 'loss',
      },
    );
  }
  const series = useMemo<Series[]>(() => {
    if (!ticks) return [];
    const list: Series[] = [];
    const order = orderSeries(row, ticks);
    if (order.length > 0) {
      list.push({
        label: 'ShotLab order',
        tone: 'main',
        points: order,
        step: true,
        pattern: 'dashed',
      });
    }
    list.push({
      label: 'Price',
      tone: 'main',
      points: ticks.time.map((time, i) => [time, ticks.price[i]!] as const),
    });
    return list;
  }, [row, ticks]);

  if (error) return <Empty title="The chart could not be loaded">{<p>{error}</p>}</Empty>;
  if (!ticks) return <div className="skeleton skeleton-chart" aria-label="Loading the chart" />;
  if (ticks.time.length === 0) return <Empty title="No trades are stored for this time" />;
  const end = Math.max(ticks.time.at(-1)!, real?.exitTime ?? 0, sim?.exitTime ?? 0);
  return (
    <figure className="trade-chart">
      <figcaption className="legend">
        <span>
          <i className="key tone-main" /> Price
        </span>
        {series.length > 1 && (
          <span>
            <i className="key tone-main" data-pattern="dashed" /> ShotLab order
          </span>
        )}
        {real && (
          <span>
            <i className="key key-square tone-real" /> Real entry and exit
          </span>
        )}
        {sim && (
          <span>
            <i className="key key-dot tone-entry" /> ShotLab entry and exit
          </span>
        )}
        <small>Drag across the chart to zoom in.</small>
      </figcaption>
      <TimeChart
        label={`Price of ${row.symbol} around the trade`}
        height={320}
        domain={[ticks.time[0]!, end]}
        series={series}
        markers={markers}
        formatValue={price}
        zoomable
      />
    </figure>
  );
}

/** ShotLab's order price as a step line; gaps where it had none are left out. */
function orderSeries(row: CheckRow, ticks: TickWindow): [number, number][] {
  const points: [number, number][] = [];
  const end = ticks.time.at(-1) ?? 0;
  row.orderPath.forEach(([time, live], i) => {
    if (live === null) return;
    points.push([time, live]);
    const next = row.orderPath[i + 1];
    points.push([next ? next[0] : Math.max(end, time), live]);
  });
  return points;
}
