import { useContext, useMemo, useRef, useState } from 'react';
import { IssuesContext, NumberField, Section, SelectField } from '../components/fields.tsx';
import { SymbolList } from '../components/SymbolList.tsx';
import { Segmented, Switch } from '../components/ui.tsx';
import { plural } from '../lib/format.ts';
import { SORT_METRICS, TIMEFRAMES } from './options.ts';
import { RuleList } from './RuleList.tsx';
import { useSettings } from './SettingsContext.ts';

type Mode = 'whitelist' | 'quoteAssets';

export function MarketsSection() {
  const { draft, update, markets } = useSettings();
  const issues = useContext(IssuesContext);
  const { whitelist, quoteAssets, blacklist, types } = draft.strategy.markets;
  const [mode, setMode] = useState<Mode>(
    whitelist.length === 0 && quoteAssets.length > 0 ? 'quoteAssets' : 'whitelist',
  );
  /** Switching back and forth must not lose a long list. */
  const parked = useRef<Record<Mode, string[]>>({ whitelist: [], quoteAssets: ['USDT'] });

  const known = useMemo(
    () => ({
      symbols: markets.map((market) => market.symbol),
      quotes: [...new Set(markets.map((market) => market.quote))].sort(),
      types: [...new Set(markets.flatMap((market) => market.types))].sort(),
    }),
    [markets],
  );

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    parked.current[mode] = draft.strategy.markets[mode];
    update(({ strategy }) => {
      strategy.markets[mode] = [];
      strategy.markets[next] = parked.current[next];
    });
    setMode(next);
  };

  const matching = useMemo(() => {
    const blocked = new Set(blacklist);
    const quotes = new Set(quoteAssets);
    return markets.filter((market) => quotes.has(market.quote) && !blocked.has(market.symbol))
      .length;
  }, [markets, quoteAssets, blacklist]);

  const set = (key: 'whitelist' | 'quoteAssets' | 'blacklist' | 'types') => (values: string[]) =>
    update(({ strategy }) => void (strategy.markets[key] = values));
  const missing = issues.get('strategy.markets');

  return (
    <div className="block" id="settings-markets">
      <Segmented
        label="How to choose markets"
        value={mode}
        options={[
          { value: 'whitelist', label: 'Chosen markets' },
          { value: 'quoteAssets', label: 'All of a quote asset' },
        ]}
        onChange={switchMode}
      />
      {mode === 'whitelist' ? (
        <SymbolList
          label="Whitelist"
          values={whitelist}
          onChange={set('whitelist')}
          known={known.symbols}
          placeholder="Type or paste, e.g. SOLUSDT, ARCUSDT"
          error={missing}
        />
      ) : (
        <>
          <SymbolList
            label="Quote assets"
            values={quoteAssets}
            onChange={set('quoteAssets')}
            known={known.quotes}
            placeholder="e.g. USDT"
            error={missing}
          />
          {matching > 0 && (
            <p className="note">
              {plural(matching, 'market')}. The first test of a period has to download their trades,
              which can take many minutes on Binance. An active markets filter or a larger shot
              distance shortens it.
            </p>
          )}
        </>
      )}
      <SymbolList
        label="Blacklist"
        values={blacklist}
        onChange={set('blacklist')}
        known={known.symbols}
        placeholder="Markets to leave out"
        help="Always wins over the whitelist and quote assets."
      />
      {known.types.length > 0 && (
        <SymbolList
          label="Types"
          values={types}
          onChange={set('types')}
          known={known.types}
          placeholder="Any category"
          help="Only markets in one of these exchange categories, e.g. Meme or Layer-1. Empty means all."
          keepCase
        />
      )}
      <ActiveMarkets />
    </div>
  );
}

function ActiveMarkets() {
  const { draft, update } = useSettings();
  const value = draft.strategy.activeMarkets;
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.activeMarkets, change));
  const path = 'strategy.activeMarkets';
  return (
    <Section
      title="Active markets filter"
      path={path}
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={`Best ${value.maxActive}`}
      help="Ranks all selected markets and works only on the best ones."
    >
      <div className="grid">
        <NumberField
          label="Max active"
          path={`${path}.maxActive`}
          value={value.maxActive}
          onChange={(maxActive) => set({ maxActive })}
          help="How many markets may be traded at the same time."
        />
        <NumberField
          label="Ignore first"
          path={`${path}.ignoreFirst`}
          value={value.ignoreFirst}
          onChange={(ignoreFirst) => set({ ignoreFirst })}
          help="Skips this many markets at the top of the ranking."
        />
        <NumberField
          label="Sort frequency"
          path={`${path}.sortFrequency`}
          value={value.sortFrequency}
          onChange={(sortFrequency) => set({ sortFrequency })}
          unit="sec"
          help="How often the ranking is refreshed. Rankings are built from 1-minute candles, so values below 60 behave like 60."
        />
      </div>
      <Switch
        label="No slot backfill"
        checked={value.noSlotBackfill}
        onChange={(noSlotBackfill) => set({ noSlotBackfill })}
        help="On: a ranked market that fails another filter keeps its slot empty. Off: the next market in the ranking takes the slot."
      />
      <RuleList
        name="Sorting"
        rules={value.sorts}
        create={() => ({
          enabled: true,
          metric: 'absoluteDelta' as const,
          timeframe: 3600,
          direction: 'desc' as const,
        })}
        onChange={(sorts) => set({ sorts })}
      >
        {(rule, setRule) => (
          <>
            <SelectField
              label="Metric"
              value={rule.metric}
              options={SORT_METRICS}
              onChange={(metric) => setRule({ metric })}
            />
            {rule.metric !== 'qav24h' && (
              <SelectField
                label="Timeframe"
                value={rule.timeframe}
                options={TIMEFRAMES}
                onChange={(timeframe) => setRule({ timeframe })}
              />
            )}
            <SelectField
              label="Direction"
              value={rule.direction}
              options={[
                { value: 'desc', label: 'Highest first' },
                { value: 'asc', label: 'Lowest first' },
              ]}
              onChange={(direction) => setRule({ direction })}
            />
          </>
        )}
      </RuleList>
    </Section>
  );
}
