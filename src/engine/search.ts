/**
 * Searches a grid of settings for the best result.
 *
 * Small grids are tried completely. Larger ones are sampled at random first; then the search
 * keeps trying the direct neighbours of the best variants found so far, until the budget is used.
 * Neighbours are also what the stability of a result is judged by.
 */
import {
  objectiveValue,
  type Objective,
  type PartResult,
  type Variant,
} from '../shared/optimize.ts';

export interface Parts {
  search: PartResult;
  check: PartResult | null;
}

export interface SearchInput {
  /** The values of each parameter. */
  grid: number[][];
  objective: Objective;
  minTrades: number;
  /** Most variants to evaluate, not counting the starting settings. */
  maxVariants: number;
  /** How many evaluations may run at the same time. */
  parallel: number;
  /** Whether a combination is valid at all; invalid ones are skipped and cost nothing. */
  allowed: (values: number[]) => boolean;
  evaluate: (values: number[]) => Promise<Parts>;
  /** Asked before each evaluation starts; true ends the search with what it has. */
  shouldStop: () => boolean;
  onProgress: (done: number, total: number) => void;
  /** Random numbers in [0, 1); a fixed seed makes a search repeatable. */
  random: () => number;
}

export interface SearchOutput {
  variants: Variant[];
  combinations: number;
  stoppedEarly: boolean;
}

/** Share of the budget spent on random samples before the search narrows down. */
const EXPLORE_SHARE = 0.6;
const SAMPLE_ATTEMPTS = 30;

type Index = number[];
const keyOf = (index: Index) => index.join(',');

export async function searchGrid(input: SearchInput): Promise<SearchOutput> {
  const { grid, maxVariants, allowed, objective, minTrades } = input;
  const sizes = grid.map((values) => values.length);
  const combinations = sizes.reduce((total, size) => total * size, 1);
  const valuesOf = (index: Index) => index.map((position, dim) => grid[dim]![position]!);
  const isAllowed = (index: Index) => allowed(valuesOf(index));

  const results = new Map<string, { index: Index; parts: Parts; score: number }>();
  const skipped = new Set<string>();
  let stopped = false;
  let planned = Math.min(maxVariants, combinations);

  const scoreOf = (parts: Parts) => objectiveValue(objective, parts.search);
  const eligible = (parts: Parts) => parts.search.trades >= minTrades;

  /** Evaluates the indices with limited parallelism; returns false once stopped. */
  const evaluateAll = async (indices: Index[]): Promise<boolean> => {
    let next = 0;
    const lane = async () => {
      while (next < indices.length) {
        // A stop is honoured once there is something to show.
        if (results.size > 0 && input.shouldStop()) {
          stopped = true;
          return;
        }
        const index = indices[next++]!;
        const parts = await input.evaluate(valuesOf(index));
        results.set(keyOf(index), { index, parts, score: scoreOf(parts) });
        input.onProgress(results.size, planned);
      }
    };
    const lanes = Math.max(1, Math.min(input.parallel, indices.length));
    await Promise.all(Array.from({ length: lanes }, lane));
    return !stopped;
  };

  /** Not yet evaluated, not known to be invalid; invalid ones are remembered. */
  const isNew = (index: Index) => {
    const key = keyOf(index);
    if (results.has(key) || skipped.has(key)) return false;
    if (isAllowed(index)) return true;
    skipped.add(key);
    return false;
  };

  if (combinations <= maxVariants) {
    const all = allIndices(sizes).filter(isNew);
    planned = all.length;
    await evaluateAll(all);
  } else {
    const explore = sample(sizes, Math.round(maxVariants * EXPLORE_SHARE), isNew, input.random);
    let running = await evaluateAll(explore);
    const expanded = new Set<string>();
    while (running && results.size < maxVariants) {
      const ranked = rank([...results.values()], eligible);
      const batch: Index[] = [];
      const queued = new Set<string>();
      const room = maxVariants - results.size;
      for (const candidate of ranked) {
        if (batch.length >= room || batch.length >= input.parallel * 2) break;
        const key = keyOf(candidate.index);
        if (expanded.has(key)) continue;
        expanded.add(key);
        for (const neighbour of neighboursOf(candidate.index, sizes)) {
          const neighbourKey = keyOf(neighbour);
          if (batch.length < room && !queued.has(neighbourKey) && isNew(neighbour)) {
            queued.add(neighbourKey);
            batch.push(neighbour);
          }
        }
      }
      if (batch.length === 0) {
        // Every promising variant has been looked around; spend the rest on fresh samples.
        const fresh = sample(sizes, room, isNew, input.random);
        if (fresh.length === 0) break;
        batch.push(...fresh);
      }
      running = await evaluateAll(batch);
    }
    planned = results.size;
  }

  const variants = [...results.values()].map(({ index, parts, score }) => {
    // A neighbour with too few trades proves nothing good, but its losses still count.
    const around = neighboursOf(index, sizes)
      .map((neighbour) => results.get(keyOf(neighbour)))
      .filter((neighbour) => neighbour !== undefined)
      .map((neighbour) =>
        eligible(neighbour.parts) ? neighbour.score : Math.min(neighbour.score, score),
      );
    const stability = (score + around.reduce((sum, value) => sum + value, 0)) / (around.length + 1);
    return {
      values: valuesOf(index),
      search: parts.search,
      check: parts.check,
      score,
      stability,
      neighbours: around.length,
      eligible: eligible(parts),
    };
  });
  return { variants: sortVariants(variants), combinations, stoppedEarly: stopped };
}

/** Best first: eligible before ineligible, then the stable result before the lucky peak. */
export function sortVariants<
  T extends Pick<Variant, 'eligible' | 'stability' | 'score' | 'values'>,
>(variants: T[]): T[] {
  return variants.sort(
    (a, b) =>
      Number(b.eligible) - Number(a.eligible) ||
      b.stability - a.stability ||
      b.score - a.score ||
      byValues(a.values, b.values),
  );
}

/** Equal results keep the same order every time, whichever thread finished first. */
function byValues(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const difference = a[i]! - b[i]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

function rank<T extends { parts: Parts; score: number; index: number[] }>(
  results: T[],
  eligible: (parts: Parts) => boolean,
): T[] {
  return results.sort(
    (a, b) =>
      Number(eligible(b.parts)) - Number(eligible(a.parts)) ||
      b.score - a.score ||
      byValues(a.index, b.index),
  );
}

/** Combinations that differ by one step in exactly one parameter. */
export function neighboursOf(index: Index, sizes: number[]): Index[] {
  const result: Index[] = [];
  index.forEach((position, dim) => {
    for (const delta of [-1, 1]) {
      const moved = position + delta;
      if (moved < 0 || moved >= sizes[dim]!) continue;
      const neighbour = [...index];
      neighbour[dim] = moved;
      result.push(neighbour);
    }
  });
  return result;
}

function allIndices(sizes: number[]): Index[] {
  let result: Index[] = [[]];
  for (const size of sizes) {
    result = result.flatMap((prefix) => Array.from({ length: size }, (_, i) => [...prefix, i]));
  }
  return result;
}

function sample(
  sizes: number[],
  count: number,
  isNew: (index: Index) => boolean,
  random: () => number,
): Index[] {
  const picked = new Map<string, Index>();
  for (let attempt = 0; picked.size < count && attempt < count * SAMPLE_ATTEMPTS; attempt++) {
    const index = sizes.map((size) => Math.floor(random() * size));
    const key = keyOf(index);
    if (!picked.has(key) && isNew(index)) picked.set(key, index);
  }
  return [...picked.values()];
}

/** Small, fast pseudo-random generator; the same seed gives the same search. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
