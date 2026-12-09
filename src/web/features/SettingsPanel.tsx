import { Play } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ImportedStrategy } from '../../shared/moontrader.ts';
import type { Strategy } from '../../shared/strategy.ts';
import type { RunRequest, SymbolInfo } from '../../shared/types.ts';
import type { FieldIssue } from '../../shared/validation.ts';
import { IssuesContext } from '../components/fields.tsx';
import { Button } from '../components/ui.tsx';
import { plural } from '../lib/format.ts';
import { FilterSections } from './FilterSections.tsx';
import { AccountSection, GeneralSection } from './GeneralSections.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import { MarketsSection } from './MarketsSection.tsx';
import { PeriodSection } from './PeriodSection.tsx';
import { PresetBar } from './PresetBar.tsx';
import { SettingsContext, type Settings } from './SettingsContext.ts';
import { ExitSections, ShotSection } from './TradeSections.tsx';

const GROUPS = [
  { id: 'period', label: 'Period', title: 'Exchange and period', body: <PeriodSection /> },
  { id: 'markets', label: 'Markets', title: 'Markets', body: <MarketsSection /> },
  { id: 'shot', label: 'Shot', title: 'Shot order', body: <ShotSection /> },
  { id: 'exits', label: 'Exits', title: 'Take profit and stop loss', body: <ExitSections /> },
  { id: 'filters', label: 'Filters', title: 'Filters', body: <FilterSections /> },
  { id: 'general', label: 'General', title: 'General settings', body: <GeneralSection /> },
  { id: 'account', label: 'Account', title: 'Account and conditions', body: <AccountSection /> },
] as const;

interface SettingsPanelProps {
  draft: RunRequest;
  markets: SymbolInfo[];
  issues: FieldIssue[];
  busy: boolean;
  onChange: (draft: RunRequest) => void;
  /** Replaces everything, so that all fields start over with the new values. */
  onLoad: (strategy: Strategy) => void;
  onImport: (imported: ImportedStrategy) => void;
  onRun: () => void;
}

export function SettingsPanel(props: SettingsPanelProps) {
  const { draft, markets, issues, busy, onChange, onLoad, onImport, onRun } = props;
  const [importing, setImporting] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const active = useActiveGroup(scroller);

  const issueMap = useMemo(
    () => new Map(issues.map((issue) => [issue.path, issue.message])),
    [issues],
  );
  const settings = useMemo<Settings>(
    () => ({
      draft,
      markets,
      update: (change) => {
        const next = structuredClone(draft);
        change(next);
        onChange(next);
      },
    }),
    [draft, markets, onChange],
  );

  const showFirstIssue = () => {
    const target = scroller.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], .field-error',
    );
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (target instanceof HTMLInputElement) target.focus({ preventScroll: true });
  };

  const nameIssue = issueMap.get('strategy.general.name');
  return (
    <aside className="settings" aria-label="Test settings">
      <div className="settings-head">
        <input
          className="input name-input"
          aria-label="Name of these settings"
          aria-invalid={Boolean(nameIssue) || undefined}
          value={draft.strategy.general.name}
          onChange={(event) =>
            settings.update(({ strategy }) => void (strategy.general.name = event.target.value))
          }
        />
        {nameIssue && <p className="field-error">{nameIssue}</p>}
        <PresetBar
          strategy={draft.strategy}
          valid={!issues.some((issue) => issue.path.startsWith('strategy'))}
          onLoad={onLoad}
          onOpenImport={() => setImporting(true)}
        />
        <nav className="jump" aria-label="Settings groups">
          {GROUPS.map((group) => (
            <button
              key={group.id}
              type="button"
              aria-current={active === group.id || undefined}
              onClick={() =>
                scroller.current
                  ?.querySelector(`#group-${group.id}`)
                  ?.scrollIntoView({ behavior: 'smooth' })
              }
            >
              {group.label}
            </button>
          ))}
        </nav>
      </div>
      <div className="settings-scroll" ref={scroller} tabIndex={-1}>
        <SettingsContext value={settings}>
          <IssuesContext value={issueMap}>
            {GROUPS.map((group) => (
              <Group key={group.id} id={group.id} title={group.title}>
                {group.body}
              </Group>
            ))}
          </IssuesContext>
        </SettingsContext>
      </div>
      <div className="run-bar">
        {issues.length > 0 && (
          <button type="button" className="link" onClick={showFirstIssue}>
            {plural(issues.length, 'setting')} to fix
          </button>
        )}
        <Button
          variant="primary"
          size="large"
          icon={<Play size={16} aria-hidden fill="currentColor" />}
          disabled={busy || issues.length > 0}
          onClick={onRun}
        >
          Run test
        </Button>
      </div>
      {importing && <ImportDialog onImport={onImport} onClose={() => setImporting(false)} />}
    </aside>
  );
}

const Group = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section id={`group-${id}`} className="group" data-group={id}>
    <h2>{title}</h2>
    {children}
  </section>
);

/** The settings group at the top of the scroll area. */
function useActiveGroup(scroller: React.RefObject<HTMLDivElement | null>): string {
  const [active, setActive] = useState<string>(GROUPS[0].id);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const update = () => {
      const top = element.getBoundingClientRect().top + 60;
      const groups = [...element.querySelectorAll<HTMLElement>('[data-group]')];
      const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
      const current = atEnd
        ? groups.at(-1)
        : groups.findLast((group) => group.getBoundingClientRect().top <= top);
      setActive(current?.dataset['group'] ?? GROUPS[0].id);
    };
    element.addEventListener('scroll', update, { passive: true });
    return () => element.removeEventListener('scroll', update);
  }, [scroller]);
  return active;
}
