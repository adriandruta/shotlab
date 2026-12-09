/** Turns a settings file and a trade report into a test that checks ShotLab against them. */
import type { ImportedStrategy } from '../../shared/moontrader.ts';
import type { ReportRow } from '../../shared/report.ts';
import type { Strategy } from '../../shared/strategy.ts';
import {
  DAY,
  MAX_RANGE_DAYS,
  MINUTE,
  defaultExecution,
  type ExchangeId,
  type Execution,
  type RunRequest,
} from '../../shared/types.ts';

/** How much of the time around the real trades is tested as well. */
export const PERIOD_MARGIN_MS = 15 * MINUTE;
/** The time zone check only needs a sample, spread over the whole report. */
export const OFFSET_SAMPLES = 40;

export interface AlgorithmGroup {
  /** The algorithm as the report names it, e.g. "d1.50 WL". */
  label: string;
  signature: string;
  count: number;
}

/** The algorithms in a report, most trades first; manual trades are not one of them. */
export function algorithmGroups(rows: ReportRow[]): AlgorithmGroup[] {
  const groups = new Map<string, AlgorithmGroup>();
  for (const row of rows) {
    if (row.algorithm === '') continue;
    const group = groups.get(row.algorithm) ?? {
      label: row.algorithm,
      signature: row.signature,
      count: 0,
    };
    group.count++;
    groups.set(row.algorithm, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** The group named like the settings, else the one with most trades. */
export function defaultAlgorithm(groups: AlgorithmGroup[], strategyName: string): string | null {
  const name = strategyName.trim().toLowerCase();
  return (
    groups.find((group) => group.label.toLowerCase() === name)?.label ?? groups[0]?.label ?? null
  );
}

/** The settings whose name matches a report's algorithm, else the first one. */
export function defaultSettings(items: ImportedStrategy[], groups: AlgorithmGroup[]): number {
  const labels = new Set(groups.map((group) => group.label.toLowerCase()));
  const index = items.findIndex((item) =>
    labels.has(item.strategy.general.name.trim().toLowerCase()),
  );
  return Math.max(0, index);
}

export const manualCount = (rows: ReportRow[]) => rows.filter((row) => row.algorithm === '').length;

export interface Period {
  from: number;
  to: number;
}

/** From a little before the first entry to a little after the last exit, in whole minutes. */
export function defaultPeriod(rows: ReportRow[], now: number): Period {
  const first = Math.min(...rows.map((row) => row.entryTime));
  const last = Math.max(...rows.map((row) => row.exitTime));
  const from = Math.floor((first - PERIOD_MARGIN_MS) / MINUTE) * MINUTE;
  const end = Math.ceil((last + PERIOD_MARGIN_MS) / MINUTE) * MINUTE;
  return {
    from,
    to: Math.max(from + 5 * MINUTE, Math.min(end, Math.floor(now / MINUTE) * MINUTE)),
  };
}

export function periodProblem(period: Period, now: number): string | null {
  if (!Number.isFinite(period.from) || !Number.isFinite(period.to))
    return 'Choose a start and an end';
  if (period.to <= period.from + 5 * MINUTE) return 'The check must cover at least 5 minutes';
  if (period.to - period.from > MAX_RANGE_DAYS * DAY) {
    return `The check can cover at most ${MAX_RANGE_DAYS} days; export a shorter report`;
  }
  if (period.to > now) return 'The end lies in the future';
  return null;
}

/** Spot reports cannot come from futures markets and the other way round. */
export function defaultExchange(rows: ReportRow[], imported: ExchangeId | null): ExchangeId {
  const spot = rows.filter((row) => row.market === 'spot').length;
  if (spot > rows.length / 2) return 'binance-spot';
  return imported && imported !== 'binance-spot' ? imported : 'binance-usdm';
}

/** Report times are shifted by the offset of the report's clock. */
export const toUtc = (row: ReportRow, offsetMinutes: number): ReportRow => ({
  ...row,
  entryTime: row.entryTime - offsetMinutes * MINUTE,
  exitTime: row.exitTime - offsetMinutes * MINUTE,
});

/** Up to `limit` entries spread evenly over the report, for the time zone check. */
export function offsetSamples(rows: ReportRow[], limit = OFFSET_SAMPLES) {
  const step = Math.max(1, rows.length / limit);
  const picked: { symbol: string; time: number; price: number }[] = [];
  for (let i = 0; i < rows.length && picked.length < limit; i += step) {
    const row = rows[Math.floor(i)]!;
    picked.push({ symbol: row.symbol, time: row.entryTime, price: row.entryPrice });
  }
  return picked;
}

/** The markets of the report, and those of the settings the bot never traded. */
export function marketsOf(rows: ReportRow[], strategy: Strategy) {
  const traded = [...new Set(rows.map((row) => row.symbol))].sort();
  const known = new Set(traded);
  return {
    traded,
    untraded: strategy.markets.whitelist.filter((symbol) => !known.has(symbol)),
    notListed:
      strategy.markets.whitelist.length > 0
        ? traded.filter((symbol) => !strategy.markets.whitelist.includes(symbol))
        : [],
  };
}

/** The leverage most real trades used, if the report tells. */
export function reportLeverage(rows: ReportRow[]): number | null {
  const counts = new Map<number, number>();
  for (const row of rows) {
    if (row.leverage) counts.set(row.leverage, (counts.get(row.leverage) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export interface CheckPlan {
  strategy: Strategy;
  exchange: ExchangeId;
  /** The Test page's fees, latency and fill rule, and the exchange they were set for. */
  execution: Execution;
  executionExchange: ExchangeId;
  bybitRecent: RunRequest['bybitRecent'];
  /** Rows of the chosen algorithm, already in UTC. */
  trades: ReportRow[];
  period: Period;
  withUntraded: boolean;
  offsetMinutes: number;
  fileName: string;
  algorithm: string;
  /** Rows of the report that are not part of the check. */
  leftOut: number;
}

export function checkRequest(plan: CheckPlan): RunRequest {
  const { trades, strategy } = plan;
  const markets = marketsOf(trades, strategy);
  const next = structuredClone(strategy);
  next.markets = {
    ...next.markets,
    whitelist: plan.withUntraded ? [...markets.traded, ...markets.untraded] : markets.traded,
    blacklist: [],
    quoteAssets: [],
  };
  // Latency, slippage and the fill rule are the trader's; fees follow the exchange of the check.
  const execution: Execution =
    plan.executionExchange === plan.exchange
      ? { ...plan.execution }
      : { ...plan.execution, ...feesOf(plan.exchange) };
  const leverage = reportLeverage(trades);
  if (leverage && plan.exchange !== 'binance-spot') execution.leverage = leverage;
  if (plan.exchange === 'binance-spot') execution.leverage = 1;
  return {
    exchange: plan.exchange,
    range: { type: 'custom', from: plan.period.from, to: plan.period.to },
    strategy: next,
    execution,
    smartDownload: true,
    bybitRecent: plan.bybitRecent,
    check: {
      fileName: plan.fileName.slice(0, 200),
      algorithm: plan.algorithm.slice(0, 200),
      timeOffsetMinutes: plan.offsetMinutes,
      leftOut: plan.leftOut,
      trades: trades.map((row) => ({
        id: row.id.slice(0, 40),
        symbol: row.symbol,
        side: row.side,
        entryTime: row.entryTime,
        exitTime: row.exitTime,
        entryPrice: row.entryPrice,
        exitPrice: row.exitPrice,
        notional: row.notional,
        netPnl: row.netPnl,
        netPercent: row.netPercent,
        exit: row.exit,
        exitCode: row.exitCode,
        emulated: row.emulated,
      })),
    },
  };
}

function feesOf(exchange: ExchangeId) {
  const { makerFee, takerFee } = defaultExecution(exchange);
  return { makerFee, takerFee };
}

/** "UTC", "UTC+2", "UTC−5:30". */
export function offsetLabel(minutes: number): string {
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '−';
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}
