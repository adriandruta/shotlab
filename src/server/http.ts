import { setTimeout as sleep } from 'node:timers/promises';

export interface LimiterOptions {
  /** Weight that may be spent per window, kept below the exchange's real limit. */
  capacity: number;
  windowMs: number;
  /** Response header with the weight already used in the current window, if any. */
  usedHeader?: string;
}

/** Fixed-window weight limiter that also follows the usage reported by the exchange. */
export class RateLimiter {
  private readonly options: LimiterOptions;
  private window = -1;
  private used = 0;
  private blockedUntil = 0;

  constructor(options: LimiterOptions) {
    this.options = options;
  }

  async take(weight: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      const window = Math.floor(now / this.options.windowMs);
      if (window !== this.window) {
        this.window = window;
        this.used = 0;
      }
      if (now < this.blockedUntil) {
        await sleep(this.blockedUntil - now);
        continue;
      }
      if (this.used + weight <= this.options.capacity || this.used === 0) {
        this.used += weight;
        return;
      }
      await sleep((window + 1) * this.options.windowMs - now + 50);
    }
  }

  observe(headers: Headers): void {
    const { usedHeader, windowMs } = this.options;
    const value = usedHeader ? Number(headers.get(usedHeader)) : 0;
    if (value > 0 && Math.floor(Date.now() / windowMs) === this.window) {
      this.used = Math.max(this.used, value);
    }
  }

  pause(milliseconds: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + milliseconds);
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

interface RequestOptions {
  limiter?: RateLimiter;
  weight?: number;
  method?: 'GET' | 'POST';
  body?: string;
  timeoutMs?: number;
}

const isRetryable = (status: number) => status === 429 || status === 418 || status >= 500;

async function request(url: string, options: RequestOptions): Promise<Response> {
  const { limiter, weight = 1, method = 'GET', body, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(Math.min(20_000, 500 * 2 ** attempt));
    await limiter?.take(weight);
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }),
      });
    } catch (error) {
      lastError = error;
      continue;
    }
    limiter?.observe(response.headers);
    if (response.ok) return response;
    const message = (await response.text().catch(() => '')).slice(0, 200);
    lastError = new HttpError(
      response.status,
      `${new URL(url).host}: ${response.status} ${message}`,
    );
    if (!isRetryable(response.status)) throw lastError;
    if (response.status === 429 || response.status === 418) {
      const retryAfter = Number(response.headers.get('retry-after'));
      limiter?.pause((retryAfter > 0 ? retryAfter : 30) * 1000);
    }
  }
  if (lastError instanceof HttpError) throw lastError;
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`No connection to ${new URL(url).host} (${reason})`);
}

export async function fetchJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const response = await request(url, options);
  return (await response.json()) as T;
}

/** Downloads a file; returns null when it does not exist. */
export async function fetchFile(url: string): Promise<Buffer | null> {
  try {
    const response = await request(url, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

/** Runs `task` for every item with limited parallelism and stops at the first failure. */
export async function forEachLimit<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      const index = next++;
      try {
        await task(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
