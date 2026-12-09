import { FileSpreadsheet, FileText, Play, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { importMoonTrader, type ImportedStrategy } from '../../shared/moontrader.ts';
import { parseReport, type ParsedReport } from '../../shared/report.ts';
import { EXCHANGES, type ExchangeId, type RunRecord, type RunRequest } from '../../shared/types.ts';
import { Field } from '../components/fields.tsx';
import { Button, Empty, Select, Switch } from '../components/ui.tsx';
import { api, messageOf, OUTDATED_SERVER } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import {
  algorithmGroups,
  checkRequest,
  defaultAlgorithm,
  defaultExchange,
  defaultPeriod,
  defaultSettings,
  manualCount,
  marketsOf,
  offsetLabel,
  offsetSamples,
  periodProblem,
  reportLeverage,
  toUtc,
  type Period,
} from '../lib/check.ts';
import { formatPeriod, fromLocalInput, listSymbols, plural, toLocalInput } from '../lib/format.ts';
import { TestPage } from './TestPage.tsx';

interface Loaded<T> {
  name: string;
  value: T | null;
  error: string | null;
}

interface CheckPageProps {
  runs: RunRecord[];
  runId: string | undefined;
  /** The Test page's settings, for fees, latency and the fill rule. */
  draft: RunRequest;
  busy: boolean;
  onStart: (request: RunRequest) => void;
  onCancel: (run: RunRecord) => void;
  onReuse: (run: RunRecord) => void;
  onDelete: (run: RunRecord) => void;
}

export function CheckPage(props: CheckPageProps) {
  const { runs, runId } = props;
  if (runId) {
    const run = runs.find((item) => item.id === runId) ?? null;
    return (
      <div className="check-run">
        <a className="back-link" href="#/check">
          ← All checks
        </a>
        <TestPage
          run={run}
          unknown={!run}
          onCancel={props.onCancel}
          onReuse={props.onReuse}
          onDelete={props.onDelete}
        />
      </div>
    );
  }
  return <CheckSetup {...props} />;
}

const EXCHANGE_OPTIONS = Object.values(EXCHANGES).map(({ id, label }) => ({ value: id, label }));
const OFFSET_OPTIONS = Array.from({ length: (26 * 60) / 15 + 1 }, (_, i) => {
  const minutes = -12 * 60 + i * 15;
  return { value: minutes, label: offsetLabel(minutes) };
}).filter(({ value }) => value % 60 === 0 || [330, 345, 570, 630, -210, -570].includes(value));

function CheckSetup({ runs, draft, busy, onStart }: CheckPageProps) {
  const [settings, setSettings] = useState<Loaded<ImportedStrategy[]> | null>(null);
  const [report, setReport] = useState<Loaded<ParsedReport> | null>(null);
  const [chosenSettings, setChosenSettings] = useState<number | null>(null);
  const [chosenAlgorithm, setChosenAlgorithm] = useState<string | null>(null);
  const [exchange, setExchange] = useState<ExchangeId | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const [detected, setDetected] = useState<OffsetState>({ state: 'idle' });
  const [period, setPeriod] = useState<Period | null>(null);
  const [withUntraded, setWithUntraded] = useState(false);

  const rows = useMemo(() => report?.value?.rows ?? [], [report]);
  const groups = useMemo(() => algorithmGroups(rows), [rows]);
  const items = settings?.value ?? [];
  const settingsIndex = chosenSettings ?? defaultSettings(items, groups);
  const imported = items[settingsIndex] ?? null;
  const algorithm =
    chosenAlgorithm ?? defaultAlgorithm(groups, imported?.strategy.general.name ?? '');
  const chosenRows = useMemo(
    () => rows.filter((row) => row.algorithm === algorithm),
    [rows, algorithm],
  );
  const theExchange = exchange ?? defaultExchange(chosenRows, imported?.exchange ?? null);
  const theOffset = offset ?? (detected.state === 'done' ? detected.offsetMinutes : 0);
  const utcRows = useMemo(
    () => chosenRows.map((row) => toUtc(row, theOffset)),
    [chosenRows, theOffset],
  );
  const now = useNow(false);
  const thePeriod = period ?? (utcRows.length > 0 ? defaultPeriod(utcRows, now) : null);

  // The report's clock is found by matching its prices with the exchange, once per report.
  const sampleKey = `${theExchange}|${report?.name}|${algorithm}`;
  const lastKey = useRef('');
  useEffect(() => {
    if (chosenRows.length === 0 || lastKey.current === sampleKey) return;
    lastKey.current = sampleKey;
    let current = true;
    setDetected({ state: 'running' });
    api.timeOffset({ exchange: theExchange, trades: offsetSamples(chosenRows) }).then(
      (answer) => current && setDetected({ state: 'done', ...answer }),
      (error: unknown) => current && setDetected({ state: 'failed', message: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [chosenRows, sampleKey, theExchange]);

  const readSettings = async (file: File) => {
    const text = await readText(file);
    if (text.error) return setSettings({ name: file.name, value: null, error: text.error });
    try {
      setSettings({ name: file.name, value: importMoonTrader(text.value), error: null });
    } catch (error) {
      setSettings({ name: file.name, value: null, error: messageOf(error) });
    }
    setChosenSettings(null);
  };
  const readReport = async (file: File) => {
    const text = await readText(file);
    if (text.error) return setReport({ name: file.name, value: null, error: text.error });
    try {
      setReport({ name: file.name, value: parseReport(text.value), error: null });
    } catch (error) {
      setReport({ name: file.name, value: null, error: messageOf(error) });
    }
    setChosenAlgorithm(null);
    setPeriod(null);
    setOffset(null);
    setExchange(null);
  };

  const markets = imported && utcRows.length > 0 ? marketsOf(utcRows, imported.strategy) : null;
  const problem = thePeriod ? periodProblem(thePeriod, now) : null;
  const inPeriod = thePeriod
    ? utcRows.filter((row) => row.entryTime >= thePeriod.from && row.entryTime < thePeriod.to)
    : [];
  // An older server would run the test but silently drop the comparison.
  const outdated = detected.state === 'failed' && detected.message === OUTDATED_SERVER;
  const ready =
    imported !== null &&
    algorithm !== null &&
    inPeriod.length > 0 &&
    thePeriod &&
    !problem &&
    !outdated;

  const start = () => {
    if (!ready || !imported || !thePeriod || !algorithm) return;
    onStart(
      checkRequest({
        strategy: imported.strategy,
        exchange: theExchange,
        execution: draft.execution,
        executionExchange: draft.exchange,
        bybitRecent: draft.bybitRecent,
        trades: inPeriod,
        period: thePeriod,
        withUntraded,
        offsetMinutes: theOffset,
        fileName: report?.name ?? '',
        algorithm,
        leftOut: rows.length - inPeriod.length,
      }),
    );
  };

  const checks = runs.filter((run) => run.request.check);
  return (
    <section className="page check-page">
      <header className="page-head">
        <div>
          <h1>Check ShotLab against real trades</h1>
          <p>
            Load an algorithm’s settings and its trade report from MoonTrader. ShotLab tests the
            same settings on the same markets and period, then shows which trades match and why the
            others differ.
          </p>
        </div>
      </header>

      <div className="check-files">
        <FileCard
          step={1}
          title="Algorithm settings"
          hint="In MoonTrader, copy the algorithm and save the text as a file, or use an export of the text client."
          accept=".txt,.json,text/plain,application/json"
          Icon={FileText}
          loaded={settings}
          onFile={(file) => void readSettings(file)}
        >
          {items.length > 1 && (
            <Field label="Algorithm in this file">
              {(id) => (
                <Select
                  id={id}
                  label="Algorithm in this file"
                  value={settingsIndex}
                  options={items.map((item, index) => ({
                    value: index,
                    label: item.strategy.general.name,
                  }))}
                  onChange={setChosenSettings}
                />
              )}
            </Field>
          )}
          {imported && (
            <p>
              <b>{imported.strategy.general.name}</b>:{' '}
              {imported.strategy.order.side === 'buy' ? 'buy' : 'sell'} at{' '}
              {imported.strategy.shot.distance}%, buffer {imported.strategy.shot.buffer}%, take
              profit {imported.strategy.takeProfit.percent}%
            </p>
          )}
        </FileCard>
        <FileCard
          step={2}
          title="Trade report"
          hint="In MoonTrader, open Reports, choose the period and export it as CSV."
          accept=".csv,text/csv"
          Icon={FileSpreadsheet}
          loaded={report}
          onFile={(file) => void readReport(file)}
        >
          {report?.value && (
            <p>
              <b>{plural(rows.length, 'trade')}</b> on{' '}
              {plural(new Set(rows.map((row) => row.symbol)).size, 'market')}, from{' '}
              {plural(groups.length, 'algorithm')}
              {manualCount(rows) > 0 && ` and ${manualCount(rows)} by hand`}
              {report.value.problems.length > 0 &&
                `; ${plural(report.value.problems.length, 'row')} could not be read`}
            </p>
          )}
        </FileCard>
      </div>

      {imported && report?.value && (
        <section className="panel check-setup" aria-label="What will be checked">
          <h2>What will be checked</h2>
          {groups.length === 0 ? (
            <p className="field-error" role="alert">
              The report holds only manual trades, so there is nothing to compare with.
            </p>
          ) : (
            <>
              <div className="grid">
                <Field
                  label="Algorithm in the report"
                  help="The report names the algorithm that opened each trade. Only its trades are compared."
                >
                  {(id) => (
                    <Select
                      id={id}
                      label="Algorithm in the report"
                      value={algorithm ?? ''}
                      options={groups.map((group) => ({
                        value: group.label,
                        label: `${group.label} (${group.count})`,
                      }))}
                      onChange={(value) => {
                        setChosenAlgorithm(value);
                        setPeriod(null);
                      }}
                    />
                  )}
                </Field>
                <Field label="Exchange">
                  {(id) => (
                    <Select
                      id={id}
                      label="Exchange"
                      value={theExchange}
                      options={EXCHANGE_OPTIONS}
                      onChange={setExchange}
                    />
                  )}
                </Field>
                <Field
                  label="Report times"
                  help="MoonTrader writes the times of the computer it runs on. ShotLab finds that clock by matching the report's prices with the exchange."
                >
                  {(id) => (
                    <Select
                      id={id}
                      label="Report times"
                      value={theOffset}
                      options={OFFSET_OPTIONS}
                      onChange={(value) => {
                        setOffset(value);
                        setPeriod(null);
                      }}
                    />
                  )}
                </Field>
              </div>
              <OffsetNote detected={detected} chosen={offset} />
              {imported.strategy.general.name.toLowerCase() !== (algorithm ?? '').toLowerCase() && (
                <div className="callout callout-warning" role="note">
                  <TriangleAlert size={16} aria-hidden />
                  <span>
                    The settings are called “{imported.strategy.general.name}”, the report’s trades
                    “{algorithm}”. Make sure they belong together.
                  </span>
                </div>
              )}
              {thePeriod && (
                <div className="grid">
                  <Field label="From" error={problem ?? undefined}>
                    {(id) => (
                      <input
                        id={id}
                        className="input"
                        type="datetime-local"
                        value={toLocalInput(thePeriod.from)}
                        onChange={(event) =>
                          setPeriod({ ...thePeriod, from: fromLocalInput(event.target.value) })
                        }
                      />
                    )}
                  </Field>
                  <Field label="To">
                    {(id) => (
                      <input
                        id={id}
                        className="input"
                        type="datetime-local"
                        value={toLocalInput(thePeriod.to)}
                        onChange={(event) =>
                          setPeriod({ ...thePeriod, to: fromLocalInput(event.target.value) })
                        }
                      />
                    )}
                  </Field>
                </div>
              )}
              {markets && (
                <>
                  <ul className="check-list">
                    <li>
                      {plural(inPeriod.length, 'real trade')} of “{algorithm}” in this period, on{' '}
                      {listSymbols(markets.traded)}.
                    </li>
                    {rows.length - inPeriod.length > 0 && (
                      <li>
                        {plural(rows.length - inPeriod.length, 'other row')} of the report left out
                        {manualCount(rows) > 0 && ` (${manualCount(rows)} manual)`}.
                      </li>
                    )}
                    {reportLeverage(inPeriod) && theExchange !== 'binance-spot' && (
                      <li>Leverage {reportLeverage(inPeriod)}×, as in the report.</li>
                    )}
                    <li>
                      Fees, latency and the fill rule come from the Test page settings
                      {draft.exchange !== theExchange && ', with the fees of this exchange'}.
                    </li>
                  </ul>
                  {markets.notListed.length > 0 && (
                    <div className="callout callout-warning" role="note">
                      <TriangleAlert size={16} aria-hidden />
                      <span>
                        {listSymbols(markets.notListed)}{' '}
                        {markets.notListed.length === 1 ? 'is' : 'are'} not in these settings’
                        markets, but the bot traded {markets.notListed.length === 1 ? 'it' : 'them'}
                        . The settings were probably changed after these trades; the check uses the
                        markets of the report.
                      </span>
                    </div>
                  )}
                  {markets.untraded.length > 0 && (
                    <Switch
                      label={`Also test the ${plural(markets.untraded.length, 'other market')} of the settings`}
                      checked={withUntraded}
                      onChange={setWithUntraded}
                      help="Markets on which the bot made no trade at all. Every ShotLab trade there counts as extra, which only makes sense if they were on the bot's list during this period."
                    />
                  )}
                </>
              )}
              {imported.warnings.length > 0 && (
                <details>
                  <summary>{plural(imported.warnings.length, 'note')} about the settings</summary>
                  <ul>
                    {imported.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="check-start">
                <Button
                  variant="primary"
                  icon={<Play size={15} aria-hidden />}
                  disabled={!ready || busy}
                  onClick={start}
                >
                  Run the check
                </Button>
                {thePeriod && !problem && inPeriod.length === 0 && (
                  <span className="field-error">No real trade lies in this period.</span>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {checks.length > 0 && (
        <section className="panel">
          <h2>Earlier checks</h2>
          <ul className="check-history">
            {checks.map((run) => (
              <li key={run.id}>
                <a href={`#/check/${run.id}`}>{run.request.check!.algorithm}</a>
                <span className="muted">
                  {formatPeriod(run.from, run.to)},{' '}
                  {plural(run.request.check!.trades.length, 'real trade')}
                  {run.status !== 'done' && `, ${run.status}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {checks.length === 0 && !settings && !report && (
        <Empty title="No check yet">
          <p>Load both files above to start the first one.</p>
        </Empty>
      )}
    </section>
  );
}

type OffsetState =
  | { state: 'idle' | 'running' }
  | { state: 'done'; offsetMinutes: number; matched: number; total: number }
  | { state: 'failed'; message: string };

function OffsetNote({ detected, chosen }: { detected: OffsetState; chosen: number | null }) {
  if (detected.state === 'running')
    return <p className="note">Matching the report’s prices with the exchange…</p>;
  if (detected.state === 'failed' && detected.message === OUTDATED_SERVER) {
    return (
      <div className="callout callout-warning" role="alert">
        <TriangleAlert size={16} aria-hidden />
        <span>{OUTDATED_SERVER}</span>
      </div>
    );
  }
  if (detected.state === 'failed') {
    return (
      <p className="note">
        The time zone could not be checked ({detected.message}). Report times are read as UTC.
      </p>
    );
  }
  if (detected.state !== 'done') return null;
  const { offsetMinutes, matched, total } = detected;
  const sure = matched >= Math.max(1, Math.ceil(total * 0.6));
  return (
    <p className="note">
      {sure
        ? `The report’s prices fit ${offsetLabel(offsetMinutes)}: ${matched} of ${total} were traded at that time.`
        : `Only ${matched} of ${total} of the report’s prices could be found on this exchange at any time zone. Check the exchange; times are read as ${offsetLabel(offsetMinutes)}.`}
      {chosen !== null && chosen !== offsetMinutes && ' You chose another one.'}
    </p>
  );
}

interface FileCardProps {
  step: number;
  title: string;
  hint: string;
  accept: string;
  Icon: typeof FileText;
  loaded: Loaded<unknown> | null;
  onFile: (file: File) => void;
  children?: ReactNode;
}

function FileCard({ step, title, hint, accept, Icon, loaded, onFile, children }: FileCardProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className="panel file-card"
      data-over={over || undefined}
      data-state={loaded ? (loaded.error ? 'error' : 'ok') : 'empty'}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const [file] = event.dataTransfer.files;
        if (file) onFile(file);
      }}
    >
      <h2>
        <span className="step">{step}</span> {title}
      </h2>
      <p className="muted">{hint}</p>
      <div className="file-pick">
        <Button icon={<Icon size={15} aria-hidden />} onClick={() => input.current?.click()}>
          {loaded ? 'Choose another file' : 'Choose a file'}
        </Button>
        <span className="muted">{loaded ? loaded.name : 'or drop it here'}</span>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-label={title}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = '';
        }}
      />
      {loaded?.error && (
        <p className="field-error" role="alert">
          {loaded.error}
        </p>
      )}
      {children}
    </div>
  );
}

const MAX_FILE_BYTES = 30 * 1024 * 1024;

async function readText(
  file: File,
): Promise<{ value: string; error: null } | { value: ''; error: string }> {
  if (file.size > MAX_FILE_BYTES) return { value: '', error: 'This file is too large.' };
  try {
    return { value: await file.text(), error: null };
  } catch (error) {
    return { value: '', error: `The file could not be read: ${messageOf(error)}` };
  }
}
