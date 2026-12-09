import { describe, expect, it } from 'vitest';
import {
  ImportError,
  importMoonTrader,
  isMoonTraderText,
  parseMoonTraderText,
  parseSymbolList,
} from '../../src/shared/moontrader.ts';
import { StrategySchema, defaultStrategy } from '../../src/shared/strategy.ts';
import { defaultExecution, RunRequestSchema } from '../../src/shared/types.ts';

const VALUES = {
  namingRule: 'TEST ##DIST##',
  info: 'TEST 1.50',
  stopIfTradeLatencyGreaterThan: { min: 0, max: 1 },
  stopIfOrderLatencyGreaterThan: { min: 0, max: 0 },
  autoRestart: true,
  shotRestartDelay: 2,
  filterCheckFrequency: 5,
  marketType: 3,
  quoteAssets: '',
  whiteList: 'arcusdt, btcusdt ,ARCUSDT',
  blackList: 'ethusdt',
  activeMarketsFilter: {
    isEnabled: true,
    maxActiveMarkets: 50,
    ignoreFirst: 2,
    sortingFreaquency: 600,
    Values: [
      { isEnabled: true, liveMarketMetricType: 216, sortType: -1 },
      { isEnabled: false, liveMarketMetricType: 313, sortType: 1 },
      { isEnabled: true, liveMarketMetricType: 1000, sortType: -1 },
    ],
  },
  toggleMaxLeverageFilter: { toggle: true, min: 25, max: 200 },
  togglePriceStepFilter: { toggle: true, min: 0, max: 0.25 },
  fundingFilterIsOn: true,
  fundingFilterAciton: 3,
  fundingFilterRate: { toggle: false, min: -0.1, max: 0.1 },
  fundingFilterTime: { toggle: true, min: 60, max: 90 },
  toggleQav24MinMax: { toggle: true, min: 1000, max: 5000 },
  deltaFilterList: {
    isEnabled: true,
    Values: [
      {
        isEnabled: true,
        symbol: 'btcusdt',
        timeFrame: 300,
        isDeltaRelative: false,
        cancelIfOutOfRange: false,
        range: { min: 0, max: 0.30000001192092896 },
      },
    ],
  },
  natrFilter: {
    isEnabled: true,
    Values: [{ isEnabled: true, natrIndicatorType: 2, range: { min: 0.1, max: 3 } }],
  },
  volumeSpikesFilter: {
    isEnabled: true,
    Values: [{ isEnabled: true, volumeSpikeIndicatorType: 1, range: { min: 1.5, max: 9 } }],
  },
  autoStopFilterList: {
    isEnabled: true,
    Values: [
      {
        isEnabled: true,
        filterType: 1,
        algorithmId: -3,
        valueSourceType: 0,
        valueRange: { min: -35, max: 100, isRange: false },
        timeframe: 86_400_000,
        pauseAlgo: true,
        sleepTime: 6000,
      },
    ],
  },
  distance: 1.5,
  buffer: 0.5,
  followPriceDelay: 1,
  replaceDelay: 0,
  useTickerSource: false,
  side: -1,
  clientOrderType: 1,
  orderSizeSettings: { orderSizeType: 1, value: 15, toggle: true },
  takeProfitIsOn: true,
  takeProfitPercentage: 0.7,
  takeProfitOrderType: 1,
  useAutoPriceDown: true,
  autoPriceDownTimer: 0.1,
  autoPriceDownStep: 0.2,
  autoPriceDownLimit: 0.5,
  stopLossIsOn: true,
  stopLossPercentage: -0.1,
  stopLossDelay: 0.8,
  stopLossOrderType: 2,
  useStopLossStepAway: true,
  stopLossStepAwayDistance: 0.05,
  workingDailyTime: {
    useFilter: true,
    scheduleType: 1,
    weeklyData: { days: [], timeFrames: [] },
    dailyData: { days: [1, 2], timeFrames: { Monday: [{ from: '09:00:00', to: '23:00:00' }] } },
  },
};

function wrap(values: object, extra: object = {}): object {
  const args = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, { name, value }]),
  );
  return { signature: 'SG', argsJson: JSON.stringify({ Arguments: args }), ...extra };
}
const clipboard = (values: object) =>
  JSON.stringify({ exported_from_exchange: 'BYBIT', algorithm: wrap(values) });

describe('MoonTrader import', () => {
  it('reads a clipboard export', () => {
    const [result] = importMoonTrader(clipboard(VALUES));
    const { strategy, exchange, warnings } = result!;
    expect(exchange).toBe('bybit-linear');
    expect(strategy.general).toMatchObject({
      name: 'TEST 1.50',
      autoRestart: 'afterDelay',
      restartDelay: 2,
      tradeLatency: { enabled: true, max: 1 },
      orderLatency: { enabled: false },
    });
    expect(strategy.markets.whitelist).toEqual(['ARCUSDT', 'BTCUSDT']);
    expect(strategy.markets.blacklist).toEqual(['ETHUSDT']);
    expect(strategy.activeMarkets).toMatchObject({ enabled: true, maxActive: 50, ignoreFirst: 2 });
    expect(strategy.activeMarkets.sorts).toEqual([
      { enabled: true, metric: 'absoluteDelta', timeframe: 3600, direction: 'desc' },
      { enabled: false, metric: 'relativeDelta', timeframe: 300, direction: 'asc' },
      { enabled: true, metric: 'qav24h', timeframe: 86400, direction: 'desc' },
    ]);
    expect(strategy.maxLeverage).toEqual({ enabled: true, min: 25, max: 200 });
    expect(strategy.fundingTime).toMatchObject({
      enabled: true,
      action: 'pause',
      time: { enabled: true, before: 60, after: 90 },
    });
    expect(strategy.qav.filters).toEqual([
      { enabled: true, timeframe: 86400, range: { min: 1000, max: 5000 } },
    ]);
    expect(strategy.otherDelta.filters[0]).toMatchObject({
      symbol: 'BTCUSDT',
      timeframe: 300,
      range: { min: 0, max: 0.3 },
    });
    expect(strategy.natr.filters[0]!.indicator).toBe('M15');
    expect(strategy.volumeSpike.filters[0]!.indicator).toBe('M5');
    expect(strategy.performance.filters[0]).toMatchObject({
      source: 'algoSymbol',
      min: -35,
      isRange: false,
      action: 'pause',
      sleepTime: 6000,
    });
    expect(strategy.order).toEqual({
      side: 'sell',
      sizeType: 'quote',
      size: 15,
      enforceMinimum: true,
    });
    expect(strategy.stopLoss).toMatchObject({
      percent: -0.1,
      delay: 0.8,
      type: 'market',
      liquidationOffset: { enabled: true, distance: 0.05 },
    });
    expect(strategy.workingHours.type).toBe('daily');
    expect(strategy.workingHours.daily[1]).toEqual([{ from: '09:00:00', to: '23:00:00' }]);
    expect(warnings.some((text) => text.includes('stop loss is negative'))).toBe(true);
  });

  it('reads older templates with several algorithms and skips other types', () => {
    const older = {
      ...VALUES,
      orderSizeSettings: undefined,
      orderSizeUSDT: { value: 100, toggle: false },
      useListingOnly: { toggle: true, value: 45 },
      marketType: 1,
    };
    const args = (JSON.parse(wrapArgs(older)) as { Arguments: object }).Arguments;
    const results = importMoonTrader(
      JSON.stringify({
        algorithms: [
          { signature: 'MW', args: { Arguments: {} } },
          { signature: 'SG', args: { Arguments: args } },
          { signature: 'SA', args: { Arguments: args } },
        ],
      }),
    );
    expect(results).toHaveLength(2);
    expect(results[0]!.exchange).toBe('binance-spot');
    expect(results[0]!.strategy.order).toMatchObject({ size: 100, enforceMinimum: false });
    expect(results[0]!.strategy.listing).toEqual({ enabled: true, mode: 'only', duration: 45 });
  });

  it('names settings it does not know', () => {
    const [result] = importMoonTrader(clipboard({ ...VALUES, brandNewFilter: 1 }));
    expect(result!.warnings.join(' ')).toContain('brandNewFilter');
  });

  it.each([
    ['not json', 'valid JSON'],
    ['{"a":1}', 'No MoonTrader algorithm'],
    ['{"algorithm":{"argsJson":"{broken"}}', 'damaged'],
    [JSON.stringify({ signature: 'MW', args: { Arguments: {} } }), 'Only Shots'],
    [clipboard({ ...VALUES, buffer: 0 }), 'unusable values'],
  ])('explains why %s cannot be imported', (input, message) => {
    expect(() => importMoonTrader(input)).toThrow(ImportError);
    expect(() => importMoonTrader(input)).toThrow(message);
  });
});

const CRLF = String.fromCharCode(13, 10);

/** Writes settings the way MoonTrader's "Copy" button does. */
function asText(values: Record<string, unknown>, name = 'Shots Group'): string {
  const lines = [`algorithmName=0=${name};`, 'version=0=17;', 'groupId=0=1783348526729;'];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const written =
      typeof value === 'object' ? JSON.stringify(value, null, 2) : JSON.stringify(value);
    lines.push(`${key}=4=${written};`);
  }
  return ['VERSION: 2', '###START###', ...lines, ''].join(CRLF);
}

describe('MoonTrader copy format', () => {
  const V17 = {
    ...VALUES,
    shotRestartDelay: undefined,
    restartDelay: 3,
    toggleQav24MinMax: undefined,
    quoteAssetVolumeFilter: {
      isEnabled: true,
      Values: [{ isEnabled: true, timeFrame: 300, range: { min: 5000, max: 0 } }],
    },
    openTradesLimitSettings: { isOn: true, scope: 0, maxOpenTrades: 2 },
    orderSizeSettings: { orderSizeType: 1, value: 400, orderAutoAdjustment: 1 },
    secondStopLossIsOn: true,
    secondStopLossTriggerDistance: -0.5,
    secondStopLossPercentage: -0.2,
    secondStopLossIgnoreSLDelayIsOn: true,
    secondStopLossTrailingIsOn: true,
    secondStopLossTrailingSpread: 0.35,
    autoPriceDownStopOnSL2: true,
    autoPriceDownTPBehavior: false,
    toggleRiskLimitFilter: { toggle: false, min: 0, max: 0 },
    categoryTypeList: '',
  };

  it('reads every field of version 17 without unknown names', () => {
    expect(isMoonTraderText(asText(V17))).toBe(true);
    const [result] = importMoonTrader(asText(V17));
    const { strategy, warnings } = result!;
    expect(warnings.filter((text) => text.includes('newer than this app'))).toEqual([]);
    expect(strategy.general.restartDelay).toBe(3);
    expect(strategy.qav).toEqual({
      enabled: true,
      filters: [{ enabled: true, timeframe: 300, range: { min: 5000, max: 1e12 } }],
    });
    expect(strategy.shot.tradeLimit).toEqual({ enabled: true, maxOpen: 2 });
    expect(strategy.order).toMatchObject({ size: 400, enforceMinimum: true });
    expect(strategy.takeProfit.autoPriceDown.afterSecondStop).toBe('freeze');
    expect(strategy.stopLoss.second).toEqual({
      enabled: true,
      trigger: -0.5,
      percent: -0.2,
      ignoreFirstDelay: true,
      trailing: { enabled: true, spread: 0.35 },
    });
  });

  it('reads bare text, numbers, quoted strings with semicolons and several algorithms', () => {
    const text = [
      asText({ ...VALUES, info: 'first; with a semicolon' }),
      asText(VALUES).split('###START###')[1],
    ].join('###START###');
    const algorithms = parseMoonTraderText(text);
    expect(algorithms).toHaveLength(2);
    expect(algorithms[0]!.args['algorithmName']).toEqual({ value: 'Shots Group' });
    expect(algorithms[0]!.args['info']).toEqual({ value: 'first; with a semicolon' });
    expect(algorithms[0]!.args['distance']).toEqual({ value: 1.5 });
    expect(algorithms[0]!.args['autoRestart']).toEqual({ value: true });
    expect(importMoonTrader(text)).toHaveLength(2);
  });

  it('warns about what it cannot simulate', () => {
    const [result] = importMoonTrader(
      asText({
        ...V17,
        toggleRiskLimitFilter: { toggle: true, min: 0, max: 5 },
        openTradesLimitSettings: { isOn: true, scope: 1, maxOpenTrades: 2 },
        categoryTypeList: [{ id: 1 }],
        autoPriceDownTPBehavior: true,
      }),
    );
    const warnings = result!.warnings.join(' ');
    expect(warnings).toContain('risk limit');
    expect(warnings).toContain('per market');
    expect(warnings).toContain('categories');
    expect(warnings).toContain('auto price down');
  });

  it('skips other algorithm types and names damaged text', () => {
    expect(() => importMoonTrader(asText(VALUES, 'Moon Walk'))).toThrow('Only Shots');
    const head = ['VERSION: 2', '###START###', ''].join(CRLF);
    expect(() => importMoonTrader(`${head}distance=4={"a": ;`)).toThrow('damaged');
    expect(() => importMoonTrader(`${head}this is not a setting`)).toThrow('damaged');
  });
});

function wrapArgs(values: object): string {
  return (wrap(values) as { argsJson: string }).argsJson;
}

describe('validation', () => {
  it('splits and deduplicates symbol lists', () => {
    expect(parseSymbolList(' btcusdt,ETHUSDT;\nbtcusdt  solusdt')).toEqual([
      'BTCUSDT',
      'ETHUSDT',
      'SOLUSDT',
    ]);
  });

  it('accepts the defaults and rejects reversed ranges', () => {
    const strategy = defaultStrategy();
    expect(StrategySchema.safeParse(strategy).success).toBe(true);
    strategy.priceStep = { enabled: true, min: 2, max: 1 };
    expect(StrategySchema.safeParse(strategy).success).toBe(false);
  });

  it('limits the length of a test', () => {
    const request = (days: number) => ({
      exchange: 'binance-usdm',
      range: { type: 'custom', from: 0, to: days * 86_400_000 },
      strategy: defaultStrategy(),
      execution: defaultExecution(),
      smartDownload: true,
      bybitRecent: 'binance',
    });
    expect(RunRequestSchema.safeParse(request(31)).success).toBe(true);
    expect(RunRequestSchema.safeParse(request(32)).success).toBe(false);
  });
});
