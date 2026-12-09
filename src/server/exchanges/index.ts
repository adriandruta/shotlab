import type { ExchangeId } from '../../shared/types.ts';
import { binanceFutures, binanceSpot } from './binance.ts';
import { bybitLinear } from './bybit.ts';
import type { ExchangeAdapter } from './types.ts';

export const adapters: Record<ExchangeId, ExchangeAdapter> = {
  'binance-usdm': binanceFutures,
  'binance-spot': binanceSpot,
  'bybit-linear': bybitLinear,
};
