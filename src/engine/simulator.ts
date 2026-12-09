/**
 * Replays recorded trades of many markets in strict time order.
 *
 * Filters are checked on a fixed grid. Between two checks the markets run as an event queue, so
 * that shared state (free margin, balance, performance filters) always evolves chronologically.
 */
import type { Strategy } from '../shared/strategy.ts';
import {
  HOUR,
  MINUTE,
  type DataReport,
  type ExchangeId,
  type Execution,
  type FilterStat,
  type RunResult,
  type SimTrade,
} from '../shared/types.ts';
import {
  FILTER_LABELS,
  evaluateDynamic,
  evaluateStatic,
  type FilterId,
  type FilterSubject,
  type FilterVerdict,
  type ReferenceSubject,
} from './filters.ts';
import { MarketSim, type Account } from './market-sim.ts';
import { SECOND_WINDOW_LIMIT, SymbolMetrics, type SecondsContext } from './metrics.ts';
import { PerformanceGuard } from './performance.ts';
import { rankMarkets } from './ranking.ts';
import { isWorkingTime } from './schedule.ts';
import type { SecondBuckets } from './seconds.ts';
import type { OrderPoint, WatchEvidence } from './check.ts';
import { equityCurve, exitStats, summarize, symbolStats } from './stats.ts';
import { BLOCK, type CandleSeries, type LoadTrades, type MarketData } from './types.ts';

/** Keeps the block pre-selection safely on the inclusive side. */
const REACH_SAFETY = 0.95;
const STOPPED: FilterVerdict = { blockedBy: 'workingHours', cancel: true };

export interface ReferenceData {
  candles: CandleSeries;
  loadSeconds: ((hourStart: number) => Promise<SecondBuckets | null>) | null;
}

export interface SimulationInput {
  from: number;
  to: number;
  strategy: Strategy;
  execution: Execution;
  futures: boolean;
  tradeSource: ExchangeId;
  markets: MarketData[];
  references: Map<string, ReferenceData>;
  loadTrades: LoadTrades;
  smartDownload: boolean;
  /** Windows in which the state of a market is recorded, to explain differences to real trades. */
  watch?: WatchWindow[];
  onProgress?: (fraction: number) => void;
}

export interface WatchWindow {
  key: string;
  symbol: string;
  from: number;
  to: number;
}

interface Watch extends WatchWindow {
  evidence: WatchEvidence;
}

interface Reference extends ReferenceSubject {
  seconds?: SecondsContext;
  data: ReferenceData;
}

interface MarketState {
  sim: MarketSim;
  subject: FilterSubject;
  staticBlock: FilterId | null;
  selected: boolean;
  checks: number;
  allowedChecks: number;
  blocked: Map<FilterId, number>;
  /** Verdict cache for markets without trade data, which only change once a minute. */
  cachedMinute: number;
  cachedVerdict: FilterVerdict | null;
  checkedBlock: number;
  matters: boolean;
  verdict: FilterVerdict | null;
  /** Watched windows of this market, sorted by start. */
  watches: Watch[];
}

export interface LoadPlanItem {
  symbol: string;
  from: number;
  to: number;
}

export class Simulator {
  private readonly input: SimulationInput;
  private readonly markets: MarketState[];
  private readonly references = new Map<string, Reference>();
  private readonly account: Account;
  private readonly performance: PerformanceGuard;
  private readonly trades: SimTrade[] = [];
  private readonly requestsPerMinute = new Map<number, number>();
  private readonly report: DataReport;
  private blocksReplayed = 0;
  private readonly reachPercent: number;
  private readonly reachMinutes: number;
  private readonly needsPrevious: boolean;
  private nextSort: number;
  private lastSortMinute = -1;
  private wasWorking = false;
  private stoppedForGood = false;
  private readonly watches: Watch[] = [];
  private nextWatch = 0;

  constructor(input: SimulationInput) {
    this.input = input;
    const { strategy, execution, futures } = input;
    this.nextSort = input.from;
    this.report = {
      tradeSource: input.tradeSource,
      ticksProcessed: 0,
      marketMinutes: 0,
      replayedMinutes: 0,
      orderPlacements: 0,
      orderMoves: 0,
      peakOrderRequestsPerMinute: 0,
    };
    for (const [symbol, data] of input.references) {
      const reference: Reference = { data, metrics: new SymbolMetrics(data.candles) };
      if (data.loadSeconds) reference.seconds = { current: null, previous: null };
      this.references.set(symbol, reference);
    }
    this.performance = new PerformanceGuard(
      strategy.performance.enabled ? strategy.performance.filters : [],
      new Map(input.markets.map((market) => [market.info.symbol, market.info])),
    );
    this.account = {
      balance: execution.balance,
      usedMargin: 0,
      nextTradeId: 1,
      onClosed: (trade) => {
        this.trades.push(trade);
        this.performance.add(trade);
      },
      onRequest: (time, kind) => this.countRequest(time, kind),
    };
    this.markets = input.markets.map((data) => {
      const sim = new MarketSim(data, strategy, execution, futures, this.account);
      return {
        sim,
        subject: {
          info: data.info,
          metrics: sim.metrics,
          candles: data.candles,
          markCandles: data.markCandles,
          funding: data.funding,
          seconds: sim.seconds,
          references: this.references,
        },
        staticBlock: evaluateStatic(strategy, execution, data.info),
        selected: !strategy.activeMarkets.enabled,
        checks: 0,
        allowedChecks: 0,
        blocked: new Map(),
        cachedMinute: -1,
        cachedVerdict: null,
        checkedBlock: -1,
        matters: false,
        verdict: null,
        watches: [],
      };
    });
    this.prepareWatches(input.watch ?? []);

    // An order can only fill when price travels from the edge of the buffer to the order faster
    // than the order can be moved away. Blocks without such a move need no trade data.
    const { distance, buffer, replaceDelay } = strategy.shot;
    this.reachPercent = Math.max(0, distance - buffer / 2) * REACH_SAFETY;
    const reactionMs =
      replaceDelay * 1000 + 2 * (execution.dataLatencyMs + execution.orderLatencyMs) + 1000;
    this.reachMinutes = 1 + Math.ceil(reactionMs / MINUTE);
    this.needsPrevious = usesSecondWindows(strategy);
  }

  // --- deciding which blocks matter ----------------------------------------------------------

  /** Whether some price move in or right before this block was large enough to hit an order. */
  private blockMatters(state: MarketState, block: number): boolean {
    if (!this.input.smartDownload || this.reachPercent <= 0) return true;
    // Watched windows are always replayed, so that every difference can be explained.
    if (state.watches.some((watch) => watch.from - MINUTE < block + BLOCK && watch.to >= block)) {
      return true;
    }
    if (state.checkedBlock !== block) {
      state.checkedBlock = block;
      state.matters = this.hasReachingMove(state, block);
    }
    return state.matters;
  }

  private hasReachingMove(state: MarketState, block: number): boolean {
    const { metrics } = state.sim;
    const buying = this.input.strategy.order.side === 'buy';
    const first = metrics.indexOf(block);
    // The extra minutes catch moves that start in this block and end in the next.
    for (let minute = first; minute < first + BLOCK / MINUTE + this.reachMinutes - 1; minute++) {
      if (minute < 0 || minute >= metrics.length) continue;
      const move = buying
        ? metrics.fallInto(minute, this.reachMinutes)
        : metrics.riseInto(minute, this.reachMinutes);
      if (move >= this.reachPercent) return true;
    }
    return false;
  }

  /** Spans that will very likely be needed; lets the caller download them in parallel. */
  plan(): LoadPlanItem[] {
    const { from, to, strategy } = this.input;
    const items: LoadPlanItem[] = [];
    const latest = new Map<string, LoadPlanItem>();
    const usesRanking = strategy.activeMarkets.enabled;
    for (let block = floorBlock(from); block < to; block += BLOCK) {
      const pending = this.markets.filter(
        (state) => !state.staticBlock && this.blockMatters(state, block),
      );
      if (pending.length === 0) continue;
      const needed = new Set<MarketState>();
      const start = Math.max(block, from);
      const end = Math.min(block + BLOCK, to);
      for (let time = start; time < end && needed.size < pending.length; time += MINUTE) {
        const selected = usesRanking ? this.selectMarkets(time, true) : null;
        for (const state of pending) {
          if (needed.has(state) || (selected && !selected.has(state))) continue;
          if (!this.checkDynamic(state, time, true).blockedBy) needed.add(state);
        }
      }
      for (const { sim } of needed) {
        const { symbol } = sim.info;
        const last = latest.get(symbol);
        const first = this.needsPrevious ? block - BLOCK : block;
        // Neighbouring blocks become one request, but spans never cross an hour.
        if (last && last.to >= first && floorHour(last.from) === floorHour(block)) {
          last.to = end;
          continue;
        }
        const item = { symbol, from: Math.max(first, last?.to ?? first), to: end };
        for (const part of splitAtHour(item)) {
          items.push(part);
          latest.set(symbol, part);
        }
      }
    }
    return items;
  }

  // --- main loop -----------------------------------------------------------------------------

  async run(): Promise<RunResult> {
    const { from, to, strategy } = this.input;
    const tickInterval = Math.max(1000, Math.round(strategy.general.filterCheckFrequency * 1000));
    let nextTick = from;
    let block = floorBlock(from);
    // The hour before completes the windows that reach back behind the start.
    await this.enterReferenceHour(floorHour(from) - HOUR);
    await this.enterReferenceHour(floorHour(from));
    await this.enterBlock(block, from);

    let time = from;
    while (time < to) {
      if (time === nextTick) {
        await this.checkFilters(time);
        nextTick += tickInterval;
      }
      const until = Math.min(nextTick, block + BLOCK, to, this.nextWatchStart());
      this.runEvents(until);
      time = until;
      this.recordWatchStarts(time);
      if (time === block + BLOCK && time < to) {
        block = time;
        if (time % HOUR === 0) await this.enterReferenceHour(time);
        await this.enterBlock(block, time);
      }
      this.input.onProgress?.((time - from) / (to - from));
    }
    for (const { sim } of this.markets) sim.closeAll(to);
    return this.buildResult();
  }

  /** Processes every event before `until`, always continuing with the earliest one. */
  private runEvents(until: number): void {
    const queue: { sim: MarketSim; next: number }[] = [];
    for (const { sim } of this.markets) {
      if (sim.blockLoaded < 0) continue;
      if (sim.isIdle) {
        sim.skipTo(until);
        continue;
      }
      const next = sim.nextEvent();
      if (next < until) queue.push({ sim, next });
    }
    for (let i = (queue.length >> 1) - 1; i >= 0; i--) siftDown(queue, i);
    while (queue.length > 0) {
      const top = queue[0]!;
      // Stay on the same market while it remains the earliest; saves most heap operations.
      const left = queue[1]?.next ?? Infinity;
      const right = queue[2]?.next ?? Infinity;
      const limit = Math.min(until, left, right);
      // The first step is unconditional: markets with events in the same millisecond take turns.
      do {
        top.sim.step();
        top.next = top.sim.nextEvent();
      } while (top.next < limit);
      if (top.next >= until) {
        const last = queue.pop()!;
        if (queue.length === 0) break;
        queue[0] = last;
      }
      siftDown(queue, 0);
    }
  }

  // --- loading -------------------------------------------------------------------------------

  private async enterReferenceHour(hour: number): Promise<void> {
    await Promise.all(
      [...this.references.values()].map(async (reference) => {
        if (!reference.seconds || !reference.data.loadSeconds) return;
        reference.seconds.previous = reference.seconds.current;
        reference.seconds.current = await reference.data.loadSeconds(hour);
      }),
    );
  }

  private async enterBlock(block: number, time: number): Promise<void> {
    const load: MarketState[] = [];
    for (const state of this.markets) {
      if (state.staticBlock) continue;
      const { sim } = state;
      if (sim.hasPositions || (this.needsTrades(state, time) && this.blockMatters(state, block))) {
        load.push(state);
      } else {
        sim.detach(time);
      }
    }
    await this.loadMarkets(load, block, time);
  }

  /** Whether the market may trade at `time`, judged by what one-minute candles can tell. */
  private needsTrades(state: MarketState, time: number): boolean {
    if (state.sim.allowed) return true;
    return state.selected && this.checkDynamic(state, time, true).blockedBy === null;
  }

  private async loadMarkets(states: MarketState[], block: number, time: number): Promise<void> {
    const { to, loadTrades } = this.input;
    await Promise.all(
      states.map(async ({ sim }) => {
        const { symbol } = sim.info;
        const previous =
          this.needsPrevious && !sim.continuesInto(block)
            ? await loadTrades(symbol, block - BLOCK, block)
            : null;
        const chunk = await loadTrades(symbol, block, Math.min(block + BLOCK, to));
        sim.attachBlock(block, chunk, previous, time);
        this.blocksReplayed++;
      }),
    );
  }

  // --- filters -------------------------------------------------------------------------------

  private checkDynamic(state: MarketState, time: number, candlesOnly: boolean): FilterVerdict {
    return evaluateDynamic(this.input.strategy, state.subject, time, this.input.from, {
      candlesOnly,
    });
  }

  /** The active markets filter: which markets hold a slot right now. */
  private selectMarkets(time: number, candlesOnly: boolean): Set<MarketState> {
    const { activeMarkets } = this.input.strategy;
    const candidates = this.markets.filter(
      (state) => !state.staticBlock && state.subject.info.onboardDate <= time,
    );
    const bySim = new Map(candidates.map((state) => [state.sim, state]));
    const ranked = rankMarkets(
      candidates.map((state) => state.sim),
      activeMarkets.sorts,
      time,
    ).map((sim) => bySim.get(sim)!);
    const { ignoreFirst, maxActive, noSlotBackfill } = activeMarkets;
    if (noSlotBackfill) return new Set(ranked.slice(ignoreFirst, ignoreFirst + maxActive));
    const selected = new Set<MarketState>();
    for (const state of ranked.slice(ignoreFirst)) {
      if (selected.size >= maxActive) break;
      const onlyCandles = candlesOnly || state.sim.blockLoaded < 0;
      if (!this.checkDynamic(state, time, onlyCandles).blockedBy) selected.add(state);
    }
    return selected;
  }

  private updateSelection(time: number): void {
    const { activeMarkets } = this.input.strategy;
    if (!activeMarkets.enabled || time < this.nextSort) return;
    this.nextSort = time + activeMarkets.sortFrequency * 1000;
    // Rankings are built from one-minute candles, so they cannot change within a minute.
    const minute = Math.floor(time / MINUTE);
    if (minute === this.lastSortMinute) return;
    this.lastSortMinute = minute;
    const selected = this.selectMarkets(time, false);
    for (const state of this.markets) state.selected = selected.has(state);
  }

  private async checkFilters(time: number): Promise<void> {
    const { workingHours } = this.input.strategy;
    const working = isWorkingTime(workingHours, time);
    if (workingHours.enabled && workingHours.stopOutside && this.wasWorking && !working) {
      this.stoppedForGood = true;
    }
    this.wasWorking = working;
    this.updateSelection(time);

    const block = floorBlock(time);
    const verdicts = this.markets.map((state) => this.verdictFor(state, time));
    const load = this.markets.filter(
      (state, index) =>
        state.sim.blockLoaded !== block &&
        !state.staticBlock &&
        verdicts[index]!.blockedBy === null &&
        this.blockMatters(state, block),
    );
    if (load.length > 0) {
      await this.loadMarkets(load, block, time);
      // With trade data available the short windows can be judged precisely.
      for (const state of load) {
        verdicts[this.markets.indexOf(state)] = this.verdictFor(state, time);
      }
    }
    this.markets.forEach((state, index) => {
      const verdict = verdicts[index]!;
      state.verdict = verdict;
      state.sim.setVerdict(time, verdict);
      state.checks++;
      const reason = verdict.blockedBy ?? (state.sim.isIdle ? state.sim.placementIssue : null);
      if (reason) state.blocked.set(reason, (state.blocked.get(reason) ?? 0) + 1);
      else state.allowedChecks++;
    });
  }

  private verdictFor(state: MarketState, time: number): FilterVerdict {
    if (state.staticBlock) return { blockedBy: state.staticBlock, cancel: true };
    if (this.stoppedForGood) return STOPPED;
    let verdict: FilterVerdict;
    if (state.sim.blockLoaded < 0) {
      const minute = Math.floor(time / MINUTE);
      // Reference coins are known by the second, everything else here only by the minute.
      const changing = state.cachedVerdict?.blockedBy === 'otherDelta';
      if (minute !== state.cachedMinute || !state.cachedVerdict || changing) {
        state.cachedMinute = minute;
        state.cachedVerdict = this.checkDynamic(state, time, true);
      }
      verdict = state.cachedVerdict;
    } else {
      verdict = this.checkDynamic(state, time, false);
    }
    if (verdict.blockedBy && verdict.cancel) return verdict;
    if (!state.selected) return { blockedBy: 'activeMarkets', cancel: true };
    if (this.performance.isBlocked(state.sim.info.symbol, time)) {
      return { blockedBy: 'performance', cancel: true };
    }
    return verdict;
  }

  // --- watching ------------------------------------------------------------------------------

  private prepareWatches(windows: WatchWindow[]): void {
    const bySymbol = new Map(this.markets.map((state) => [state.sim.info.symbol, state]));
    for (const window of windows) {
      const state = bySymbol.get(window.symbol);
      if (!state || window.to < this.input.from || window.from >= this.input.to) continue;
      // Windows that start before the test are recorded from its start.
      const from = Math.max(window.from, this.input.from);
      const watch: Watch = { ...window, from, evidence: { probe: null, path: [] } };
      state.watches.push(watch);
      this.watches.push(watch);
    }
    this.watches.sort((a, b) => a.from - b.from);
    for (const state of this.markets) {
      if (state.watches.length === 0) continue;
      state.watches.sort((a, b) => a.from - b.from);
      const { sim, watches } = state;
      sim.onOrderChange = (time) => {
        const { live, pending } = sim.orderState();
        const point: OrderPoint = [time, live, pending];
        for (const watch of watches) {
          if (watch.from > time) break;
          if (time <= watch.to) watch.evidence.path.push(point);
        }
      };
    }
  }

  private nextWatchStart(): number {
    return this.watches[this.nextWatch]?.from ?? Infinity;
  }

  private recordWatchStarts(time: number): void {
    while (this.nextWatch < this.watches.length && this.watches[this.nextWatch]!.from <= time) {
      const watch = this.watches[this.nextWatch++]!;
      const state = this.markets.find((market) => market.sim.info.symbol === watch.symbol)!;
      const verdict = state.verdict ?? this.verdictFor(state, time);
      watch.evidence.probe = {
        ...state.sim.snapshot(),
        blockedBy: state.staticBlock ?? verdict.blockedBy,
      };
    }
  }

  /** What was recorded in the watched windows, by key. */
  evidence(): Map<string, WatchEvidence> {
    return new Map(this.watches.map((watch) => [watch.key, watch.evidence]));
  }

  // --- reporting -----------------------------------------------------------------------------

  private countRequest(time: number, kind: 'place' | 'move' | 'cancel'): void {
    if (kind === 'place') this.report.orderPlacements++;
    if (kind === 'move') this.report.orderMoves++;
    const minute = Math.floor(time / MINUTE);
    const count = (this.requestsPerMinute.get(minute) ?? 0) + 1;
    this.requestsPerMinute.set(minute, count);
    if (count > this.report.peakOrderRequestsPerMinute) {
      this.report.peakOrderRequestsPerMinute = count;
    }
  }

  private filterStats(): FilterStat[] {
    const totals = new Map<FilterId, { checks: number; markets: number }>();
    let checks = 0;
    for (const state of this.markets) {
      checks += state.checks;
      for (const [id, count] of state.blocked) {
        const entry = totals.get(id) ?? { checks: 0, markets: 0 };
        entry.checks += count;
        entry.markets++;
        totals.set(id, entry);
      }
    }
    return [...totals]
      .map(([id, entry]) => ({
        id,
        label: FILTER_LABELS[id],
        blockedPercent: checks > 0 ? (entry.checks / checks) * 100 : 0,
        markets: entry.markets,
      }))
      .sort((a, b) => b.blockedPercent - a.blockedPercent);
  }

  private buildResult(): RunResult {
    const { from, to, execution } = this.input;
    this.trades.sort((a, b) => a.exitTime - b.exitTime || a.id - b.id);
    const activePercent = new Map(
      this.markets.map((state) => [
        state.sim.info.symbol,
        state.checks > 0 ? (state.allowedChecks / state.checks) * 100 : 0,
      ]),
    );
    this.report.marketMinutes = ((to - from) / MINUTE) * this.markets.length;
    this.report.replayedMinutes = Math.min(
      this.report.marketMinutes,
      (this.blocksReplayed * BLOCK) / MINUTE,
    );
    this.report.ticksProcessed = this.markets.reduce((sum, state) => sum + state.sim.ticks, 0);
    return {
      summary: summarize({
        trades: this.trades,
        startBalance: execution.balance,
        marketsTested: this.markets.length,
        currency: this.input.markets[0]?.info.quote ?? '',
      }),
      trades: this.trades,
      symbols: symbolStats(this.trades, activePercent),
      filters: this.filterStats(),
      exits: exitStats(this.trades),
      equity: equityCurve(this.trades, from),
      data: this.report,
      warnings: [],
    };
  }
}

const floorHour = (time: number) => Math.floor(time / HOUR) * HOUR;
const floorBlock = (time: number) => Math.floor(time / BLOCK) * BLOCK;

function splitAtHour(item: LoadPlanItem): LoadPlanItem[] {
  const boundary = floorHour(item.to - 1);
  if (item.from >= boundary) return [item];
  return [
    { ...item, to: boundary },
    { ...item, from: boundary },
  ];
}

/** Whether a filter looks at windows of at most five minutes, which are built from trades. */
function usesSecondWindows({ qav, symbolDelta, volumeSpike }: Strategy): boolean {
  const isShort = (rule: { enabled: boolean; timeframe: number }) =>
    rule.enabled && rule.timeframe <= SECOND_WINDOW_LIMIT;
  return (
    (qav.enabled && qav.filters.some(isShort)) ||
    (symbolDelta.enabled && symbolDelta.filters.some(isShort)) ||
    (volumeSpike.enabled &&
      volumeSpike.filters.some((rule) => rule.enabled && rule.indicator !== 'H1'))
  );
}

function siftDown(queue: { next: number }[], start: number): void {
  let index = start;
  for (;;) {
    const left = index * 2 + 1;
    const right = left + 1;
    let smallest = index;
    if (left < queue.length && queue[left]!.next < queue[smallest]!.next) smallest = left;
    if (right < queue.length && queue[right]!.next < queue[smallest]!.next) smallest = right;
    if (smallest === index) return;
    [queue[index], queue[smallest]] = [queue[smallest]!, queue[index]!];
    index = smallest;
  }
}
