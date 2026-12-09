/**
 * Compares a test with the trades a real bot made over the same period: pairs them up, and
 * explains every trade that only one side made from what the simulator recorded around it.
 */
import {
  CHECK_REASONS,
  CLOSE_PERCENT,
  CLOSE_RANGE_PERCENT,
  EXIT_GROUP_LABELS,
  simExitGroup,
  type CheckReason,
  type CheckReasonId,
  type CheckRow,
  type CheckSummary,
  type RealTrade,
} from '../shared/check.ts';
import type { Strategy } from '../shared/strategy.ts';
import type { SimTrade } from '../shared/types.ts';
import { FILTER_LABELS, type FilterId } from './filters.ts';

/** What one market looked like at the start of a watched window. */
export interface ProbeState {
  /** Whether trades were being replayed; otherwise ShotLab skipped the stretch. */
  loaded: boolean;
  blockedBy: FilterId | null;
  placementIssue: FilterId | null;
  positions: number;
  cooldownUntil: number;
  /** Price of the order resting on the exchange, if any. */
  live: number | null;
  /** Price of a placement or move still on its way to the exchange. */
  pending: number | null;
}

/** [time, live order price, pending order price] whenever the order changed. */
export type OrderPoint = CheckRow['orderPath'][number];

export interface WatchEvidence {
  probe: ProbeState | null;
  path: OrderPoint[];
}

/** Exchange trades in a short window, sorted by time. */
export interface PriceWindow {
  time: number[];
  price: number[];
}

/** Watched time before and after the entry of a real trade; the report only has whole seconds. */
export const WATCH_BEFORE_MS = 5000;
export const WATCH_AFTER_MS = 2000;
/** How long after a simulated entry the price is looked at to judge the fill. */
export const FILL_LOOK_MS = 3000;
/** A fill that the price passed by less than this percentage may have been too hopeful. */
const SHALLOW_PERCENT = 0.05;
const NOTABLE_PRICE_GAP = 0.05;
const NOTABLE_PERCENT_GAP = 0.1;
const NOTABLE_TIME_GAP_MS = 2000;
/** How far outside the real trades a simulated one counts as "before the bot started". */
const OUTSIDE_MS = 60_000;

const SIM_EXITS: Record<SimTrade['exitReason'], string> = {
  takeProfit: 'take profit',
  stopLoss: 'stop loss',
  secondStop: 'second stop',
  liquidation: 'liquidation',
  open: 'the end of the test',
};

export const realKey = (trade: RealTrade) => `real:${trade.id}`;
export const simKey = (trade: SimTrade) => `sim:${trade.id}`;

export interface CompareInput {
  real: RealTrade[];
  sim: SimTrade[];
  strategy: Strategy;
  windowMs: number;
  /** Keyed by `realKey`. */
  evidence: Map<string, WatchEvidence>;
  /** Keyed by `realKey` and `simKey`. */
  prices: Map<string, PriceWindow>;
  tickSize: (symbol: string) => number;
}

export interface Comparison {
  summary: CheckSummary;
  rows: CheckRow[];
  reasons: { id: CheckReasonId; label: string; missed: number; extra: number }[];
}

export function compareTrades(input: CompareInput): Comparison {
  const { real, sim, windowMs } = input;
  const { pairs, missed, extra } = pairTrades(real, sim, windowMs);
  const matchedSim = new Set(pairs.map(([, trade]) => trade.id));
  const rows: CheckRow[] = [
    ...pairs.map(([realTrade, simTrade]) => ({
      kind: 'matched' as const,
      symbol: realTrade.symbol,
      side: realTrade.side,
      time: realTrade.entryTime,
      real: realTrade,
      simId: simTrade.id,
      reason: null,
      notes: describePair(realTrade, simTrade),
      orderPath: [],
    })),
    ...missed.map((trade) => {
      const evidence = input.evidence.get(realKey(trade));
      return {
        kind: 'missed' as const,
        symbol: trade.symbol,
        side: trade.side,
        time: trade.entryTime,
        real: trade,
        simId: null,
        reason: explainMissed(trade, input, matchedSim),
        notes: [],
        orderPath: evidence?.probe
          ? [
              [
                trade.entryTime - WATCH_BEFORE_MS,
                evidence.probe.live,
                evidence.probe.pending,
              ] satisfies OrderPoint,
              ...evidence.path,
            ]
          : [],
      };
    }),
    ...extra.map((trade) => ({
      kind: 'extra' as const,
      symbol: trade.symbol,
      side: trade.side,
      time: trade.entryTime,
      real: null,
      simId: trade.id,
      reason: explainExtra(trade, input),
      notes: [],
      orderPath: [],
    })),
  ].sort((a, b) => a.time - b.time || a.symbol.localeCompare(b.symbol));

  const reasons = new Map<CheckReasonId, { missed: number; extra: number }>();
  for (const row of rows) {
    if (!row.reason) continue;
    const entry = reasons.get(row.reason.id) ?? { missed: 0, extra: 0 };
    if (row.kind === 'missed') entry.missed++;
    else entry.extra++;
    reasons.set(row.reason.id, entry);
  }
  return {
    summary: summarizePairs(real, sim, pairs, missed.length, extra.length),
    rows,
    reasons: [...reasons]
      .map(([id, counts]) => ({ id, label: CHECK_REASONS[id], ...counts }))
      .sort((a, b) => b.missed + b.extra - (a.missed + a.extra) || a.id.localeCompare(b.id)),
  };
}

// --- pairing -------------------------------------------------------------------------------------

/**
 * Pairs every real trade with the simulated one of the same market and side whose entry is
 * nearest, within the window; each trade is used once, closest pairs first.
 */
export function pairTrades(
  real: RealTrade[],
  sim: SimTrade[],
  windowMs: number,
): { pairs: [RealTrade, SimTrade][]; missed: RealTrade[]; extra: SimTrade[] } {
  const candidates: { gap: number; real: RealTrade; sim: SimTrade }[] = [];
  const bySymbol = new Map<string, SimTrade[]>();
  for (const trade of sim) {
    const list = bySymbol.get(trade.symbol) ?? [];
    list.push(trade);
    bySymbol.set(trade.symbol, list);
  }
  for (const realTrade of real) {
    for (const simTrade of bySymbol.get(realTrade.symbol) ?? []) {
      const gap = Math.abs(simTrade.entryTime - realTrade.entryTime);
      if (simTrade.side === realTrade.side && gap <= windowMs) {
        candidates.push({ gap, real: realTrade, sim: simTrade });
      }
    }
  }
  candidates.sort(
    (a, b) => a.gap - b.gap || a.real.entryTime - b.real.entryTime || a.sim.id - b.sim.id,
  );
  const usedReal = new Set<RealTrade>();
  const usedSim = new Set<SimTrade>();
  const pairs: [RealTrade, SimTrade][] = [];
  for (const candidate of candidates) {
    if (usedReal.has(candidate.real) || usedSim.has(candidate.sim)) continue;
    usedReal.add(candidate.real);
    usedSim.add(candidate.sim);
    pairs.push([candidate.real, candidate.sim]);
  }
  pairs.sort((a, b) => a[0].entryTime - b[0].entryTime);
  return {
    pairs,
    missed: real.filter((trade) => !usedReal.has(trade)),
    extra: sim.filter((trade) => !usedSim.has(trade)),
  };
}

// --- matched pairs -------------------------------------------------------------------------------

const fixed = (value: number, digits = 2) => Math.abs(value).toFixed(digits);
const signed = (value: number, digits = 2) => `${value >= 0 ? '+' : '−'}${fixed(value, digits)}`;
const seconds = (ms: number) => `${(Math.abs(ms) / 1000).toFixed(1)} s`;

/** What sets a matched pair apart, in plain words; empty when practically nothing does. */
export function describePair(real: RealTrade, sim: SimTrade): string[] {
  const notes: string[] = [];
  const sign = real.side === 'buy' ? 1 : -1;
  const simGroup = simExitGroup(sim.exitReason);
  if (simGroup !== real.exit) {
    notes.push(
      `Closed by ${SIM_EXITS[sim.exitReason]} in ShotLab, by ` +
        `${EXIT_GROUP_LABELS[real.exit].toLowerCase()} (${real.exitCode || '?'}) for real.`,
    );
  }
  const percentGap = sim.netPercent - real.netPercent;
  if (Math.abs(percentGap) >= NOTABLE_PERCENT_GAP) {
    notes.push(`ShotLab made ${signed(sim.netPercent)}% instead of ${signed(real.netPercent)}%.`);
  }
  const priceGap = ((real.entryPrice - sim.entryPrice) / real.entryPrice) * 100 * sign;
  if (Math.abs(priceGap) >= NOTABLE_PRICE_GAP) {
    const better = priceGap > 0;
    const verb =
      real.side === 'buy'
        ? better
          ? 'bought cheaper'
          : 'paid more'
        : better
          ? 'sold higher'
          : 'sold lower';
    notes.push(`ShotLab ${verb} by ${fixed(priceGap)}%.`);
  }
  const timeGap = sim.entryTime - real.entryTime;
  // The report keeps whole seconds, so up to a second later is not a difference.
  if (timeGap > NOTABLE_TIME_GAP_MS + 1000 || timeGap < -NOTABLE_TIME_GAP_MS) {
    notes.push(`ShotLab entered ${seconds(timeGap)} ${timeGap > 0 ? 'later' : 'earlier'}.`);
  }
  return notes;
}

function summarizePairs(
  real: RealTrade[],
  sim: SimTrade[],
  pairs: [RealTrade, SimTrade][],
  missed: number,
  extra: number,
): CheckSummary {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const percentGaps = pairs.map(([a, b]) => b.netPercent - a.netPercent);
  const averagePercentGap = pairs.length > 0 ? sum(percentGaps) / pairs.length : 0;
  const entryGaps = pairs.map(([a, b]) => b.entryTime - a.entryTime).sort((a, b) => a - b);
  const priceGaps = pairs.map(
    ([a, b]) => ((a.entryPrice - b.entryPrice) / a.entryPrice) * 100 * (a.side === 'buy' ? 1 : -1),
  );
  return {
    realTrades: real.length,
    simTrades: sim.length,
    matched: pairs.length,
    missed,
    extra,
    realProfit: sum(real.map((trade) => trade.netPnl)),
    simProfit: sum(sim.map((trade) => trade.netPnl)),
    matchedRealProfit: sum(pairs.map(([trade]) => trade.netPnl)),
    matchedSimProfit: sum(pairs.map(([, trade]) => trade.netPnl)),
    averagePercentGap,
    gapRange: meanRange(percentGaps),
    medianEntryGapMs: entryGaps.length > 0 ? entryGaps[Math.floor(entryGaps.length / 2)]! : 0,
    averageEntryPriceGap: pairs.length > 0 ? sum(priceGaps) / pairs.length : 0,
    sameExit: pairs.filter(([a, b]) => simExitGroup(b.exitReason) === a.exit).length,
    verdict: verdictOf(averagePercentGap, pairs.length, meanRange(percentGaps)),
  };
}

function verdictOf(
  gap: number,
  matched: number,
  range: { low: number; high: number } | null,
): CheckSummary['verdict'] {
  if (matched === 0) return 'unknown';
  if (!range) return 'unsure';
  if (gap > CLOSE_PERCENT && range.low > 0) return 'hopeful';
  if (gap < -CLOSE_PERCENT && range.high < 0) return 'gloomy';
  const narrow = range.low >= -CLOSE_RANGE_PERCENT && range.high <= CLOSE_RANGE_PERCENT;
  return Math.abs(gap) <= CLOSE_PERCENT && narrow ? 'close' : 'unsure';
}

/** Student's t for a two-sided 95 % range, by degrees of freedom 1 to 30. */
const T_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];

/** The 95 % confidence range of the mean of `values`; null below two values. */
export function meanRange(values: number[]): { low: number; high: number } | null {
  const n = values.length;
  if (n < 2) return null;
  const mean = values.reduce((total, value) => total + value, 0) / n;
  const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / (n - 1);
  const df = n - 1;
  // Beyond the table, 1.96 + 2.5 / df stays within 0.002 of the exact value.
  const t = T_95[df - 1] ?? 1.96 + 2.5 / df;
  const margin = t * Math.sqrt(variance / n);
  return { low: mean - margin, high: mean + margin };
}

// --- missed trades -------------------------------------------------------------------------------

const reason = (id: CheckReasonId, text: string, likely = false): CheckReason => ({
  id,
  text,
  likely,
});

const clock = (time: number) => new Date(time).toISOString().slice(11, 19);

/** Why ShotLab did not make a trade the real bot made. */
export function explainMissed(
  trade: RealTrade,
  input: CompareInput,
  matchedSim: Set<number>,
): CheckReason {
  const evidence = input.evidence.get(realKey(trade));
  const probe = evidence?.probe;
  if (!evidence || !probe) {
    return reason('unclear', 'The test did not cover this moment.', true);
  }
  if (probe.blockedBy) {
    return reason(
      'filter',
      `${FILTER_LABELS[probe.blockedBy]} said no at that moment, so ShotLab had no order on ` +
        'this market. Its values may have differed from MoonTrader’s, or the real settings did.',
    );
  }
  if (!probe.loaded) {
    return reason(
      'skipped',
      'ShotLab skipped this stretch because the one-minute candles showed no move large enough ' +
        'to reach its order.',
    );
  }

  const sign = trade.side === 'buy' ? 1 : -1;
  const from = trade.entryTime - WATCH_BEFORE_MS;
  const to = trade.entryTime + WATCH_AFTER_MS;
  const prices = input.prices.get(realKey(trade));
  const states = orderStates(probe, evidence.path);
  let closest: { gap: number; order: number; price: number } | null = null;
  let pendingSeen = probe.pending !== null;
  let ticks = 0;
  for (let i = 0; i < (prices?.time.length ?? 0); i++) {
    const time = prices!.time[i]!;
    if (time < from || time > to) continue;
    ticks++;
    const state = stateAt(states, time);
    if (state.pending !== null) pendingSeen = true;
    if (state.live === null) continue;
    const price = prices!.price[i]!;
    const gap = ((price - state.live) / state.live) * 100 * sign;
    if (!closest || gap < closest.gap) closest = { gap, order: state.live, price };
  }
  if (ticks === 0) {
    return reason('unclear', 'The exchange published no trades around this moment.', true);
  }

  if (!closest) {
    if (pendingSeen) {
      return reason(
        'moving',
        'ShotLab was still placing or moving its order when the price arrived, so the order ' +
          'was not on the exchange yet.',
      );
    }
    const { tradeLimit } = input.strategy.shot;
    if (probe.positions > 0 && tradeLimit.enabled && probe.positions >= tradeLimit.maxOpen) {
      return reason('busy', 'ShotLab was still in an earlier trade on this market.');
    }
    const restart = input.strategy.general.restartDelay * 1000;
    const before = input.sim.find(
      (other) =>
        other.symbol === trade.symbol &&
        other.entryTime <= trade.entryTime &&
        other.entryTime >= trade.entryTime - restart - WATCH_BEFORE_MS - 1000,
    );
    if (before || probe.cooldownUntil > from) {
      if (before && !matchedSim.has(before.id)) {
        return reason(
          'knockOn',
          `ShotLab was pausing after a trade at ${clock(before.entryTime)} that the real bot did ` +
            'not make.',
        );
      }
      return reason(
        'waiting',
        `ShotLab was pausing after its previous trade (restart delay ${fixed(restart / 1000, 1)} s).`,
      );
    }
    if (probe.placementIssue) {
      return reason(
        'sizing',
        `ShotLab could not place an order: ${FILTER_LABELS[probe.placementIssue].toLowerCase()}.`,
      );
    }
    return reason('noOrder', 'ShotLab had no order on this market at that moment.', true);
  }

  if (closest.gap < 0) {
    return reason(
      'unclear',
      'The price passed ShotLab’s order without filling it, which should not happen.',
      true,
    );
  }
  if (closest.gap === 0) {
    return reason(
      'touched',
      `The price reached ShotLab’s order at ${closest.order} but did not trade through it. ` +
        'ShotLab only fills when it does; the “touch” fill rule would count it.',
    );
  }
  const further = ((trade.entryPrice - closest.order) / trade.entryPrice) * 100 * sign;
  return reason(
    'tooFar',
    `ShotLab’s order was at ${closest.order}, ${fixed(further)}% further away than the real ` +
      `fill at ${trade.entryPrice}. The price came within ${fixed(closest.gap, 3)}% of it.`,
  );
}

interface OrderState {
  time: number;
  live: number | null;
  pending: number | null;
}

function orderStates(probe: ProbeState, path: OrderPoint[]): OrderState[] {
  return [
    { time: -Infinity, live: probe.live, pending: probe.pending },
    ...path.map(([time, live, pending]) => ({ time, live, pending })),
  ];
}

/** The last state at or before `time`; states are sorted by time. */
function stateAt(states: OrderState[], time: number): OrderState {
  let low = 0;
  let high = states.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (states[middle]!.time <= time) low = middle;
    else high = middle - 1;
  }
  return states[low]!;
}

// --- extra trades --------------------------------------------------------------------------------

/** Why the real bot did not make a trade that ShotLab made. */
export function explainExtra(trade: SimTrade, input: CompareInput): CheckReason {
  const { real, strategy } = input;
  const first = Math.min(...real.map((item) => item.entryTime));
  const last = Math.max(...real.map((item) => item.exitTime));
  if (trade.entryTime < first - OUTSIDE_MS) {
    return reason(
      'notRunning',
      'This was before the first real trade of this algorithm in the report. The bot may not ' +
        'have been running yet.',
      true,
    );
  }
  if (trade.entryTime > last + OUTSIDE_MS) {
    return reason(
      'notRunning',
      'This was after the last real trade of this algorithm in the report. The bot may have ' +
        'been stopped by then.',
      true,
    );
  }
  const restart = strategy.general.restartDelay * 1000;
  const busy = real.find(
    (item) =>
      item.symbol === trade.symbol &&
      item.entryTime - 1000 <= trade.entryTime &&
      trade.entryTime <= item.exitTime + restart + 1000,
  );
  if (busy) {
    return reason(
      'realBusy',
      `The real bot was in a trade on this market from ${clock(busy.entryTime)}, or pausing ` +
        'after it, so it had no order waiting.',
      true,
    );
  }

  const prices = input.prices.get(simKey(trade));
  const sign = trade.side === 'buy' ? 1 : -1;
  let depth = 0;
  let seen = false;
  for (let i = 0; i < (prices?.time.length ?? 0); i++) {
    const time = prices!.time[i]!;
    if (time < trade.entryTime || time > trade.entryTime + FILL_LOOK_MS) continue;
    seen = true;
    depth = Math.max(
      depth,
      ((trade.entryPrice - prices!.price[i]!) / trade.entryPrice) * 100 * sign,
    );
  }
  const tick = (input.tickSize(trade.symbol) / trade.entryPrice) * 100;
  if (seen && depth < Math.max(SHALLOW_PERCENT, 2 * tick)) {
    return reason(
      'shallow',
      `The price went only ${fixed(depth, 3)}% past ShotLab’s order. Real orders wait in a ` +
        'queue at their price, so the real one may not have been filled.',
      true,
    );
  }
  return reason(
    'unclear',
    (seen
      ? `The price went ${fixed(depth)}% past ShotLab’s order, so a real order there would ` +
        'have filled. '
      : '') +
      'The real bot’s order was probably somewhere else at that moment. Check whether the ' +
      'settings or filters were different then.',
    true,
  );
}
