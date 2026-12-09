import type { Strategy } from '../shared/strategy.ts';
import type { Execution, SymbolInfo } from '../shared/types.ts';
import { SECOND_WINDOW_LIMIT, type SecondsContext, type SymbolMetrics } from './metrics.ts';
import { isWorkingTime } from './schedule.ts';
import type { CandleSeries, FundingPoint } from './types.ts';

export const FILTER_LABELS = {
  types: 'Types',
  maxLeverage: 'Exchange max leverage',
  userLeverage: 'User set leverage',
  priceStep: 'Price step filter',
  markPrice: 'Mark price filter',
  fundingRate: 'Funding rate filter',
  fundingTime: 'Funding filter (time)',
  qav: 'Symbol QAV filter',
  symbolDelta: 'Symbol delta filter',
  otherDelta: 'Other symbols delta filter',
  volumeSpike: 'Volume spikes filter',
  natr: 'Normalized ATR filter',
  listing: 'Listing filter',
  workingHours: 'Working hours',
  latency: 'Latency limits',
  activeMarkets: 'Active markets filter',
  performance: 'Performance filter',
  minimumSize: 'Order below exchange minimum',
  margin: 'Not enough free margin',
} as const;

export type FilterId = keyof typeof FILTER_LABELS;

export interface FilterVerdict {
  /** The first filter that blocks new orders, or null when orders are allowed. */
  blockedBy: FilterId | null;
  /** Whether a resting order has to be cancelled as well. */
  cancel: boolean;
}

const ALLOWED: FilterVerdict = { blockedBy: null, cancel: false };
const block = (blockedBy: FilterId, cancel = true): FilterVerdict => ({ blockedBy, cancel });

const inRange = (value: number, range: { min: number; max: number }) =>
  value >= range.min && value <= range.max;

export interface FilterSubject {
  info: SymbolInfo;
  metrics: SymbolMetrics;
  candles: CandleSeries;
  markCandles: CandleSeries | null;
  funding: FundingPoint[];
  seconds?: SecondsContext;
  /** Metrics of the coins named in the "other symbols" delta filters. */
  references: Map<string, ReferenceSubject>;
}

export interface ReferenceSubject {
  metrics: SymbolMetrics;
  seconds?: SecondsContext;
}

/** Leverage the trader would really have on this market. */
export function effectiveLeverage(info: SymbolInfo, execution: Execution): number {
  return Math.max(1, Math.min(execution.leverage, info.maxLeverage ?? execution.leverage));
}

/** Filters whose outcome cannot change during the test. */
export function evaluateStatic(
  strategy: Strategy,
  execution: Execution,
  info: SymbolInfo,
): FilterId | null {
  const { types } = strategy.markets;
  if (types.length > 0 && !info.types.some((type) => types.includes(type))) return 'types';
  if (
    strategy.maxLeverage.enabled &&
    info.maxLeverage !== null &&
    !inRange(info.maxLeverage, strategy.maxLeverage)
  ) {
    return 'maxLeverage';
  }
  if (
    strategy.userLeverage.enabled &&
    !inRange(effectiveLeverage(info, execution), strategy.userLeverage)
  ) {
    return 'userLeverage';
  }
  const seconds = (milliseconds: number) => milliseconds / 1000;
  const { tradeLatency, orderLatency } = strategy.general;
  if (tradeLatency.enabled && !inRange(seconds(execution.dataLatencyMs), tradeLatency)) {
    return 'latency';
  }
  if (orderLatency.enabled && !inRange(seconds(execution.orderLatencyMs), orderLatency)) {
    return 'latency';
  }
  return null;
}

/** The upcoming funding event at `time`. */
export function upcomingFunding(funding: FundingPoint[], time: number): FundingPoint | null {
  return funding.find((point) => point.time >= time) ?? null;
}

function fundingTimeVerdict(
  strategy: Strategy,
  funding: FundingPoint[],
  time: number,
): FilterVerdict {
  const { action, rate, time: window } = strategy.fundingTime;
  let matches: boolean;
  if (window.enabled) {
    matches = funding.some(
      (point) =>
        time >= point.time - window.before * 1000 &&
        time <= point.time + window.after * 1000 &&
        (!rate.enabled || inRange(point.rate, rate)),
    );
  } else if (rate.enabled) {
    const next = upcomingFunding(funding, time);
    matches = next !== null && inRange(next.rate, rate);
  } else {
    return ALLOWED;
  }
  const allowed = action === 'run' ? matches : !matches;
  return allowed ? ALLOWED : block('fundingTime');
}

function markDeviation(subject: FilterSubject, time: number): number | null {
  const mark = subject.markCandles;
  if (!mark) return null;
  const minute = Math.floor((time - mark.start) / 60_000) - 1;
  const last = Math.floor((time - subject.candles.start) / 60_000) - 1;
  const markPrice = mark.close[minute];
  const lastPrice = subject.candles.close[last];
  if (!markPrice || !lastPrice) return null;
  return ((markPrice - lastPrice) / lastPrice) * 100;
}

export interface DynamicOptions {
  /** Ignore windows that need per-second data; used to decide whether trades are needed at all. */
  candlesOnly: boolean;
}

/**
 * Evaluates the time-dependent filters in MoonTrader's panel order. Hard blocks win over soft
 * ones, because a soft block (no "cancel if out of range") leaves a resting order in place.
 */
export function evaluateDynamic(
  strategy: Strategy,
  subject: FilterSubject,
  time: number,
  testStart: number,
  options: DynamicOptions,
): FilterVerdict {
  const { metrics } = subject;
  const seconds = options.candlesOnly ? undefined : subject.seconds;

  if (strategy.listing.enabled) {
    const { onboardDate } = subject.info;
    const fresh =
      onboardDate >= testStart &&
      time >= onboardDate &&
      time <= onboardDate + strategy.listing.duration * 1000;
    if (strategy.listing.mode === 'only' ? !fresh : fresh) return block('listing');
  }
  if (!isWorkingTime(strategy.workingHours, time)) return block('workingHours');

  if (strategy.priceStep.enabled) {
    const price = metrics.priceAt(time, seconds);
    if (price <= 0) return block('priceStep');
    if (!inRange((subject.info.tickSize / price) * 100, strategy.priceStep)) {
      return block('priceStep');
    }
  }
  if (strategy.markPrice.enabled) {
    const deviation = markDeviation(subject, time);
    if (deviation === null || !inRange(deviation, strategy.markPrice)) return block('markPrice');
  }
  if (strategy.fundingRate.enabled) {
    const next = upcomingFunding(subject.funding, time);
    if (!next || !inRange(next.rate, strategy.fundingRate)) return block('fundingRate');
  }
  if (strategy.fundingTime.enabled) {
    const verdict = fundingTimeVerdict(strategy, subject.funding, time);
    if (verdict.blockedBy) return verdict;
  }

  let soft: FilterVerdict | null = null;
  const fail = (id: FilterId, cancel: boolean): boolean => {
    if (cancel) return true;
    soft ??= block(id, false);
    return false;
  };

  if (strategy.qav.enabled) {
    for (const rule of strategy.qav.filters) {
      if (!rule.enabled || (options.candlesOnly && rule.timeframe <= SECOND_WINDOW_LIMIT)) continue;
      if (!inRange(metrics.quoteVolume(time, rule.timeframe, seconds), rule.range)) {
        return block('qav');
      }
    }
  }
  if (strategy.symbolDelta.enabled) {
    for (const rule of strategy.symbolDelta.filters) {
      if (!rule.enabled || (options.candlesOnly && rule.timeframe <= SECOND_WINDOW_LIMIT)) continue;
      const value = rule.relative
        ? metrics.relativeDelta(time, rule.timeframe, seconds)
        : metrics.absoluteDelta(time, rule.timeframe, seconds);
      if (!inRange(value, rule.range) && fail('symbolDelta', rule.cancelIfOutOfRange)) {
        return block('symbolDelta');
      }
    }
  }
  if (strategy.otherDelta.enabled) {
    for (const rule of strategy.otherDelta.filters) {
      if (!rule.enabled) continue;
      const reference = subject.references.get(rule.symbol);
      if (!reference) return block('otherDelta');
      const value = rule.relative
        ? reference.metrics.relativeDelta(time, rule.timeframe, reference.seconds)
        : reference.metrics.absoluteDelta(time, rule.timeframe, reference.seconds);
      if (!inRange(value, rule.range) && fail('otherDelta', rule.cancelIfOutOfRange)) {
        return block('otherDelta');
      }
    }
  }
  if (strategy.volumeSpike.enabled) {
    for (const rule of strategy.volumeSpike.filters) {
      if (!rule.enabled || (options.candlesOnly && rule.indicator !== 'H1')) continue;
      const value = metrics.volumeSpike(time, rule.indicator, seconds);
      if (!inRange(value, rule.range) && fail('volumeSpike', rule.cancelIfOutOfRange)) {
        return block('volumeSpike');
      }
    }
  }
  if (strategy.natr.enabled) {
    for (const rule of strategy.natr.filters) {
      if (!rule.enabled || (options.candlesOnly && rule.indicator === 'M1')) continue;
      const value = metrics.natr(time, rule.indicator, seconds);
      if (!inRange(value, rule.range) && fail('natr', rule.cancelIfOutOfRange)) {
        return block('natr');
      }
    }
  }
  return soft ?? ALLOWED;
}

/** Minutes of candles needed before the test starts so that every enabled filter has its window. */
export function requiredLookbackMinutes(
  strategy: Strategy,
  natrMinutes: (id: 'M1' | 'M5' | 'M15' | 'H1') => number,
  vsiMinutes: (id: 'M1' | 'M5' | 'H1') => number,
): number {
  const needs = [15];
  const add = (minutes: number) => needs.push(minutes);
  if (strategy.activeMarkets.enabled) {
    for (const sort of strategy.activeMarkets.sorts) if (sort.enabled) add(sort.timeframe / 60);
  }
  for (const group of [strategy.qav, strategy.symbolDelta, strategy.otherDelta]) {
    if (!group.enabled) continue;
    for (const rule of group.filters) if (rule.enabled) add(rule.timeframe / 60);
  }
  if (strategy.volumeSpike.enabled) {
    for (const rule of strategy.volumeSpike.filters) {
      if (rule.enabled) add(vsiMinutes(rule.indicator));
    }
  }
  if (strategy.natr.enabled) {
    for (const rule of strategy.natr.filters) if (rule.enabled) add(natrMinutes(rule.indicator));
  }
  return Math.ceil(Math.max(...needs)) + 2;
}
