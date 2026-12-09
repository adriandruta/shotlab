/** Collects the data for one test and runs the simulation. */
import { requiredLookbackMinutes } from '../../engine/filters.ts';
import { natrLookbackMinutes, vsiLookbackMinutes } from '../../engine/metrics.ts';
import type { SecondBuckets } from '../../engine/seconds.ts';
import {
  Simulator,
  type LoadPlanItem,
  type ReferenceData,
  type WatchWindow,
} from '../../engine/simulator.ts';
import type { LoadTrades, TradeChunk } from '../../engine/types.ts';
import { BLOCK, type CandleSeries, type MarketData } from '../../engine/types.ts';
import type { Strategy } from '../../shared/strategy.ts';
import {
  EXCHANGES,
  HOUR,
  MINUTE,
  type ExchangeId,
  type RunProgress,
  type RunRequest,
  type RunResult,
  type SymbolInfo,
} from '../../shared/types.ts';
import { UserError } from '../errors.ts';
import { fetchSpotSeconds } from '../exchanges/binance.ts';
import { forEachLimit } from '../http.ts';
import { MissingTradesError } from '../store/trades.ts';
import { buildCheck, watchWindows } from './check.ts';
import type { Environment } from './environment.ts';
import { listSymbols, selectUniverse } from './universe.ts';

const CANDLE_PARALLELISM = 16;
const TRADE_PARALLELISM = 8;
/** Open positions are followed block by block; loading a bit ahead saves requests. */
export const READ_AHEAD = 15 * MINUTE;
/** Per-second prices of reference coins are small, so several hours load at the same time. */
const HOURS_AHEAD = 6;
/** Funding intervals are at most eight hours; the next event after the test must be known. */
const FUNDING_MARGIN = 9 * HOUR;
/** Exchanges hand out trades in pages of this size, and every page costs the same. */
const TRADES_PER_REQUEST = 1000;
const MAX_REQUESTS_AT_ONCE = 20;
/** Before that much has passed, an estimate of the remaining time would jump around. */
const ESTIMATE_AFTER_MS = 8000;
/** A larger price difference means that two exchanges use one symbol for different contracts. */
const MAX_PRICE_MISMATCH = 0.05;

/** The steps of loading data, in order; each job decides how much of its progress bar they get. */
export const STAGE_LABELS = {
  markets: 'Loading markets',
  candles: 'Loading candles',
  details: 'Loading market details',
  trades: 'Loading trades',
  simulation: 'Simulating',
} as const;
export type StageId = keyof typeof STAGE_LABELS;
export type StageReport = (
  stage: StageId,
  detail: string,
  share: number,
  remainingMs?: number,
) => void;

/** Where each stage sits on the progress bar of a single test. */
const RUN_STAGES: Record<StageId, { from: number; to: number }> = {
  markets: { from: 0, to: 0.02 },
  candles: { from: 0.02, to: 0.22 },
  details: { from: 0.22, to: 0.28 },
  trades: { from: 0.28, to: 0.85 },
  simulation: { from: 0.85, to: 1 },
};

/** Turns stage reports into progress of a job whose stages take the given parts of the bar. */
export function stageReporter(
  stages: Record<StageId, { from: number; to: number }>,
  onProgress: (progress: RunProgress) => void,
): StageReport {
  return (id, detail, share, remainingMs) => {
    const stage = stages[id];
    onProgress({
      stage: STAGE_LABELS[id],
      detail,
      fraction: stage.from + (stage.to - stage.from) * share,
      ...(remainingMs === undefined ? {} : { remainingMs }),
    });
  };
}

export interface ExecuteInput {
  request: RunRequest;
  from: number;
  to: number;
  now: number;
  environment: Environment;
  onProgress: (progress: RunProgress) => void;
}

/** Everything about the markets of a test, except their trades. */
export interface PreparedData {
  source: ExchangeId;
  futures: boolean;
  markets: MarketData[];
  references: Map<string, ReferenceData>;
  warnings: string[];
}

export async function executeRun(input: ExecuteInput): Promise<RunResult> {
  const { request, from, to, environment } = input;
  const report = stageReporter(RUN_STAGES, input.onProgress);
  const prepared = await prepareData(input, report);
  const missing = new Set<string>();
  const loadTrades = tradeLoader(environment, prepared.source, missing);
  const simulator = createSimulator(prepared, request, request.strategy, from, to, {
    loadTrades: (symbol, start, end) =>
      loadTrades(symbol, start, end, Math.min(to, start + READ_AHEAD)),
    onProgress: (share) => report('simulation', 'Replaying trades', share),
    ...(request.check ? { watch: watchWindows(request.check) } : {}),
  });
  await downloadTrades(environment, prepared, simulator.plan(), report, loadTrades);

  const result = await simulator.run();
  if (request.check) {
    report('simulation', 'Comparing with the real trades', 1);
    result.check = await buildCheck({
      check: request.check,
      strategy: request.strategy,
      trades: result.trades,
      evidence: simulator.evidence(),
      markets: prepared.markets.map((market) => market.info),
      store: environment.trades,
      source: prepared.source,
      from,
      to,
    });
  }
  if (missing.size > 0) {
    prepared.warnings.push(
      `The exchange has not published trades for ${listSymbols([...missing])}; ` +
        'these markets stayed idle in the affected hours.',
    );
  }
  result.warnings = [
    ...prepared.warnings,
    ...settingWarnings(request.strategy, prepared.markets),
    ...result.warnings,
  ];
  return result;
}

/** Selects the markets and loads candles, funding and reference coins. */
export async function prepareData(
  input: Omit<ExecuteInput, 'onProgress'>,
  report: StageReport,
  /** Refuses more markets than this before anything is loaded. */
  maxMarkets = Infinity,
): Promise<PreparedData> {
  const { request, from, to, environment } = input;
  const { strategy, exchange } = request;
  const { futures, label } = EXCHANGES[exchange];
  const warnings: string[] = [];

  if (!futures && strategy.order.side === 'sell') {
    throw new UserError('Spot markets cannot be sold short: choose Buy, or a futures exchange');
  }

  report('markets', label, 0);
  const source = await chooseTradeSource(input);
  const universe = await loadUniverse(input, source, warnings);
  if (universe.length > maxMarkets) {
    throw new UserError(
      `These settings select ${universe.length} markets; a search can include at most ` +
        `${maxMarkets}. Choose fewer on the Test page.`,
    );
  }

  const lookback = requiredLookbackMinutes(strategy, natrLookbackMinutes, vsiLookbackMinutes);
  const candleStart = from - lookback * MINUTE;
  const markets: MarketData[] = [];
  const silent: string[] = [];
  let done = 0;
  await forEachLimit(universe, CANDLE_PARALLELISM, async (info) => {
    const candles = await environment.candles.load(source, info.symbol, candleStart, to, 'last');
    if (candles) markets.push({ info, candles, markCandles: null, funding: [] });
    else silent.push(info.symbol);
    done++;
    report('candles', `${done} of ${universe.length} markets`, done / universe.length);
  });
  if (silent.length > 0) {
    warnings.push(`No trades at all in this period, left out: ${listSymbols(silent.sort())}.`);
  }
  if (markets.length === 0) throw new UserError('None of the markets traded in this period');
  markets.sort((a, b) => (a.info.symbol < b.info.symbol ? -1 : 1));

  report('details', 'Mark prices, funding and reference coins', 0);
  if (futures) await loadFuturesDetails(input, source, markets);
  const references = await loadReferences(input, source, candleStart, warnings);
  return { source, futures, markets, references, warnings };
}

export type TradeLoader = (
  symbol: string,
  start: number,
  end: number,
  fetchEnd?: number,
) => Promise<TradeChunk | null>;

/** Loads trades; markets without published trades are remembered and stay idle. */
export function tradeLoader(
  environment: Environment,
  source: ExchangeId,
  missing: Set<string>,
): TradeLoader {
  return async (symbol, start, end, fetchEnd = end) => {
    try {
      return await environment.trades.load(source, symbol, start, end, fetchEnd);
    } catch (error) {
      if (!(error instanceof MissingTradesError)) throw error;
      missing.add(symbol);
      return null;
    }
  };
}

export interface SimulatorHooks {
  loadTrades: LoadTrades;
  onProgress?: (share: number) => void;
  watch?: WatchWindow[];
}

export function createSimulator(
  prepared: PreparedData,
  request: RunRequest,
  strategy: Strategy,
  from: number,
  to: number,
  hooks: SimulatorHooks,
): Simulator {
  return new Simulator({
    from,
    to,
    strategy,
    execution: request.execution,
    futures: prepared.futures,
    tradeSource: prepared.source,
    markets: prepared.markets,
    references: prepared.references,
    loadTrades: hooks.loadTrades,
    smartDownload: request.smartDownload,
    ...(hooks.onProgress ? { onProgress: hooks.onProgress } : {}),
    ...(hooks.watch ? { watch: hooks.watch } : {}),
  });
}

/** Downloads the planned trades in parallel, so that the simulation rarely has to wait. */
export async function downloadTrades(
  environment: Environment,
  prepared: PreparedData,
  plan: LoadPlanItem[],
  report: StageReport,
  load: TradeLoader,
): Promise<void> {
  const { source, markets } = prepared;
  const seriesOf = new Map(markets.map(({ info, candles }) => [info.symbol, candles]));
  const costOf = (span: LoadPlanItem) => requestsFor(span, seriesOf.get(span.symbol));
  const downloads: { span: LoadPlanItem; cost: number }[] = [];
  for (const span of plan) {
    if (await environment.trades.isStored(source, span.symbol, span.from, span.to)) continue;
    // Small parts keep the progress moving and lose little when the test is cancelled.
    const parts = costOf(span) > MAX_REQUESTS_AT_ONCE ? splitIntoBlocks(span) : [span];
    for (const part of parts) downloads.push({ span: part, cost: costOf(part) });
  }
  const totalCost = downloads.reduce((sum, { cost }) => sum + cost, 0);
  const startedAt = Date.now();
  let spent = 0;
  let done = 0;
  report('trades', `0 of ${downloads.length} stretches`, 0);
  await forEachLimit(downloads, TRADE_PARALLELISM, async ({ span, cost }) => {
    await load(span.symbol, span.from, span.to);
    done++;
    spent += cost;
    const share = spent / totalCost;
    const elapsed = Date.now() - startedAt;
    const remaining = elapsed > ESTIMATE_AFTER_MS ? (elapsed / share) * (1 - share) : undefined;
    report('trades', `${done} of ${downloads.length} stretches`, share, remaining);
  });
}

/** How many requests the trades of a span take; a fair measure of the time they need. */
function requestsFor({ from, to }: LoadPlanItem, candles: CandleSeries | undefined): number {
  let trades = 0;
  if (candles?.trades) {
    const first = Math.max(0, (from - candles.start) / MINUTE);
    const last = (to - candles.start) / MINUTE;
    for (let i = first; i < last; i++) trades += candles.trades[i] ?? 0;
  }
  return 1 + trades / TRADES_PER_REQUEST;
}

function splitIntoBlocks({ symbol, from, to }: LoadPlanItem): LoadPlanItem[] {
  const parts: LoadPlanItem[] = [];
  for (let start = from; start < to; start += BLOCK) {
    parts.push({ symbol, from: start, to: Math.min(start + BLOCK, to) });
  }
  return parts;
}

async function chooseTradeSource(input: Omit<ExecuteInput, 'onProgress'>): Promise<ExchangeId> {
  const { request, to, now, environment } = input;
  const { exchange } = request;
  const until = await environment.adapters[exchange].tradesAvailableUntil(now);
  if (to <= until) return exchange;
  if (exchange === 'bybit-linear' && request.bybitRecent === 'binance') return 'binance-usdm';
  const date = new Date(until).toISOString().slice(0, 16).replace('T', ' ');
  throw new UserError(
    `${EXCHANGES[exchange].label} has published its trades up to ${date} UTC. Choose an earlier ` +
      'period, or allow Binance trades as a stand-in.',
  );
}

async function loadUniverse(
  input: Omit<ExecuteInput, 'onProgress'>,
  source: ExchangeId,
  warnings: string[],
): Promise<SymbolInfo[]> {
  const { request, to, environment } = input;
  const { exchange, strategy } = request;
  const known = await environment.markets.load(exchange);
  const selection = selectUniverse(strategy.markets, known, to);
  warnings.push(...selection.warnings);
  if (source === exchange) return selection.markets;

  const own = EXCHANGES[exchange].label;
  const other = EXCHANGES[source].label;
  const [ownPrices, otherPrices] = await Promise.all([
    environment.adapters[exchange].fetchPrices(),
    environment.adapters[source].fetchPrices(),
  ]);
  const usable: SymbolInfo[] = [];
  const dropped: string[] = [];
  for (const market of selection.markets) {
    const ratio = (ownPrices.get(market.symbol) ?? NaN) / (otherPrices.get(market.symbol) ?? NaN);
    if (Math.abs(ratio - 1) <= MAX_PRICE_MISMATCH) usable.push(market);
    else dropped.push(market.symbol);
  }
  if (usable.length === 0) {
    throw new UserError(
      `None of the markets is available on ${other}. Choose a period for which ${own} has ` +
        'already published its trades.',
    );
  }
  warnings.push(
    `${own} has not published its trades for this period yet. Prices and trades come from ` +
      `${other}; fees, price steps and leverage limits are those of ${own}. ` +
      'Repeat the test a day later for exact results.',
  );
  if (dropped.length > 0) {
    warnings.push(`Not available on ${other}, left out: ${listSymbols(dropped)}.`);
  }
  return usable;
}

async function loadFuturesDetails(
  input: Omit<ExecuteInput, 'onProgress'>,
  source: ExchangeId,
  markets: MarketData[],
): Promise<void> {
  const { request, from, to, environment } = input;
  const { strategy, execution } = request;
  if (strategy.markPrice.enabled) {
    await forEachLimit(markets, CANDLE_PARALLELISM, async (market) => {
      const { symbol } = market.info;
      const start = from - 5 * MINUTE;
      market.markCandles = await environment.candles.load(source, symbol, start, to, 'mark');
    });
  }
  const { fundingRate, fundingTime } = strategy;
  if (!fundingRate.enabled && !fundingTime.enabled && !execution.includeFunding) return;
  const after = fundingTime.enabled ? fundingTime.time.after * 1000 : 0;
  const funding = await environment.adapters[source].fetchFunding(
    markets.map((market) => market.info.symbol),
    from - after - MINUTE,
    to + FUNDING_MARGIN,
  );
  for (const market of markets) market.funding = funding.get(market.info.symbol) ?? [];
}

/** Data of the coins named in the "other symbols" delta filters, e.g. BTC. */
async function loadReferences(
  input: Omit<ExecuteInput, 'onProgress'>,
  source: ExchangeId,
  candleStart: number,
  warnings: string[],
): Promise<Map<string, ReferenceData>> {
  const { request, to, environment } = input;
  const { otherDelta } = request.strategy;
  const references = new Map<string, ReferenceData>();
  if (!otherDelta.enabled) return references;

  const symbolsOf = async (exchange: ExchangeId) =>
    new Set((await environment.markets.load(exchange)).map((market) => market.symbol));
  const spot = await symbolsOf('binance-spot');
  const traded = await symbolsOf(source);
  const rules = otherDelta.filters.filter((rule) => rule.enabled);
  for (const symbol of new Set(rules.map((rule) => rule.symbol))) {
    const market = traded.has(symbol) ? source : spot.has(symbol) ? 'binance-spot' : null;
    const candles =
      market && (await environment.candles.load(market, symbol, candleStart, to, 'last'));
    if (!candles) {
      warnings.push(
        `${symbol} from the other symbols delta filter has no data, so it blocks trading.`,
      );
      continue;
    }
    if (!spot.has(symbol)) {
      warnings.push(`${symbol} is not on Binance Spot: its delta is updated once a minute only.`);
    }
    const loadSeconds = spot.has(symbol)
      ? readAhead(to, async (hour) => {
          const seconds = await fetchSpotSeconds(symbol, hour);
          seconds.scale(priceRatio(candles, seconds, hour));
          return seconds;
        })
      : null;
    references.set(symbol, { candles, loadSeconds });
  }
  return references;
}

/** Starts loading the next hours while the current one is being simulated. */
function readAhead<T>(
  to: number,
  load: (hour: number) => Promise<T>,
): (hour: number) => Promise<T> {
  const pending = new Map<number, Promise<T>>();
  const start = (hour: number) => {
    let promise = pending.get(hour);
    if (!promise) {
      promise = load(hour);
      // A failure is reported when the simulation asks for that hour.
      promise.catch(() => undefined);
      pending.set(hour, promise);
    }
    return promise;
  };
  return (hour) => {
    const wanted = start(hour);
    for (let i = 1; i <= HOURS_AHEAD && hour + i * HOUR < to; i++) start(hour + i * HOUR);
    pending.delete(hour);
    return wanted;
  };
}

/** How far the candles are above the per-second prices at the start of the hour. */
function priceRatio(candles: CandleSeries, seconds: SecondBuckets, hour: number): number {
  const ratio = (candles.open[(hour - candles.start) / MINUTE] ?? NaN) / seconds.close[0]!;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

export function settingWarnings(strategy: Strategy, markets: MarketData[]): string[] {
  const warnings: string[] = [];
  const { stopLoss, takeProfit, maxLeverage, shot } = strategy;
  if (!stopLoss.enabled && !takeProfit.enabled) {
    warnings.push('Take profit and stop loss are both off: positions stay open until the end.');
  } else if (!stopLoss.enabled) {
    warnings.push('The stop loss is off: losing positions stay open until they recover.');
  }
  if (stopLoss.enabled && stopLoss.percent < 0) {
    warnings.push('The stop loss is negative, which places it on the profit side of the entry.');
  }
  if (stopLoss.enabled && stopLoss.second.enabled && stopLoss.second.trigger < 0) {
    warnings.push(
      'The second stop trigger is negative, so the second stop takes over as soon as the first ' +
        'stop delay has passed.',
    );
  }
  if (shot.distance <= shot.buffer / 2) {
    warnings.push('The buffer is wider than the shot distance, so orders can fill right away.');
  }
  if (maxLeverage.enabled && markets.some((market) => market.info.maxLeverage === null)) {
    warnings.push('The maximum leverage of some markets is unknown; they passed that filter.');
  }
  return warnings;
}
