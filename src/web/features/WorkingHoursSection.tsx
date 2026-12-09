import { Plus, Trash2 } from 'lucide-react';
import { useContext } from 'react';
import type { Strategy } from '../../shared/strategy.ts';
import { IssuesContext, Section, SelectField } from '../components/fields.tsx';
import { Button, IconButton, Segmented, Switch } from '../components/ui.tsx';
import { WEEKDAYS, WEEK_ORDER } from './options.ts';
import { useSettings } from './SettingsContext.ts';

type Interval = Strategy['workingHours']['weekly'][number];

const MAX_INTERVALS = 24;

/** Whole and half hours plus the few quarter-hour zones, and whatever is set already. */
function offsetOptions(current: number) {
  const offsets = new Set([345, 525, 765, current]);
  for (let minutes = -720; minutes <= 840; minutes += 30) offsets.add(minutes);
  return [...offsets]
    .sort((a, b) => a - b)
    .map((minutes) => {
      const size = Math.abs(minutes);
      const time = `${Math.floor(size / 60)}:${String(size % 60).padStart(2, '0')}`;
      const sign = minutes < 0 ? '−' : '+';
      return { value: minutes, label: minutes === 0 ? 'UTC' : `UTC${sign}${time}` };
    });
}

export function WorkingHoursSection() {
  const { draft, update } = useSettings();
  const value = draft.strategy.workingHours;
  const path = 'strategy.workingHours';
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.workingHours, change));
  const toggleDay = (day: number) =>
    set({
      days: value.days.includes(day)
        ? value.days.filter((item) => item !== day)
        : [...value.days, day].sort(),
    });

  return (
    <Section
      title="Working hours"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={`${value.days.length} of 7 days`}
      help="Orders are placed only during these times. An interval such as 22:00 to 02:00 runs past midnight."
    >
      <div className="days" role="group" aria-label="Days">
        {WEEK_ORDER.map((day) => (
          <button
            key={day}
            type="button"
            aria-pressed={value.days.includes(day)}
            onClick={() => toggleDay(day)}
          >
            {WEEKDAYS[day]}
          </button>
        ))}
      </div>
      {value.days.length === 0 && <p className="note">No day is chosen, so nothing will trade.</p>}
      <Segmented
        label="Hours apply to"
        value={value.type}
        options={[
          { value: 'weekly', label: 'Same every day' },
          { value: 'daily', label: 'Each day its own' },
        ]}
        onChange={(type) => set({ type })}
      />
      {value.type === 'weekly' ? (
        <Intervals
          name="Every day"
          path={`${path}.weekly`}
          intervals={value.weekly}
          onChange={(weekly) => set({ weekly })}
        />
      ) : (
        WEEK_ORDER.filter((day) => value.days.includes(day)).map((day) => (
          <Intervals
            key={day}
            name={WEEKDAYS[day]}
            path={`${path}.daily.${day}`}
            intervals={value.daily[day] ?? []}
            onChange={(intervals) =>
              set({ daily: value.daily.map((item, i) => (i === day ? intervals : item)) })
            }
          />
        ))
      )}
      <SelectField
        label="Time zone"
        value={value.utcOffsetMinutes}
        options={offsetOptions(value.utcOffsetMinutes)}
        onChange={(utcOffsetMinutes) => set({ utcOffsetMinutes })}
        help="Choose the time zone your MoonTrader core uses."
      />
      <Switch
        label="Stop for good outside working hours"
        checked={value.stopOutside}
        onChange={(stopOutside) => set({ stopOutside })}
        help="On: the algorithm stops at the end of the first working interval. Off: it pauses until the next one."
      />
    </Section>
  );
}

interface IntervalsProps {
  name: string;
  path: string;
  intervals: Interval[];
  onChange: (intervals: Interval[]) => void;
}

function Intervals({ name, path, intervals, onChange }: IntervalsProps) {
  const issues = useContext(IssuesContext);
  const set = (index: number, change: Partial<Interval>) =>
    onChange(intervals.map((item, i) => (i === index ? { ...item, ...change } : item)));
  return (
    <fieldset className="intervals">
      <legend>{name}</legend>
      {intervals.map((interval, index) => (
        <div key={index} className="interval">
          {(['from', 'to'] as const).map((edge) => (
            <input
              key={edge}
              type="time"
              step={interval[edge].length > 5 ? 1 : 60}
              className="input"
              aria-label={`${name}, interval ${index + 1}, ${edge}`}
              aria-invalid={issues.has(`${path}.${index}.${edge}`) || undefined}
              value={interval[edge]}
              onChange={(event) => set(index, { [edge]: event.target.value })}
            />
          ))}
          <IconButton
            label={`Remove interval ${index + 1}, ${name}`}
            onClick={() => onChange(intervals.filter((_, i) => i !== index))}
          >
            <Trash2 size={15} aria-hidden />
          </IconButton>
        </div>
      ))}
      <Button
        size="small"
        icon={<Plus size={14} aria-hidden />}
        disabled={intervals.length >= MAX_INTERVALS}
        onClick={() => onChange([...intervals, { from: '09:00', to: '18:00' }])}
      >
        Add interval
      </Button>
    </fieldset>
  );
}
