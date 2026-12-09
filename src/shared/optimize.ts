/**
 * The settings search: which settings can be varied, what a search request looks like and what
 * it returns. Shared by the server, which runs the search, and the interface, which sets it up.
 */
import { z } from 'zod';
import { StrategySchema, type Strategy } from './strategy.ts';
import { DAY, RunRequestSchema, type RunProgress, type RunStatus } from './types.ts';

export interface ParameterInfo {
  id: string;
  label: string;
  unit: '%' | 's';
  /** Inclusive limits that the strategy schema accepts. */
  min: number;
  max: number;
  /** The smallest step the search may use. */
  minStep: number;
  /** Why the setting has no effect with the current settings, or null if it can be searched. */
  unusable: (strategy: Strategy) => string | null;
}

const always = () => null;
const needsTakeProfit = (s: Strategy) => (s.takeProfit.enabled ? null : 'Take profit is off');
const needsAutoPriceDown = (s: Strategy) =>
  needsTakeProfit(s) ?? (s.takeProfit.autoPriceDown.enabled ? null : 'Auto price down is off');
const needsStop = (s: Strategy) => (s.stopLoss.enabled ? null : 'Stop loss is off');
const needsTrailing = (s: Strategy) =>
  needsStop(s) ?? (s.stopLoss.trailing.enabled ? null : 'Trailing stop is off');
const needsSecondStop = (s: Strategy) =>
  needsStop(s) ?? (s.stopLoss.second.enabled ? null : 'Second stop is off');

/**
 * Only settings that change how orders and positions are handled. Filters and markets also decide
 * which data has to be loaded, so they stay fixed during a search.
 */
export const PARAMETERS = [
  {
    id: 'shot.distance',
    label: 'Distance',
    unit: '%',
    min: -50,
    max: 90,
    minStep: 0.001,
    unusable: always,
  },
  {
    id: 'shot.buffer',
    label: 'Buffer',
    unit: '%',
    min: 0.001,
    max: 50,
    minStep: 0.001,
    unusable: always,
  },
  {
    id: 'shot.followPriceDelay',
    label: 'Follow price delay',
    unit: 's',
    min: 0,
    max: 3600,
    minStep: 0.01,
    unusable: always,
  },
  {
    id: 'shot.replaceDelay',
    label: 'Replace delay',
    unit: 's',
    min: 0,
    max: 3600,
    minStep: 0.01,
    unusable: always,
  },
  {
    id: 'takeProfit.percent',
    label: 'Take profit',
    unit: '%',
    min: -50,
    max: 500,
    minStep: 0.001,
    unusable: needsTakeProfit,
  },
  {
    id: 'takeProfit.autoPriceDown.timer',
    label: 'Auto price down, every',
    unit: 's',
    min: 0.01,
    max: 3600,
    minStep: 0.01,
    unusable: needsAutoPriceDown,
  },
  {
    id: 'takeProfit.autoPriceDown.step',
    label: 'Auto price down, lower by',
    unit: '%',
    min: 0.001,
    max: 500,
    minStep: 0.001,
    unusable: needsAutoPriceDown,
  },
  {
    id: 'takeProfit.autoPriceDown.limit',
    label: 'Auto price down, not below',
    unit: '%',
    min: -50,
    max: 500,
    minStep: 0.001,
    unusable: needsAutoPriceDown,
  },
  {
    id: 'stopLoss.percent',
    label: 'Stop loss',
    unit: '%',
    min: -50,
    max: 100,
    minStep: 0.001,
    unusable: needsStop,
  },
  {
    id: 'stopLoss.delay',
    label: 'Stop activation delay',
    unit: 's',
    min: 0,
    max: 3600,
    minStep: 0.01,
    unusable: needsStop,
  },
  {
    id: 'stopLoss.trailing.spread',
    label: 'Trailing spread',
    unit: '%',
    min: 0,
    max: 100,
    minStep: 0.001,
    unusable: needsTrailing,
  },
  {
    id: 'stopLoss.second.trigger',
    label: 'Second stop, trigger at profit',
    unit: '%',
    min: 0,
    max: 500,
    minStep: 0.001,
    unusable: needsSecondStop,
  },
  {
    id: 'stopLoss.second.percent',
    label: 'Second stop, distance from trigger',
    unit: '%',
    min: -50,
    max: 500,
    minStep: 0.001,
    unusable: needsSecondStop,
  },
] as const satisfies readonly ParameterInfo[];

export type ParameterId = (typeof PARAMETERS)[number]['id'];
const PARAMETER_IDS = PARAMETERS.map((parameter) => parameter.id) as [
  ParameterId,
  ...ParameterId[],
];

export const parameterInfo = (id: ParameterId): ParameterInfo =>
  PARAMETERS.find((parameter) => parameter.id === id)!;

export const MAX_PARAMETERS = 4;
export const MAX_VALUES = 40;
export const MAX_SEARCH_MARKETS = 10;
export const MAX_SEARCH_DAYS = 14;
export const OBJECTIVES = ['netProfit', 'profitFactor', 'expectancy'] as const;
export type Objective = (typeof OBJECTIVES)[number];

/** Float steps such as 0.1 must not produce 0.30000000000000004. */
const tidy = (value: number) => Number(value.toPrecision(10));

/** The values a parameter takes in the search, from min to max in steps. */
export function gridValues({ min, max, step }: { min: number; max: number; step: number }) {
  if (!(step > 0) || !(max >= min)) return [min];
  const count = Math.min(Math.floor((max - min) / step + 1e-9) + 1, 100_000);
  return Array.from({ length: Math.max(1, count) }, (_, i) => tidy(min + i * step));
}

export const SearchParameterSchema = z
  .object({
    id: z.enum(PARAMETER_IDS),
    min: z.number().finite(),
    max: z.number().finite(),
    step: z.number().finite().positive('Must be more than 0'),
  })
  .superRefine((value, context) => {
    const info = parameterInfo(value.id);
    const fail = (path: 'min' | 'max' | 'step', message: string) =>
      context.addIssue({ code: 'custom', path: [path], message });
    if (value.min < info.min) fail('min', `At least ${info.min}`);
    if (value.max > info.max) fail('max', `At most ${info.max}`);
    if (value.max < value.min) fail('max', 'Must not be smaller than “from”');
    if (value.step > 0 && value.step < info.minStep) fail('step', `At least ${info.minStep}`);
    const count = gridValues(value).length;
    if (count > MAX_VALUES)
      fail('step', `Gives ${count} values; at most ${MAX_VALUES} are allowed`);
  });
export type SearchParameter = z.infer<typeof SearchParameterSchema>;

export const OptimizeRequestSchema = z
  .object({
    /** The settings, period and markets to start from; only the parameters below change. */
    base: RunRequestSchema,
    parameters: z
      .array(SearchParameterSchema)
      .min(1, 'Choose at least one setting to search')
      .max(MAX_PARAMETERS, `At most ${MAX_PARAMETERS} settings can be searched at once`),
    objective: z.enum(OBJECTIVES),
    /** Variants with fewer trades in the search part are not eligible as the best. */
    minTrades: z.number().int().min(1).max(10_000),
    /** The last part of the period, kept back to check the winner; 0 turns the check off. */
    validationPercent: z.number().int().min(0).max(50),
    maxVariants: z.number().int().min(10).max(2000),
  })
  .superRefine((value, context) => {
    const ids = value.parameters.map((parameter) => parameter.id);
    ids.forEach((id, index) => {
      if (ids.indexOf(id) !== index) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'id'],
          message: 'This setting is already in the search',
        });
      }
      const reason = parameterInfo(id).unusable(value.base.strategy);
      if (reason) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', index, 'id'],
          message: `${reason}, so this setting changes nothing`,
        });
      }
    });
    const { range } = value.base;
    const days = range.type === 'last' ? range.minutes / 1440 : (range.to - range.from) / DAY;
    if (days > MAX_SEARCH_DAYS) {
      context.addIssue({
        code: 'custom',
        path: ['base', 'range'],
        message: `A search can cover at most ${MAX_SEARCH_DAYS} days`,
      });
    }
  });
export type OptimizeRequest = z.infer<typeof OptimizeRequestSchema>;

/** Number of combinations of all parameter values. */
export const gridSize = (parameters: readonly SearchParameter[]) =>
  parameters.reduce((total, parameter) => total * gridValues(parameter).length, 1);

// --- applying values ---------------------------------------------------------------------------

/** A copy of the strategy with the given values; settings that depend on each other stay valid. */
export function applyValues(
  strategy: Strategy,
  ids: readonly ParameterId[],
  values: readonly number[],
): Strategy {
  const next = structuredClone(strategy);
  ids.forEach((id, index) => {
    const parts = id.split('.');
    let target = next as unknown as Record<string, unknown>;
    for (const part of parts.slice(0, -1)) target = target[part] as Record<string, unknown>;
    target[parts.at(-1)!] = values[index]!;
  });
  return next;
}

/** Whether the strategy with these values is one MoonTrader would accept. */
export const isValidStrategy = (strategy: Strategy) => StrategySchema.safeParse(strategy).success;

export const readValue = (strategy: Strategy, id: ParameterId): number => {
  let value: unknown = strategy;
  for (const part of id.split('.')) value = (value as Record<string, unknown>)[part];
  return value as number;
};

// --- results -----------------------------------------------------------------------------------

/** What counts about one part of the period. */
export interface PartResult {
  trades: number;
  wins: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  maxDrawdown: number;
}

export interface Variant {
  /** One value per searched parameter, in the order of the request. */
  values: number[];
  /** The part of the period the search may look at. */
  search: PartResult;
  /** The part kept back to check the result; null when no part was kept back. */
  check: PartResult | null;
  /** The chosen objective on the search part. */
  score: number;
  /** Average score of this variant and its direct neighbours, which shows how stable it is. */
  stability: number;
  /** Number of evaluated neighbours that went into the stability. */
  neighbours: number;
  /** Enough trades to be chosen as the best. */
  eligible: boolean;
}

export interface OptimizeResult {
  /** Values of each parameter, in the order of the request. */
  grid: number[][];
  /** The first minute of the part that was kept back; equals the end without a check. */
  splitAt: number;
  /** The settings the search started from, for comparison. */
  baseline: Variant;
  /** Every evaluated combination, best first. */
  variants: Variant[];
  combinations: number;
  /** True when the search was stopped before it had used its budget. */
  stoppedEarly: boolean;
  elapsedMs: number;
  workers: number;
  warnings: string[];
}

export interface OptimizeRecord {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: RunStatus;
  from: number;
  to: number;
  request: OptimizeRequest;
  progress: RunProgress;
  /** The best variant and the starting settings, once the search has finished. */
  best: Variant | null;
  baseline: Variant | null;
  error: string | null;
}

// --- scoring -----------------------------------------------------------------------------------

/** Profit factors are capped, so that a variant without losses cannot win by infinity. */
const MAX_PROFIT_FACTOR = 20;

export function objectiveValue(objective: Objective, part: PartResult): number {
  switch (objective) {
    case 'netProfit':
      return part.netProfit;
    case 'expectancy':
      return part.trades > 0 ? part.netProfit / part.trades : 0;
    case 'profitFactor':
      if (part.grossLoss > 0) return Math.min(MAX_PROFIT_FACTOR, part.grossProfit / part.grossLoss);
      return part.grossProfit > 0 ? MAX_PROFIT_FACTOR : 0;
  }
}

export const OBJECTIVE_LABELS: Record<Objective, string> = {
  netProfit: 'Net profit',
  profitFactor: 'Profit factor',
  expectancy: 'Profit per trade',
};
