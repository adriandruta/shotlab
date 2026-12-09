import { ChevronDown } from 'lucide-react';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { Help, Select, Switch, type Option } from './ui.tsx';

/** Validation messages by dotted settings path. */
export const IssuesContext = createContext<ReadonlyMap<string, string>>(new Map());

interface FieldProps {
  label: string;
  help?: ReactNode;
  children: (id: string) => ReactNode;
  error?: string | undefined;
}

export function Field({ label, help, error, children }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        {help && <Help topic={label}>{help}</Help>}
      </div>
      {children(id)}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// --- numbers -------------------------------------------------------------------------------------

/** Accepts a decimal comma as well; everything unfinished becomes NaN and fails validation. */
function parseNumber(text: string): number {
  const normalized = text.trim().replace(',', '.').replace('−', '-');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(normalized) ? Number(normalized) : NaN;
}

const showNumber = (value: number) =>
  Number.isNaN(value)
    ? ''
    : value.toLocaleString('en-US', { maximumFractionDigits: 10, useGrouping: false });

interface NumberInputProps {
  id?: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  unit?: string | undefined;
  invalid?: boolean;
}

export function NumberInput({ id, label, value, onChange, unit, invalid }: NumberInputProps) {
  const [text, setText] = useState(() => showNumber(value));
  // Follow outside changes (preset, import) but leave the trader's own typing alone.
  const typed = parseNumber(text);
  const shown = Object.is(typed, value) ? text : showNumber(value);
  return (
    <span className="number">
      <input
        id={id}
        className="input num"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={shown}
        onChange={(event) => {
          setText(event.target.value);
          onChange(parseNumber(event.target.value));
        }}
        onBlur={() => setText(showNumber(value))}
      />
      {unit && <span className="unit">{unit}</span>}
    </span>
  );
}

interface NumberFieldProps {
  label: string;
  path: string;
  value: number;
  onChange: (value: number) => void;
  unit?: string;
  help?: ReactNode;
}

export function NumberField({ label, path, value, onChange, unit, help }: NumberFieldProps) {
  const error = useContext(IssuesContext).get(path);
  return (
    <Field label={label} help={help} error={error}>
      {(id) => (
        <NumberInput
          id={id}
          label={label}
          value={value}
          onChange={onChange}
          unit={unit}
          invalid={Boolean(error)}
        />
      )}
    </Field>
  );
}

export interface NumberRange {
  min: number;
  max: number;
}

interface RangeFieldProps {
  label: string;
  path: string;
  value: NumberRange;
  onChange: (value: NumberRange) => void;
  unit?: string;
  help?: ReactNode;
}

/** The "left" and "right" value of a MoonTrader range. */
export function RangeField({ label, path, value, onChange, unit, help }: RangeFieldProps) {
  const issues = useContext(IssuesContext);
  const low = issues.get(`${path}.min`);
  const high = issues.get(`${path}.max`);
  const error = low ?? high ?? issues.get(path);
  return (
    <Field label={label} help={help} error={error}>
      {(id) => (
        <span className="range">
          <NumberInput
            id={id}
            label={`${label}, from`}
            value={value.min}
            onChange={(min) => onChange({ min, max: value.max })}
            invalid={Boolean(low ?? issues.get(path))}
          />
          <span aria-hidden>to</span>
          <NumberInput
            label={`${label}, to`}
            value={value.max}
            onChange={(max) => onChange({ min: value.min, max })}
            unit={unit}
            invalid={Boolean(high ?? issues.get(path))}
          />
        </span>
      )}
    </Field>
  );
}

interface SelectFieldProps<T extends string | number> {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  help?: ReactNode;
}

export function SelectField<T extends string | number>(props: SelectFieldProps<T>) {
  const { label, value, options, onChange, help } = props;
  return (
    <Field label={label} help={help}>
      {(id) => <Select id={id} label={label} value={value} options={options} onChange={onChange} />}
    </Field>
  );
}

// --- sections ------------------------------------------------------------------------------------

interface SectionProps {
  title: string;
  /** Settings path; a message below it opens the section and marks it. */
  path?: string;
  summary?: string;
  help?: ReactNode;
  defaultOpen?: boolean;
  /** Filters can be switched off as a whole. */
  toggle?: { enabled: boolean; onChange: (enabled: boolean) => void };
  children: ReactNode;
}

export function Section(props: SectionProps) {
  const { title, path, summary, help, defaultOpen = false, toggle, children } = props;
  const bodyId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const issues = useContext(IssuesContext);
  const broken = path
    ? [...issues.keys()].some((key) => key === path || key.startsWith(`${path}.`))
    : false;
  const available = toggle ? toggle.enabled : true;
  const expanded = available && (open || broken);
  return (
    <section className="section" data-open={expanded} data-off={!available} data-broken={broken}>
      <header>
        {toggle && (
          <Switch
            label={title}
            hideLabel
            checked={toggle.enabled}
            onChange={(enabled) => {
              toggle.onChange(enabled);
              setOpen(enabled);
            }}
          />
        )}
        <button
          type="button"
          className="section-title"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => {
            if (toggle && !toggle.enabled) toggle.onChange(true);
            setOpen(!expanded);
          }}
        >
          <span>{title}</span>
          {!expanded && available && summary && <small>{summary}</small>}
        </button>
        {help && <Help topic={title}>{help}</Help>}
        {available && <ChevronDown className="chevron" size={16} aria-hidden />}
      </header>
      {expanded && (
        <div id={bodyId} className="section-body">
          {children}
        </div>
      )}
    </section>
  );
}
