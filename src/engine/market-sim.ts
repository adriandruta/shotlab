/** Simulates one market: the resting shot order, its buffer, and the trades it opens. */
import type { Strategy } from '../shared/strategy.ts';
import type { Execution, SimTrade, SymbolInfo } from '../shared/types.ts';
import { effectiveLeverage, type FilterId, type FilterVerdict } from './filters.ts';
import { SymbolMetrics, type SecondsContext } from './metrics.ts';
import { Position, type PositionEnvironment } from './position.ts';
import { SecondBuckets } from './seconds.ts';
import { BLOCK, type MarketData, type TradeChunk } from './types.ts';

const NEVER = Infinity;
/** MoonTrader's ticker source updates twice a second. */
const TICKER_INTERVAL_MS = 500;

/** Shared account state and event sinks, owned by the simulator. */
export interface Account {
  balance: number;
  usedMargin: number;
  nextTradeId: number;
  onClosed: (trade: SimTrade) => void;
  onRequest: (time: number, kind: 'place' | 'move' | 'cancel') => void;
}

interface EntryOrder {
  price: number;
  qty: number;
  margin: number;
  /** Reference price in the centre of the buffer. */
  anchor: number;
  live: boolean;
  /** When an in-flight placement or move reaches the exchange. */
  effectiveAt: number;
  nextPrice: number;
  nextQty: number;
  cancelAt: number;
  /** Delay timers for leaving the buffer away from / towards the order. */
  followAt: number;
  replaceAt: number;
}

type Zone = 'inside' | 'far' | 'near';

export class MarketSim {
  readonly info: SymbolInfo;
  readonly data: MarketData;
  readonly metrics: SymbolMetrics;
  readonly seconds: SecondsContext = { current: null, previous: null };
  readonly leverage: number;

  /** Latest filter outcome, set by the simulator. */
  allowed = false;
  /** Start of the loaded block, -1 while the market is being skipped. */
  blockLoaded = -1;
  ticks = 0;
  /** Why the last attempt to place an order failed, if it did. */
  placementIssue: FilterId | null = null;
  /** Called whenever the entry order is placed, moved, cancelled or filled; for checks only. */
  onOrderChange: ((time: number) => void) | null = null;

  private readonly strategy: Strategy;
  private readonly execution: Execution;
  private readonly account: Account;
  private readonly environment: PositionEnvironment;
  private readonly sign: 1 | -1;
  private readonly halfBuffer: number;

  private chunk: TradeChunk | null = null;
  private cursor = 0;
  private last = 0;
  private entry: EntryOrder | null = null;
  private positions: Position[] = [];
  private cooldownUntil = 0;
  private finishedOnce = false;
  private sampleAt = NEVER;
  private wantsEntry = false;
  private timerAt = NEVER;

  constructor(
    data: MarketData,
    strategy: Strategy,
    execution: Execution,
    futures: boolean,
    account: Account,
  ) {
    this.data = data;
    this.info = data.info;
    this.metrics = new SymbolMetrics(data.candles);
    this.strategy = strategy;
    this.execution = execution;
    this.account = account;
    this.sign = strategy.order.side === 'buy' ? 1 : -1;
    this.halfBuffer = strategy.shot.buffer / 200;
    this.leverage = futures ? effectiveLeverage(data.info, execution) : 1;
    this.environment = {
      strategy,
      execution,
      futures,
      leverage: this.leverage,
      maintenanceRate: data.info.maintenanceRate,
      funding: data.funding,
      roundPrice: (price) => this.roundPrice(price),
    };
  }

  get hasPositions(): boolean {
    return this.positions.length > 0;
  }

  get isIdle(): boolean {
    return this.entry === null && this.positions.length === 0 && !this.wantsEntry;
  }

  /** The entry order as the exchange sees it, and any request still on its way. */
  orderState(): { live: number | null; pending: number | null } {
    const entry = this.entry;
    return {
      live: entry?.live ? entry.price : null,
      pending: entry && entry.effectiveAt !== NEVER ? entry.nextPrice : null,
    };
  }

  snapshot() {
    return {
      loaded: this.blockLoaded >= 0,
      placementIssue: this.placementIssue,
      positions: this.positions.length,
      cooldownUntil: this.cooldownUntil,
      ...this.orderState(),
    };
  }

  // --- data ----------------------------------------------------------------------------------

  /** Whether the block before `blockStart` was replayed, so that nothing has to be restored. */
  continuesInto(blockStart: number): boolean {
    return this.blockLoaded === blockStart - BLOCK;
  }

  /**
   * Attaches the trades of a block; `time` may be in the middle of it. After a skipped block the
   * one before can be passed as well, so that the short filter windows have data to look back on.
   */
  attachBlock(
    blockStart: number,
    chunk: TradeChunk | null,
    before: TradeChunk | null,
    time: number,
  ): void {
    const continues = this.continuesInto(blockStart);
    const previousClose = continues ? this.last : this.metrics.priceAt(blockStart);
    const toBuckets = (start: number, trades: TradeChunk, close: number) =>
      SecondBuckets.fromTrades(start, BLOCK / 1000, trades, close);
    if (continues) {
      this.seconds.previous = this.seconds.current;
    } else {
      const start = blockStart - BLOCK;
      this.seconds.previous = before && toBuckets(start, before, this.metrics.priceAt(start));
    }
    this.seconds.current = chunk && toBuckets(blockStart, chunk, previousClose);
    this.chunk = chunk;
    this.blockLoaded = blockStart;
    this.cursor = chunk ? lowerBound(chunk.time, time) : 0;
    const latest = chunk?.price[this.cursor - 1];
    if (latest !== undefined) this.last = latest;
    else if (previousClose > 0) this.last = previousClose;
    if (!continues) this.restoreOrder(time);
  }

  /** Forgets the order during a block in which no price move could have reached it. */
  detach(time: number): void {
    this.releaseEntry(time);
    this.chunk = null;
    this.blockLoaded = -1;
    this.seconds.current = null;
    this.seconds.previous = null;
    this.wantsEntry = false;
    this.refreshTimer();
  }

  /** After a skipped block the order would already rest on the exchange, so it starts out live. */
  private restoreOrder(time: number): void {
    if (!this.allowed || this.entry || time % BLOCK !== 0) return;
    this.scheduleEntry(time);
    // TypeScript cannot see that scheduling may have created the order.
    const entry = this.entry as EntryOrder | null;
    if (entry) {
      entry.live = true;
      entry.effectiveAt = NEVER;
      this.onOrderChange?.(time);
    }
    this.refreshTimer();
  }

  // --- event loop ----------------------------------------------------------------------------

  nextEvent(): number {
    const trade = this.chunk?.time[this.cursor];
    return trade === undefined ? this.timerAt : Math.min(trade, this.timerAt);
  }

  /** Skips trades that cannot have any effect because nothing is resting or open. */
  skipTo(time: number): void {
    if (!this.chunk) return;
    const target = lowerBound(this.chunk.time, time, this.cursor);
    if (target > this.cursor) {
      this.ticks += target - this.cursor;
      this.last = this.chunk.price[target - 1]!;
      this.cursor = target;
    }
  }

  step(): void {
    const tradeTime = this.chunk?.time[this.cursor] ?? NEVER;
    if (this.timerAt <= tradeTime) {
      this.runTimers(this.timerAt);
      return;
    }
    const chunk = this.chunk!;
    const price = chunk.price[this.cursor]!;
    const buyerMaker = chunk.buyerMaker[this.cursor] === 1;
    this.cursor++;
    this.ticks++;
    this.onTrade(tradeTime, price, buyerMaker);
  }

  private onTrade(time: number, price: number, buyerMaker: boolean): void {
    let changed = false;
    // Positions first: a position opened by this very trade reacts to the next event.
    if (this.positions.length > 0) {
      for (const position of this.positions) position.onTrade(time, price, buyerMaker);
      this.collectClosed(time);
      changed = true;
    }
    const entry = this.entry;
    if (entry?.live && this.entryFills(entry, price, buyerMaker)) {
      this.last = price;
      this.fillEntry(entry, time, entry.price, this.execution.makerFee);
      changed = true;
    } else {
      this.last = price;
      if (entry) {
        if (this.strategy.shot.dataSource === 'trades') {
          if (this.observe(entry, time, price, this.execution.dataLatencyMs)) changed = true;
        } else if (this.sampleAt === NEVER) {
          this.sampleAt = (Math.floor(time / TICKER_INTERVAL_MS) + 1) * TICKER_INTERVAL_MS;
          changed = true;
        }
      }
    }
    if (changed) this.refreshTimer();
  }

  private runTimers(time: number): void {
    if (this.positions.length > 0) {
      for (const position of this.positions) {
        if (position.nextTimer() <= time) position.onTimer(time, this.last);
      }
      this.collectClosed(time);
    }
    const entry = this.entry;
    if (entry) {
      if (entry.effectiveAt <= time) this.applyOrderChange(entry, time);
      if (this.entry === entry && entry.cancelAt <= time) {
        this.releaseEntry(time);
      } else if (this.entry === entry) {
        if (this.sampleAt <= time) {
          this.sampleAt = NEVER;
          this.observe(entry, time, this.last, 0);
        }
        if (entry.followAt <= time || entry.replaceAt <= time) this.delayExpired(entry, time);
      }
    } else {
      this.sampleAt = NEVER;
    }
    if (this.wantsEntry && this.cooldownUntil <= time) this.tryPlace(time);
    this.refreshTimer();
  }

  private refreshTimer(): void {
    if (this.blockLoaded < 0) {
      this.timerAt = NEVER;
      return;
    }
    let next = NEVER;
    for (const position of this.positions) next = Math.min(next, position.nextTimer());
    const entry = this.entry;
    if (entry) {
      next = Math.min(
        next,
        entry.effectiveAt,
        entry.cancelAt,
        entry.followAt,
        entry.replaceAt,
        this.sampleAt,
      );
    } else if (this.wantsEntry) {
      next = Math.min(next, this.cooldownUntil);
    }
    this.timerAt = next;
  }

  // --- permission ----------------------------------------------------------------------------

  /** Applies a filter verdict; called by the simulator at every filter check. */
  setVerdict(time: number, verdict: FilterVerdict): void {
    this.allowed = verdict.blockedBy === null;
    if (!this.allowed) {
      this.wantsEntry = false;
      // "Run once" resumes when a market leaves and re-enters the filters.
      this.finishedOnce = false;
      if (verdict.cancel && this.entry && this.entry.cancelAt === NEVER) {
        this.entry.cancelAt = time + this.execution.orderLatencyMs;
        this.account.onRequest(time, 'cancel');
        this.onOrderChange?.(time);
      }
    } else if (!this.entry) {
      this.scheduleEntry(time);
    }
    this.refreshTimer();
  }

  private scheduleEntry(time: number): void {
    this.wantsEntry = this.allowed && !this.finishedOnce && !this.atTradeLimit();
    if (this.wantsEntry && this.cooldownUntil <= time && this.blockLoaded >= 0) this.tryPlace(time);
  }

  private atTradeLimit(): boolean {
    const { tradeLimit } = this.strategy.shot;
    return tradeLimit.enabled && this.positions.length >= tradeLimit.maxOpen;
  }

  // --- entry order ---------------------------------------------------------------------------

  private tryPlace(time: number): void {
    this.wantsEntry = false;
    if (this.entry || !this.allowed || this.last <= 0) return;
    const price = this.shotPrice(this.last);
    const qty = this.sizeFor(price);
    if (qty === null) {
      this.placementIssue = 'minimumSize';
      return;
    }
    const margin = (qty * price) / this.leverage;
    if (this.account.usedMargin + margin > this.account.balance) {
      this.placementIssue = 'margin';
      return;
    }
    this.placementIssue = null;
    this.account.usedMargin += margin;
    this.account.onRequest(time, 'place');
    this.entry = {
      price,
      qty,
      margin,
      anchor: this.last,
      live: false,
      effectiveAt: time + this.execution.orderLatencyMs,
      nextPrice: price,
      nextQty: qty,
      cancelAt: NEVER,
      followAt: NEVER,
      replaceAt: NEVER,
    };
    this.onOrderChange?.(time);
  }

  private applyOrderChange(entry: EntryOrder, time: number): void {
    entry.effectiveAt = NEVER;
    entry.price = entry.nextPrice;
    entry.qty = entry.nextQty;
    entry.live = true;
    // The market may have passed the new price while the request was travelling.
    if (this.sign * (entry.price - this.last) >= 0) {
      this.fillEntry(entry, time, this.last, this.execution.takerFee);
      return;
    }
    this.onOrderChange?.(time);
    if (this.strategy.shot.dataSource === 'trades') this.observe(entry, time, this.last, 0);
  }

  private zoneOf(entry: EntryOrder, price: number): Zone {
    const offset = (price / entry.anchor - 1) * this.sign;
    if (offset > this.halfBuffer) return 'far';
    if (offset < -this.halfBuffer) return 'near';
    return 'inside';
  }

  /** Reacts to an observed price; returns whether any timer may have changed. */
  private observe(entry: EntryOrder, time: number, price: number, dataLatency: number): boolean {
    if (entry.effectiveAt !== NEVER || entry.cancelAt !== NEVER) return false;
    const zone = this.zoneOf(entry, price);
    if (zone === 'inside') {
      if (entry.followAt === NEVER && entry.replaceAt === NEVER) return false;
      entry.followAt = NEVER;
      entry.replaceAt = NEVER;
      return true;
    }
    const { followPriceDelay, replaceDelay } = this.strategy.shot;
    const far = zone === 'far';
    const running = far ? entry.followAt : entry.replaceAt;
    if (running !== NEVER) return false;
    const crossedOver = (far ? entry.replaceAt : entry.followAt) !== NEVER;
    const delay = (far ? followPriceDelay : replaceDelay) * 1000;
    if (crossedOver || delay === 0) {
      this.moveEntry(entry, time, price, dataLatency);
    } else if (far) {
      entry.followAt = time + dataLatency + delay;
    } else {
      entry.replaceAt = time + dataLatency + delay;
    }
    return true;
  }

  private delayExpired(entry: EntryOrder, time: number): void {
    entry.followAt = NEVER;
    entry.replaceAt = NEVER;
    if (entry.effectiveAt !== NEVER || entry.cancelAt !== NEVER) return;
    if (this.zoneOf(entry, this.last) !== 'inside') this.moveEntry(entry, time, this.last, 0);
  }

  private moveEntry(entry: EntryOrder, time: number, price: number, dataLatency: number): void {
    entry.followAt = NEVER;
    entry.replaceAt = NEVER;
    entry.anchor = price;
    const nextPrice = this.shotPrice(price);
    if (nextPrice === entry.price) return;
    entry.nextPrice = nextPrice;
    entry.nextQty = this.sizeFor(nextPrice) ?? entry.qty;
    entry.effectiveAt = time + dataLatency + this.execution.orderLatencyMs;
    this.account.onRequest(time, 'move');
    this.onOrderChange?.(time);
  }

  private entryFills(entry: EntryOrder, price: number, buyerMaker: boolean): boolean {
    const beyond = this.sign * (entry.price - price);
    if (beyond > 0) return true;
    const aggressorHitsUs = this.sign === 1 ? buyerMaker : !buyerMaker;
    return this.execution.fillModel === 'touch' && beyond === 0 && aggressorHitsUs;
  }

  private fillEntry(entry: EntryOrder, time: number, price: number, feeRate: number): void {
    this.releaseEntry(time);
    const position = new Position(
      {
        id: this.account.nextTradeId++,
        symbol: this.info.symbol,
        time,
        price,
        qty: entry.qty,
        feeRate,
      },
      this.environment,
    );
    this.positions.push(position);
    this.account.usedMargin += position.margin;
    if (this.strategy.general.autoRestart === 'once') this.finishedOnce = true;
    const pause = this.execution.dataLatencyMs + this.strategy.general.restartDelay * 1000;
    // At least one millisecond, so that orders which fill at once cannot loop forever.
    this.cooldownUntil = time + Math.max(1, pause);
    this.wantsEntry = this.allowed && !this.finishedOnce && !this.atTradeLimit();
  }

  private releaseEntry(time: number): void {
    if (!this.entry) return;
    this.account.usedMargin -= this.entry.margin;
    this.entry = null;
    this.sampleAt = NEVER;
    this.wantsEntry = this.allowed && !this.finishedOnce && !this.atTradeLimit();
    this.onOrderChange?.(time);
  }

  // --- positions -----------------------------------------------------------------------------

  private collectClosed(time: number): void {
    if (!this.positions.some((position) => position.closed)) return;
    const open: Position[] = [];
    for (const position of this.positions) {
      if (!position.closed) {
        open.push(position);
        continue;
      }
      this.account.usedMargin -= position.margin;
      this.account.balance += position.closed.netPnl;
      this.account.onClosed(position.closed);
    }
    this.positions = open;
    if (!this.entry) this.scheduleEntry(time);
  }

  closeAll(time: number): void {
    for (const position of this.positions) {
      position.closeAtEnd(time, this.last);
      if (position.closed) this.account.onClosed(position.closed);
    }
    this.positions = [];
  }

  // --- prices and sizes ----------------------------------------------------------------------

  private shotPrice(reference: number): number {
    return this.roundPrice(reference * (1 - (this.sign * this.strategy.shot.distance) / 100));
  }

  private roundPrice(price: number): number {
    return roundToStep(price, this.info.tickSize, Math.round);
  }

  private sizeFor(price: number): number | null {
    const { order } = this.strategy;
    const { stepSize, minQty, minNotional } = this.info;
    const notional =
      order.sizeType === 'percent' ? (this.account.balance * order.size) / 100 : order.size;
    if (price <= 0 || notional <= 0) return null;
    const qty = roundToStep(notional / price, stepSize, Math.floor);
    if (qty > 0 && qty >= minQty && qty * price >= minNotional) return qty;
    if (!order.enforceMinimum) return null;
    return roundToStep(Math.max(minQty, minNotional / price), stepSize, Math.ceil);
  }
}

/** Rounds to a multiple of `step` without accumulating binary floating point noise. */
export function roundToStep(
  value: number,
  step: number,
  rounding: (value: number) => number,
): number {
  if (step <= 0) return value;
  // Nudges values such as 2.9999999999 that are really 3 steps.
  const steps = value / step;
  const nearest = Math.round(steps);
  const exact = Math.abs(steps - nearest) < 1e-7 ? nearest : rounding(steps);
  return Number((exact * step).toPrecision(12));
}

/** First index with `values[index] >= target`. */
export function lowerBound(values: Float64Array, target: number, from = 0): number {
  let low = from;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < target) low = middle + 1;
    else high = middle;
  }
  return low;
}
