import type { PerformanceRule } from '../shared/strategy.ts';
import type { SimTrade, SymbolInfo } from '../shared/types.ts';

/** Evaluates MoonTrader's performance filters against the trades closed so far. */
export class PerformanceGuard {
  private readonly rules: PerformanceRule[];
  private readonly all: SimTrade[] = [];
  private readonly bySymbol = new Map<string, SimTrade[]>();
  private readonly infos: Map<string, SymbolInfo>;
  /** Blocked until this time, per rule and scope ("*" = the whole algorithm). */
  private readonly blockedUntil = new Map<string, number>();

  constructor(rules: PerformanceRule[], infos: Map<string, SymbolInfo>) {
    this.rules = rules.filter((rule) => rule.enabled);
    this.infos = infos;
  }

  add(trade: SimTrade): void {
    this.all.push(trade);
    const list = this.bySymbol.get(trade.symbol);
    if (list) list.push(trade);
    else this.bySymbol.set(trade.symbol, [trade]);
  }

  isBlocked(symbol: string, time: number): boolean {
    let blocked = false;
    this.rules.forEach((rule, index) => {
      const perSymbol = rule.source === 'globalSymbol' || rule.source === 'algoSymbol';
      const key = `${index}:${perSymbol ? symbol : '*'}`;
      if ((this.blockedUntil.get(key) ?? 0) > time) {
        blocked = true;
        return;
      }
      if (this.passes(rule, perSymbol ? (this.bySymbol.get(symbol) ?? []) : this.all, time)) return;
      const until = rule.action === 'stop' ? Infinity : time + rule.sleepTime * 1000;
      this.blockedUntil.set(key, until);
      blocked = true;
    });
    return blocked;
  }

  private passes(rule: PerformanceRule, trades: SimTrade[], time: number): boolean {
    const since = rule.timeframeMs === 0 ? -Infinity : time - rule.timeframeMs;
    let profit = 0;
    let delta = 0;
    let wins = 0;
    let losses = 0;
    let count = 0;
    for (let i = trades.length - 1; i >= 0; i--) {
      const trade = trades[i]!;
      if (trade.exitTime < since) break;
      if (rule.source === 'custom' && !this.matchesCustom(rule, trade.symbol)) continue;
      count++;
      profit += trade.netPnl;
      const direction = trade.side === 'buy' ? 1 : -1;
      delta += direction * (trade.exitPrice / trade.entryPrice - 1) * 100;
      if (trade.netPnl >= 0) wins += trade.netPnl;
      else losses -= trade.netPnl;
    }
    // Without any trades there is no performance to judge.
    if (count === 0) return true;
    let value = profit;
    if (rule.metric === 'priceDelta') value = delta;
    if (rule.metric === 'profitFactor') value = losses > 0 ? wins / losses : Infinity;
    return rule.isRange ? value >= rule.min && value <= rule.max : value > rule.min;
  }

  private matchesCustom(rule: PerformanceRule, symbol: string): boolean {
    if (rule.symbols.length === 0 && rule.quotes.length === 0) return true;
    if (rule.symbols.includes(symbol)) return true;
    const quote = this.infos.get(symbol)?.quote;
    return quote !== undefined && rule.quotes.includes(quote);
  }
}
