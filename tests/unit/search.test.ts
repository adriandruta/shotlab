import { describe, expect, it } from 'vitest';
import { neighboursOf, searchGrid, seededRandom, type Parts } from '../../src/engine/search.ts';
import {
  OptimizeRequestSchema,
  applyValues,
  gridSize,
  gridValues,
  isValidStrategy,
  objectiveValue,
  readValue,
  type OptimizeRequest,
  type PartResult,
} from '../../src/shared/optimize.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import { DAY, defaultExecution } from '../../src/shared/types.ts';

const part = (netProfit: number, trades = 10): PartResult => ({
  trades,
  wins: netProfit > 0 ? trades : 0,
  netProfit,
  grossProfit: Math.max(0, netProfit),
  grossLoss: Math.max(0, -netProfit),
  maxDrawdown: 0,
});
const parts = (netProfit: number, trades = 10): Parts => ({
  search: part(netProfit, trades),
  check: null,
});

type Landscape = (values: number[]) => Parts;

async function search(
  landscape: Landscape,
  grid: number[][],
  options: Partial<Parameters<typeof searchGrid>[0]> = {},
) {
  const evaluated: number[][] = [];
  const result = await searchGrid({
    grid,
    objective: 'netProfit',
    minTrades: 1,
    maxVariants: 1000,
    parallel: 4,
    allowed: () => true,
    evaluate: async (values) => {
      evaluated.push(values);
      return landscape(values);
    },
    shouldStop: () => false,
    onProgress: () => undefined,
    random: seededRandom(7),
    ...options,
  });
  return { ...result, evaluated };
}

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** A smooth hill with its top at (12, 30). */
const hill: Landscape = ([x, y]) => parts(100 - (x! - 12) ** 2 - (y! - 30) ** 2);

describe('the grid', () => {
  it('steps from min to max without rounding noise', () => {
    expect(gridValues({ min: 0.1, max: 0.5, step: 0.1 })).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(gridValues({ min: 1, max: 2, step: 0.3 })).toEqual([1, 1.3, 1.6, 1.9]);
    expect(gridValues({ min: 2, max: 2, step: 1 })).toEqual([2]);
    expect(
      gridSize([
        { id: 'shot.distance', min: 1, max: 2, step: 0.5 },
        { id: 'shot.buffer', min: 0.1, max: 0.4, step: 0.1 },
      ]),
    ).toBe(12);
  });

  it('knows the neighbours of a combination', () => {
    expect(neighboursOf([0, 1], [3, 3])).toEqual([
      [1, 1],
      [0, 0],
      [0, 2],
    ]);
  });
});

describe('the search', () => {
  it('tries every combination of a small grid exactly once', async () => {
    const { variants, evaluated, combinations, stoppedEarly } = await search(hill, [
      range(5),
      range(4),
    ]);
    expect(combinations).toBe(20);
    expect(evaluated).toHaveLength(20);
    expect(new Set(evaluated.map(String)).size).toBe(20);
    expect(variants).toHaveLength(20);
    expect(stoppedEarly).toBe(false);
  });

  it('finds the top of a large grid within its budget', async () => {
    const { variants, evaluated, combinations } = await search(hill, [range(40), range(40)], {
      maxVariants: 200,
    });
    expect(combinations).toBe(1600);
    expect(evaluated.length).toBeLessThanOrEqual(200);
    expect(new Set(evaluated.map(String)).size).toBe(evaluated.length);
    expect(variants[0]!.values).toEqual([12, 30]);
  });

  it('is repeatable', async () => {
    const first = await search(hill, [range(40), range(40)], { maxVariants: 100 });
    const second = await search(hill, [range(40), range(40)], { maxVariants: 100 });
    expect(second.evaluated).toEqual(first.evaluated);
  });

  it('gives the same order whichever thread finishes first', async () => {
    // Flat terraces: many variants share a score, and the answers arrive in random order.
    const terraces: Landscape = ([x, y]) => parts(Math.floor(x! / 8) + Math.floor(y! / 8));
    const run = () =>
      search(terraces, [range(40), range(40)], {
        maxVariants: 120,
        evaluate: async (values) => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
          return terraces(values);
        },
      });
    const first = await run();
    const second = await run();
    expect(second.variants.map((variant) => variant.values)).toEqual(
      first.variants.map((variant) => variant.values),
    );
  });

  it('prefers a stable area to a lucky single peak', async () => {
    // A spike of 50 at (2, 2), surrounded by losses; a broad plateau of 30 around (7, 7).
    const landscape: Landscape = ([x, y]) => {
      if (x === 2 && y === 2) return parts(50);
      if (Math.abs(x! - 2) + Math.abs(y! - 2) === 1) return parts(-20);
      return parts(Math.abs(x! - 7) <= 1 && Math.abs(y! - 7) <= 1 ? 30 : 0);
    };
    const { variants } = await search(landscape, [range(10), range(10)]);
    const best = variants[0]!;
    expect(best.values).toEqual([7, 7]);
    expect(best.stability).toBe(30);
    expect(best.neighbours).toBe(4);
    const spike = variants.find((variant) => variant.values.join() === '2,2')!;
    expect(spike.score).toBe(50);
    expect(spike.stability).toBeLessThan(best.stability);
  });

  it('only lets variants with enough trades win', async () => {
    const landscape: Landscape = ([x]) => (x === 0 ? parts(500, 2) : parts(x!, 20));
    const { variants } = await search(landscape, [range(5)], { minTrades: 10 });
    expect(variants[0]!.values).toEqual([4]);
    expect(variants.at(-1)).toMatchObject({ values: [0], eligible: false });
  });

  it('skips combinations that are not allowed, without counting them', async () => {
    const { evaluated } = await search(hill, [range(4), range(4)], {
      allowed: ([x, y]) => x! <= y!,
    });
    expect(evaluated).toHaveLength(10);
    expect(evaluated.every(([x, y]) => x! <= y!)).toBe(true);
  });

  it('stops when asked and keeps what it has', async () => {
    let calls = 0;
    const { variants, stoppedEarly } = await search(
      (values) => {
        calls++;
        return hill(values);
      },
      [range(40), range(40)],
      { maxVariants: 500, parallel: 2, shouldStop: () => calls >= 30 },
    );
    expect(stoppedEarly).toBe(true);
    expect(variants.length).toBeGreaterThanOrEqual(30);
    expect(variants.length).toBeLessThan(40);
  });

  it('finishes at least the first variants when stopped at once', async () => {
    const { variants, stoppedEarly } = await search(hill, [range(40), range(40)], {
      maxVariants: 500,
      shouldStop: () => true,
    });
    expect(stoppedEarly).toBe(true);
    expect(variants.length).toBeGreaterThan(0);
    expect(variants.length).toBeLessThanOrEqual(4);
  });

  it('reports progress up to the planned number', async () => {
    const seen: [number, number][] = [];
    await search(hill, [range(3), range(3)], {
      onProgress: (done, total) => seen.push([done, total]),
    });
    expect(seen.at(-1)).toEqual([9, 9]);
  });
});

describe('objectives', () => {
  it('scores profit, profit per trade and a capped profit factor', () => {
    const value = { ...part(30, 6), grossProfit: 50, grossLoss: 20 };
    expect(objectiveValue('netProfit', value)).toBe(30);
    expect(objectiveValue('expectancy', value)).toBe(5);
    expect(objectiveValue('profitFactor', value)).toBe(2.5);
    expect(objectiveValue('profitFactor', { ...value, grossLoss: 0 })).toBe(20);
    expect(objectiveValue('profitFactor', part(0, 0))).toBe(0);
    expect(objectiveValue('expectancy', part(0, 0))).toBe(0);
  });
});

describe('search requests', () => {
  const request = (change: (value: OptimizeRequest) => void = () => undefined) => {
    const value: OptimizeRequest = {
      base: {
        exchange: 'binance-usdm',
        range: { type: 'last', minutes: 60 },
        strategy: defaultStrategy(),
        execution: defaultExecution(),
        smartDownload: true,
        bybitRecent: 'binance',
      },
      parameters: [{ id: 'shot.distance', min: 0.5, max: 2, step: 0.25 }],
      objective: 'netProfit',
      minTrades: 5,
      validationPercent: 30,
      maxVariants: 200,
    };
    change(value);
    return value;
  };
  const problems = (value: OptimizeRequest) => {
    const parsed = OptimizeRequestSchema.safeParse(value);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
  };

  it('accepts a normal request', () => {
    expect(problems(request())).toEqual([]);
  });

  it('rejects ranges outside of what MoonTrader accepts and too fine steps', () => {
    const wrong = request((value) => {
      value.parameters = [{ id: 'shot.buffer', min: 0, max: 60, step: 0.0001 }];
    });
    expect(problems(wrong)).toEqual(
      expect.arrayContaining(['At least 0.001', 'At most 50', expect.stringContaining('values')]),
    );
    const backwards = request((value) => {
      value.parameters = [{ id: 'shot.distance', min: 2, max: 1, step: 0.1 }];
    });
    expect(problems(backwards)).toContain('Must not be smaller than “from”');
  });

  it('rejects doubled settings, settings without effect and too long periods', () => {
    const doubled = request((value) => {
      value.parameters.push({ id: 'shot.distance', min: 1, max: 2, step: 0.5 });
    });
    expect(problems(doubled)).toContain('This setting is already in the search');
    const noTrailing = request((value) => {
      value.parameters = [{ id: 'stopLoss.trailing.spread', min: 0.1, max: 0.5, step: 0.1 }];
    });
    expect(problems(noTrailing)).toContain('Trailing stop is off, so this setting changes nothing');
    const long = request((value) => {
      value.base.range = { type: 'custom', from: 0, to: 15 * DAY };
    });
    expect(problems(long)).toContain('A search can cover at most 14 days');
    expect(problems(request((value) => (value.parameters = [])))).toContain(
      'Choose at least one setting to search',
    );
  });

  it('applies values to a copy of the settings', () => {
    const strategy = defaultStrategy();
    const changed = applyValues(strategy, ['shot.distance', 'stopLoss.delay'], [2.5, 3]);
    expect(readValue(changed, 'shot.distance')).toBe(2.5);
    expect(changed.stopLoss.delay).toBe(3);
    expect(strategy.shot.distance).not.toBe(2.5);
    expect(isValidStrategy(changed)).toBe(true);
    expect(isValidStrategy(applyValues(strategy, ['shot.buffer'], [0]))).toBe(false);
  });
});
