import type { ExitReason, ExitStat, RunSummary, SimTrade, SymbolStats } from '../shared/types.ts';

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const average = (values: number[]) => (values.length > 0 ? sum(values) / values.length : 0);

export interface SummaryInput {
  trades: SimTrade[];
  startBalance: number;
  marketsTested: number;
  currency: string;
}

/** Trades that were still open when the test ended are reported separately. */
export function summarize(input: SummaryInput): RunSummary {
  const { trades, startBalance, marketsTested, currency } = input;
  const closed = trades.filter((trade) => trade.exitReason !== 'open');
  const open = trades.filter((trade) => trade.exitReason === 'open');
  const wins = closed.filter((trade) => trade.netPnl > 0);
  const losses = closed.filter((trade) => trade.netPnl <= 0);
  const results = closed.map((trade) => trade.netPnl);
  const netProfit = sum(results);
  const grossProfit = sum(wins.map((trade) => trade.netPnl));
  const grossLoss = -sum(losses.map((trade) => trade.netPnl));

  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let maxDrawdownPercent = 0;
  let losingStreak = 0;
  let longestLosingStreak = 0;
  for (const trade of closed) {
    equity += trade.netPnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
    maxDrawdownPercent = Math.max(
      maxDrawdownPercent,
      ((peak - equity) / (startBalance + peak)) * 100,
    );
    losingStreak = trade.netPnl > 0 ? 0 : losingStreak + 1;
    longestLosingStreak = Math.max(longestLosingStreak, losingStreak);
  }

  return {
    currency,
    netProfit,
    netProfitPercent: (netProfit / startBalance) * 100,
    grossProfit,
    grossLoss,
    fees: sum(closed.map((trade) => trade.fees)),
    funding: sum(closed.map((trade) => trade.funding)),
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length > 0 ? (wins.length / closed.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    maxDrawdown,
    maxDrawdownPercent,
    averageWin: average(wins.map((trade) => trade.netPnl)),
    averageLoss: average(losses.map((trade) => trade.netPnl)),
    expectancy: average(results),
    bestTrade: results.reduce((best, value) => Math.max(best, value), results[0] ?? 0),
    worstTrade: results.reduce((worst, value) => Math.min(worst, value), results[0] ?? 0),
    averageHoldMs: average(closed.map((trade) => trade.exitTime - trade.entryTime)),
    longestLosingStreak,
    openTrades: open.length,
    openPnl: sum(open.map((trade) => trade.netPnl)),
    marketsTraded: new Set(trades.map((trade) => trade.symbol)).size,
    marketsTested,
  };
}

export function equityCurve(trades: SimTrade[], from: number): [number, number][] {
  const points: [number, number][] = [[from, 0]];
  let equity = 0;
  for (const trade of trades) {
    if (trade.exitReason === 'open') continue;
    equity += trade.netPnl;
    points.push([trade.exitTime, equity]);
  }
  return points;
}

export function exitStats(trades: SimTrade[]): ExitStat[] {
  const order: ExitReason[] = ['takeProfit', 'secondStop', 'stopLoss', 'liquidation', 'open'];
  return order.flatMap((reason) => {
    const matching = trades.filter((trade) => trade.exitReason === reason);
    if (matching.length === 0) return [];
    return [
      { reason, trades: matching.length, netProfit: sum(matching.map((trade) => trade.netPnl)) },
    ];
  });
}

export function symbolStats(trades: SimTrade[], activePercent: Map<string, number>): SymbolStats[] {
  const groups = new Map<string, SimTrade[]>();
  for (const symbol of activePercent.keys()) groups.set(symbol, []);
  for (const trade of trades) {
    if (trade.exitReason !== 'open') groups.get(trade.symbol)?.push(trade);
  }
  return [...groups]
    .map(([symbol, list]) => {
      const wins = list.filter((trade) => trade.netPnl > 0).length;
      return {
        symbol,
        trades: list.length,
        wins,
        losses: list.length - wins,
        netProfit: sum(list.map((trade) => trade.netPnl)),
        winRate: list.length > 0 ? (wins / list.length) * 100 : 0,
        activePercent: activePercent.get(symbol) ?? 0,
      };
    })
    .sort((a, b) => b.netProfit - a.netProfit || b.trades - a.trades);
}
