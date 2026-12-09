import {
  CircleCheck,
  CircleX,
  RotateCcw,
  Square,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  OBJECTIVE_LABELS,
  objectiveValue,
  parameterInfo,
  type Objective,
  type OptimizeRecord,
  type OptimizeResult,
  type PartResult,
  type Variant,
} from '../../shared/optimize.ts';
import { EXCHANGES } from '../../shared/types.ts';
import { Heatmap, type HeatCell } from '../charts/Heatmap.tsx';
import {
  Button,
  Confirm,
  Empty,
  Help,
  IconButton,
  Profit,
  Select,
  useLimit,
} from '../components/ui.tsx';
import { api, messageOf } from '../lib/api.ts';
import {
  duration,
  formatDateTime,
  formatPeriod,
  number,
  percent,
  plural,
  signedMoney,
} from '../lib/format.ts';
import { useNow } from '../lib/hooks.ts';

const STEPS = [
  'Loading markets',
  'Loading candles',
  'Loading market details',
  'Loading trades',
  'Searching',
];

interface SearchActions {
  onStop: (record: OptimizeRecord) => void;
  onCancel: (record: OptimizeRecord) => void;
  onUse: (record: OptimizeRecord, variant: Variant) => void;
  onDelete: (record: OptimizeRecord) => void;
}

interface SearchViewProps extends SearchActions {
  record: OptimizeRecord | null;
  records: OptimizeRecord[];
  unknown: boolean;
}

export function SearchView({ record, records, unknown, ...actions }: SearchViewProps) {
  if (unknown) {
    return (
      <Empty title="This search no longer exists">
        <p>Choose another one below, or start a new one.</p>
      </Empty>
    );
  }
  if (!record) return <SearchList records={records} onDelete={actions.onDelete} />;
  if (record.status === 'queued' || record.status === 'running') {
    return <SearchProgress record={record} {...actions} />;
  }
  if (record.status === 'done') {
    return <SearchResultView key={record.id} record={record} {...actions} />;
  }
  return (
    <Empty
      title={record.status === 'cancelled' ? 'The search was cancelled' : 'The search stopped'}
    >
      <p>{record.error ?? 'What was downloaded so far is kept, so a new start is quicker.'}</p>
    </Empty>
  );
}

// --- progress ------------------------------------------------------------------------------------

function SearchProgress({ record, onStop, onCancel }: { record: OptimizeRecord } & SearchActions) {
  const now = useNow(true);
  const { progress, request } = record;
  const queued = record.status === 'queued';
  const searching = progress.stage === 'Searching';
  const step = Math.max(0, STEPS.indexOf(progress.stage));
  const percentDone = Math.round(progress.fraction * 100);
  return (
    <article className="panel running" aria-live="polite">
      <header>
        <div>
          <h1>
            {queued
              ? 'Waiting for the running test or search'
              : `Searching settings for ${request.base.strategy.general.name}`}
          </h1>
          <p>
            {EXCHANGES[request.base.exchange].label}, {formatPeriod(record.from, record.to)}
          </p>
        </div>
        {searching ? (
          <Button icon={<Square size={13} aria-hidden />} onClick={() => onStop(record)}>
            Stop and show results
          </Button>
        ) : (
          <Button icon={<Square size={13} aria-hidden />} onClick={() => onCancel(record)}>
            Cancel
          </Button>
        )}
      </header>
      <div
        className="progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuenow={percentDone}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${percentDone}%` }} />
      </div>
      {!queued && (
        <ol className="steps">
          {STEPS.map((name, index) => (
            <li key={name} data-state={index < step ? 'done' : index === step ? 'now' : 'next'}>
              {name}
              {index === step && progress.detail && (
                <small>
                  {progress.detail}
                  {progress.remainingMs !== undefined &&
                    `, about ${duration(Math.max(1000, progress.remainingMs))} left`}
                </small>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="note">
        {duration(Math.floor(Math.max(0, now - record.createdAt) / 1000) * 1000 || 1000)} so far.
        {searching && ' You can stop at any time and still see the best variants found so far.'}
      </p>
    </article>
  );
}

// --- result --------------------------------------------------------------------------------------

function SearchResultView({ record, ...actions }: { record: OptimizeRecord } & SearchActions) {
  const [result, setResult] = useState<OptimizeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.searchResult(record.id).then(
      (loaded) => current && setResult(loaded),
      (problem: unknown) => current && setError(messageOf(problem)),
    );
    return () => {
      current = false;
    };
  }, [record.id]);

  return (
    <article className="result search-result">
      <SearchHeader record={record} result={result} {...actions} />
      {error && (
        <Empty title="The result could not be loaded">
          <p>{error}</p>
        </Empty>
      )}
      {!error && !result && <div className="skeleton" aria-label="Loading the result" />}
      {result && <SearchBody record={record} result={result} onUse={actions.onUse} />}
    </article>
  );
}

function SearchHeader({
  record,
  result,
  onUse,
  onDelete,
}: { record: OptimizeRecord; result: OptimizeResult | null } & SearchActions) {
  const [confirming, setConfirming] = useState(false);
  const { base } = record.request;
  return (
    <header className="result-head">
      <div>
        <h1>Search for {base.strategy.general.name}</h1>
        <p>
          {EXCHANGES[base.exchange].label}, {formatPeriod(record.from, record.to)} (
          {duration(record.to - record.from)})
          {result &&
            ` · ${plural(result.variants.length, 'variant')} of ${number(result.combinations, 0)} tried in ${duration(Math.max(result.elapsedMs, (record.finishedAt ?? record.createdAt) - record.createdAt))}, ${duration(result.elapsedMs)} of it calculating on ${plural(result.workers, 'thread')}`}
        </p>
      </div>
      <div className="actions">
        <a className="button button-secondary button-normal" href="#/optimize">
          All searches
        </a>
        {record.best && (
          <Button
            variant="primary"
            icon={<RotateCcw size={15} aria-hidden />}
            onClick={() => onUse(record, record.best!)}
          >
            Use the best settings
          </Button>
        )}
        <IconButton label="Delete this search" onClick={() => setConfirming(true)}>
          <Trash2 size={16} aria-hidden />
        </IconButton>
      </div>
      {confirming && (
        <Confirm
          title="Delete this search?"
          action="Delete"
          onConfirm={() => onDelete(record)}
          onClose={() => setConfirming(false)}
        >
          Its results are removed for good. Downloaded market data stays.
        </Confirm>
      )}
    </header>
  );
}

function SearchBody({
  record,
  result,
  onUse,
}: {
  record: OptimizeRecord;
  result: OptimizeResult;
  onUse: SearchActions['onUse'];
}) {
  const { request } = record;
  const { objective } = request;
  const best = result.variants[0]?.eligible ? result.variants[0] : null;
  const [chosen, setChosen] = useState<Variant | null>(best);
  const shown = chosen ?? best;
  const currency = request.base.strategy.markets.quoteAssets[0] ?? 'USDT';
  const warnings = [...result.warnings];
  if (result.stoppedEarly)
    warnings.unshift('The search was stopped before it had used its budget.');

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
      {shown ? (
        <Comparison
          record={record}
          result={result}
          variant={shown}
          isBest={shown === best}
          currency={currency}
          onUse={() => onUse(record, shown)}
        />
      ) : (
        <div className="panel headline-empty">
          <h2>No variant reached {plural(request.minTrades, 'trade')}</h2>
          <p>
            Lower the number of trades a variant needs, choose a longer or livelier period, or widen
            the ranges. The table below still shows every variant that was tried.
          </p>
        </div>
      )}
      <ResultMap result={result} record={record} shown={shown} onSelect={setChosen} />
      <VariantTable
        record={record}
        result={result}
        shown={shown}
        onSelect={setChosen}
        objective={objective}
      />
    </>
  );
}

interface Verdict {
  tone: 'good' | 'warning' | 'bad';
  Icon: LucideIcon;
  title: string;
  text: string;
}

/** What the search found around the shown variant, for the verdict. */
interface VerdictContext {
  isBest: boolean;
  minTrades: number;
  /** Variants with a profit in the searched part but too few trades to win. */
  profitableTooFew: number;
}

/** Judges the shown variant: enough trades, a profit, and did it hold up on the kept-back part? */
export function verdict(
  variant: Variant,
  baseline: Variant,
  context: VerdictContext,
): Verdict | null {
  const { check } = variant;
  const { minTrades, profitableTooFew } = context;
  if (!variant.eligible) {
    return {
      tone: 'warning',
      Icon: TriangleAlert,
      title: 'Too few trades to count',
      text: `It made ${plural(variant.search.trades, 'trade')} in the searched part. A variant needs at least ${number(minTrades, 0)} to be ranked as a winner, because a handful of trades can be good or bad by chance.`,
    };
  }
  if (variant.search.netProfit <= 0 && !context.isBest) {
    return {
      tone: 'bad',
      Icon: CircleX,
      title: 'Lost money',
      text: 'This variant lost money in the searched part.',
    };
  }
  if (variant.search.netProfit <= 0) {
    const tooFew =
      profitableTooFew > 0
        ? ` ${profitableTooFew === 1 ? 'One variant' : `${number(profitableTooFew, 0)} variants`} made money, but with fewer than ${number(minTrades, 0)} trades, which is too few to tell a good setting from luck. They are dimmed in the table below. For more trades, choose a longer period or more markets; or lower “At least this many trades” if you accept that risk.`
        : ' Try other settings to search, wider ranges, or another period.';
    return {
      tone: 'bad',
      Icon: CircleX,
      title: `No variant with at least ${plural(minTrades, 'trade')} made money`,
      text: `Even the best of them lost money in the searched part, so this is the least bad one, not a recommendation.${tooFew}`,
    };
  }
  if (!check) return null;
  if (check.trades === 0) {
    return {
      tone: 'warning',
      Icon: TriangleAlert,
      title: 'Not checked',
      text: 'It made no trades in the part that was kept back, so the result cannot be confirmed.',
    };
  }
  if (check.netProfit <= 0) {
    return {
      tone: 'bad',
      Icon: CircleX,
      title: 'Did not hold up',
      text: 'It lost money in the part that was kept back. The good search result was probably luck: try a longer period before trusting it.',
    };
  }
  if (baseline.check && check.netProfit < baseline.check.netProfit) {
    return {
      tone: 'warning',
      Icon: TriangleAlert,
      title: 'Held up, but not better',
      text: 'It made money in the part that was kept back, but less than your current settings did.',
    };
  }
  return {
    tone: 'good',
    Icon: CircleCheck,
    title: 'Held up in the check',
    text: 'It also made money in the part that was kept back. That is encouraging, not a promise: test it on another period too.',
  };
}

function Comparison(props: {
  record: OptimizeRecord;
  result: OptimizeResult;
  variant: Variant;
  isBest: boolean;
  currency: string;
  onUse: () => void;
}) {
  const { record, result, variant, isBest, currency } = props;
  const { request } = record;
  const { baseline } = result;
  const eligible = result.variants.filter((item) => item.eligible).length;
  const judged = verdict(variant, baseline, {
    isBest,
    minTrades: request.minTrades,
    profitableTooFew: result.variants.filter((item) => !item.eligible && item.search.netProfit > 0)
      .length,
  });
  const splitText = result.splitAt < record.to;
  const rows: { label: string; part: (v: Variant) => PartResult | null }[] = [
    { label: splitText ? 'Search part' : 'Whole period', part: (v) => v.search },
    ...(splitText ? [{ label: 'Check part', part: (v: Variant) => v.check }] : []),
  ];
  return (
    <section className="panel comparison" aria-label="Best variant compared with your settings">
      <header>
        <div>
          <h2>{isBest ? 'Best variant' : 'Chosen variant'}</h2>
          {isBest && (
            <p className="note">
              The best of {plural(eligible, 'variant')} with at least{' '}
              {plural(request.minTrades, 'trade')} in the searched part
            </p>
          )}
        </div>
        {!isBest && (
          <Button size="small" icon={<RotateCcw size={14} aria-hidden />} onClick={props.onUse}>
            Use this variant
          </Button>
        )}
      </header>
      <div className="table-wrap">
        <table aria-label="Settings and results">
          <thead>
            <tr>
              <th />
              <th className="right">Your settings</th>
              <th className="right">{isBest ? 'Best variant' : 'Chosen variant'}</th>
            </tr>
          </thead>
          <tbody>
            {request.parameters.map((parameter, index) => {
              const info = parameterInfo(parameter.id);
              const changed = baseline.values[index] !== variant.values[index];
              return (
                <tr key={parameter.id}>
                  <th scope="row">{info.label}</th>
                  <td className="right num">{valueText(baseline.values[index]!, info.unit)}</td>
                  <td className="right num" data-changed={changed || undefined}>
                    {valueText(variant.values[index]!, info.unit)}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {rows.map(({ label, part }) => (
            <tbody key={label} className="comparison-part">
              <tr>
                <th scope="rowgroup" colSpan={3}>
                  {label}
                  {label === 'Check part' && ` (from ${formatDateTime(result.splitAt)})`}
                </th>
              </tr>
              <PartRows
                baseline={part(baseline)}
                variant={part(variant)}
                currency={currency}
                objective={request.objective}
              />
            </tbody>
          ))}
        </table>
      </div>
      {judged && (
        <p className="verdict" data-tone={judged.tone}>
          <judged.Icon size={17} aria-hidden />
          <span>
            <b>{judged.title}.</b> {judged.text}
          </span>
        </p>
      )}
      {!splitText && (
        <p className="note">
          Nothing was kept back for a check, so this is the best result on the very trades it was
          chosen for. Expect less in live trading.
        </p>
      )}
    </section>
  );
}

function PartRows(props: {
  baseline: PartResult | null;
  variant: PartResult | null;
  currency: string;
  objective: Objective;
}) {
  const { baseline, variant, currency } = props;
  const winRate = (part: PartResult) => (part.trades > 0 ? (part.wins / part.trades) * 100 : 0);
  const lines: { label: string; show: (part: PartResult) => React.ReactNode }[] = [
    {
      label: `Net profit, ${currency}`,
      show: (part) => <Profit value={part.netProfit} text={signedMoney(part.netProfit)} />,
    },
    { label: 'Trades', show: (part) => number(part.trades, 0) },
    { label: 'Win rate', show: (part) => percent(winRate(part), 1) },
    {
      label: OBJECTIVE_LABELS.profitFactor,
      show: (part) => number(objectiveValue('profitFactor', part), 2),
    },
    { label: 'Max drawdown', show: (part) => number(part.maxDrawdown, 2) },
  ];
  return (
    <>
      {lines.map(({ label, show }) => (
        <tr key={label}>
          <th scope="row">{label}</th>
          <td className="right num">{baseline ? show(baseline) : '–'}</td>
          <td className="right num">{variant ? show(variant) : '–'}</td>
        </tr>
      ))}
    </>
  );
}

const valueText = (value: number, unit: string) =>
  `${Number(value.toPrecision(8))}${unit === '%' ? '%' : ' s'}`;

function scoreText(objective: Objective, value: number): string {
  if (objective === 'profitFactor') return number(value, 2);
  return signedMoney(value);
}

/** A score in the table: profit is coloured like everywhere else, a profit factor is not. */
function Score({ objective, value }: { objective: Objective; value: number }) {
  const text = scoreText(objective, value);
  return objective === 'profitFactor' ? text : <Profit value={value} text={text} />;
}

// --- map -----------------------------------------------------------------------------------------

function ResultMap(props: {
  result: OptimizeResult;
  record: OptimizeRecord;
  shown: Variant | null;
  onSelect: (variant: Variant) => void;
}) {
  const { result, record, shown, onSelect } = props;
  const { parameters, objective } = record.request;
  const [axes, setAxes] = useState<[number, number]>([0, Math.min(1, parameters.length - 1)]);
  const [xIndex, yIndex] = axes;
  const options = parameters.map((parameter, index) => ({
    value: index,
    label: parameterInfo(parameter.id).label,
  }));

  const { cells, lookup } = useMemo(() => {
    // Every cell shows the best variant with these two values, whatever the other settings are.
    const best = new Map<string, Variant>();
    for (const variant of result.variants) {
      const key = `${variant.values[xIndex]}|${variant.values[yIndex]}`;
      const known = best.get(key);
      if (!known || variant.score > known.score) best.set(key, variant);
    }
    const list: HeatCell[] = [...best.values()].map((variant) => ({
      x: variant.values[xIndex]!,
      y: variant.values[yIndex]!,
      value: variant.score,
      note: plural(variant.search.trades, 'trade'),
    }));
    return { cells: list, lookup: best };
  }, [result.variants, xIndex, yIndex]);

  const xInfo = parameterInfo(parameters[xIndex]!.id);
  const yInfo = parameterInfo(parameters[yIndex]!.id);
  const midpoint = objective === 'profitFactor' ? 1 : 0;
  const oneDimension = parameters.length === 1;

  return (
    <section className="panel">
      <header className="map-head">
        <div>
          <h2>Where the good results are</h2>
          <p className="note">
            {oneDimension
              ? `${OBJECTIVE_LABELS[objective]} for each value, in the search part.`
              : `${OBJECTIVE_LABELS[objective]} in the search part${parameters.length > 2 ? ', the best of the other settings' : ''}. Look for wide blue areas: a lone blue cell among red ones is luck.`}
          </p>
        </div>
        {parameters.length > 2 && (
          <div className="map-axes">
            <label>
              <span>Across</span>
              <Select
                label="Setting across"
                value={xIndex}
                options={options.filter((option) => option.value !== yIndex)}
                onChange={(value) => setAxes([value, yIndex])}
              />
            </label>
            <label>
              <span>Up</span>
              <Select
                label="Setting up"
                value={yIndex}
                options={options.filter((option) => option.value !== xIndex)}
                onChange={(value) => setAxes([xIndex, value])}
              />
            </label>
          </div>
        )}
      </header>
      <Heatmap
        label={`${OBJECTIVE_LABELS[objective]} by ${xInfo.label}${oneDimension ? '' : ` and ${yInfo.label}`}`}
        xLabel={xInfo.label}
        yLabel={oneDimension ? '' : yInfo.label}
        xValues={result.grid[xIndex]!}
        yValues={oneDimension ? [result.grid[0]![0]!] : result.grid[yIndex]!}
        cells={oneDimension ? cells.map((cell) => ({ ...cell, y: result.grid[0]![0]! })) : cells}
        midpoint={midpoint}
        formatValue={(value) => scoreText(objective, value)}
        formatX={(value) => valueText(value, xInfo.unit)}
        formatY={(value) => (oneDimension ? '' : valueText(value, yInfo.unit))}
        marked={
          shown
            ? {
                x: shown.values[xIndex]!,
                y: oneDimension ? result.grid[0]![0]! : shown.values[yIndex]!,
              }
            : null
        }
        onSelect={(cell) => {
          const variant = lookup.get(`${cell.x}|${oneDimension ? cell.x : cell.y}`);
          if (variant) onSelect(variant);
        }}
      />
      <p className="sr-only">Every value is also listed in the table of variants below.</p>
    </section>
  );
}

// --- table ---------------------------------------------------------------------------------------

function VariantTable(props: {
  record: OptimizeRecord;
  result: OptimizeResult;
  shown: Variant | null;
  objective: Objective;
  onSelect: (variant: Variant) => void;
}) {
  const { record, result, shown, objective, onSelect } = props;
  const [limit, more] = useLimit(25);
  const { parameters } = record.request;
  const hasCheck = result.splitAt < record.to;
  const rows = result.variants.slice(0, limit);
  const { minTrades } = record.request;
  const tooFew = result.variants.filter((variant) => !variant.eligible).length;
  return (
    <section className="panel panel-flush">
      <h2 className="table-title">
        Variants <small>best first: stable results before lucky peaks</small>
      </h2>
      {tooFew > 0 && (
        <p className="note table-note">
          {tooFew === result.variants.length
            ? `All ${plural(tooFew, 'variant')} made fewer than ${plural(minTrades, 'trade')} in the searched part, so none can be the best. They are marked “too few” and dimmed.`
            : `${plural(tooFew, 'variant')}, marked “too few” and dimmed, made fewer than ${plural(minTrades, 'trade')} in the searched part. They are listed after the others and cannot be the best, however good they look.`}
        </p>
      )}
      <div className="table-wrap">
        <table aria-label="Variants">
          <thead>
            <tr>
              <th className="narrow">#</th>
              {parameters.map((parameter) => (
                <th key={parameter.id} className="right">
                  {parameterInfo(parameter.id).label}
                </th>
              ))}
              <th className="right">Trades</th>
              <th className="right">Win rate</th>
              <th className="right">{OBJECTIVE_LABELS[objective]}</th>
              <th className="right">
                <span className="th-help">
                  With neighbours
                  <Help topic="With neighbours">
                    The result averaged with the variants one step up or down in each setting. The
                    table is sorted by it: a good result that turns bad one step away is probably
                    luck. A neighbour with too few trades can only lower the average.
                  </Help>
                </span>
              </th>
              {hasCheck && <th className="right">Check trades</th>}
              {hasCheck && <th className="right">Check profit</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((variant, index) => (
              <tr
                key={variant.values.join()}
                className="clickable"
                aria-selected={variant === shown}
                data-ineligible={!variant.eligible || undefined}
                tabIndex={0}
                onClick={() => onSelect(variant)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelect(variant);
                  }
                }}
              >
                <td className="narrow num">{index + 1}</td>
                {parameters.map((parameter, dim) => (
                  <td key={parameter.id} className="right num">
                    {valueText(variant.values[dim]!, parameterInfo(parameter.id).unit)}
                  </td>
                ))}
                <td className="right num">
                  {!variant.eligible && <small className="inline too-few">too few </small>}
                  {number(variant.search.trades, 0)}
                </td>
                <td className="right num">
                  {variant.search.trades > 0
                    ? percent((variant.search.wins / variant.search.trades) * 100, 0)
                    : '–'}
                </td>
                <td className="right num">
                  <Score objective={objective} value={variant.score} />
                </td>
                <td className="right num">
                  <Score objective={objective} value={variant.stability} />
                </td>
                {hasCheck && (
                  <td className="right num">
                    {variant.check ? number(variant.check.trades, 0) : '–'}
                  </td>
                )}
                {hasCheck && (
                  <td className="right num">
                    {variant.check ? (
                      <Profit
                        value={variant.check.netProfit}
                        text={signedMoney(variant.check.netProfit)}
                      />
                    ) : (
                      '–'
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.variants.length > limit && (
        <div className="more">
          <Button size="small" onClick={more}>
            Show more ({number(result.variants.length - limit, 0)} left)
          </Button>
        </div>
      )}
    </section>
  );
}

// --- list ----------------------------------------------------------------------------------------

const STATUS = {
  queued: 'Waiting',
  running: 'Running',
  done: 'Done',
  failed: 'Stopped',
  cancelled: 'Cancelled',
};

function SearchList({
  records,
  onDelete,
}: {
  records: OptimizeRecord[];
  onDelete: SearchActions['onDelete'];
}) {
  const [deleting, setDeleting] = useState<OptimizeRecord | null>(null);
  return (
    <section className="page search-intro">
      <header className="page-head">
        <div>
          <h1>Find the best settings</h1>
          <p>
            Choose up to four settings and their ranges on the left. ShotLab tests the combinations
            on the period and markets of the Test page and shows which work best.
          </p>
        </div>
      </header>
      <ul className="search-rules">
        <li>
          <b>Only the first part of the period is searched.</b> The rest is kept back and shows
          whether the winner also works on trades it was not chosen for.
        </li>
        <li>
          <b>Stable results win over lucky peaks.</b> A variant is ranked together with its
          neighbours: settings that only work at one exact value rarely work live.
        </li>
        <li>
          <b>Past trades do not repeat.</b> Test the result on another period before you use it.
        </li>
      </ul>
      {records.length > 0 && (
        <div className="panel panel-flush table-wrap">
          <table aria-label="Searches">
            <thead>
              <tr>
                <th>Settings</th>
                <th>Period</th>
                <th>Searched</th>
                <th className="right">Best, search part</th>
                <th className="right">Best, check part</th>
                <th className="narrow" aria-label="Delete" />
              </tr>
            </thead>
            <tbody>
              {records.map((record) => {
                const { request, best } = record;
                return (
                  <tr key={record.id}>
                    <td>
                      <a className="link" href={`#/optimize/${record.id}`}>
                        {request.base.strategy.general.name}
                      </a>
                      <small className="status" data-status={record.status}>
                        {' '}
                        {record.status === 'done'
                          ? formatDateTime(record.createdAt)
                          : STATUS[record.status]}
                      </small>
                    </td>
                    <td>{formatPeriod(record.from, record.to)}</td>
                    <td>
                      {request.parameters
                        .map((parameter) => parameterInfo(parameter.id).label)
                        .join(', ')}
                    </td>
                    <td className="right num">
                      {best ? (
                        <Profit
                          value={best.search.netProfit}
                          text={signedMoney(best.search.netProfit)}
                        />
                      ) : (
                        '–'
                      )}
                    </td>
                    <td className="right num">
                      {best?.check ? (
                        <Profit
                          value={best.check.netProfit}
                          text={signedMoney(best.check.netProfit)}
                        />
                      ) : (
                        '–'
                      )}
                    </td>
                    <td className="narrow">
                      <IconButton
                        label={`Delete the search for ${request.base.strategy.general.name}`}
                        onClick={() => setDeleting(record)}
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
      )}
      {deleting && (
        <Confirm
          title="Delete this search?"
          action="Delete"
          onConfirm={() => onDelete(deleting)}
          onClose={() => setDeleting(null)}
        >
          Its results are removed for good. Downloaded market data stays.
        </Confirm>
      )}
    </section>
  );
}
