import path from 'node:path';
import { z } from 'zod';
import { HOUR, type ExchangeId, type SymbolInfo } from '../../shared/types.ts';
import type { ExchangeAdapter } from '../exchanges/types.ts';
import { readOptional, writeAtomic } from './files.ts';

const TTL = HOUR;

const FileSchema = z.object({
  savedAt: z.number(),
  markets: z.array(
    z.object({
      symbol: z.string(),
      base: z.string(),
      quote: z.string(),
      tickSize: z.number(),
      stepSize: z.number(),
      minQty: z.number(),
      minNotional: z.number(),
      maxLeverage: z.number().nullable(),
      maintenanceRate: z.number(),
      onboardDate: z.number(),
      types: z.array(z.string()),
    }),
  ),
});

/** Trading rules per exchange, refreshed hourly and kept on disk for the worker. */
export class MarketStore {
  private readonly root: string;
  private readonly adapters: Record<ExchangeId, ExchangeAdapter>;
  private readonly pending = new Map<ExchangeId, Promise<SymbolInfo[]>>();

  constructor(root: string, adapters: Record<ExchangeId, ExchangeAdapter>) {
    this.root = root;
    this.adapters = adapters;
  }

  load(exchange: ExchangeId): Promise<SymbolInfo[]> {
    let request = this.pending.get(exchange);
    if (!request) {
      request = this.refresh(exchange).finally(() => this.pending.delete(exchange));
      this.pending.set(exchange, request);
    }
    return request;
  }

  private async refresh(exchange: ExchangeId): Promise<SymbolInfo[]> {
    const file = path.join(this.root, `${exchange}.json`);
    const known = await readMarkets(file);
    if (known && Date.now() - known.savedAt < TTL) return known.markets;
    try {
      const markets = await this.adapters[exchange].loadMarkets();
      markets.sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
      await writeAtomic(file, JSON.stringify({ savedAt: Date.now(), markets }));
      return markets;
    } catch (error) {
      if (known) return known.markets; // Slightly old rules are better than none.
      throw error;
    }
  }
}

async function readMarkets(file: string): Promise<z.infer<typeof FileSchema> | null> {
  const content = await readOptional(file);
  if (!content) return null;
  try {
    return FileSchema.parse(JSON.parse(content.toString('utf8')));
  } catch {
    return null;
  }
}
