import path from 'node:path';
import { adapters } from '../exchanges/index.ts';
import type { ExchangeAdapter } from '../exchanges/types.ts';
import { CandleStore } from '../store/candles.ts';
import { MarketStore } from '../store/markets.ts';
import { TradeStore } from '../store/trades.ts';
import type { ExchangeId } from '../../shared/types.ts';

/** Everything a simulation needs from the outside world. */
export interface Environment {
  adapters: Record<ExchangeId, ExchangeAdapter>;
  markets: MarketStore;
  candles: CandleStore;
  trades: TradeStore;
}

export const cacheDirs = (dataDir: string) => ({
  markets: path.join(dataDir, 'cache', 'markets'),
  candles: path.join(dataDir, 'cache', 'candles'),
  trades: path.join(dataDir, 'cache', 'trades'),
});

/** `tradeMemory`: trades kept decoded in memory; threads that run side by side get less each. */
export function createEnvironment(dataDir: string, tradeMemory?: number): Environment {
  const dirs = cacheDirs(dataDir);
  return {
    adapters,
    markets: new MarketStore(dirs.markets, adapters),
    candles: new CandleStore(dirs.candles, adapters),
    trades: new TradeStore(dirs.trades, adapters, tradeMemory),
  };
}
