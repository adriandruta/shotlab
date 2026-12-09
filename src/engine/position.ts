/** One open trade with its take-profit and stop-loss, driven by trades and timers. */
import type { Strategy } from '../shared/strategy.ts';
import type { Execution, ExitReason, SimTrade } from '../shared/types.ts';
import type { FundingPoint } from './types.ts';

const NEVER = Infinity;
/** MoonTrader pushes an unfilled stop limit order further every 60 ms. */
const LIMIT_STOP_RETRY_MS = 60;
const EPSILON = 1e-9;

export interface EntryFill {
  id: number;
  symbol: string;
  time: number;
  price: number;
  qty: number;
  feeRate: number;
}

export interface PositionEnvironment {
  strategy: Strategy;
  execution: Execution;
  futures: boolean;
  leverage: number;
  maintenanceRate: number;
  funding: FundingPoint[];
  roundPrice: (price: number) => number;
}

export class Position {
  readonly fill: EntryFill;
  /** Margin that stays reserved while the position is open. */
  readonly margin: number;
  closed: SimTrade | null = null;

  private readonly env: PositionEnvironment;
  private readonly sign: 1 | -1;
  private readonly liquidationPrice: number;
  private readonly entryFee: number;
  private readonly takeProfitPath: [number, number][] = [];
  private readonly stopPath: [number, number][] = [];

  private best = 0;
  private worst = 0;
  private fundingPaid = 0;
  private fundingIndex: number;

  private tpPercent: number;
  private tpPrice = Number.NaN;
  private tpLive = false;
  private tpMoveAt = NEVER;
  private tpMovePrice = Number.NaN;
  private priceDownAt = NEVER;

  private readonly stopActiveAt: number;
  private stopTimer: number;
  private stopStage: 1 | 2 = 1;
  private secondReached = false;
  private stopPrice = Number.NaN;

  private closeAt = NEVER;
  private closeReason: ExitReason = 'stopLoss';
  private closeLimit = Number.NaN;

  constructor(fill: EntryFill, env: PositionEnvironment) {
    this.fill = fill;
    this.env = env;
    const { strategy, execution } = env;
    this.sign = strategy.order.side === 'buy' ? 1 : -1;
    const notional = fill.price * fill.qty;
    this.margin = notional / env.leverage;
    this.entryFee = (notional * fill.feeRate) / 100;
    const initialRate = 1 / env.leverage;
    // Keeps the level on the losing side even if leverage exceeds what the bracket allows.
    const room = Math.max(initialRate - env.maintenanceRate, initialRate * 0.1);
    this.liquidationPrice = env.futures ? fill.price * (1 - this.sign * room) : Number.NaN;
    const firstFunding = env.funding.findIndex((point) => point.time > fill.time);
    this.fundingIndex = firstFunding === -1 ? env.funding.length : firstFunding;

    this.tpPercent = strategy.takeProfit.percent;
    if (strategy.takeProfit.enabled) {
      this.tpMovePrice = this.levelPrice(this.tpPercent);
      const placement = strategy.takeProfit.type === 'limit' ? execution.orderLatencyMs : 0;
      this.tpMoveAt = fill.time + execution.dataLatencyMs + placement;
    }
    this.stopActiveAt = strategy.stopLoss.enabled
      ? fill.time + execution.dataLatencyMs + strategy.stopLoss.delay * 1000
      : NEVER;
    this.stopTimer = this.stopActiveAt;
  }

  nextTimer(): number {
    if (this.closed) return NEVER;
    return Math.min(
      this.tpMoveAt,
      this.priceDownAt,
      this.stopTimer,
      this.closeAt,
      this.env.funding[this.fundingIndex]?.time ?? NEVER,
    );
  }

  /** Runs every timer that is due at `time`. `last` is the latest traded price. */
  onTimer(time: number, last: number): void {
    const funding = this.env.funding[this.fundingIndex];
    if (funding && funding.time <= time) {
      this.fundingIndex++;
      if (this.env.execution.includeFunding) {
        this.fundingPaid -= (this.sign * this.fill.qty * last * funding.rate) / 100;
      }
    }
    if (this.tpMoveAt <= time) this.applyTakeProfit(time, last);
    if (this.closed) return;
    if (this.closeAt <= time) {
      this.executeClose(time, last);
      if (this.closed) return;
    }
    if (this.priceDownAt <= time) this.stepPriceDown(time, last);
    if (this.stopTimer <= time) {
      this.stopTimer = NEVER;
      if (this.closeAt === NEVER) this.checkStops(time, last);
    }
  }

  onTrade(time: number, price: number, buyerMaker: boolean): void {
    const move = this.movePercent(price);
    if (move > this.best) this.best = move;
    if (move < this.worst) this.worst = move;

    if (this.env.futures && this.sign * (price - this.liquidationPrice) <= 0) {
      this.liquidate(time);
      return;
    }
    if (this.tpLive && this.limitFills(price, buyerMaker)) {
      this.finish(time, this.tpPrice, this.env.execution.makerFee, 'takeProfit');
      return;
    }
    if (this.closeAt !== NEVER) return;
    this.checkVirtualTakeProfit(time, price);
    if (this.closeAt === NEVER) this.checkStops(time, price);
  }

  closeAtEnd(time: number, last: number): void {
    this.finish(time, last, this.env.execution.takerFee, 'open');
  }

  // --- take profit ---------------------------------------------------------------------------

  private applyTakeProfit(time: number, last: number): void {
    const first = Number.isNaN(this.tpPrice);
    const { takeProfit } = this.env.strategy;
    this.tpMoveAt = NEVER;
    this.tpPrice = this.tpMovePrice;
    this.takeProfitPath.push([time, this.tpPrice]);
    if (first && takeProfit.autoPriceDown.enabled && this.canStepDown()) {
      this.priceDownAt = time + takeProfit.autoPriceDown.timer * 1000;
    }
    if (takeProfit.type === 'market') {
      if (this.closeAt === NEVER) this.checkVirtualTakeProfit(time, last);
      return;
    }
    this.tpLive = true;
    if (this.sign * (last - this.tpPrice) >= 0) {
      if (first) {
        // The rebound outran the order's latency. MoonTrader's first take profit rests on the book
        // before the rebound reaches it: real reports show it filled at exactly its limit price, as
        // maker, never at the better price behind it.
        this.finish(time, this.tpPrice, this.env.execution.makerFee, 'takeProfit');
      } else {
        // A take profit moved across the price is a taker order and gets the price of the book.
        this.finish(time, last, this.env.execution.takerFee, 'takeProfit');
      }
    }
  }

  private canStepDown(): boolean {
    return this.tpPercent > this.env.strategy.takeProfit.autoPriceDown.limit + EPSILON;
  }

  private stepPriceDown(time: number, last: number): void {
    const { step, limit, timer } = this.env.strategy.takeProfit.autoPriceDown;
    this.tpPercent = Math.max(limit, this.tpPercent - step);
    this.priceDownAt = this.canStepDown() ? time + timer * 1000 : NEVER;
    this.moveTakeProfit(time, last);
  }

  private moveTakeProfit(time: number, last: number): void {
    const { takeProfit } = this.env.strategy;
    this.tpMovePrice = this.levelPrice(this.tpPercent);
    if (takeProfit.type === 'market') {
      this.applyTakeProfit(time, last);
    } else if (this.tpMoveAt === NEVER) {
      this.tpMoveAt = time + this.env.execution.orderLatencyMs;
    }
  }

  private checkVirtualTakeProfit(time: number, price: number): void {
    if (this.env.strategy.takeProfit.type !== 'market' || Number.isNaN(this.tpPrice)) return;
    if (this.sign * (price - this.tpPrice) >= 0) this.requestClose(time, 'takeProfit');
  }

  private limitFills(price: number, buyerMaker: boolean): boolean {
    const beyond = this.sign * (price - this.tpPrice);
    if (beyond > 0) return true;
    // Touching is only enough when somebody traded aggressively into our side of the book.
    const aggressorHitsUs = this.sign === 1 ? !buyerMaker : buyerMaker;
    return this.env.execution.fillModel === 'touch' && beyond === 0 && aggressorHitsUs;
  }

  // --- stop loss -----------------------------------------------------------------------------

  private checkStops(time: number, price: number): void {
    const { stopLoss, takeProfit } = this.env.strategy;
    if (!stopLoss.enabled) return;
    const { second } = stopLoss;
    const delayPassed = time >= this.stopActiveAt;
    if (second.enabled && this.best >= second.trigger - EPSILON) this.secondReached = true;
    if (this.stopStage === 1 && this.secondReached && (delayPassed || second.ignoreFirstDelay)) {
      this.stopStage = 2;
      const { afterSecondStop, enabled } = takeProfit.autoPriceDown;
      if (takeProfit.enabled && enabled && afterSecondStop !== 'continue') {
        this.priceDownAt = NEVER;
        if (afterSecondStop === 'reset') {
          this.tpPercent = takeProfit.percent;
          this.moveTakeProfit(time, price);
        }
      }
    }
    if (this.stopStage === 1 && !delayPassed) return;

    const level = this.currentStopLevel();
    if (level !== this.stopPrice) {
      this.stopPrice = level;
      this.stopPath.push([time, level]);
    }
    if (this.sign * (price - level) <= 0) {
      this.requestClose(time, this.stopStage === 2 ? 'secondStop' : 'stopLoss', price);
    }
  }

  private currentStopLevel(): number {
    const { stopLoss } = this.env.strategy;
    const second = this.stopStage === 2;
    const trailing = second ? stopLoss.second.trailing : stopLoss.trailing;
    let percent = second ? stopLoss.second.trigger - stopLoss.second.percent : -stopLoss.percent;
    if (trailing.enabled) {
      const gained = Math.max(0, this.best - (second ? stopLoss.second.trigger : 0));
      percent +=
        trailing.spread > 0
          ? Math.floor(gained / trailing.spread + EPSILON) * trailing.spread
          : gained;
    }
    let level = this.fill.price * (1 + (this.sign * percent) / 100);
    if (stopLoss.liquidationOffset.enabled && this.env.futures) {
      const guard =
        this.liquidationPrice * (1 + (this.sign * stopLoss.liquidationOffset.distance) / 100);
      level = this.sign === 1 ? Math.max(level, guard) : Math.min(level, guard);
    }
    return this.env.roundPrice(level);
  }

  private requestClose(time: number, reason: ExitReason, triggerPrice?: number): void {
    const { execution, strategy } = this.env;
    this.closeReason = reason;
    const isStop = reason !== 'takeProfit';
    const type = isStop ? strategy.stopLoss.type : 'market';
    // A stop limit order already rests on the exchange, so it reacts without any latency.
    const latency = type === 'stopLimit' ? 0 : execution.dataLatencyMs + execution.orderLatencyMs;
    this.closeAt = time + latency;
    this.closeLimit =
      type === 'market' || triggerPrice === undefined ? Number.NaN : this.withSpread(triggerPrice);
  }

  private withSpread(price: number): number {
    return price * (1 - (this.sign * this.env.strategy.stopLoss.spread) / 100);
  }

  private executeClose(time: number, last: number): void {
    const { execution } = this.env;
    const slipped = last * (1 - (this.sign * execution.slippage) / 100);
    if (Number.isNaN(this.closeLimit)) {
      this.finish(time, slipped, execution.takerFee, this.closeReason);
      return;
    }
    if (this.sign * (last - this.closeLimit) >= 0) {
      const price =
        this.sign === 1 ? Math.max(slipped, this.closeLimit) : Math.min(slipped, this.closeLimit);
      this.finish(time, price, execution.takerFee, this.closeReason);
      return;
    }
    this.closeLimit = this.withSpread(last);
    this.closeAt = time + LIMIT_STOP_RETRY_MS;
  }

  // --- closing -------------------------------------------------------------------------------

  /** Isolated-margin model: a liquidation costs exactly the reserved margin. */
  private liquidate(time: number): void {
    const gross = this.grossAt(this.liquidationPrice);
    const remaining = Math.max(0, this.margin + gross - this.entryFee);
    this.record(time, this.liquidationPrice, this.entryFee + remaining, 'liquidation');
  }

  private finish(time: number, price: number, feeRate: number, reason: ExitReason): void {
    const exitFee = (this.fill.qty * price * feeRate) / 100;
    this.record(time, price, this.entryFee + exitFee, reason);
  }

  private record(time: number, price: number, fees: number, reason: ExitReason): void {
    const { fill } = this;
    const notional = fill.price * fill.qty;
    const netPnl = this.grossAt(price) - fees + this.fundingPaid;
    const move = this.movePercent(price);
    this.closed = {
      id: fill.id,
      symbol: fill.symbol,
      side: this.env.strategy.order.side,
      qty: fill.qty,
      notional,
      entryTime: fill.time,
      entryPrice: fill.price,
      exitTime: time,
      exitPrice: price,
      exitReason: reason,
      fees,
      funding: this.fundingPaid,
      netPnl,
      netPercent: (netPnl / notional) * 100,
      bestPercent: Math.max(this.best, move),
      worstPercent: Math.min(this.worst, move),
      takeProfitPath: this.takeProfitPath,
      stopPath: this.stopPath,
    };
  }

  private grossAt(price: number): number {
    return this.sign * this.fill.qty * (price - this.fill.price);
  }

  private movePercent(price: number): number {
    return this.sign * (price / this.fill.price - 1) * 100;
  }

  private levelPrice(percent: number): number {
    return this.env.roundPrice(this.fill.price * (1 + (this.sign * percent) / 100));
  }
}
