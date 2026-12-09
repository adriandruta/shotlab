import { z } from 'zod';
import { CheckInputSchema, type CheckResult } from './check.ts';
import { StrategySchema } from './strategy.ts';

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export const ExchangeIdSchema = z.enum(['binance-usdm', 'binance-spot', 'bybit-linear']);
export type ExchangeId = z.infer<typeof ExchangeIdSchema>;

export interface ExchangeInfo {
  id: ExchangeId;
  label: string;
  futures: boolean;
  makerFee: number;
  takerFee: number;
}

/** Fees are the standard entry-tier rates in percent; traders can override them in the form. */
export const EXCHANGES: Record<ExchangeId, ExchangeInfo> = {
  'binance-usdm': {
    id: 'binance-usdm',
    label: 'Binance USDT-M',
    futures: true,
    makerFee: 0.02,
    takerFee: 0.05,
  },
  'bybit-linear': {
    id: 'bybit-linear',
    label: 'Bybit USDT perps',
    futures: true,
    makerFee: 0.02,
    takerFee: 0.055,
  },
  'binance-spot': {
    id: 'binance-spot',
    label: 'Binance Spot',
    futures: false,
    makerFee: 0.1,
    takerFee: 0.1,
  },
};

export interface SymbolInfo {
  symbol: string;
  base: string;
  quote: string;
  tickSize: number;
  stepSize: number;
  minQty: number;
  minNotional: number;
  /** 1 for spot; null when the exchange did not publish it. */
  maxLeverage: number | null;
  /** Maintenance margin as a fraction (0.005 = 0.5 %). */
  maintenanceRate: number;
  onboardDate: number;
  types: string[];
}

export const ExecutionSchema = z.object({
  /** Percent, may be negative for maker rebates. */
  makerFee: z.number().finite().min(-1).max(5),
  takerFee: z.number().finite().min(-1).max(5),
  /** Milliseconds from sending a request until the exchange applies it. */
  orderLatencyMs: z.number().finite().min(0).max(60_000),
  /** Milliseconds until the core sees a trade that happened on the exchange. */
  dataLatencyMs: z.number().finite().min(0).max(60_000),
  /** Percent lost on every market close. */
  slippage: z.number().finite().min(0).max(10),
  /** "through": price must trade beyond the limit price. "touch": reaching it is enough. */
  fillModel: z.enum(['through', 'touch']),
  leverage: z.number().finite().min(1).max(200),
  balance: z.number().finite().positive().max(1e9),
  includeFunding: z.boolean(),
});
export type Execution = z.infer<typeof ExecutionSchema>;

export function defaultExecution(exchange: ExchangeId = 'binance-usdm'): Execution {
  const info = EXCHANGES[exchange];
  return {
    makerFee: info.makerFee,
    takerFee: info.takerFee,
    orderLatencyMs: 40,
    dataLatencyMs: 15,
    slippage: 0.02,
    fillModel: 'through',
    leverage: info.futures ? 20 : 1,
    balance: 1000,
    includeFunding: true,
  };
}

export const MAX_RANGE_DAYS = 31;

export const TimeRangeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('last'),
    minutes: z
      .number()
      .int()
      .min(5)
      .max(MAX_RANGE_DAYS * 1440),
  }),
  z
    .object({ type: z.literal('custom'), from: z.number().int(), to: z.number().int() })
    .refine((v) => v.to - v.from >= 5 * MINUTE, 'The test must cover at least 5 minutes')
    .refine(
      (v) => v.to - v.from <= MAX_RANGE_DAYS * DAY,
      `The test can cover at most ${MAX_RANGE_DAYS} days`,
    ),
]);
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const RunRequestSchema = z.object({
  exchange: ExchangeIdSchema,
  range: TimeRangeSchema,
  strategy: StrategySchema,
  execution: ExecutionSchema,
  /** Skip stretches in which no price move was large enough to reach an order. */
  smartDownload: z.boolean(),
  /** Bybit publishes trades once a day; newer windows can be simulated on Binance trades. */
  bybitRecent: z.enum(['binance', 'block']),
  /** Real trades to compare the test with. */
  check: CheckInputSchema.optional(),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

export type ExitReason = 'takeProfit' | 'stopLoss' | 'secondStop' | 'liquidation' | 'open';

export interface SimTrade {
  id: number;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  notional: number;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: ExitReason;
  fees: number;
  funding: number;
  netPnl: number;
  /** Net result as a percentage of the position size. */
  netPercent: number;
  /** Best and worst price move while open, in percent, positive = in favour. */
  bestPercent: number;
  worstPercent: number;
  /** [time, price] each time the take-profit or stop level changed. */
  takeProfitPath: [number, number][];
  stopPath: [number, number][];
}

export interface RunSummary {
  /** Quote asset in which all amounts are counted. */
  currency: string;
  netProfit: number;
  netProfitPercent: number;
  grossProfit: number;
  grossLoss: number;
  fees: number;
  funding: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  /** null when there were no losing trades. */
  profitFactor: number | null;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  averageWin: number;
  averageLoss: number;
  expectancy: number;
  bestTrade: number;
  worstTrade: number;
  averageHoldMs: number;
  longestLosingStreak: number;
  openTrades: number;
  openPnl: number;
  marketsTraded: number;
  marketsTested: number;
}

export interface SymbolStats {
  symbol: string;
  trades: number;
  wins: number;
  losses: number;
  netProfit: number;
  winRate: number;
  /** Share of the test during which an order was allowed, 0..100. */
  activePercent: number;
}

export interface FilterStat {
  id: string;
  label: string;
  /** Share of all market-time this filter was the first one to block, 0..100. */
  blockedPercent: number;
  markets: number;
}

export interface ExitStat {
  reason: ExitReason;
  trades: number;
  netProfit: number;
}

export interface DataReport {
  tradeSource: ExchangeId;
  ticksProcessed: number;
  /** Length of the test multiplied by the number of markets. */
  marketMinutes: number;
  /** The part that had to be replayed trade by trade; nothing could fill in the rest. */
  replayedMinutes: number;
  orderPlacements: number;
  orderMoves: number;
  peakOrderRequestsPerMinute: number;
}

export interface RunResult {
  summary: RunSummary;
  trades: SimTrade[];
  symbols: SymbolStats[];
  filters: FilterStat[];
  exits: ExitStat[];
  /** [time, cumulative net profit] */
  equity: [number, number][];
  data: DataReport;
  warnings: string[];
  /** Present when the test was compared with real trades. */
  check?: CheckResult;
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface RunProgress {
  stage: string;
  detail: string;
  /** 0..1 across the whole run. */
  fraction: number;
  /** Estimate for the current stage, once there is enough to go by. */
  remainingMs?: number;
}

export interface RunRecord {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: RunStatus;
  from: number;
  to: number;
  request: RunRequest;
  progress: RunProgress;
  summary: RunSummary | null;
  error: string | null;
}

export interface Preset {
  id: string;
  name: string;
  updatedAt: number;
  strategy: z.infer<typeof StrategySchema>;
}

export interface TickWindow {
  symbol: string;
  time: number[];
  price: number[];
}

export interface CacheInfo {
  trades: { files: number; bytes: number };
  candles: { files: number; bytes: number };
  path: string;
}
