import type { OptimizeRecord, OptimizeRequest, OptimizeResult } from '../../shared/optimize.ts';
import type { Strategy } from '../../shared/strategy.ts';
import type {
  CacheInfo,
  ExchangeId,
  Preset,
  RunRecord,
  RunRequest,
  RunResult,
  SymbolInfo,
  TickWindow,
} from '../../shared/types.ts';
import type { FieldIssue } from '../../shared/validation.ts';

export interface TimeOffsetQuery {
  exchange: ExchangeId;
  trades: { symbol: string; time: number; price: number }[];
}

export class ApiError extends Error {
  readonly details: FieldIssue[];
  constructor(message: string, details: FieldIssue[] = []) {
    super(message);
    this.details = details;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
  } catch {
    throw new ApiError('ShotLab is not running. Start it again, then repeat this step.');
  }
  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => null)) as
    (T & { error?: string; details?: FieldIssue[] }) | null;
  if (!response.ok || data === null) {
    if (response.status === 404 && UNKNOWN_ROUTE.test(data?.error ?? '')) {
      // The page comes from disk on every load; the server only reads its code when it starts.
      throw new ApiError(OUTDATED_SERVER);
    }
    throw new ApiError(data?.error ?? `The request failed (${response.status})`, data?.details);
  }
  return data;
}

/** How the server answers a request it has no route for. */
const UNKNOWN_ROUTE = /^Nothing here: /;
export const OUTDATED_SERVER =
  'ShotLab was updated, but the window running it still has the old version. Close the ShotLab window, start it again, then reload this page.';

const id = encodeURIComponent;

export const api = {
  markets: (exchange: ExchangeId) => call<SymbolInfo[]>('GET', `/markets?exchange=${exchange}`),
  availability: (exchange: ExchangeId) =>
    call<{ now: number; until: number }>('GET', `/availability?exchange=${exchange}`),

  runs: () => call<RunRecord[]>('GET', '/runs'),
  startRun: (request: RunRequest) => call<RunRecord>('POST', '/runs', request),
  runResult: (run: string) => call<RunResult>('GET', `/runs/${id(run)}/result`),
  cancelRun: (run: string) => call<RunRecord>('POST', `/runs/${id(run)}/cancel`),
  deleteRun: (run: string) => call<undefined>('DELETE', `/runs/${id(run)}`),
  ticks: (run: string, trade: number) =>
    call<TickWindow>('GET', `/runs/${id(run)}/trades/${trade}/ticks`),
  csvUrl: (run: string) => `/api/runs/${id(run)}/trades.csv`,
  checkTicks: (run: string, row: number) =>
    call<TickWindow>('GET', `/runs/${id(run)}/check/${row}/ticks`),
  timeOffset: (request: TimeOffsetQuery) =>
    call<{ offsetMinutes: number; matched: number; total: number }>(
      'POST',
      '/checks/time-offset',
      request,
    ),

  searches: () => call<OptimizeRecord[]>('GET', '/searches'),
  startSearch: (request: OptimizeRequest) => call<OptimizeRecord>('POST', '/searches', request),
  searchResult: (search: string) => call<OptimizeResult>('GET', `/searches/${id(search)}/result`),
  stopSearch: (search: string) => call<OptimizeRecord>('POST', `/searches/${id(search)}/stop`),
  cancelSearch: (search: string) => call<OptimizeRecord>('POST', `/searches/${id(search)}/cancel`),
  deleteSearch: (search: string) => call<undefined>('DELETE', `/searches/${id(search)}`),

  presets: () => call<Preset[]>('GET', '/presets'),
  createPreset: (strategy: Strategy) => call<Preset>('POST', '/presets', strategy),
  updatePreset: (preset: string, strategy: Strategy) =>
    call<Preset>('PUT', `/presets/${id(preset)}`, strategy),
  deletePreset: (preset: string) => call<undefined>('DELETE', `/presets/${id(preset)}`),

  cache: () => call<CacheInfo>('GET', '/cache'),
  clearCache: () => call<undefined>('DELETE', '/cache'),
};

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
