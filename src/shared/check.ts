/**
 * Checking ShotLab against real trades: the trades read from a MoonTrader report, and what the
 * comparison with a test over the same period found.
 */
import { z } from 'zod';
import type { ExitReason } from './types.ts';

/** How a trade ended, in groups that MoonTrader's report and the simulator have in common. */
export const EXIT_GROUPS = ['takeProfit', 'stop', 'liquidation', 'manual', 'other'] as const;
export type ExitGroup = (typeof EXIT_GROUPS)[number];

export const EXIT_GROUP_LABELS: Record<ExitGroup, string> = {
  takeProfit: 'Take profit',
  stop: 'Stop',
  liquidation: 'Liquidation',
  manual: 'Closed by hand',
  other: 'Other',
};

export function simExitGroup(reason: ExitReason): ExitGroup {
  if (reason === 'takeProfit') return 'takeProfit';
  if (reason === 'stopLoss' || reason === 'secondStop') return 'stop';
  if (reason === 'liquidation') return 'liquidation';
  return 'other';
}

/** MoonTrader's short codes in the "Closed" column. */
export function reportExitGroup(code: string): ExitGroup {
  const normal = code.trim().toUpperCase();
  if (normal === 'TP') return 'takeProfit';
  if (/^(SL\d?|TS|TSL|SSL)$/.test(normal)) return 'stop';
  if (/^(LIQ|LQ|LIQUIDATION)$/.test(normal)) return 'liquidation';
  if (/^(M|MN|MAN|MANUAL|PANIC|PS|USER)$/.test(normal)) return 'manual';
  return 'other';
}

export const RealTradeSchema = z.object({
  id: z.string().max(40),
  symbol: z.string().trim().min(1).max(40).toUpperCase(),
  side: z.enum(['buy', 'sell']),
  /** UTC milliseconds; the report only has whole seconds. */
  entryTime: z.number().int(),
  exitTime: z.number().int(),
  entryPrice: z.number().finite().positive(),
  exitPrice: z.number().finite().positive(),
  notional: z.number().finite().nonnegative(),
  /** After fees. */
  netPnl: z.number().finite(),
  netPercent: z.number().finite(),
  exit: z.enum(EXIT_GROUPS),
  /** The code as the report wrote it, e.g. "TS". */
  exitCode: z.string().max(20),
  /** MoonTrader's emulated (paper) trades. */
  emulated: z.boolean(),
});
export type RealTrade = z.infer<typeof RealTradeSchema>;

export const MAX_REAL_TRADES = 5000;

export const CheckInputSchema = z.object({
  fileName: z.string().max(200),
  /** The algorithm name the trades were filtered by, as the report shows it. */
  algorithm: z.string().max(200),
  /** How far the report's clock is ahead of UTC. */
  timeOffsetMinutes: z
    .number()
    .int()
    .min(-14 * 60)
    .max(14 * 60),
  /** Report rows of other algorithms, manual trades and unusable rows. */
  leftOut: z.number().int().nonnegative(),
  trades: z.array(RealTradeSchema).min(1).max(MAX_REAL_TRADES),
});
export type CheckInput = z.infer<typeof CheckInputSchema>;

export const CHECK_REASONS = {
  tooFar: 'Order too far away',
  touched: 'Price only touched the order',
  moving: 'Order was being moved',
  filter: 'A filter said no',
  skipped: 'Stretch skipped by ShotLab',
  busy: 'Still in an earlier trade',
  waiting: 'Pausing after a trade',
  knockOn: 'Knock-on from another difference',
  sizing: 'Order size or margin',
  noOrder: 'No order at that moment',
  shallow: 'Fill too hopeful',
  notRunning: 'Bot probably not running',
  realBusy: 'Real bot was in a trade',
  unclear: 'Unclear',
} as const;
export type CheckReasonId = keyof typeof CHECK_REASONS;

export interface CheckReason {
  id: CheckReasonId;
  text: string;
  /** The data suggests the reason, but cannot prove it. */
  likely: boolean;
}

export type CheckRowKind = 'matched' | 'missed' | 'extra';

export interface CheckRow {
  kind: CheckRowKind;
  symbol: string;
  side: 'buy' | 'sell';
  /** Entry time of the real trade, or of the simulated one for extra trades. */
  time: number;
  real: RealTrade | null;
  /** Id of the simulated trade in the run's trade list. */
  simId: number | null;
  /** Why a trade is missed or extra. */
  reason: CheckReason | null;
  /** How a matched pair differs; empty when it is practically the same. */
  notes: string[];
  /** ShotLab's order around a missed trade: [time, price on the exchange, price on its way]. */
  orderPath: [number, number | null, number | null][];
}

/**
 * close: the whole likely range of the gap is small. hopeful / gloomy: ShotLab leans one way
 * beyond chance. unsure: the trades are too few or too mixed to tell. unknown: nothing in common.
 */
export type CheckVerdict = 'close' | 'hopeful' | 'gloomy' | 'unsure' | 'unknown';

export interface CheckSummary {
  realTrades: number;
  simTrades: number;
  matched: number;
  missed: number;
  extra: number;
  realProfit: number;
  simProfit: number;
  /** On the trades both made. */
  matchedRealProfit: number;
  matchedSimProfit: number;
  /** Average of ShotLab's net percent minus the real one, on the trades both made. */
  averagePercentGap: number;
  /**
   * Where the true average gap lies with about 95 % confidence, from the spread of the single
   * gaps; null with fewer than two common trades. Missing in checks made before it existed.
   */
  gapRange?: { low: number; high: number } | null;
  /** Median of how much later ShotLab entered, in milliseconds. */
  medianEntryGapMs: number;
  /** Average entry price advantage of ShotLab in percent; positive = better than real. */
  averageEntryPriceGap: number;
  sameExit: number;
  verdict: CheckVerdict;
}

export interface CheckResult {
  fileName: string;
  algorithm: string;
  timeOffsetMinutes: number;
  leftOut: number;
  /** Entries at most this far apart count as the same trade. */
  windowMs: number;
  summary: CheckSummary;
  rows: CheckRow[];
  reasons: { id: CheckReasonId; label: string; missed: number; extra: number }[];
}

/** A matched pair is "close" while ShotLab's average result per trade is this near. */
export const CLOSE_PERCENT = 0.1;
/** The verdict "close" also needs the whole likely range within this many percent per trade. */
export const CLOSE_RANGE_PERCENT = 0.25;
export const MATCH_WINDOW_MS = 60_000;
