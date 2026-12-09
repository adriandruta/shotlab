import { useContext } from 'react';
import type { Strategy } from '../../shared/strategy.ts';
import { EXCHANGES } from '../../shared/types.ts';
import {
  Field,
  IssuesContext,
  NumberField,
  RangeField,
  Section,
  SelectField,
  type NumberRange,
} from '../components/fields.tsx';
import { Segmented, Switch } from '../components/ui.tsx';
import { number, plural } from '../lib/format.ts';
import { NATR_INDICATORS, TIMEFRAMES, VOLUME_INDICATORS } from './options.ts';
import { PerformanceSection } from './PerformanceSection.tsx';
import { RuleList } from './RuleList.tsx';
import { useSettings } from './SettingsContext.ts';
import { WorkingHoursSection } from './WorkingHoursSection.tsx';

const rangeText = ({ min, max }: NumberRange, unit: string) =>
  `${number(min, Number.isInteger(min) ? 0 : 2)} to ${number(max, Number.isInteger(max) ? 0 : 2)}${unit}`;

const activeRules = (rules: { enabled: boolean }[]) =>
  plural(rules.filter((rule) => rule.enabled).length, 'active filter');

/** Reads and changes one group of the strategy. */
function useGroup<K extends keyof Strategy>(key: K) {
  const { draft, update } = useSettings();
  const set = (change: Partial<Strategy[K]>) =>
    update(({ strategy }) => void Object.assign(strategy[key], change));
  return [draft.strategy[key], set, `strategy.${key}`] as const;
}

/** In the order in which MoonTrader lists them. */
export function FilterSections() {
  const { draft } = useSettings();
  const { futures } = EXCHANGES[draft.exchange];
  return (
    <div className="block" id="settings-filters">
      {futures && (
        <>
          <SimpleRange
            id="maxLeverage"
            title="Exchange max leverage"
            label="Max leverage"
            unit="x"
            help="Only markets whose highest leverage on the exchange lies in this range."
          />
          <SimpleRange
            id="userLeverage"
            title="User set leverage"
            label="Your leverage"
            unit="x"
            help="Compares the leverage set under Account. The exchange limit of the market is applied first."
          />
        </>
      )}
      <SimpleRange
        id="priceStep"
        title="Price step filter"
        label="Price step"
        unit="%"
        help="The smallest possible price change as a share of the price. Large steps make small profits impossible."
      />
      {futures && (
        <>
          <SimpleRange
            id="markPrice"
            title="Mark price filter"
            label="Mark price deviation"
            unit="%"
            help="Difference between mark price and last price. The test compares both once a minute."
          />
          <SimpleRange
            id="fundingRate"
            title="Funding rate filter"
            label="Funding rate"
            unit="%"
            help="The test uses the rate that was finally charged, because earlier forecasts are not published."
          />
          <FundingTime />
        </>
      )}
      <Qav />
      <SymbolDelta />
      <OtherDelta />
      <VolumeSpikes />
      <Natr />
      <PerformanceSection />
      <Listing />
      <WorkingHoursSection />
    </div>
  );
}

interface SimpleRangeProps {
  id: 'maxLeverage' | 'userLeverage' | 'priceStep' | 'markPrice' | 'fundingRate';
  title: string;
  label: string;
  unit: string;
  help: string;
}

function SimpleRange({ id, title, label, unit, help }: SimpleRangeProps) {
  const [value, set, path] = useGroup(id);
  return (
    <Section
      title={title}
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={rangeText(value, unit)}
      help={help}
    >
      <RangeField label={label} path={path} value={value} onChange={set} unit={unit} />
    </Section>
  );
}

function FundingTime() {
  const [value, set, path] = useGroup('fundingTime');
  return (
    <Section
      title="Funding filter (time)"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={value.action === 'pause' ? 'Pause around funding' : 'Run only around funding'}
      help="Pauses, or runs only, around the moment when funding is paid."
    >
      <Segmented
        label="Funding action"
        value={value.action}
        options={[
          { value: 'pause', label: 'Pause around funding' },
          { value: 'run', label: 'Run only then' },
        ]}
        onChange={(action) => set({ action })}
      />
      <Switch
        label="Time window"
        checked={value.time.enabled}
        onChange={(enabled) => set({ time: { ...value.time, enabled } })}
      />
      {value.time.enabled && (
        <div className="grid">
          <NumberField
            label="Before funding"
            path={`${path}.time.before`}
            value={value.time.before}
            onChange={(before) => set({ time: { ...value.time, before } })}
            unit="sec"
          />
          <NumberField
            label="After funding"
            path={`${path}.time.after`}
            value={value.time.after}
            onChange={(after) => set({ time: { ...value.time, after } })}
            unit="sec"
          />
        </div>
      )}
      <Switch
        label="Only for these rates"
        checked={value.rate.enabled}
        onChange={(enabled) => set({ rate: { ...value.rate, enabled } })}
      />
      {value.rate.enabled && (
        <RangeField
          label="Rate in this window"
          path={`${path}.rate`}
          value={value.rate}
          onChange={(range) => set({ rate: { ...value.rate, ...range } })}
          unit="%"
        />
      )}
    </Section>
  );
}

function Qav() {
  const [value, set, path] = useGroup('qav');
  return (
    <Section
      title="Symbol QAV filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={activeRules(value.filters)}
      help="Traded volume in the quote asset over a rolling window."
    >
      <RuleList
        name="QAV filter"
        rules={value.filters}
        create={() => ({ enabled: true, timeframe: 86_400, range: { min: 10e6, max: 1e12 } })}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => (
          <>
            <SelectField
              label="Timeframe"
              value={rule.timeframe}
              options={TIMEFRAMES}
              onChange={(timeframe) => setRule({ timeframe })}
            />
            <RangeField
              label="Volume"
              path={`${path}.filters.${index}.range`}
              value={rule.range}
              onChange={(range) => setRule({ range })}
            />
          </>
        )}
      </RuleList>
    </Section>
  );
}

// --- delta ---------------------------------------------------------------------------------------

const newDelta = () => ({
  enabled: true,
  relative: false,
  timeframe: 3600,
  cancelIfOutOfRange: false,
  range: { min: 1, max: 100 },
});

function SymbolDelta() {
  const [value, set, path] = useGroup('symbolDelta');
  return (
    <Section
      title="Symbol delta filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={activeRules(value.filters)}
      help="How much the market itself has moved over a rolling window."
    >
      <RuleList
        name="Delta filter"
        rules={value.filters}
        create={newDelta}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => (
          <DeltaFields rule={rule} set={setRule} path={`${path}.filters.${index}.range`} />
        )}
      </RuleList>
    </Section>
  );
}

function OtherDelta() {
  const { markets } = useSettings();
  const issues = useContext(IssuesContext);
  const [value, set, path] = useGroup('otherDelta');
  return (
    <Section
      title="Other symbols delta filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={activeRules(value.filters)}
      help="Trades only while another market, usually Bitcoin, moves within a range."
    >
      <datalist id="all-markets">
        {markets.map((market) => (
          <option key={market.symbol} value={market.symbol} />
        ))}
      </datalist>
      <RuleList
        name="Other delta filter"
        rules={value.filters}
        create={() => ({ ...newDelta(), symbol: 'BTCUSDT', range: { min: 0, max: 1 } })}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => (
          <>
            <Field label="Symbol" error={issues.get(`${path}.filters.${index}.symbol`)}>
              {(id) => (
                <input
                  id={id}
                  className="input"
                  list="all-markets"
                  autoComplete="off"
                  value={rule.symbol}
                  onChange={(event) => setRule({ symbol: event.target.value.toUpperCase().trim() })}
                />
              )}
            </Field>
            <DeltaFields rule={rule} set={setRule} path={`${path}.filters.${index}.range`} />
          </>
        )}
      </RuleList>
    </Section>
  );
}

interface DeltaValue {
  relative: boolean;
  timeframe: number;
  cancelIfOutOfRange: boolean;
  range: NumberRange;
}

interface DeltaFieldsProps {
  rule: DeltaValue;
  set: (change: Partial<DeltaValue>) => void;
  path: string;
}

function DeltaFields({ rule, set, path }: DeltaFieldsProps) {
  return (
    <>
      <SelectField
        label="Delta type"
        value={rule.relative ? 'relative' : 'absolute'}
        options={[
          { value: 'absolute', label: 'Absolute' },
          { value: 'relative', label: 'Relative' },
        ]}
        onChange={(type) => set({ relative: type === 'relative' })}
        help="Absolute is the full range from low to high. Relative is the change from the start of the window to now and can be negative."
      />
      <SelectField
        label="Timeframe"
        value={rule.timeframe}
        options={TIMEFRAMES}
        onChange={(timeframe) => set({ timeframe })}
      />
      <RangeField
        label="Delta"
        path={path}
        value={rule.range}
        onChange={(range) => set({ range })}
        unit="%"
      />
      <CancelSwitch value={rule.cancelIfOutOfRange} set={set} />
    </>
  );
}

interface CancelSwitchProps {
  value: boolean;
  set: (change: { cancelIfOutOfRange: boolean }) => void;
}

function CancelSwitch({ value, set }: CancelSwitchProps) {
  return (
    <div className="full">
      <Switch
        label="Cancel order if out of range"
        checked={value}
        onChange={(cancelIfOutOfRange) => set({ cancelIfOutOfRange })}
        help="On: a resting order is cancelled when the value leaves the range. Off: the order stays, only new ones are held back."
      />
    </div>
  );
}

// --- volume and volatility -----------------------------------------------------------------------

function VolumeSpikes() {
  const [value, set, path] = useGroup('volumeSpike');
  return (
    <Section
      title="Volume spikes filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={activeRules(value.filters)}
      help="Volume per minute in the short window divided by volume per minute in the long one. A value of 5 means five times the usual volume."
    >
      <RuleList
        name="Volume filter"
        rules={value.filters}
        create={() => ({
          enabled: true,
          indicator: 'M1' as const,
          cancelIfOutOfRange: false,
          range: { min: 0, max: 5 },
        })}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => (
          <>
            <SelectField
              label="Windows"
              value={rule.indicator}
              options={VOLUME_INDICATORS}
              onChange={(indicator) => setRule({ indicator })}
            />
            <RangeField
              label="Spike factor"
              path={`${path}.filters.${index}.range`}
              value={rule.range}
              onChange={(range) => setRule({ range })}
              unit="x"
            />
            <CancelSwitch value={rule.cancelIfOutOfRange} set={setRule} />
          </>
        )}
      </RuleList>
    </Section>
  );
}

function Natr() {
  const [value, set, path] = useGroup('natr');
  return (
    <Section
      title="Normalized ATR filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={activeRules(value.filters)}
      help="Average true range of the last 14 candles as a share of the price: a measure of usual volatility."
    >
      <RuleList
        name="NATR filter"
        rules={value.filters}
        create={() => ({
          enabled: true,
          indicator: 'M5' as const,
          cancelIfOutOfRange: false,
          range: { min: 0.3, max: 100 },
        })}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => (
          <>
            <SelectField
              label="Candles"
              value={rule.indicator}
              options={NATR_INDICATORS}
              onChange={(indicator) => setRule({ indicator })}
            />
            <RangeField
              label="NATR"
              path={`${path}.filters.${index}.range`}
              value={rule.range}
              onChange={(range) => setRule({ range })}
              unit="%"
            />
            <CancelSwitch value={rule.cancelIfOutOfRange} set={setRule} />
          </>
        )}
      </RuleList>
    </Section>
  );
}

function Listing() {
  const [value, set, path] = useGroup('listing');
  return (
    <Section
      title="Listing filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={value.mode === 'only' ? 'Only new listings' : 'No new listings'}
      help="Concerns markets that were listed during the test period."
    >
      <Segmented
        label="Listing mode"
        value={value.mode}
        options={[
          { value: 'only', label: 'Only new listings' },
          { value: 'exclude', label: 'Leave them out' },
        ]}
        onChange={(mode) => set({ mode })}
      />
      <NumberField
        label="Counts as new for"
        path={`${path}.duration`}
        value={value.duration}
        onChange={(duration) => set({ duration })}
        unit="sec"
      />
    </Section>
  );
}
