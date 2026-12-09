import { Plus, Search, X } from 'lucide-react';
import {
  MAX_PARAMETERS,
  MAX_SEARCH_DAYS,
  MAX_SEARCH_MARKETS,
  OBJECTIVE_LABELS,
  OBJECTIVES,
  gridValues,
  parameterInfo,
  type ParameterId,
  type SearchParameter,
} from '../../shared/optimize.ts';
import { EXCHANGES, type RunRequest } from '../../shared/types.ts';
import type { FieldIssue } from '../../shared/validation.ts';
import { Field, NumberInput } from '../components/fields.tsx';
import { Button, Help, IconButton, Segmented, Select } from '../components/ui.tsx';
import { duration, formatPeriod, number, plural } from '../lib/format.ts';
import {
  plannedVariants,
  suggestedRange,
  usableParameters,
  type SearchSetup,
} from '../lib/search.ts';

const VALIDATION = [
  { value: 0, label: 'Off' },
  { value: 20, label: '20%' },
  { value: 30, label: '30%' },
  { value: 40, label: '40%' },
];
const BUDGETS = [100, 250, 500, 1000, 2000].map((value) => ({
  value,
  label: `${number(value, 0)} variants`,
}));

interface SearchPanelProps {
  draft: RunRequest;
  /** Problems of the test settings, which the search starts from. */
  draftIssues: FieldIssue[];
  setup: SearchSetup;
  issues: FieldIssue[];
  busy: boolean;
  onChange: (setup: SearchSetup) => void;
  onStart: () => void;
}

export function SearchPanel(props: SearchPanelProps) {
  const { draft, setup, issues, busy, onChange } = props;
  const { strategy } = draft;
  const issueOf = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const usable = usableParameters(strategy);
  const chosen = new Set(setup.parameters.map((parameter) => parameter.id));
  const { combinations, tried } = plannedVariants(setup);
  const baseIssue = issues.find((issue) => issue.path.startsWith('base'));

  const change = (update: (next: SearchSetup) => void) => {
    const next = structuredClone(setup);
    update(next);
    onChange(next);
  };
  const setParameter = (index: number, value: SearchParameter) =>
    change((next) => void (next.parameters[index] = value));
  const addParameter = () => {
    const free = usable.find((parameter) => !chosen.has(parameter.id));
    if (free) change((next) => void next.parameters.push(suggestedRange(free.id, strategy)));
  };

  const markets = strategy.markets.whitelist.length
    ? strategy.markets.whitelist.join(', ')
    : `All ${strategy.markets.quoteAssets.join(', ')} markets`;
  const period =
    draft.range.type === 'last'
      ? `The last ${duration(draft.range.minutes * 60_000)}`
      : formatPeriod(draft.range.from, draft.range.to);

  return (
    <aside className="settings search-panel" aria-label="Search settings">
      <div className="settings-scroll">
        <section className="group">
          <h2>Starting point</h2>
          <dl className="start-point">
            <div>
              <dt>Settings</dt>
              <dd>{strategy.general.name}</dd>
            </div>
            <div>
              <dt>Exchange</dt>
              <dd>{EXCHANGES[draft.exchange].label}</dd>
            </div>
            <div>
              <dt>Period</dt>
              <dd>{period}</dd>
            </div>
            <div>
              <dt>Markets</dt>
              <dd>{markets}</dd>
            </div>
          </dl>
          <p className="note">
            The search changes only the settings below. Everything else, including filters, comes
            from the{' '}
            <a className="link" href="#/test">
              Test page
            </a>
            . At most {MAX_SEARCH_MARKETS} markets and {MAX_SEARCH_DAYS} days.
          </p>
          {props.draftIssues.length > 0 && (
            <p className="field-error" role="alert">
              {plural(props.draftIssues.length, 'setting')} on the Test page must be fixed first.
            </p>
          )}
          {baseIssue && (
            <p className="field-error" role="alert">
              {baseIssue.message}
            </p>
          )}
        </section>

        <section className="group">
          <h2>Settings to search</h2>
          <div className="search-parameters">
            {setup.parameters.map((parameter, index) => {
              const info = parameterInfo(parameter.id);
              const count = gridValues(parameter).length;
              const path = `parameters.${index}`;
              const options = usable
                .filter((item) => item.id === parameter.id || !chosen.has(item.id))
                .map((item) => ({ value: item.id, label: item.label }));
              const unusable = issueOf(`${path}.id`);
              return (
                <fieldset key={parameter.id} className="search-parameter">
                  <legend className="sr-only">{info.label}</legend>
                  <div className="search-parameter-head">
                    <Select<ParameterId>
                      label={`Setting ${index + 1}`}
                      value={parameter.id}
                      options={
                        options.some((option) => option.value === parameter.id)
                          ? options
                          : [{ value: parameter.id, label: info.label }, ...options]
                      }
                      onChange={(id) => setParameter(index, suggestedRange(id, strategy))}
                    />
                    <IconButton
                      label={`Remove ${info.label}`}
                      onClick={() => change((next) => void next.parameters.splice(index, 1))}
                    >
                      <X size={15} aria-hidden />
                    </IconButton>
                  </div>
                  {unusable && <p className="field-error">{unusable}</p>}
                  <div className="grid grid-three">
                    {(['min', 'max', 'step'] as const).map((key) => (
                      <Field
                        key={key}
                        label={key === 'min' ? 'From' : key === 'max' ? 'To' : 'Step'}
                        error={issueOf(`${path}.${key}`)}
                      >
                        {(id) => (
                          <NumberInput
                            id={id}
                            label={`${info.label}, ${key === 'min' ? 'from' : key === 'max' ? 'to' : 'step'}`}
                            value={parameter[key]}
                            unit={info.unit}
                            invalid={Boolean(issueOf(`${path}.${key}`))}
                            onChange={(value) =>
                              setParameter(index, { ...parameter, [key]: value })
                            }
                          />
                        )}
                      </Field>
                    ))}
                  </div>
                  <p className="note">
                    {Number.isFinite(count) && count > 0 ? plural(count, 'value') : 'No values'}
                  </p>
                </fieldset>
              );
            })}
          </div>
          {issueOf('parameters') && <p className="field-error">{issueOf('parameters')}</p>}
          <Button
            size="small"
            icon={<Plus size={14} aria-hidden />}
            disabled={
              setup.parameters.length >= MAX_PARAMETERS ||
              usable.every((item) => chosen.has(item.id))
            }
            onClick={addParameter}
          >
            Add a setting
          </Button>
        </section>

        <section className="group">
          <h2>What counts as best</h2>
          <Field
            label="Goal"
            help="Net profit favours many trades; profit factor and profit per trade favour quality over quantity."
          >
            {() => (
              <Segmented
                label="Goal"
                value={setup.objective}
                options={OBJECTIVES.map((value) => ({ value, label: OBJECTIVE_LABELS[value] }))}
                onChange={(objective) => change((next) => void (next.objective = objective))}
              />
            )}
          </Field>
          <Field
            label="At least this many trades"
            error={issueOf('minTrades')}
            help="Variants with fewer trades in the search part cannot win. A handful of lucky trades proves nothing."
          >
            {(id) => (
              <NumberInput
                id={id}
                label="At least this many trades"
                value={setup.minTrades}
                invalid={Boolean(issueOf('minTrades'))}
                onChange={(minTrades) => change((next) => void (next.minTrades = minTrades))}
              />
            )}
          </Field>
          <Field
            label="Keep back for a check"
            help="The end of the period is hidden from the search. The winner is then tested on it, to see whether it holds up on trades it was not chosen for."
          >
            {() => (
              <Segmented
                label="Keep back for a check"
                value={setup.validationPercent}
                options={VALIDATION}
                onChange={(value) => change((next) => void (next.validationPercent = value))}
              />
            )}
          </Field>
          <Field
            label="Try at most"
            help="Small searches try every combination. Larger ones try a random selection first and then look closer around the best results."
          >
            {(id) => (
              <Select
                id={id}
                label="Try at most"
                value={setup.maxVariants}
                options={BUDGETS}
                onChange={(value) => change((next) => void (next.maxVariants = value))}
              />
            )}
          </Field>
        </section>
      </div>
      <div className="run-bar search-bar">
        <p className="note" aria-live="polite">
          {combinations <= tried
            ? `All ${number(combinations, 0)} combinations`
            : `${number(tried, 0)} of ${number(combinations, 0)} combinations`}
          <Help topic="the number of combinations">
            Every combination is one full test of the period. Each takes about as long as a test
            with these settings, spread over all processor cores.
          </Help>
        </p>
        <Button
          variant="primary"
          size="large"
          icon={<Search size={16} aria-hidden />}
          disabled={busy || issues.length > 0 || props.draftIssues.length > 0}
          onClick={props.onStart}
        >
          Start search
        </Button>
      </div>
    </aside>
  );
}
