import { Check, Copy, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { parseSymbolList } from '../../shared/moontrader.ts';
import { messageOf } from '../lib/api.ts';
import { useNotify } from './toast.tsx';
import { Field } from './fields.tsx';
import { IconButton } from './ui.tsx';

const MAX_SUGGESTIONS = 40;
const COLLAPSED_CHIPS = 24;

interface SymbolListProps {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  /** Everything that can be chosen; unknown entries stay possible but are marked. */
  known: readonly string[];
  placeholder: string;
  help?: string;
  error?: string | undefined;
  /** Upper-casing suits symbols but not categories such as "Layer-1". */
  keepCase?: boolean;
}

/** A list field like MoonTrader's: type to search, or paste a comma-separated list. */
export function SymbolList(props: SymbolListProps) {
  const { label, values, onChange, known, placeholder, help, error, keepCase } = props;
  const notify = useNotify();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [showAll, setShowAll] = useState(false);

  const knownSet = useMemo(() => new Set(known), [known]);
  const suggestions = useMemo(() => {
    const query = text.trim().toUpperCase();
    const chosen = new Set(values);
    const matches = known.filter((item) => !chosen.has(item) && item.toUpperCase().includes(query));
    // "SOL" should offer SOLUSDT before 1000XSOLUSDT.
    const starts = matches.filter((item) => item.toUpperCase().startsWith(query));
    const others = matches.filter((item) => !item.toUpperCase().startsWith(query));
    return [...starts, ...others].slice(0, MAX_SUGGESTIONS);
  }, [known, values, text]);

  const add = (items: string[]) => {
    const next = [...new Set([...values, ...items])];
    if (next.length > values.length) onChange(next);
    setText('');
    setActive(0);
  };
  const parse = (value: string) =>
    keepCase
      ? value
          .split(/[,;\n]+/)
          .map((item) => item.trim())
          .filter(Boolean)
      : parseSymbolList(value);

  const commit = () => {
    const suggestion = suggestions[active];
    if (open && suggestion && text.trim()) add([suggestion]);
    else if (text.trim()) add(parse(text));
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(values.join(', '));
      notify.success(`${label} copied`);
    } catch (problem) {
      notify.error(`The list could not be copied: ${messageOf(problem)}`);
    }
  };

  const shown = showAll ? values : values.slice(0, COLLAPSED_CHIPS);
  return (
    <Field label={label} help={help} error={error}>
      {(id) => (
        <div className="symbols">
          <div className="combo">
            <input
              ref={input}
              id={id}
              className="input"
              role="combobox"
              aria-expanded={open && suggestions.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                open && suggestions[active] ? `${listId}-${active}` : undefined
              }
              autoComplete="off"
              spellCheck={false}
              placeholder={placeholder}
              value={text}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onBlur={() => {
                setOpen(false);
                if (text.trim()) add(parse(text));
              }}
              onChange={(event) => {
                setText(event.target.value);
                setActive(0);
                setOpen(true);
              }}
              onPaste={(event) => {
                const items = parse(event.clipboardData.getData('text'));
                if (items.length < 2) return;
                event.preventDefault();
                add(items);
                setOpen(false); // Shows what was pasted instead of covering it.
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ',') {
                  event.preventDefault();
                  commit();
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setOpen(true);
                  setActive((index) => Math.min(suggestions.length - 1, index + 1));
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setActive((index) => Math.max(0, index - 1));
                } else if (event.key === 'Escape') {
                  setOpen(false);
                } else if (event.key === 'Backspace' && text === '' && values.length > 0) {
                  onChange(values.slice(0, -1));
                }
              }}
            />
            {values.length > 0 && (
              <>
                <IconButton label={`Copy ${label.toLowerCase()}`} onClick={() => void copy()}>
                  <Copy size={15} aria-hidden />
                </IconButton>
                <IconButton label={`Clear ${label.toLowerCase()}`} onClick={() => onChange([])}>
                  <X size={16} aria-hidden />
                </IconButton>
              </>
            )}
            <ul
              id={listId}
              role="listbox"
              aria-label={`${label} suggestions`}
              className="suggestions"
              hidden={!open || suggestions.length === 0}
            >
              {open &&
                suggestions.map((item, index) => (
                  <li
                    key={item}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === active}
                    // Keeps the focus in the field, so several markets can be added in a row.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      add([item]);
                    }}
                    onMouseEnter={() => setActive(index)}
                  >
                    {item}
                    {index === active && <Check size={14} aria-hidden />}
                  </li>
                ))}
            </ul>
          </div>
          {values.length > 0 && (
            <div className="chips">
              {shown.map((item) => {
                const unknown = known.length > 0 && !knownSet.has(item);
                return (
                  <span key={item} className="chip" data-unknown={unknown}>
                    <span title={unknown ? 'Not traded on this exchange' : undefined}>{item}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${item}`}
                      onClick={() => onChange(values.filter((value) => value !== item))}
                    >
                      <X size={12} aria-hidden />
                    </button>
                  </span>
                );
              })}
              {values.length > COLLAPSED_CHIPS && (
                <button type="button" className="link" onClick={() => setShowAll(!showAll)}>
                  {showAll ? 'Show fewer' : `Show all ${values.length}`}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Field>
  );
}
