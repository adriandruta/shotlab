import { CalendarClock } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { DAY, EXCHANGES, HOUR, MINUTE, type ExchangeId } from '../../shared/types.ts';
import { Field, IssuesContext, SelectField } from '../components/fields.tsx';
import { Segmented } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { switchExchange } from '../lib/draft.ts';
import { formatDateTime, formatPeriod, fromLocalInput, toLocalInput } from '../lib/format.ts';
import { useNow } from '../lib/hooks.ts';
import { useSettings } from './SettingsContext.ts';

const PERIODS = [
  { value: 15, label: '15m' },
  { value: 60, label: '1h' },
  { value: 240, label: '4h' },
  { value: 720, label: '12h' },
  { value: 1440, label: '24h' },
  { value: 4320, label: '3d' },
  { value: 10_080, label: '7d' },
  { value: 0, label: 'Custom' },
];

const EXCHANGE_OPTIONS = Object.values(EXCHANGES).map(({ id, label }) => ({ value: id, label }));

export function PeriodSection() {
  const { draft, update } = useSettings();
  const issues = useContext(IssuesContext);
  const { range, exchange } = draft;
  const availableUntil = useAvailability(exchange);

  const choose = (minutes: number) =>
    update((next) => {
      if (minutes > 0) {
        next.range = { type: 'last', minutes };
      } else if (next.range.type === 'last') {
        const to = Math.floor(Date.now() / MINUTE) * MINUTE;
        next.range = { type: 'custom', from: to - next.range.minutes * MINUTE, to };
      }
    });

  const now = useNow(false);
  const end = range.type === 'last' ? now : range.to;
  const isPreset = range.type === 'last' && PERIODS.some((p) => p.value === range.minutes);
  return (
    <div className="block" id="settings-period">
      <SelectField
        label="Exchange"
        value={exchange}
        options={EXCHANGE_OPTIONS}
        onChange={(value) => update((next) => switchExchange(next, value))}
      />
      <Field
        label="Test period"
        error={issues.get('range') ?? issues.get('range.minutes')}
        help="The settings are replayed on everything that was traded in this time. Days that ended two or more days ago load fastest, because they come as one file per market."
      >
        {() => (
          <Segmented
            label="Test period"
            value={range.type === 'custom' ? 0 : isPreset ? range.minutes : -1}
            options={PERIODS}
            onChange={choose}
          />
        )}
      </Field>
      {range.type === 'custom' && (
        // One below the other: side by side, a 12-hour clock would lose its AM or PM.
        <div className="grid grid-single">
          {(['from', 'to'] as const).map((edge) => (
            <Field
              key={edge}
              label={edge === 'from' ? 'From' : 'Until'}
              error={issues.get(`range.${edge}`) && 'Choose a date and time'}
            >
              {(id) => (
                <input
                  id={id}
                  type="datetime-local"
                  className="input"
                  max={toLocalInput(now)}
                  value={Number.isFinite(range[edge]) ? toLocalInput(range[edge]) : ''}
                  onChange={(event) => {
                    const value = fromLocalInput(event.target.value);
                    update((next) => {
                      if (next.range.type === 'custom') next.range[edge] = value;
                    });
                  }}
                />
              )}
            </Field>
          ))}
        </div>
      )}
      {range.type === 'custom' && !issues.has('range') && range.to > range.from && (
        <p className="note with-icon">
          <CalendarClock size={14} aria-hidden />
          {formatPeriod(range.from, range.to)}, your local time
        </p>
      )}
      {exchange === 'bybit-linear' && availableUntil !== null && end > availableUntil && (
        <div className="callout">
          <p>
            Bybit publishes its trades once a day, currently up to{' '}
            <strong>{formatDateTime(availableUntil)}</strong>. For newer periods:
          </p>
          <Segmented
            label="Newer Bybit periods"
            value={draft.bybitRecent}
            options={[
              { value: 'binance', label: 'Use Binance trades' },
              { value: 'block', label: 'Do not run' },
            ]}
            onChange={(value) => update((next) => void (next.bybitRecent = value))}
          />
        </div>
      )}
    </div>
  );
}

/** Until when the exchange has trades; null when it is unknown or does not matter. */
function useAvailability(exchange: ExchangeId): number | null {
  const [known, setKnown] = useState<number | null>(null);
  const limited = exchange === 'bybit-linear';
  useEffect(() => {
    if (!limited) return;
    let current = true;
    api.availability('bybit-linear').then(
      ({ until }) => current && setKnown(until),
      // Without an answer assume the usual case: yesterday is published, today is not.
      () => current && setKnown(Math.floor((Date.now() - 2 * HOUR) / DAY) * DAY),
    );
    return () => {
      current = false;
    };
  }, [limited]);
  return limited ? known : null;
}
