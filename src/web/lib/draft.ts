import { defaultStrategy } from '../../shared/strategy.ts';
import {
  RunRequestSchema,
  defaultExecution,
  type ExchangeId,
  type RunRequest,
} from '../../shared/types.ts';
import { toFieldIssues, type FieldIssue } from '../../shared/validation.ts';

const STORAGE_KEY = 'shotlab.draft.v1';

export function initialDraft(): RunRequest {
  const strategy = defaultStrategy();
  strategy.markets.whitelist = ['SOLUSDT', 'DOGEUSDT', 'SUIUSDT'];
  return {
    exchange: 'binance-usdm',
    range: { type: 'last', minutes: 60 },
    strategy,
    execution: defaultExecution(),
    smartDownload: true,
    bybitRecent: 'binance',
  };
}

export function loadDraft(): RunRequest {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? RunRequestSchema.safeParse(JSON.parse(stored)) : null;
    return parsed?.success ? parsed.data : initialDraft();
  } catch {
    return initialDraft();
  }
}

/** Only complete settings are kept, so a half-typed number never destroys a saved draft. */
export function saveDraft(draft: RunRequest): void {
  if (!RunRequestSchema.safeParse(draft).success) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Private windows may refuse storage; the app works without it.
  }
}

export function validateDraft(draft: RunRequest): FieldIssue[] {
  const result = RunRequestSchema.safeParse(draft);
  const issues = result.success ? [] : toFieldIssues(result.error);
  const { whitelist, quoteAssets } = draft.strategy.markets;
  if (whitelist.length === 0 && quoteAssets.length === 0) {
    issues.push({ path: 'strategy.markets', message: 'Choose markets or a quote asset' });
  }
  return issues;
}

/** Fees and leverage follow the exchange, but only where the trader has not changed them. */
export function switchExchange(draft: RunRequest, exchange: ExchangeId): void {
  const before = defaultExecution(draft.exchange);
  const after = defaultExecution(exchange);
  for (const key of ['makerFee', 'takerFee', 'leverage'] as const) {
    if (draft.execution[key] === before[key]) draft.execution[key] = after[key];
  }
  draft.exchange = exchange;
  if (exchange === 'binance-spot') draft.strategy.order.side = 'buy';
}
