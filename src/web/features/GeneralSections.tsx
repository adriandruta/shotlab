import { EXCHANGES } from '../../shared/types.ts';
import { Field, NumberField, RangeField, Section, SelectField } from '../components/fields.tsx';
import { Segmented, Switch } from '../components/ui.tsx';
import { quoteOf, useSettings } from './SettingsContext.ts';

export function GeneralSection() {
  const { draft, update } = useSettings();
  const value = draft.strategy.general;
  const path = 'strategy.general';
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.general, change));
  const limits = [
    ['tradeLatency', 'Trade latency limit', 'Trade latency range'],
    ['orderLatency', 'Order latency limit', 'Order latency range'],
  ] as const;
  return (
    <div className="block" id="settings-general">
      <div className="grid">
        <SelectField
          label="Auto restart"
          value={value.autoRestart}
          options={[
            { value: 'afterDelay', label: 'After a delay' },
            { value: 'once', label: 'Run once' },
          ]}
          onChange={(autoRestart) => set({ autoRestart })}
          help="What happens after an order has filled. Run once waits until the market has left the filters and come back."
        />
        {value.autoRestart === 'afterDelay' && (
          <NumberField
            label="Restart delay"
            path={`${path}.restartDelay`}
            value={value.restartDelay}
            onChange={(restartDelay) => set({ restartDelay })}
            unit="sec"
          />
        )}
        <NumberField
          label="Filter check frequency"
          path={`${path}.filterCheckFrequency`}
          value={value.filterCheckFrequency}
          onChange={(filterCheckFrequency) => set({ filterCheckFrequency })}
          unit="sec"
          help="How often all filters are evaluated."
        />
      </div>
      {limits.map(([key, title, label]) => (
        <Section
          key={key}
          title={title}
          path={`${path}.${key}`}
          toggle={{
            enabled: value[key].enabled,
            onChange: (enabled) => set({ [key]: { ...value[key], enabled } }),
          }}
          help="Compared with the latency set under Account, which stays the same for the whole test."
        >
          <RangeField
            label={label}
            path={`${path}.${key}`}
            value={value[key]}
            onChange={(range) => set({ [key]: { ...value[key], ...range } })}
            unit="sec"
          />
        </Section>
      ))}
    </div>
  );
}

export function AccountSection() {
  const { draft, update, markets } = useSettings();
  const value = draft.execution;
  const path = 'execution';
  const set = (change: Partial<typeof value>) =>
    update((next) => void Object.assign(next.execution, change));
  const { futures } = EXCHANGES[draft.exchange];
  return (
    <div className="block" id="settings-account">
      <div className="grid">
        <NumberField
          label="Starting balance"
          path={`${path}.balance`}
          value={value.balance}
          onChange={(balance) => set({ balance })}
          unit={quoteOf(draft, markets)}
        />
        {futures && (
          <NumberField
            label="Leverage"
            path={`${path}.leverage`}
            value={value.leverage}
            onChange={(leverage) => set({ leverage })}
            unit="x"
            help="Lowered automatically where the exchange allows less. Positions use isolated margin."
          />
        )}
        <NumberField
          label="Maker fee"
          path={`${path}.makerFee`}
          value={value.makerFee}
          onChange={(makerFee) => set({ makerFee })}
          unit="%"
          help="Set to the exchange's standard rate. Enter your own if you have a discount."
        />
        <NumberField
          label="Taker fee"
          path={`${path}.takerFee`}
          value={value.takerFee}
          onChange={(takerFee) => set({ takerFee })}
          unit="%"
        />
        <NumberField
          label="Order latency"
          path={`${path}.orderLatencyMs`}
          value={value.orderLatencyMs}
          onChange={(orderLatencyMs) => set({ orderLatencyMs })}
          unit="ms"
          help="Time until the exchange has carried out an order, a move or a cancellation. MoonTrader shows your real value."
        />
        <NumberField
          label="Trade latency"
          path={`${path}.dataLatencyMs`}
          value={value.dataLatencyMs}
          onChange={(dataLatencyMs) => set({ dataLatencyMs })}
          unit="ms"
          help="Time until your core sees a trade."
        />
        <NumberField
          label="Slippage"
          path={`${path}.slippage`}
          value={value.slippage}
          onChange={(slippage) => set({ slippage })}
          unit="%"
          help="Lost on every market close. Raise it for thin markets or large orders."
        />
      </div>
      <Field
        label="A limit order fills when"
        help="Passes is the careful choice: at exactly your price others may be first in the queue."
      >
        {() => (
          <Segmented
            label="A limit order fills when"
            value={value.fillModel}
            options={[
              { value: 'through', label: 'Price passes it' },
              { value: 'touch', label: 'Price touches it' },
            ]}
            onChange={(fillModel) => set({ fillModel })}
          />
        )}
      </Field>
      {futures && (
        <Switch
          label="Charge funding"
          checked={value.includeFunding}
          onChange={(includeFunding) => set({ includeFunding })}
        />
      )}
      <Switch
        label="Fast mode"
        checked={draft.smartDownload}
        onChange={(smartDownload) => update((next) => void (next.smartDownload = smartDownload))}
        help="Downloads and replays only the stretches in which a price move was large enough to reach an order. Where exactly an order waits inside its buffer can then differ a little from a full replay. Turn it off to replay every single trade."
      />
    </div>
  );
}
