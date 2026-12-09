import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton, Switch } from '../components/ui.tsx';

const MAX_RULES = 20;

/** For use inside a sentence; keeps abbreviations such as QAV. */
const inSentence = (name: string) => (/^[A-Z]{2}/.test(name) ? name : name.toLowerCase());

interface RuleListProps<T extends { enabled: boolean }> {
  /** Singular, e.g. "delta filter". */
  name: string;
  rules: T[];
  create: () => T;
  onChange: (rules: T[]) => void;
  children: (rule: T, set: (change: Partial<T>) => void, index: number) => ReactNode;
}

/** The "add several filters" pattern shared by many MoonTrader filters. */
export function RuleList<T extends { enabled: boolean }>(props: RuleListProps<T>) {
  const { name, rules, create, onChange, children } = props;
  return (
    <div className="rules">
      {rules.map((rule, index) => {
        const set = (change: Partial<T>) =>
          onChange(rules.map((item, i) => (i === index ? { ...item, ...change } : item)));
        return (
          <fieldset key={index} className="rule" data-off={!rule.enabled}>
            <legend>
              {name} {index + 1}
            </legend>
            <div className="rule-head">
              <Switch
                label={`${name} ${index + 1}`}
                checked={rule.enabled}
                onChange={(enabled) => set({ enabled } as Partial<T>)}
              />
              <IconButton
                label={`Remove ${inSentence(name)} ${index + 1}`}
                onClick={() => onChange(rules.filter((_, i) => i !== index))}
              >
                <Trash2 size={15} aria-hidden />
              </IconButton>
            </div>
            {rule.enabled && <div className="grid">{children(rule, set, index)}</div>}
          </fieldset>
        );
      })}
      {rules.length === 0 && <p className="note">Nothing is checked until you add one.</p>}
      <Button
        size="small"
        icon={<Plus size={14} aria-hidden />}
        disabled={rules.length >= MAX_RULES}
        onClick={() => onChange([...rules, create()])}
      >
        Add {inSentence(name)}
      </Button>
    </div>
  );
}
