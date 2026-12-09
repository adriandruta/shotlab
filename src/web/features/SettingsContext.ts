import { createContext, useContext } from 'react';
import type { RunRequest, SymbolInfo } from '../../shared/types.ts';

export interface Settings {
  draft: RunRequest;
  /** Changes a copy of the settings: update((d) => { d.strategy.shot.distance = 2; }) */
  update: (change: (draft: RunRequest) => void) => void;
  /** Markets of the selected exchange; empty while loading. */
  markets: SymbolInfo[];
}

export const SettingsContext = createContext<Settings | null>(null);

export function useSettings(): Settings {
  const settings = useContext(SettingsContext);
  if (!settings) throw new Error('SettingsContext is missing');
  return settings;
}

/** The asset in which order size and profit are counted. */
export function quoteOf(draft: RunRequest, markets: SymbolInfo[]): string {
  const { whitelist, quoteAssets } = draft.strategy.markets;
  const first = markets.find((market) => market.symbol === whitelist[0]);
  return first?.quote ?? (whitelist.length === 0 ? quoteAssets[0] : undefined) ?? 'USDT';
}
