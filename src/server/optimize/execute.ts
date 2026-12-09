/** Runs a settings search: loads the data once, then evaluates many variants of the settings. */
import { searchGrid, seededRandom } from '../../engine/search.ts';
import {
  MAX_SEARCH_MARKETS,
  applyValues,
  gridValues,
  isValidStrategy,
  objectiveValue,
  readValue,
  type OptimizeRequest,
  type OptimizeResult,
  type ParameterId,
  type Variant,
} from '../../shared/optimize.ts';
import type { Strategy } from '../../shared/strategy.ts';
import { HOUR, MINUTE, type RunProgress } from '../../shared/types.ts';
import { UserError } from '../errors.ts';
import type { Environment } from '../runs/environment.ts';
import {
  READ_AHEAD,
  createSimulator,
  downloadTrades,
  prepareData,
  stageReporter,
  tradeLoader,
  type PreparedData,
} from '../runs/execute.ts';
import { listSymbols } from '../runs/universe.ts';
import type { EvaluatorPool, TradeNeed } from './pool.ts';
import type { LoadTrades } from '../../engine/types.ts';

/** Where each stage sits on the progress bar; the search itself takes most of it. */
const STAGES = {
  markets: { from: 0, to: 0.01 },
  candles: { from: 0.01, to: 0.06 },
  details: { from: 0.06, to: 0.08 },
  trades: { from: 0.08, to: 0.3 },
  simulation: { from: 0.3, to: 1 },
};
export const SEARCH_STAGE = 'Searching';
/** Before that, an estimate of the remaining time would jump around. */
const ESTIMATE_AFTER = 3;
const SEED = 20_260_101;

export interface PoolSetup {
  prepared: PreparedData;
  splitAt: number;
  /** Hours for which per-second prices of reference coins are needed. */
  hours: number[];
  loadTrades: LoadTrades;
  /** Loads trades for another thread; true when the exchange has none. */
  need: (need: TradeNeed) => Promise<boolean>;
}

export interface OptimizeInput {
  request: OptimizeRequest;
  from: number;
  to: number;
  now: number;
  environment: Environment;
  onProgress: (progress: RunProgress) => void;
  shouldStop: () => boolean;
  createPool: (setup: PoolSetup) => Promise<EvaluatorPool>;
}

export async function executeOptimization(input: OptimizeInput): Promise<OptimizeResult> {
  const { request, from, to, environment, onProgress } = input;
  const { base, parameters } = request;
  const report = stageReporter(STAGES, onProgress);
  const prepared = await prepareData({ ...input, request: base }, report, MAX_SEARCH_MARKETS);

  const ids = parameters.map((parameter) => parameter.id);
  const grid = parameters.map(gridValues);
  const strategyOf = (values: readonly number[]) => applyValues(base.strategy, ids, values);
  const splitAt =
    request.validationPercent > 0
      ? Math.floor((to - ((to - from) * request.validationPercent) / 100) / MINUTE) * MINUTE
      : to;
  if (splitAt - from < 5 * MINUTE) throw new UserError('The search part is shorter than 5 minutes');

  // The widest variant decides which trades are needed; the narrower ones need a part of them.
  const missing = new Set<string>();
  const load = tradeLoader(environment, prepared.source, missing);
  const loadTrades: LoadTrades = (symbol, start, end) =>
    load(symbol, start, end, Math.min(to, start + READ_AHEAD));
  const planner = createSimulator(prepared, base, widest(base.strategy, ids, grid), from, to, {
    loadTrades,
  });
  await downloadTrades(environment, prepared, planner.plan(), report, load);

  const hours: number[] = [];
  for (let hour = Math.floor(from / HOUR) * HOUR - HOUR; hour < to; hour += HOUR) hours.push(hour);
  onProgress({
    stage: SEARCH_STAGE,
    detail: 'Starting the calculation threads',
    fraction: STAGES.simulation.from,
  });
  const pool = await input.createPool({
    prepared,
    splitAt,
    hours,
    loadTrades,
    need: async ({ symbol, from: start, to: end, fetchTo }) =>
      (await load(symbol, start, end, fetchTo)) === null,
  });

  const startedAt = Date.now();
  let search;
  let baselineParts;
  try {
    baselineParts = await pool.evaluate(base.strategy);
    const searchStarted = Date.now();
    search = await searchGrid({
      grid,
      objective: request.objective,
      minTrades: request.minTrades,
      maxVariants: request.maxVariants,
      parallel: pool.size,
      allowed: (values) => isValidStrategy(strategyOf(values)),
      evaluate: (values) => pool.evaluate(strategyOf(values)),
      shouldStop: input.shouldStop,
      random: seededRandom(SEED),
      onProgress: (done, total) => {
        const share = total > 0 ? done / total : 1;
        const elapsed = Date.now() - searchStarted;
        const stage = STAGES.simulation;
        onProgress({
          stage: SEARCH_STAGE,
          detail: `${done} of ${total} variants`,
          fraction: stage.from + (stage.to - stage.from) * share,
          ...(done >= ESTIMATE_AFTER ? { remainingMs: (elapsed / done) * (total - done) } : {}),
        });
      },
    });
  } finally {
    await pool.close();
  }

  const baselineValues = ids.map((id) => readValue(base.strategy, id));
  const onGrid = search.variants.find((variant) =>
    variant.values.every((value, index) => value === baselineValues[index]),
  );
  const score = objectiveValue(request.objective, baselineParts.search);
  const baseline: Variant = onGrid ?? {
    values: baselineValues,
    ...baselineParts,
    score,
    stability: score,
    neighbours: 0,
    eligible: baselineParts.search.trades >= request.minTrades,
  };

  const warnings = [...prepared.warnings];
  if (missing.size > 0) {
    warnings.push(
      `The exchange has not published trades for ${listSymbols([...missing])}; ` +
        'these markets stayed idle in the affected hours.',
    );
  }
  return {
    grid,
    splitAt,
    baseline,
    variants: search.variants,
    combinations: search.combinations,
    stoppedEarly: search.stoppedEarly,
    elapsedMs: Date.now() - startedAt,
    workers: pool.size,
    warnings,
  };
}

/**
 * The variant that needs the most trades: the smallest distance with the widest buffer gets
 * closest to the price, and the longest replace delay leaves orders in place the longest.
 */
function widest(strategy: Strategy, ids: ParameterId[], grid: number[][]): Strategy {
  const next = structuredClone(strategy);
  const all = (id: ParameterId, own: number) => {
    const index = ids.indexOf(id);
    return index < 0 ? [own] : [own, ...grid[index]!];
  };
  next.shot.distance = Math.min(...all('shot.distance', next.shot.distance));
  next.shot.buffer = Math.max(...all('shot.buffer', next.shot.buffer));
  next.shot.replaceDelay = Math.max(...all('shot.replaceDelay', next.shot.replaceDelay));
  return next;
}
