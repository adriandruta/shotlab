import { useMemo } from 'react';
import type { PerformanceRule } from '../../shared/strategy.ts';
import { NumberField, RangeField, Section, SelectField } from '../components/fields.tsx';
import { SymbolList } from '../components/SymbolList.tsx';
import { plural } from '../lib/format.ts';
import { performanceWindows } from './options.ts';
import { RuleList } from './RuleList.tsx';
import { useSettings } from './SettingsContext.ts';

const newRule = (): PerformanceRule => ({
  enabled: true,
  source: 'algoSymbol',
  symbols: [],
  quotes: [],
  timeframeMs: 3_600_000,
  metric: 'profit',
  isRange: false,
  min: -5,
  max: 0,
  action: 'pause',
  sleepTime: 900,
});

export function PerformanceSection() {
  const { draft, update, markets } = useSettings();
  const value = draft.strategy.performance;
  const path = 'strategy.performance';
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.performance, change));
  const symbols = useMemo(() => markets.map((market) => market.symbol), [markets]);
  const quotes = useMemo(() => [...new Set(markets.map((m) => m.quote))].sort(), [markets]);

  return (
    <Section
      title="Performance filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={plural(value.filters.filter((rule) => rule.enabled).length, 'active filter')}
      help="Pauses or stops a market depending on the results so far. The test only knows the trades it has simulated itself."
    >
      <RuleList
        name="Performance rule"
        rules={value.filters}
        create={newRule}
        onChange={(filters) => set({ filters })}
      >
        {(rule, setRule, index) => {
          const at = `${path}.filters.${index}`;
          const unit = rule.metric === 'priceDelta' ? '%' : '';
          return (
            <>
              <SelectField
                label="Look at"
                value={rule.source}
                options={[
                  { value: 'algoSymbol', label: 'Algo symbol' },
                  { value: 'globalSymbol', label: 'Global by symbol' },
                  { value: 'algoTotal', label: 'Algo total' },
                  { value: 'custom', label: 'Custom key' },
                ]}
                onChange={(source) => setRule({ source })}
                help="By symbol judges every market on its own trades. Total judges all trades together. In a test, algo symbol and global by symbol are the same."
              />
              <SelectField
                label="Timeframe"
                value={rule.timeframeMs}
                options={performanceWindows(rule.timeframeMs)}
                onChange={(timeframeMs) => setRule({ timeframeMs })}
              />
              <SelectField
                label="Measure"
                value={rule.metric}
                options={[
                  { value: 'profit', label: 'Profit' },
                  { value: 'priceDelta', label: 'Sum of price deltas' },
                  { value: 'profitFactor', label: 'Profit factor' },
                ]}
                onChange={(metric) => setRule({ metric })}
              />
              <SelectField
                label="Keep running while"
                value={rule.isRange ? 'range' : 'above'}
                options={[
                  { value: 'above', label: 'Above a value' },
                  { value: 'range', label: 'Within a range' },
                ]}
                onChange={(mode) => setRule({ isRange: mode === 'range' })}
              />
              {rule.isRange ? (
                <RangeField
                  label="Allowed range"
                  path={at}
                  value={rule}
                  onChange={({ min, max }) => setRule({ min, max })}
                  unit={unit}
                />
              ) : (
                <NumberField
                  label="Must stay above"
                  path={`${at}.min`}
                  value={rule.min}
                  onChange={(min) => setRule({ min })}
                  unit={unit}
                />
              )}
              <SelectField
                label="Otherwise"
                value={rule.action}
                options={[
                  { value: 'pause', label: 'Pause' },
                  { value: 'stop', label: 'Stop for good' },
                ]}
                onChange={(action) => setRule({ action })}
              />
              {rule.action === 'pause' && (
                <NumberField
                  label="Pause for"
                  path={`${at}.sleepTime`}
                  value={rule.sleepTime}
                  onChange={(sleepTime) => setRule({ sleepTime })}
                  unit="sec"
                />
              )}
              {rule.source === 'custom' && (
                <div className="full">
                  <SymbolList
                    label="Count trades in markets"
                    values={rule.symbols}
                    onChange={(next) => setRule({ symbols: next })}
                    known={symbols}
                    placeholder="All markets"
                  />
                  <SymbolList
                    label="Count trades in quote assets"
                    values={rule.quotes}
                    onChange={(next) => setRule({ quotes: next })}
                    known={quotes}
                    placeholder="All quote assets"
                  />
                </div>
              )}
            </>
          );
        }}
      </RuleList>
    </Section>
  );
}
