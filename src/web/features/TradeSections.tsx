import { Field, NumberField, Section, SelectField } from '../components/fields.tsx';
import { Segmented, Switch } from '../components/ui.tsx';
import { EXCHANGES } from '../../shared/types.ts';
import { number, percent, signedPercent } from '../lib/format.ts';
import { quoteOf, useSettings } from './SettingsContext.ts';

export function ShotSection() {
  const { draft, update, markets } = useSettings();
  const { shot, order } = draft.strategy;
  const set = (change: Partial<typeof shot>) =>
    update(({ strategy }) => void Object.assign(strategy.shot, change));
  const setOrder = (change: Partial<typeof order>) =>
    update(({ strategy }) => void Object.assign(strategy.order, change));
  const { futures } = EXCHANGES[draft.exchange];
  const path = 'strategy.shot';

  return (
    <div className="block" id="settings-shot">
      <Field
        label="Side"
        help="Buy places the order below the price and catches drops. Sell places it above and catches spikes."
      >
        {() => (
          <Segmented
            label="Side"
            value={order.side}
            options={
              futures
                ? [
                    { value: 'buy', label: 'Buy' },
                    { value: 'sell', label: 'Sell' },
                  ]
                : [{ value: 'buy', label: 'Buy' }]
            }
            onChange={(side) => setOrder({ side })}
          />
        )}
      </Field>
      <div className="grid">
        <NumberField
          label="Distance"
          path={`${path}.distance`}
          value={shot.distance}
          onChange={(distance) => set({ distance })}
          unit="%"
          help="How far from the price the order waits."
        />
        <NumberField
          label="Buffer"
          path={`${path}.buffer`}
          value={shot.buffer}
          onChange={(buffer) => set({ buffer })}
          unit="%"
          help="Total width of the zone in which the price may move without the order being moved. Half of it lies on each side."
        />
        <NumberField
          label="Follow price delay"
          path={`${path}.followPriceDelay`}
          value={shot.followPriceDelay}
          onChange={(followPriceDelay) => set({ followPriceDelay })}
          unit="sec"
          help="Wait before the order follows a price that moves away from it."
        />
        <NumberField
          label="Replace delay"
          path={`${path}.replaceDelay`}
          value={shot.replaceDelay}
          onChange={(replaceDelay) => set({ replaceDelay })}
          unit="sec"
          help="Wait before the order backs off from a price that moves towards it. During this wait a fast move can fill it."
        />
        <NumberField
          label="Order size"
          path="strategy.order.size"
          value={order.size}
          onChange={(size) => setOrder({ size })}
          unit={order.sizeType === 'percent' ? '% of balance' : quoteOf(draft, markets)}
        />
        <SelectField
          label="Size in"
          value={order.sizeType}
          options={[
            { value: 'quote', label: 'Quote asset' },
            { value: 'percent', label: 'Percent of balance' },
          ]}
          onChange={(sizeType) => setOrder({ sizeType })}
        />
        <SelectField
          label="Price source"
          value={shot.dataSource}
          options={[
            { value: 'trades', label: 'Trades' },
            { value: 'ticker', label: 'Ticker (twice a second)' },
          ]}
          onChange={(dataSource) => set({ dataSource })}
          help="What the algorithm watches to decide when to move its order."
        />
      </div>
      <Switch
        label="Raise to the exchange minimum"
        checked={order.enforceMinimum}
        onChange={(enforceMinimum) => setOrder({ enforceMinimum })}
        help="On: an order that is too small for the exchange is enlarged. Off: the market is skipped."
      />
      <Section
        title="Limit open trades"
        path={`${path}.tradeLimit`}
        toggle={{
          enabled: shot.tradeLimit.enabled,
          onChange: (enabled) => set({ tradeLimit: { ...shot.tradeLimit, enabled } }),
        }}
        summary={`Max ${shot.tradeLimit.maxOpen} per market`}
        help="Without a limit the algorithm restarts as soon as an order fills, so several positions can pile up in one market."
      >
        <NumberField
          label="Max open trades per market"
          path={`${path}.tradeLimit.maxOpen`}
          value={shot.tradeLimit.maxOpen}
          onChange={(maxOpen) => set({ tradeLimit: { ...shot.tradeLimit, maxOpen } })}
        />
      </Section>
    </div>
  );
}

export function ExitSections() {
  return (
    <div className="block" id="settings-exits">
      <TakeProfit />
      <StopLoss />
    </div>
  );
}

function TakeProfit() {
  const { draft, update } = useSettings();
  const value = draft.strategy.takeProfit;
  const down = value.autoPriceDown;
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.takeProfit, change));
  const setDown = (change: Partial<typeof down>) => set({ autoPriceDown: { ...down, ...change } });
  const path = 'strategy.takeProfit';
  return (
    <Section
      title="Take profit"
      path={path}
      defaultOpen
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={`${percent(value.percent)} ${value.type}`}
    >
      <div className="grid">
        <NumberField
          label="Take profit"
          path={`${path}.percent`}
          value={value.percent}
          onChange={(next) => set({ percent: next })}
          unit="%"
          help="Distance from the entry price."
        />
        <SelectField
          label="Order type"
          value={value.type}
          options={[
            { value: 'limit', label: 'Limit' },
            { value: 'market', label: 'Market' },
          ]}
          onChange={(type) => set({ type })}
          help="Limit rests on the exchange and pays the maker fee. Market closes when the price is reached and pays taker fee and slippage."
        />
      </div>
      <Section
        title="Auto price down"
        path={`${path}.autoPriceDown`}
        defaultOpen={down.enabled}
        toggle={{ enabled: down.enabled, onChange: (enabled) => setDown({ enabled }) }}
        summary={`−${number(down.step)}% every ${number(down.timer, 1)} s to ${percent(down.limit)}`}
        help="Lowers the take profit step by step the longer the position stays open."
      >
        <div className="grid">
          <NumberField
            label="Every"
            path={`${path}.autoPriceDown.timer`}
            value={down.timer}
            onChange={(timer) => setDown({ timer })}
            unit="sec"
          />
          <NumberField
            label="Lower by"
            path={`${path}.autoPriceDown.step`}
            value={down.step}
            onChange={(step) => setDown({ step })}
            unit="%"
          />
          <NumberField
            label="Not below"
            path={`${path}.autoPriceDown.limit`}
            value={down.limit}
            onChange={(limit) => setDown({ limit })}
            unit="%"
            help="May be negative to accept a small loss."
          />
          {draft.strategy.stopLoss.second.enabled && (
            <SelectField
              label="After second stop"
              value={down.afterSecondStop}
              options={[
                { value: 'continue', label: 'Keep lowering' },
                { value: 'freeze', label: 'Stay where it is' },
                { value: 'reset', label: 'Back to the start' },
              ]}
              onChange={(afterSecondStop) => setDown({ afterSecondStop })}
            />
          )}
        </div>
      </Section>
    </Section>
  );
}

function StopLoss() {
  const { draft, update } = useSettings();
  const value = draft.strategy.stopLoss;
  const { trailing, second, liquidationOffset } = value;
  const set = (change: Partial<typeof value>) =>
    update(({ strategy }) => void Object.assign(strategy.stopLoss, change));
  const path = 'strategy.stopLoss';
  const trailingHelp =
    'Moves the stop in steps of the spread while the price runs in your favour. It never moves back.';
  return (
    <Section
      title="Stop loss"
      path={path}
      defaultOpen
      toggle={{ enabled: value.enabled, onChange: (enabled) => set({ enabled }) }}
      summary={`${percent(value.percent)} ${value.type === 'stopLimit' ? 'stop limit' : value.type}`}
    >
      <div className="grid">
        <NumberField
          label="Stop loss"
          path={`${path}.percent`}
          value={value.percent}
          onChange={(next) => set({ percent: next })}
          unit="%"
          help="Distance from the entry price on the losing side."
        />
        <SelectField
          label="Order type"
          value={value.type}
          options={[
            { value: 'market', label: 'Market' },
            { value: 'limit', label: 'Limit' },
            { value: 'stopLimit', label: 'Stop limit' },
          ]}
          onChange={(type) => set({ type })}
        />
        <NumberField
          label="Activation delay"
          path={`${path}.delay`}
          value={value.delay}
          onChange={(delay) => set({ delay })}
          unit="sec"
          help="The stop is ignored for this long after the entry, so the first bounce cannot trigger it."
        />
        {value.type !== 'market' && (
          <NumberField
            label="Spread"
            path={`${path}.spread`}
            value={value.spread}
            onChange={(spread) => set({ spread })}
            unit="%"
            help="How far behind the stop the closing limit order is placed, so that it still fills in a fast market."
          />
        )}
      </div>
      <Section
        title="Trailing stop"
        path={`${path}.trailing`}
        toggle={{
          enabled: trailing.enabled,
          onChange: (enabled) => set({ trailing: { ...trailing, enabled } }),
        }}
        summary={percent(trailing.spread)}
        help={trailingHelp}
      >
        <NumberField
          label="Trailing spread"
          path={`${path}.trailing.spread`}
          value={trailing.spread}
          onChange={(spread) => set({ trailing: { ...trailing, spread } })}
          unit="%"
        />
      </Section>
      <Section
        title="Second stop loss"
        path={`${path}.second`}
        toggle={{
          enabled: second.enabled,
          onChange: (enabled) => set({ second: { ...second, enabled } }),
        }}
        summary={`From ${signedPercent(second.trigger)}`}
        help="Replaces the first stop once the position has gained enough, usually to lock in a profit."
      >
        <div className="grid">
          <NumberField
            label="Trigger at profit"
            path={`${path}.second.trigger`}
            value={second.trigger}
            onChange={(trigger) => set({ second: { ...second, trigger } })}
            unit="%"
          />
          <NumberField
            label="Distance from trigger"
            path={`${path}.second.percent`}
            value={second.percent}
            onChange={(next) => set({ second: { ...second, percent: next } })}
            unit="%"
            help="Trigger 0.5% and distance 0.2% put the second stop at +0.3%."
          />
          {second.trigger < 0 && (
            <p className="note">
              A negative trigger counts as reached right away, so the second stop replaces the first
              as soon as the activation delay has passed.
            </p>
          )}
        </div>
        <Switch
          label="Ignore the activation delay"
          checked={second.ignoreFirstDelay}
          onChange={(ignoreFirstDelay) => set({ second: { ...second, ignoreFirstDelay } })}
          help="Lets the second stop work while the first one is still waiting for its delay."
        />
        <Section
          title="Trailing second stop"
          path={`${path}.second.trailing`}
          toggle={{
            enabled: second.trailing.enabled,
            onChange: (enabled) =>
              set({ second: { ...second, trailing: { ...second.trailing, enabled } } }),
          }}
          summary={percent(second.trailing.spread)}
          help={trailingHelp}
        >
          <NumberField
            label="Trailing spread of the second stop"
            path={`${path}.second.trailing.spread`}
            value={second.trailing.spread}
            onChange={(spread) =>
              set({ second: { ...second, trailing: { ...second.trailing, spread } } })
            }
            unit="%"
          />
        </Section>
      </Section>
      {EXCHANGES[draft.exchange].futures && (
        <Section
          title="Liquidation offset"
          path={`${path}.liquidationOffset`}
          toggle={{
            enabled: liquidationOffset.enabled,
            onChange: (enabled) => set({ liquidationOffset: { ...liquidationOffset, enabled } }),
          }}
          summary={percent(liquidationOffset.distance)}
          help="Keeps the stop at least this far in front of the liquidation price."
        >
          <NumberField
            label="Distance to liquidation"
            path={`${path}.liquidationOffset.distance`}
            value={liquidationOffset.distance}
            onChange={(distance) => set({ liquidationOffset: { ...liquidationOffset, distance } })}
            unit="%"
          />
        </Section>
      )}
    </Section>
  );
}
