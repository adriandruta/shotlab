/**
 * Converts between MoonTrader algorithm JSON and the simulator's strategy schema.
 *
 * Supported inputs: the text client's clipboard export, its `algoConfigs.json` templates and any
 * bare `{ "Arguments": { ... } }` object. Enum numbers come from MoonTrader's protocol library.
 */
import { z } from 'zod';
import {
  METRIC_TIMEFRAMES,
  StrategySchema,
  defaultStrategy,
  type SortMetricId,
  type Strategy,
} from './strategy.ts';
import type { ExchangeId } from './types.ts';

export interface ImportedStrategy {
  strategy: Strategy;
  exchange: ExchangeId | null;
  /** Settings that exist in MoonTrader but cannot influence, or are not covered by, the test. */
  warnings: string[];
}

type Json = Record<string, unknown>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SUPPORTED_SIGNATURES = new Set(['SG', 'SA']);
const MARKET_FUTURES = 3;
const MARKET_SPOT = 1;
const CURRENT_ALGORITHM = -3;
const ANY_SOURCE = 0;

/** LiveMarketMetricType: hundreds digit = kind, remainder = index into this list. */
const LIVE_METRIC_TIMEFRAMES = [
  5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 180, 300, 900, 1800, 3600, 10800, 21600, 32400,
  43200, 86400,
];
const LIVE_METRIC_KINDS: Record<number, SortMetricId> = {
  1: 'averagePrice',
  2: 'absoluteDelta',
  3: 'relativeDelta',
};
const QUOTE_VOLUME_24H = 1000;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const obj = (value: unknown): Json => (isObject(value) ? value : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const bool = (value: unknown, fallback = false): boolean =>
  typeof value === 'boolean' ? value : fallback;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function parseSymbolList(value: string): string[] {
  const items = value
    .split(/[\s,;]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  return [...new Set(items)];
}

/** MoonTrader stores floats in single precision; strip the resulting noise (0.30000001). */
const clean = (value: number): number => Number(value.toPrecision(7));

function range(value: unknown, fallback: { min: number; max: number }) {
  const source = obj(value);
  return {
    min: clean(num(source['min'], fallback.min)),
    max: clean(num(source['max'], fallback.max)),
  };
}

const toggleRange = (value: unknown, fallback: { min: number; max: number }) => ({
  enabled: bool(obj(value)['toggle']),
  ...range(value, fallback),
});

function nearestTimeframe(seconds: number): number {
  return METRIC_TIMEFRAMES.reduce((best, candidate) =>
    Math.abs(candidate - seconds) < Math.abs(best - seconds) ? candidate : best,
  );
}

interface RawAlgorithm {
  args: Json;
  signature: string;
  exchange: ExchangeId | null;
}

function parseMaybeJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

/** Collects every object that carries an `Arguments` map, however deeply it is wrapped. */
function findAlgorithms(root: unknown): RawAlgorithm[] {
  const found: RawAlgorithm[] = [];
  const visit = (node: unknown, signature: string, exchange: string, depth: number) => {
    if (depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, signature, exchange, depth + 1);
      return;
    }
    if (!isObject(node)) return;
    const ownSignature = text(node['signature']) || signature;
    const ownExchange = text(node['exported_from_exchange']) || exchange;
    if (isObject(node['Arguments'])) {
      found.push({
        args: node['Arguments'],
        signature: ownSignature,
        exchange: mapExchange(ownExchange),
      });
      return;
    }
    for (const key of ['algorithm', 'algorithms', 'args', 'argsJson', 'data']) {
      if (node[key] === undefined || node[key] === null) continue;
      visit(parseMaybeJson(node[key]), ownSignature, ownExchange, depth + 1);
    }
  };
  visit(root, '', '', 0);
  return found;
}

function mapExchange(name: string): ExchangeId | null {
  if (/bybit/i.test(name)) return 'bybit-linear';
  if (/binance/i.test(name)) return 'binance-usdm';
  return null;
}

/** Arguments that the importer reads or knowingly ignores; anything else is reported. */
const IGNORED_ARGUMENTS = new Set([
  'isEmulated',
  'isPreset',
  'info',
  'namingRule',
  'autoStart',
  'openGraphOnOrderFill',
  'openGraphOnDealComplete',
  'criticalErrorRestartDelay',
  'timeWindow',
  'useQuantitiveRules',
  'stopPricePercentage',
  'algorithmName',
  'version',
  'groupId',
]);

export class ImportError extends Error {}

const TEXT_START = '###START###';

/** Whether the input is MoonTrader's own copy format rather than JSON. */
export function isMoonTraderText(input: string): boolean {
  return input.includes(TEXT_START);
}

/**
 * Reads MoonTrader's own copy format: `VERSION: 2`, then for every algorithm `###START###` and
 * lines of `name=type=value;`, where a value is a number, true/false, a quoted string, bare text
 * or a JSON object that may span several lines.
 */
export function parseMoonTraderText(input: string): RawAlgorithm[] {
  const sections = input
    .replace(/^\uFEFF/, '')
    .split(TEXT_START)
    .slice(1);
  return sections.map((section) => {
    const args: Json = {};
    let index = 0;
    const entry = /\s*([A-Za-z_][A-Za-z0-9_]*)=(-?\d+)=/y;
    while (index < section.length) {
      entry.lastIndex = index;
      const match = entry.exec(section);
      if (!match) {
        if (/^\s*(###END###\s*)?$/.test(section.slice(index))) break;
        throw new ImportError(
          `The settings text is damaged near \u201C${snippet(section, index)}\u201D.`,
        );
      }
      const [value, end] = readTextValue(section, entry.lastIndex);
      args[match[1]!] = { value };
      index = end;
    }
    const name = text(obj(args['algorithmName'])['value']);
    return {
      args,
      signature: name === '' || /shots/i.test(name) ? '' : name,
      exchange: null,
    };
  });
}

const snippet = (source: string, index: number) => source.slice(index, index + 30).trim();

/** Reads one value starting at `start`; returns it and the index after its closing `;`. */
function readTextValue(source: string, start: number): [unknown, number] {
  const first = source[start];
  let end: number;
  let value: unknown;
  if (first === '{' || first === '[' || first === '"') {
    end = first === '"' ? endOfString(source, start) : endOfJson(source, start);
    try {
      value = JSON.parse(source.slice(start, end));
    } catch {
      throw new ImportError(
        `The settings text is damaged near \u201C${snippet(source, start)}\u201D.`,
      );
    }
  } else {
    end = source.indexOf(';', start);
    if (end < 0) end = source.length;
    const raw = source.slice(start, end).trim();
    if (raw === 'true' || raw === 'false') value = raw === 'true';
    else if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(raw)) value = Number(raw);
    else value = raw;
  }
  const semicolon = /\s*;/y;
  semicolon.lastIndex = end;
  return [value, semicolon.test(source) ? semicolon.lastIndex : end];
}

function endOfString(source: string, start: number): number {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === '"') return i + 1;
  }
  return source.length;
}

function endOfJson(source: string, start: number): number {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (char === '"') i = endOfString(source, i) - 1;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return source.length;
}

export function importMoonTrader(input: string): ImportedStrategy[] {
  let algorithms: RawAlgorithm[];
  if (isMoonTraderText(input)) {
    algorithms = parseMoonTraderText(input);
  } else {
    let root: unknown;
    try {
      root = JSON.parse(input.replace(/^\uFEFF/, ''));
    } catch {
      throw new ImportError(
        'This is neither a MoonTrader copy nor valid JSON. Copy the whole exported algorithm.',
      );
    }
    try {
      algorithms = findAlgorithms(root);
    } catch {
      throw new ImportError('The algorithm settings inside this export are damaged.');
    }
  }
  if (algorithms.length === 0) {
    throw new ImportError('No MoonTrader algorithm was found in this text.');
  }
  const shots = algorithms.filter(
    (item) =>
      (item.signature === '' || SUPPORTED_SIGNATURES.has(item.signature)) &&
      item.args['distance'] !== undefined &&
      item.args['buffer'] !== undefined,
  );
  if (shots.length === 0) {
    throw new ImportError('Only Shots and Shots Group algorithms can be simulated.');
  }
  return shots.map(convertAlgorithm);
}

function convertAlgorithm(raw: RawAlgorithm): ImportedStrategy {
  const warnings: string[] = [];
  const base = defaultStrategy();
  const seen = new Set<string>();
  const get = (name: string): unknown => {
    seen.add(name);
    return obj(raw.args[name])['value'];
  };
  const number = (name: string, fallback: number) => clean(num(get(name), fallback));

  const marketType = num(get('marketType'), MARKET_FUTURES);
  let exchange = raw.exchange;
  if (marketType === MARKET_SPOT) exchange = 'binance-spot';
  else if (marketType !== MARKET_FUTURES) {
    warnings.push('Only USDT-M futures and spot markets are supported; USDT-M is used instead.');
  }

  const active = obj(get('activeMarketsFilter'));
  const sorts = list(active['Values']).flatMap((item) => {
    const code = num(item['liveMarketMetricType'], 0);
    const kind = LIVE_METRIC_KINDS[Math.floor(code / 100)];
    const timeframe = LIVE_METRIC_TIMEFRAMES[code % 100];
    const direction = num(item['sortType'], -1) === 1 ? ('asc' as const) : ('desc' as const);
    const enabled = bool(item['isEnabled'], true);
    if (code === QUOTE_VOLUME_24H) {
      return [{ enabled, metric: 'qav24h' as const, timeframe: 86400, direction }];
    }
    if (!kind || !timeframe) {
      warnings.push(`Active markets filter: unknown sort metric ${code} was left out.`);
      return [];
    }
    return [{ enabled, metric: kind, timeframe, direction }];
  });

  const delta = (item: Json) => ({
    enabled: bool(item['isEnabled'], true),
    relative: bool(item['isDeltaRelative']),
    timeframe: nearestTimeframe(num(item['timeFrame'], 60)),
    cancelIfOutOfRange: bool(item['cancelIfOutOfRange']),
    range: range(item['range'], { min: 0, max: 100 }),
  });
  const symbolDelta = obj(get('coinDeltaFilterList'));
  const otherDelta = obj(get('deltaFilterList'));
  const spikes = obj(get('volumeSpikesFilter'));
  const natr = obj(get('natrFilter'));

  const performance = obj(get('autoStopFilterList'));
  const performanceRules = list(performance['Values']).map((item) => {
    const source = (['globalSymbol', 'algoSymbol', 'algoTotal', 'custom'] as const)[
      num(item['filterType'], 1)
    ];
    const algorithmId = num(item['algorithmId'], CURRENT_ALGORITHM);
    if (source === 'custom' && algorithmId !== CURRENT_ALGORITHM && algorithmId !== ANY_SOURCE) {
      warnings.push(
        'A performance filter watches other algorithms or manual trades. The test only knows its own trades, so it uses those.',
      );
    }
    const limits = obj(item['valueRange']);
    const allTime = num(item['timeframe'], 0) > 30 * 86_400_000;
    return {
      enabled: bool(item['isEnabled'], true),
      source: source ?? 'algoSymbol',
      symbols: parseSymbolList(text(item['symbolList'])),
      quotes: parseSymbolList(text(item['quoteList'])),
      timeframeMs: allTime ? 0 : num(item['timeframe'], 3_600_000),
      metric:
        (['profit', 'priceDelta', 'profitFactor'] as const)[num(item['valueSourceType'], 0)] ??
        ('profit' as const),
      isRange: bool(limits['isRange']),
      min: clean(num(limits['min'], 0)),
      max: clean(num(limits['max'], 0)),
      action: bool(item['pauseAlgo'], true) ? ('pause' as const) : ('stop' as const),
      sleepTime: num(item['sleepTime'], 300),
    };
  });

  const hours = obj(get('workingDailyTime'));
  const intervals = (value: unknown) =>
    list(value).map((item) => ({ from: text(item['from']), to: text(item['to']) }));
  const weekly = obj(hours['weeklyData']);
  const daily = obj(hours['dailyData']);
  const isDaily = num(hours['scheduleType'], 0) === 1;
  const days = isDaily ? daily['days'] : weekly['days'];
  const dailyFrames = obj(daily['timeFrames']);

  const listingOnly = obj(get('useListingOnly'));
  const legacyListing = bool(listingOnly['toggle']);

  // Version 17 calls the pause after a fill `restartDelay`, older versions `shotRestartDelay`.
  seen.add('restartDelay');
  const sizeSettings = obj(get('orderSizeSettings'));
  const legacySize = obj(get('orderSizeUSDT'));
  const hasNewSize = sizeSettings['value'] !== undefined;

  const fundingAction = num(get('fundingFilterAciton'), 1);
  const qav = qavFilters(get('quoteAssetVolumeFilter'), get('toggleQav24MinMax'));
  if (bool(obj(get('toggleRiskLimitFilter'))['toggle'])) {
    warnings.push('The risk limit filter is not simulated.');
  }
  const tradeLimit = obj(get('openTradesLimitSettings'));
  if (bool(tradeLimit['isOn']) && num(tradeLimit['scope'], 0) !== 0) {
    warnings.push('The open trades limit is simulated per market.');
  }
  const categories = get('categoryTypeList');
  if (typeof categories === 'string' ? categories.trim() !== '' : list(categories).length > 0) {
    warnings.push('Market categories are not simulated: every listed market is used.');
  }
  const priceDownBehaviour = bool(get('autoPriceDownTPBehavior'));
  if (bool(get('useAutoPriceDown')) && priceDownBehaviour) {
    warnings.push('The take profit behaviour of auto price down is not simulated.');
  }

  const entryType = num(get('clientOrderType'), 1);
  if (entryType !== 1 && entryType !== 5) {
    warnings.push('The entry order type is simulated as a limit order.');
  }
  if (bool(get('orderIsIceberg')) || bool(get('takeIsIceberg'))) {
    warnings.push('Iceberg orders are simulated as normal orders.');
  }
  if (bool(get('autoJoin')) || bool(obj(get('multiOrdersJoinKey'))['toggle'])) {
    warnings.push('Auto join is not simulated: every position keeps its own TP and SL.');
  }
  if (bool(obj(get('triggerList'))['isEnabled'])) {
    warnings.push('Triggers are not simulated.');
  }
  const slPercent = number('stopLossPercentage', base.stopLoss.percent);
  if (slPercent < 0 && bool(get('stopLossIsOn'))) {
    warnings.push(
      'The stop loss is negative. It is simulated as a stop on the profit side of the entry, which closes most trades right after the stop delay.',
    );
  }

  const candidate = {
    general: {
      name: text(get('info')) || text(get('namingRule')) || 'Imported strategy',
      autoRestart: bool(get('autoRestart'), true) ? 'afterDelay' : 'once',
      restartDelay: number(
        raw.args['shotRestartDelay'] === undefined ? 'restartDelay' : 'shotRestartDelay',
        base.general.restartDelay,
      ),
      filterCheckFrequency: Math.max(1, number('filterCheckFrequency', 10)),
      tradeLatency: latency(get('stopIfTradeLatencyGreaterThan')),
      orderLatency: latency(get('stopIfOrderLatencyGreaterThan')),
    },
    markets: {
      quoteAssets: parseSymbolList(text(get('quoteAssets'))),
      whitelist: parseSymbolList(text(get('whiteList'))),
      blacklist: parseSymbolList(text(get('blackList'))),
      types: [],
    },
    activeMarkets: {
      enabled: bool(active['isEnabled']),
      maxActive: Math.max(1, num(active['maxActiveMarkets'], 20)),
      ignoreFirst: num(active['ignoreFirst'], 0),
      sortFrequency: Math.max(1, num(active['sortingFreaquency'], 60)),
      noSlotBackfill: bool(active['strictMarketWindow']),
      sorts,
    },
    maxLeverage: toggleRange(get('toggleMaxLeverageFilter'), base.maxLeverage),
    userLeverage: toggleRange(get('toggleLeverageFilter'), base.userLeverage),
    priceStep: toggleRange(get('togglePriceStepFilter'), base.priceStep),
    markPrice: toggleRange(get('toggleMarkPriceFilter'), base.markPrice),
    fundingRate: toggleRange(get('fundingRangeFilterIsOn'), base.fundingRate),
    fundingTime: {
      enabled: bool(get('fundingFilterIsOn')),
      action: fundingAction === 0 ? 'run' : 'pause',
      rate: toggleRange(get('fundingFilterRate'), base.fundingTime.rate),
      time: {
        enabled: bool(obj(get('fundingFilterTime'))['toggle']),
        before: num(obj(get('fundingFilterTime'))['min'], 60),
        after: num(obj(get('fundingFilterTime'))['max'], 60),
      },
    },
    qav,
    symbolDelta: {
      enabled: bool(symbolDelta['isEnabled']),
      filters: list(symbolDelta['Values']).map(delta),
    },
    otherDelta: {
      enabled: bool(otherDelta['isEnabled']),
      filters: list(otherDelta['Values']).map((item) => ({
        ...delta(item),
        symbol: text(item['symbol']) || 'BTCUSDT',
      })),
    },
    volumeSpike: {
      enabled: bool(spikes['isEnabled']),
      filters: list(spikes['Values']).map((item) => ({
        enabled: bool(item['isEnabled'], true),
        indicator: (['M1', 'M5', 'H1'] as const)[num(item['volumeSpikeIndicatorType'], 0)] ?? 'M1',
        cancelIfOutOfRange: bool(item['cancelIfOutOfRange']),
        range: range(item['range'], { min: 0, max: 100 }),
      })),
    },
    natr: {
      enabled: bool(natr['isEnabled']),
      filters: list(natr['Values']).map((item) => ({
        enabled: bool(item['isEnabled'], true),
        indicator: (['M1', 'M5', 'M15', 'H1'] as const)[num(item['natrIndicatorType'], 0)] ?? 'M1',
        cancelIfOutOfRange: bool(item['cancelIfOutOfRange']),
        range: range(item['range'], { min: 0, max: 100 }),
      })),
    },
    performance: { enabled: bool(performance['isEnabled']), filters: performanceRules },
    listing: {
      enabled: legacyListing || bool(get('useListingFilter')),
      mode: !legacyListing && num(get('listingModeFilter'), 0) === 1 ? 'exclude' : 'only',
      duration: legacyListing
        ? num(listingOnly['value'], 60)
        : number('listingTimeFilter', base.listing.duration),
    },
    workingHours: {
      enabled: bool(hours['useFilter']),
      type: isDaily ? 'daily' : 'weekly',
      days: Array.isArray(days) ? days : base.workingHours.days,
      weekly: intervals(weekly['timeFrames']),
      daily: WEEKDAYS.map((day) => intervals(dailyFrames[day])),
      stopOutside: bool(hours['stopIfOutOfWorkingTime']),
      utcOffsetMinutes: 0,
    },
    shot: {
      distance: number('distance', base.shot.distance),
      buffer: number('buffer', base.shot.buffer),
      followPriceDelay: number('followPriceDelay', base.shot.followPriceDelay),
      replaceDelay: number('replaceDelay', base.shot.replaceDelay),
      dataSource: bool(get('useTickerSource')) ? 'ticker' : 'trades',
      tradeLimit: {
        enabled: bool(tradeLimit['isOn']),
        maxOpen: Math.max(1, Math.round(num(tradeLimit['maxOpenTrades'], 1))),
      },
    },
    order: {
      side: num(get('side'), 1) === -1 ? 'sell' : 'buy',
      sizeType: hasNewSize && num(sizeSettings['orderSizeType'], 1) === 2 ? 'percent' : 'quote',
      size: clean(num(hasNewSize ? sizeSettings['value'] : legacySize['value'], 100)),
      // Version 17 replaced the switch with a number; 0 means "do not adjust".
      enforceMinimum: hasNewSize
        ? bool(sizeSettings['toggle'], num(sizeSettings['orderAutoAdjustment'], 0) > 0)
        : bool(legacySize['toggle']),
    },
    takeProfit: {
      enabled: bool(get('takeProfitIsOn'), true),
      percent: number('takeProfitPercentage', base.takeProfit.percent),
      type: num(get('takeProfitOrderType'), 1) === 1 ? 'limit' : 'market',
      autoPriceDown: {
        enabled: bool(get('useAutoPriceDown')),
        timer: Math.max(0.01, number('autoPriceDownTimer', 1)),
        step: Math.max(0.0001, number('autoPriceDownStep', 0.1)),
        limit: number('autoPriceDownLimit', 0.2),
        afterSecondStop: bool(get('autoPriceDownStopOnSL2')) ? 'freeze' : 'continue',
      },
    },
    stopLoss: {
      enabled: bool(get('stopLossIsOn'), true),
      percent: slPercent,
      spread: number('stopLossSpread', base.stopLoss.spread),
      delay: number('stopLossDelay', base.stopLoss.delay),
      type:
        ({ 1: 'limit', 2: 'market', 3: 'stopLimit' } as const)[
          num(get('stopLossOrderType'), 2) as 1 | 2 | 3
        ] ?? ('market' as const),
      trailing: {
        enabled: bool(get('stopLossTrailingIsOn')),
        spread: number('stopLossTrailingSpread', 0),
      },
      second: {
        enabled: bool(get('secondStopLossIsOn')),
        trigger: number('secondStopLossTriggerDistance', 0),
        percent: number('secondStopLossPercentage', 0),
        ignoreFirstDelay: bool(get('secondStopLossIgnoreSLDelayIsOn')),
        trailing: {
          enabled: bool(get('secondStopLossTrailingIsOn')),
          spread: number('secondStopLossTrailingSpread', 0),
        },
      },
      liquidationOffset: {
        enabled: bool(get('useStopLossStepAway')),
        distance: number('stopLossStepAwayDistance', 0.05),
      },
    },
  };

  const unknown = Object.keys(raw.args).filter(
    (name) => !seen.has(name) && !IGNORED_ARGUMENTS.has(name) && !/^(group|separator)/.test(name),
  );
  if (unknown.length > 0) {
    warnings.push(
      `These settings are newer than this app and were left out: ${unknown.join(', ')}.`,
    );
  }

  const parsed = StrategySchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ImportError(`This algorithm has unusable values: ${z.prettifyError(parsed.error)}`);
  }
  return { strategy: parsed.data, exchange, warnings };
}

/** No upper limit is stored as a maximum of 0. */
const NO_MAXIMUM = 1e12;

/** Version 17 keeps a list of volume rules; older versions had one 24-hour range. */
function qavFilters(current: unknown, legacy: unknown) {
  const source = obj(current);
  if (source['Values'] !== undefined) {
    return {
      enabled: bool(source['isEnabled']),
      filters: list(source['Values']).map((item) => {
        const limits = range(item['range'], { min: 0, max: 0 });
        return {
          enabled: bool(item['isEnabled'], true),
          timeframe: nearestTimeframe(num(item['timeFrame'], 86400)),
          range: { min: limits.min, max: limits.max > 0 ? limits.max : NO_MAXIMUM },
        };
      }),
    };
  }
  const old = toggleRange(legacy, { min: 0, max: 0 });
  return {
    enabled: old.enabled,
    filters: old.enabled
      ? [{ enabled: true, timeframe: 86400, range: { min: old.min, max: old.max } }]
      : [],
  };
}

/** Latency limits have no on/off switch in MoonTrader; 0-0 is treated as "off". */
function latency(value: unknown) {
  const limits = range(value, { min: 0, max: 0 });
  return { enabled: limits.max > 0, ...limits };
}
