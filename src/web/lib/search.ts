/** The setup of a settings search, kept in the browser like the test settings. */
import { z } from 'zod';
import {
  MAX_PARAMETERS,
  OBJECTIVES,
  OptimizeRequestSchema,
  PARAMETERS,
  gridSize,
  parameterInfo,
  readValue,
  type OptimizeRequest,
  type ParameterId,
  type SearchParameter,
} from '../../shared/optimize.ts';
import type { Strategy } from '../../shared/strategy.ts';
import type { RunRequest } from '../../shared/types.ts';
import { toFieldIssues, type FieldIssue } from '../../shared/validation.ts';

const STORAGE_KEY = 'shotlab.search';

export type SearchSetup = Omit<OptimizeRequest, 'base'>;

const SetupSchema = z.object({
  parameters: z
    .array(
      z.object({
        id: z.enum(PARAMETERS.map((parameter) => parameter.id) as [ParameterId]),
        min: z.number(),
        max: z.number(),
        step: z.number(),
      }),
    )
    .max(MAX_PARAMETERS),
  objective: z.enum(OBJECTIVES),
  minTrades: z.number(),
  validationPercent: z.number(),
  maxVariants: z.number(),
});

/** Searchable settings that have an effect with these settings. */
export const usableParameters = (strategy: Strategy) =>
  PARAMETERS.filter((parameter) => parameter.unusable(strategy) === null);

/** One significant digit, so that steps look like a person chose them. */
const nice = (value: number) => Number(value.toPrecision(1));
const clean = (value: number) => Number(value.toPrecision(10));

/** Five values around the current one, which is always among them. */
export function suggestedRange(id: ParameterId, strategy: Strategy): SearchParameter {
  const info = parameterInfo(id);
  const current = readValue(strategy, id);
  const fallback = info.unit === 's' ? 2 : 1;
  const step = Math.max(info.minStep, nice((Math.abs(current) || fallback) / 4));
  const below = Math.max(0, Math.min(2, Math.floor((current - info.min) / step + 1e-9)));
  const min = clean(Math.max(info.min, current - below * step));
  const above = Math.max(0, Math.min(4, Math.floor((info.max - min) / step + 1e-9)));
  return { id, min, max: clean(min + above * step), step };
}

export function initialSetup(strategy: Strategy): SearchSetup {
  const wanted: ParameterId[] = ['shot.distance', 'takeProfit.percent'];
  const usable = new Set(usableParameters(strategy).map((parameter) => parameter.id));
  return {
    parameters: wanted.filter((id) => usable.has(id)).map((id) => suggestedRange(id, strategy)),
    objective: 'netProfit',
    minTrades: 10,
    validationPercent: 30,
    maxVariants: 500,
  };
}

export function loadSetup(strategy: Strategy): SearchSetup {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return SetupSchema.parse(JSON.parse(stored));
  } catch {
    // An outdated or damaged setup is replaced by the default.
  }
  return initialSetup(strategy);
}

export function saveSetup(setup: SearchSetup): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(setup));
  } catch {
    // Without storage the setup only lasts until the page is closed.
  }
}

export const toRequest = (base: RunRequest, setup: SearchSetup): OptimizeRequest => ({
  base,
  ...setup,
});

export function validateSearch(request: OptimizeRequest): FieldIssue[] {
  const parsed = OptimizeRequestSchema.safeParse(request);
  return parsed.success ? [] : toFieldIssues(parsed.error);
}

/** How many variants the search will try at most. */
export function plannedVariants(setup: SearchSetup): { combinations: number; tried: number } {
  const combinations = gridSize(setup.parameters);
  return { combinations, tried: Math.min(combinations, setup.maxVariants) };
}
