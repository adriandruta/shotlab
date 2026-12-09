import { describe, expect, it } from 'vitest';
import {
  PARAMETERS,
  gridValues,
  readValue,
  type PartResult,
  type Variant,
} from '../../src/shared/optimize.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import { defaultExecution } from '../../src/shared/types.ts';
import { shadeOf } from '../../src/web/charts/Heatmap.tsx';
import { verdict } from '../../src/web/features/SearchView.tsx';
import {
  initialSetup,
  plannedVariants,
  suggestedRange,
  toRequest,
  usableParameters,
  validateSearch,
} from '../../src/web/lib/search.ts';

describe('suggested ranges', () => {
  it('contain the current value, stay inside the limits and are valid', () => {
    const strategy = defaultStrategy();
    strategy.stopLoss.enabled = true;
    for (const info of usableParameters(strategy)) {
      const range = suggestedRange(info.id, strategy);
      const values = gridValues(range);
      const current = readValue(strategy, info.id);
      expect(range.min, info.id).toBeGreaterThanOrEqual(info.min);
      expect(range.max, info.id).toBeLessThanOrEqual(info.max);
      expect(values.length, info.id).toBeGreaterThan(1);
      expect(values.length, info.id).toBeLessThanOrEqual(5);
      if (current >= info.min) {
        expect(
          values.some((value) => Math.abs(value - current) < 1e-9),
          info.id,
        ).toBe(true);
      }
    }
  });

  it('start at the lowest allowed value when the current one is near it', () => {
    const strategy = defaultStrategy();
    strategy.shot.distance = 0.1;
    const range = suggestedRange('shot.distance', strategy);
    expect(range.min).toBeGreaterThanOrEqual(PARAMETERS[0]!.min);
    expect(gridValues(range)).toContain(0.1);
  });
});

describe('the first setup', () => {
  it('searches distance and take profit and is a valid request', () => {
    const strategy = defaultStrategy();
    const setup = initialSetup(strategy);
    expect(setup.parameters.map((parameter) => parameter.id)).toEqual([
      'shot.distance',
      'takeProfit.percent',
    ]);
    expect(plannedVariants(setup)).toEqual({ combinations: 25, tried: 25 });
    const base = {
      exchange: 'binance-usdm' as const,
      range: { type: 'last' as const, minutes: 60 },
      strategy,
      execution: defaultExecution(),
      smartDownload: true,
      bybitRecent: 'binance' as const,
    };
    expect(validateSearch(toRequest(base, setup))).toEqual([]);
    expect(plannedVariants({ ...setup, maxVariants: 10 })).toEqual({ combinations: 25, tried: 10 });
  });
});

describe('heatmap shades', () => {
  it('are red below the midpoint, blue above and neutral at it', () => {
    expect(shadeOf(0, 0, -10, 10)).toBe(0);
    expect(shadeOf(10, 0, -10, 10)).toBe(5);
    expect(shadeOf(0.1, 0, -10, 10)).toBe(1);
    expect(shadeOf(-10, 0, -10, 10)).toBe(-5);
    expect(shadeOf(-4, 0, -10, 0)).toBe(-2);
    expect(shadeOf(1.5, 1, 0, 3)).toBe(2);
  });
});

describe('the verdict on a variant', () => {
  const part = (netProfit: number, trades: number): PartResult => ({
    trades,
    wins: netProfit > 0 ? trades : 0,
    netProfit,
    grossProfit: Math.max(0, netProfit),
    grossLoss: Math.max(0, -netProfit),
    maxDrawdown: 0,
  });
  const variant = (search: PartResult, check: PartResult | null, eligible = true): Variant => ({
    values: [1],
    search,
    check,
    score: search.netProfit,
    stability: search.netProfit,
    neighbours: 0,
    eligible,
  });
  const baseline = variant(part(-1, 3), part(-1, 2));
  const context = { isBest: true, minTrades: 10, profitableTooFew: 0 };

  it('explains when the best qualifying variant lost and others had too few trades', () => {
    const best = variant(part(-4.75, 27), part(-0.1, 5));
    const judged = verdict(best, baseline, { ...context, profitableTooFew: 5 })!;
    expect(judged.tone).toBe('bad');
    expect(judged.title).toBe('No variant with at least 10 trades made money');
    expect(judged.text).toContain('the least bad one, not a recommendation');
    expect(judged.text).toContain('5 variants made money, but with fewer than 10 trades');
    expect(verdict(best, baseline, { ...context, profitableTooFew: 1 })!.text).toContain(
      'One variant made money',
    );
    expect(verdict(best, baseline, context)!.text).toContain('Try other settings');
  });

  it('says why a chosen variant cannot win, or that it lost', () => {
    const lucky = variant(part(0.5, 7), part(0.5, 2), false);
    const judged = verdict(lucky, baseline, { ...context, isBest: false })!;
    expect(judged.title).toBe('Too few trades to count');
    expect(judged.text).toContain('7 trades in the searched part');
    const loser = variant(part(-2, 20), null);
    expect(verdict(loser, baseline, { ...context, isBest: false })!.title).toBe('Lost money');
  });

  it('judges a profitable winner by the check part', () => {
    const titleOf = (check: PartResult | null) =>
      verdict(variant(part(5, 20), check), baseline, context)?.title;
    expect(titleOf(part(2, 4))).toBe('Held up in the check');
    expect(titleOf(part(-2, 4))).toBe('Did not hold up');
    expect(titleOf(part(0, 0))).toBe('Not checked');
    expect(titleOf(null)).toBeUndefined();
    expect(
      verdict(variant(part(5, 20), part(0.5, 4)), variant(part(1, 9), part(3, 4)), context)!.title,
    ).toBe('Held up, but not better');
  });
});
