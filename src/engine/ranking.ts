import type { Strategy } from '../shared/strategy.ts';
import type { SymbolMetrics } from './metrics.ts';

export interface Rankable {
  metrics: SymbolMetrics;
  info: { symbol: string };
}

type Sort = Strategy['activeMarkets']['sorts'][number];

function metricValue(item: Rankable, sort: Sort, time: number): number {
  switch (sort.metric) {
    case 'absoluteDelta':
      return item.metrics.absoluteDelta(time, sort.timeframe);
    case 'relativeDelta':
      return item.metrics.relativeDelta(time, sort.timeframe);
    case 'averagePrice':
      return item.metrics.averagePrice(time, sort.timeframe);
    case 'qav24h':
      return item.metrics.quoteVolume(time, 86_400);
  }
}

/**
 * Sorts markets the way the active markets filter does: every criterion produces its own list and
 * the positions in those lists are added up.
 */
export function rankMarkets<T extends Rankable>(
  markets: readonly T[],
  sorts: readonly Sort[],
  time: number,
): T[] {
  const active = sorts.filter((sort) => sort.enabled);
  if (active.length === 0) return [...markets];
  const weights = new Map<T, number>(markets.map((market) => [market, 0]));
  for (const sort of active) {
    const direction = sort.direction === 'asc' ? 1 : -1;
    markets
      .map((market) => ({ market, value: metricValue(market, sort, time) }))
      .sort(
        (a, b) =>
          direction * (a.value - b.value) ||
          a.market.info.symbol.localeCompare(b.market.info.symbol),
      )
      .forEach(({ market }, position) => {
        weights.set(market, weights.get(market)! + position);
      });
  }
  return [...markets].sort(
    (a, b) => weights.get(a)! - weights.get(b)! || a.info.symbol.localeCompare(b.info.symbol),
  );
}
