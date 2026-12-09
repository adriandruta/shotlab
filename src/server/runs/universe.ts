import type { Strategy } from '../../shared/strategy.ts';
import type { SymbolInfo } from '../../shared/types.ts';
import { UserError } from '../errors.ts';

/** Counted one to one; other quote assets cannot be added up in one result. */
const DOLLARS = new Set(['USDT', 'USDC', 'FDUSD', 'USD1', 'TUSD', 'USDE', 'RLUSD', 'USD']);

export interface Universe {
  markets: SymbolInfo[];
  warnings: string[];
}

export function listSymbols(symbols: readonly string[], limit = 8): string {
  const shown = symbols.slice(0, limit).join(', ');
  return symbols.length > limit ? `${shown} and ${symbols.length - limit} more` : shown;
}

/** Applies whitelist, quote assets and blacklist; the blacklist always wins. */
export function selectUniverse(
  settings: Strategy['markets'],
  markets: readonly SymbolInfo[],
  to: number,
): Universe {
  const { whitelist, quoteAssets, blacklist } = settings;
  if (whitelist.length === 0 && quoteAssets.length === 0) {
    throw new UserError('Choose at least one market, or a quote asset such as USDT');
  }
  const warnings: string[] = [];
  const blocked = new Set(blacklist);
  let selected: SymbolInfo[];
  if (whitelist.length > 0) {
    if (quoteAssets.length > 0) {
      warnings.push('Both a whitelist and quote assets are set: only the whitelist was used.');
    }
    const bySymbol = new Map(markets.map((market) => [market.symbol, market]));
    const missing = whitelist.filter((symbol) => !bySymbol.has(symbol));
    if (missing.length > 0) {
      warnings.push(`Not traded on this exchange and left out: ${listSymbols(missing)}.`);
    }
    selected = [...new Set(whitelist)].flatMap((symbol) => bySymbol.get(symbol) ?? []);
  } else {
    const quotes = new Set(quoteAssets);
    selected = markets.filter((market) => quotes.has(market.quote));
  }
  selected = selected.filter((market) => !blocked.has(market.symbol) && market.onboardDate < to);
  if (selected.length === 0) {
    throw new UserError(
      'No market is left after applying the whitelist, quote assets and blacklist',
    );
  }
  const quotes = new Set(selected.map((market) => market.quote));
  if (quotes.size > 1 && [...quotes].some((quote) => !DOLLARS.has(quote))) {
    throw new UserError(
      `These markets are priced in different assets (${[...quotes].sort().join(', ')}). ` +
        'Test each quote asset separately, because order size and profit are counted in it.',
    );
  }
  return { markets: selected, warnings };
}
