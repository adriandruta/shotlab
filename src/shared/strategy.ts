/**
 * The strategy schema mirrors the settings of a MoonTrader "Shots Group" algorithm.
 * Units follow MoonTrader: percentages are plain numbers (1.5 = 1.5 %), delays are seconds.
 */
import { z } from 'zod';

const finite = z.number().finite();
const nonNegative = finite.min(0);
const positive = finite.positive();

/** MoonTrader accepts "from larger to smaller" ranges but lets nothing through, so we reject them. */
const orderedRange = <T extends { min: number; max: number }>(value: T) => value.min <= value.max;
const RANGE_MESSAGE = 'The left value must not be larger than the right value';

const Range = z.object({ min: finite, max: finite }).refine(orderedRange, RANGE_MESSAGE);
const ToggleRange = z
  .object({ enabled: z.boolean(), min: finite, max: finite })
  .refine((v) => !v.enabled || orderedRange(v), RANGE_MESSAGE);

const SymbolList = z.array(z.string().trim().min(1).max(40).toUpperCase()).max(2000);

/** Rolling windows offered by MoonTrader's Market Live metrics, in seconds. */
export const METRIC_TIMEFRAMES = [
  2, 3, 4, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 180, 300, 900, 1800, 3600, 10800, 21600,
  32400, 43200, 86400,
] as const;

const Timeframe = z
  .number()
  .int()
  .refine((v) => (METRIC_TIMEFRAMES as readonly number[]).includes(v), 'Unsupported timeframe');

export const SortMetric = z.enum(['absoluteDelta', 'relativeDelta', 'averagePrice', 'qav24h']);
export const VolumeIndicator = z.enum(['M1', 'M5', 'H1']);
export const NatrIndicator = z.enum(['M1', 'M5', 'M15', 'H1']);

const ActiveMarketSort = z.object({
  enabled: z.boolean(),
  metric: SortMetric,
  timeframe: Timeframe,
  direction: z.enum(['asc', 'desc']),
});

const DeltaFilter = z.object({
  enabled: z.boolean(),
  relative: z.boolean(),
  timeframe: Timeframe,
  cancelIfOutOfRange: z.boolean(),
  range: Range,
});

const OtherDeltaFilter = DeltaFilter.extend({
  symbol: z.string().trim().min(1, 'Choose a symbol').max(40).toUpperCase(),
});

const QavFilter = z.object({ enabled: z.boolean(), timeframe: Timeframe, range: Range });

const VolumeSpikeFilter = z.object({
  enabled: z.boolean(),
  indicator: VolumeIndicator,
  cancelIfOutOfRange: z.boolean(),
  range: Range,
});

const NatrFilter = z.object({
  enabled: z.boolean(),
  indicator: NatrIndicator,
  cancelIfOutOfRange: z.boolean(),
  range: Range,
});

const PerformanceFilter = z
  .object({
    enabled: z.boolean(),
    /** Within a simulation "global by symbol" and "algo symbol" see the same trades. */
    source: z.enum(['globalSymbol', 'algoSymbol', 'algoTotal', 'custom']),
    symbols: SymbolList,
    quotes: SymbolList,
    /** Milliseconds; 0 means "all time", i.e. since the start of the test. */
    timeframeMs: z.number().int().min(0),
    metric: z.enum(['profit', 'priceDelta', 'profitFactor']),
    isRange: z.boolean(),
    min: finite,
    max: finite,
    action: z.enum(['pause', 'stop']),
    sleepTime: nonNegative,
  })
  .refine((v) => !v.isRange || orderedRange(v), RANGE_MESSAGE);

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const Interval = z.object({
  from: z.string().regex(TIME_PATTERN, 'Use HH:MM'),
  to: z.string().regex(TIME_PATTERN, 'Use HH:MM'),
});
const Weekday = z.number().int().min(0).max(6);

export const StrategySchema = z.object({
  general: z.object({
    name: z.string().trim().min(1, 'Give the strategy a name').max(80),
    autoRestart: z.enum(['afterDelay', 'once']),
    restartDelay: nonNegative,
    filterCheckFrequency: finite.min(1, 'At least 1 second').max(3600),
    tradeLatency: ToggleRange,
    orderLatency: ToggleRange,
  }),
  markets: z.object({
    quoteAssets: SymbolList,
    whitelist: SymbolList,
    blacklist: SymbolList,
    types: z.array(z.string().max(60)).max(100),
  }),
  activeMarkets: z.object({
    enabled: z.boolean(),
    maxActive: z.number().int().min(1).max(1000),
    ignoreFirst: z.number().int().min(0).max(1000),
    sortFrequency: finite.min(1),
    noSlotBackfill: z.boolean(),
    sorts: z.array(ActiveMarketSort).max(20),
  }),
  maxLeverage: ToggleRange,
  userLeverage: ToggleRange,
  priceStep: ToggleRange,
  markPrice: ToggleRange,
  fundingRate: ToggleRange,
  fundingTime: z.object({
    enabled: z.boolean(),
    action: z.enum(['run', 'pause']),
    rate: ToggleRange,
    time: z.object({ enabled: z.boolean(), before: nonNegative, after: nonNegative }),
  }),
  qav: z.object({ enabled: z.boolean(), filters: z.array(QavFilter).max(20) }),
  symbolDelta: z.object({ enabled: z.boolean(), filters: z.array(DeltaFilter).max(20) }),
  otherDelta: z.object({ enabled: z.boolean(), filters: z.array(OtherDeltaFilter).max(20) }),
  volumeSpike: z.object({ enabled: z.boolean(), filters: z.array(VolumeSpikeFilter).max(20) }),
  natr: z.object({ enabled: z.boolean(), filters: z.array(NatrFilter).max(20) }),
  performance: z.object({ enabled: z.boolean(), filters: z.array(PerformanceFilter).max(20) }),
  listing: z.object({
    enabled: z.boolean(),
    mode: z.enum(['only', 'exclude']),
    duration: nonNegative,
  }),
  workingHours: z.object({
    enabled: z.boolean(),
    type: z.enum(['weekly', 'daily']),
    days: z.array(Weekday).max(7),
    weekly: z.array(Interval).max(24),
    /** Index 0 = Sunday ... 6 = Saturday. */
    daily: z.array(z.array(Interval).max(24)).length(7),
    stopOutside: z.boolean(),
    utcOffsetMinutes: z.number().int().min(-720).max(840),
  }),
  shot: z.object({
    distance: finite.min(-50).max(90),
    buffer: positive.max(50),
    followPriceDelay: nonNegative.max(3600),
    replaceDelay: nonNegative.max(3600),
    dataSource: z.enum(['trades', 'ticker']),
    tradeLimit: z.object({ enabled: z.boolean(), maxOpen: z.number().int().min(1).max(1000) }),
  }),
  order: z.object({
    side: z.enum(['buy', 'sell']),
    sizeType: z.enum(['quote', 'percent']),
    size: positive,
    enforceMinimum: z.boolean(),
  }),
  takeProfit: z.object({
    enabled: z.boolean(),
    percent: finite.min(-50).max(500),
    type: z.enum(['limit', 'market']),
    autoPriceDown: z.object({
      enabled: z.boolean(),
      timer: finite.min(0.01, 'At least 0.01 seconds'),
      step: positive,
      limit: finite.min(-50).max(500),
      afterSecondStop: z.enum(['continue', 'freeze', 'reset']),
    }),
  }),
  stopLoss: z.object({
    enabled: z.boolean(),
    /** MoonTrader documents this as positive; a negative value places the stop in profit. */
    percent: finite.min(-50).max(100),
    spread: nonNegative.max(50),
    delay: nonNegative,
    type: z.enum(['limit', 'market', 'stopLimit']),
    trailing: z.object({ enabled: z.boolean(), spread: nonNegative.max(100) }),
    second: z.object({
      enabled: z.boolean(),
      /** Negative values are allowed in MoonTrader: the trigger then counts as reached at once. */
      trigger: finite.min(-50).max(500),
      percent: finite.min(-50).max(500),
      ignoreFirstDelay: z.boolean(),
      trailing: z.object({ enabled: z.boolean(), spread: nonNegative.max(100) }),
    }),
    liquidationOffset: z.object({ enabled: z.boolean(), distance: nonNegative.max(50) }),
  }),
});

export type Strategy = z.infer<typeof StrategySchema>;
export type SortMetricId = z.infer<typeof SortMetric>;
export type VolumeIndicatorId = z.infer<typeof VolumeIndicator>;
export type NatrIndicatorId = z.infer<typeof NatrIndicator>;
export type PerformanceRule = Strategy['performance']['filters'][number];
export type DeltaRule = Strategy['symbolDelta']['filters'][number];
export type OtherDeltaRule = Strategy['otherDelta']['filters'][number];

const workday = () => [{ from: '09:00', to: '23:00' }];

export function defaultStrategy(): Strategy {
  return {
    general: {
      name: 'New shots test',
      autoRestart: 'afterDelay',
      restartDelay: 1,
      filterCheckFrequency: 10,
      tradeLatency: { enabled: false, min: 0, max: 1 },
      orderLatency: { enabled: false, min: 0, max: 2 },
    },
    markets: { quoteAssets: [], whitelist: [], blacklist: [], types: [] },
    activeMarkets: {
      enabled: false,
      maxActive: 20,
      ignoreFirst: 0,
      sortFrequency: 60,
      noSlotBackfill: false,
      sorts: [{ enabled: true, metric: 'absoluteDelta', timeframe: 3600, direction: 'desc' }],
    },
    maxLeverage: { enabled: false, min: 1, max: 200 },
    userLeverage: { enabled: false, min: 1, max: 200 },
    priceStep: { enabled: true, min: 0, max: 0.25 },
    markPrice: { enabled: false, min: -1, max: 1 },
    fundingRate: { enabled: false, min: -0.1, max: 0.1 },
    fundingTime: {
      enabled: false,
      action: 'pause',
      rate: { enabled: false, min: -0.1, max: 0.1 },
      time: { enabled: true, before: 60, after: 60 },
    },
    qav: { enabled: false, filters: [] },
    symbolDelta: { enabled: false, filters: [] },
    otherDelta: { enabled: false, filters: [] },
    volumeSpike: { enabled: false, filters: [] },
    natr: { enabled: false, filters: [] },
    performance: { enabled: false, filters: [] },
    listing: { enabled: false, mode: 'only', duration: 60 },
    workingHours: {
      enabled: false,
      type: 'weekly',
      days: [0, 1, 2, 3, 4, 5, 6],
      weekly: workday(),
      daily: Array.from({ length: 7 }, workday),
      stopOutside: false,
      utcOffsetMinutes: 0,
    },
    shot: {
      distance: 1.5,
      buffer: 0.5,
      followPriceDelay: 1,
      replaceDelay: 0,
      dataSource: 'trades',
      tradeLimit: { enabled: false, maxOpen: 1 },
    },
    order: { side: 'buy', sizeType: 'quote', size: 100, enforceMinimum: true },
    takeProfit: {
      enabled: true,
      percent: 0.7,
      type: 'limit',
      autoPriceDown: {
        enabled: true,
        timer: 1,
        step: 0.1,
        limit: 0.3,
        afterSecondStop: 'continue',
      },
    },
    stopLoss: {
      enabled: true,
      percent: 1,
      spread: 1,
      delay: 0.5,
      type: 'market',
      trailing: { enabled: false, spread: 0.5 },
      second: {
        enabled: false,
        trigger: 0.5,
        percent: 0.2,
        ignoreFirstDelay: false,
        trailing: { enabled: false, spread: 0.2 },
      },
      liquidationOffset: { enabled: false, distance: 0.05 },
    },
  };
}
