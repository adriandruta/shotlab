import {
  BookOpen,
  Database,
  FlaskConical,
  History,
  ListChecks,
  Moon,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImportedStrategy } from '../shared/moontrader.ts';
import { applyValues, type OptimizeRecord, type Variant } from '../shared/optimize.ts';
import type { Strategy } from '../shared/strategy.ts';
import {
  EXCHANGES,
  type ExchangeId,
  type RunRecord,
  type RunRequest,
  type SymbolInfo,
} from '../shared/types.ts';
import { useNotify } from './components/toast.tsx';
import { IconButton, Segmented } from './components/ui.tsx';
import { CheckPage } from './features/CheckPage.tsx';
import { DataPage } from './features/DataPage.tsx';
import { GuidePage } from './features/GuidePage.tsx';
import { HistoryPage } from './features/HistoryPage.tsx';
import { SearchPanel } from './features/SearchPanel.tsx';
import { SearchView } from './features/SearchView.tsx';
import { SettingsPanel } from './features/SettingsPanel.tsx';
import { TestPage } from './features/TestPage.tsx';
import { api } from './lib/api.ts';
import { loadDraft, saveDraft, switchExchange, validateDraft } from './lib/draft.ts';
import { navigate, useRoute, useTheme } from './lib/hooks.ts';
import { loadSetup, saveSetup, toRequest, validateSearch } from './lib/search.ts';

const POLL_MS = 400;
const PAGES = [
  { id: 'test', label: 'Test', Icon: FlaskConical },
  { id: 'optimize', label: 'Optimize', Icon: SlidersHorizontal },
  { id: 'check', label: 'Check', Icon: ListChecks },
  { id: 'history', label: 'History', Icon: History },
  { id: 'data', label: 'Data', Icon: Database },
  { id: 'guide', label: 'Guide', Icon: BookOpen },
];

interface Job {
  id: string;
  status: RunRecord['status'];
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running';

export function App() {
  const notify = useNotify();
  const [theme, toggleTheme] = useTheme();
  const [page = 'test', jobId] = useRoute();
  const current = PAGES.some((item) => item.id === page) ? page : 'test';
  const runId = current === 'test' ? jobId : undefined;
  const searchId = current === 'optimize' ? jobId : undefined;
  const { jobs: runs, refresh } = useJobs(api.runs);
  const { jobs: searches, refresh: refreshSearches } = useJobs(api.searches);
  const [draft, setDraft] = useState(loadDraft);
  /** Changes when settings are replaced as a whole, so that every field starts over. */
  const [draftVersion, setDraftVersion] = useState(0);
  const [starting, setStarting] = useState(false);
  /** Narrow windows show one half at a time: the result of this test is hidden by the settings. */
  const [settingsOver, setSettingsOver] = useState<string | null>(null);
  const markets = useMarkets(draft.exchange);
  const issues = useMemo(() => validateDraft(draft), [draft]);
  const [setup, setSetup] = useState(() => loadSetup(draft.strategy));
  const searchIssues = useMemo(() => {
    const found = validateSearch(toRequest(draft, setup));
    // Problems of the test settings are already reported as a whole.
    return issues.length > 0 ? found.filter((issue) => !issue.path.startsWith('base')) : found;
  }, [draft, setup, issues]);

  useEffect(() => saveDraft(draft), [draft]);
  useEffect(() => saveSetup(setup), [setup]);

  const replaceDraft = useCallback((change: (next: typeof draft) => void) => {
    setDraft((current) => {
      const next = structuredClone(current);
      change(next);
      return next;
    });
    setDraftVersion((version) => version + 1);
  }, []);

  const loadStrategy = (strategy: Strategy) => {
    replaceDraft((next) => void (next.strategy = strategy));
    notify.success(`Loaded “${strategy.general.name}”`);
  };
  const importStrategy = ({ strategy, exchange }: ImportedStrategy) => {
    replaceDraft((next) => {
      next.strategy = strategy;
      if (exchange) switchExchange(next, exchange);
    });
    notify.success(`Imported “${strategy.general.name}”`);
  };
  const reuse = (run: RunRecord) => {
    replaceDraft((next) => {
      // The exact period makes the next result comparable to this one.
      const range = { type: 'custom' as const, from: run.from, to: run.to };
      Object.assign(next, structuredClone(run.request), { range });
      // The real trades belong to the check, not to the settings.
      delete next.check;
    });
    setSettingsOver(run.id);
    if (current !== 'test') navigate('test');
    notify.success('Settings loaded, with the same period as this test');
  };

  const start = async () => {
    setStarting(true);
    try {
      const run = await api.startRun(draft);
      await refresh();
      setSettingsOver(null);
      navigate(`test/${run.id}`);
    } catch (error) {
      notify.error(error);
    } finally {
      setStarting(false);
    }
  };
  const cancel = (run: RunRecord) => {
    api.cancelRun(run.id).then(refresh, notify.error);
  };
  const remove = (run: RunRecord) => {
    api.deleteRun(run.id).then(() => {
      if (jobId === run.id) navigate(current === 'check' ? 'check' : 'test');
      return refresh();
    }, notify.error);
  };

  const startCheck = async (request: RunRequest) => {
    setStarting(true);
    try {
      const run = await api.startRun(request);
      await refresh();
      navigate(`check/${run.id}`);
    } catch (error) {
      notify.error(error);
    } finally {
      setStarting(false);
    }
  };

  const startSearch = async () => {
    setStarting(true);
    try {
      const search = await api.startSearch(toRequest(draft, setup));
      await refreshSearches();
      setSettingsOver(null);
      navigate(`optimize/${search.id}`);
    } catch (error) {
      notify.error(error);
    } finally {
      setStarting(false);
    }
  };
  const searchActions = {
    onStop: (search: OptimizeRecord) => {
      api.stopSearch(search.id).then(refreshSearches, notify.error);
    },
    onCancel: (search: OptimizeRecord) => {
      api.cancelSearch(search.id).then(refreshSearches, notify.error);
    },
    onDelete: (search: OptimizeRecord) => {
      api.deleteSearch(search.id).then(() => {
        if (searchId === search.id) navigate('optimize');
        return refreshSearches();
      }, notify.error);
    },
    onUse: (search: OptimizeRecord, variant: Variant) => {
      const { base, parameters } = search.request;
      replaceDraft((next) => {
        const range = { type: 'custom' as const, from: search.from, to: search.to };
        Object.assign(next, structuredClone(base), { range });
        next.strategy = applyValues(
          base.strategy,
          parameters.map((parameter) => parameter.id),
          variant.values,
        );
      });
      setSettingsOver(null);
      navigate('test');
      notify.success('Settings loaded on the Test page, with the period of the search');
    },
  };

  const shown = runs?.find((run) => run.id === runId) ?? null;
  const shownSearch = searches?.find((search) => search.id === searchId) ?? null;
  const view = jobId && settingsOver !== jobId ? 'result' : 'settings';
  const busy = Boolean(runs?.some(isActive) || searches?.some(isActive));
  return (
    <div className="app" data-page={current}>
      <header className="topbar">
        <a className="brand" href="#/test">
          <svg viewBox="0 0 26 20" width="26" height="20" aria-hidden>
            <path d="M1.5 5h6.5l4 12 4-12h8.5" />
          </svg>
          ShotLab
        </a>
        <nav aria-label="Main">
          {PAGES.map(({ id, label, Icon }) => (
            <a key={id} href={`#/${id}`} aria-current={current === id ? 'page' : undefined}>
              <Icon size={16} aria-hidden />
              {label}
            </a>
          ))}
        </nav>
        <IconButton
          label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}
          onClick={toggleTheme}
        >
          {theme === 'dark' ? <Sun size={17} aria-hidden /> : <Moon size={17} aria-hidden />}
        </IconButton>
      </header>
      {(current === 'test' || current === 'optimize') && (
        <div className="workspace" data-view={view}>
          {jobId && (
            <div className="view-switch">
              <Segmented
                label="Show"
                value={view}
                options={[
                  { value: 'settings', label: 'Settings' },
                  { value: 'result', label: 'Result' },
                ]}
                onChange={(next) => setSettingsOver(next === 'settings' ? jobId : null)}
              />
            </div>
          )}
          {current === 'optimize' ? (
            <SearchPanel
              draft={draft}
              draftIssues={issues}
              setup={setup}
              issues={searchIssues}
              busy={starting}
              onChange={setSetup}
              onStart={() => void startSearch()}
            />
          ) : (
            <SettingsPanel
              key={draftVersion}
              draft={draft}
              markets={markets}
              issues={issues}
              busy={starting}
              onChange={setDraft}
              onLoad={loadStrategy}
              onImport={importStrategy}
              onRun={() => void start()}
            />
          )}
          <main className="stage">
            {current === 'optimize' && searches && (
              <SearchView
                record={shownSearch}
                records={searches}
                unknown={Boolean(searchId) && !shownSearch}
                {...searchActions}
              />
            )}
            {current === 'test' && runs && (
              <TestPage
                run={shown}
                unknown={Boolean(runId) && !shown}
                onCancel={cancel}
                onReuse={reuse}
                onDelete={remove}
              />
            )}
          </main>
        </div>
      )}
      {current !== 'test' && current !== 'optimize' && (
        <main className="stage">
          {current === 'history' && runs && <HistoryPage runs={runs} onDelete={remove} />}
          {current === 'check' && runs && (
            <CheckPage
              runs={runs}
              runId={jobId}
              draft={draft}
              busy={starting}
              onStart={(request) => void startCheck(request)}
              onCancel={cancel}
              onReuse={reuse}
              onDelete={remove}
            />
          )}
          {current === 'data' && <DataPage busy={busy} />}
          {current === 'guide' && <GuidePage />}
        </main>
      )}
    </div>
  );
}

/** All tests or searches; asks again at short intervals while one is waiting or running. */
function useJobs<T extends Job>(load: () => Promise<T[]>) {
  const notify = useNotify();
  const [jobs, setJobs] = useState<T[] | null>(null);
  const refresh = useCallback(async () => {
    try {
      setJobs(await load());
    } catch (error) {
      notify.error(error);
      setJobs((known) => known ?? []);
    }
  }, [load, notify]);
  useEffect(() => {
    // The first load only; everything later is triggered by an action or the timer below.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!jobs?.some(isActive)) return;
    const timer = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer);
  }, [jobs, refresh]);
  return { jobs, refresh };
}

function useMarkets(exchange: ExchangeId): SymbolInfo[] {
  const notify = useNotify();
  const [loaded, setLoaded] = useState<Partial<Record<ExchangeId, SymbolInfo[]>>>({});
  const requested = useRef(new Set<ExchangeId>());
  useEffect(() => {
    if (requested.current.has(exchange)) return;
    requested.current.add(exchange);
    api.markets(exchange).then(
      (markets) => setLoaded((all) => ({ ...all, [exchange]: markets })),
      (error: Error) => {
        requested.current.delete(exchange);
        notify.error(
          `The markets of ${EXCHANGES[exchange].label} could not be loaded: ${error.message}`,
        );
      },
    );
  }, [exchange, notify]);
  return loaded[exchange] ?? EMPTY;
}

const EMPTY: SymbolInfo[] = [];
