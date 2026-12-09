import { gunzipSync } from 'node:zlib';
import type { FundingPoint } from '../../engine/types.ts';
import { DAY, MINUTE, type SymbolInfo } from '../../shared/types.ts';
import { RateLimiter, fetchFile, fetchJson, forEachLimit } from '../http.ts';
import { parseCsv, parseDecimal } from './csv.ts';
import { TradeColumns, type CandleKind, type CandleRow, type ExchangeAdapter } from './types.ts';

const API = 'https://api.bybit.com/v5/market';
const ARCHIVE = 'https://public.bybit.com/trading';
const PAGE = 1000;
const SELL_LETTER = 'S'.charCodeAt(0);
const AVAILABILITY_TTL = 10 * MINUTE;

// The real limit is 600 requests per five seconds.
const limiter = new RateLimiter({ capacity: 200, windowMs: 5000 });

interface Envelope<T> {
  retCode: number;
  retMsg: string;
  result: T;
}

interface Instrument {
  symbol: string;
  contractType: string;
  status: string;
  baseCoin: string;
  quoteCoin: string;
  symbolType: string;
  launchTime: string;
  leverageFilter: { maxLeverage: string };
  priceFilter: { tickSize: string };
  lotSizeFilter: { minOrderQty: string; qtyStep: string; minNotionalValue?: string };
}

async function get<T>(path: string, query: Record<string, string | number>): Promise<T> {
  const search = new URLSearchParams({ category: 'linear' });
  for (const [key, value] of Object.entries(query)) search.set(key, String(value));
  const response = await fetchJson<Envelope<T>>(`${API}/${path}?${search}`, { limiter });
  if (response.retCode !== 0) throw new Error(`Bybit: ${response.retMsg}`);
  return response.result;
}

let availability: { until: number; checkedAt: number } | null = null;

export const bybitLinear: ExchangeAdapter = {
  id: 'bybit-linear',

  async loadMarkets(): Promise<SymbolInfo[]> {
    const markets: SymbolInfo[] = [];
    let cursor = '';
    do {
      const page = await get<{ list: Instrument[]; nextPageCursor: string }>('instruments-info', {
        limit: PAGE,
        ...(cursor ? { cursor } : {}),
      });
      for (const item of page.list) {
        if (item.status !== 'Trading' || item.contractType !== 'LinearPerpetual') continue;
        const maxLeverage = Number(item.leverageFilter.maxLeverage);
        markets.push({
          symbol: item.symbol,
          base: item.baseCoin,
          quote: item.quoteCoin,
          tickSize: Number(item.priceFilter.tickSize),
          stepSize: Number(item.lotSizeFilter.qtyStep),
          minQty: Number(item.lotSizeFilter.minOrderQty),
          minNotional: Number(item.lotSizeFilter.minNotionalValue ?? 5),
          maxLeverage,
          // Bybit's first risk tier asks for half of the initial margin as maintenance.
          maintenanceRate: 0.5 / maxLeverage,
          onboardDate: Number(item.launchTime),
          types: item.symbolType ? [item.symbolType] : [],
        });
      }
      cursor = page.nextPageCursor;
    } while (cursor);
    return markets;
  },

  async fetchPrices(): Promise<Map<string, number>> {
    const { list } = await get<{ list: { symbol: string; lastPrice: string }[] }>('tickers', {});
    return new Map(list.map((row) => [row.symbol, Number(row.lastPrice)]));
  },

  async fetchCandles(
    symbol: string,
    from: number,
    to: number,
    kind: CandleKind,
  ): Promise<CandleRow[]> {
    const path = kind === 'mark' ? 'mark-price-kline' : 'kline';
    const rows: CandleRow[] = [];
    for (let start = from; start < to; start += PAGE * MINUTE) {
      const end = Math.min(to, start + PAGE * MINUTE) - 1;
      const page = await get<{ list: string[][] }>(path, {
        symbol,
        interval: '1',
        start,
        end,
        limit: PAGE,
      });
      // Newest first.
      for (const row of page.list.reverse()) {
        rows.push([
          Number(row[0]),
          Number(row[1]),
          Number(row[2]),
          Number(row[3]),
          Number(row[4]),
          Number(row[6] ?? 0),
          0,
        ]);
      }
    }
    return rows;
  },

  async fetchFunding(
    symbols: string[],
    from: number,
    to: number,
  ): Promise<Map<string, FundingPoint[]>> {
    const result = new Map<string, FundingPoint[]>();
    await forEachLimit(symbols, 10, async (symbol) => {
      const points: FundingPoint[] = [];
      let end = to;
      for (;;) {
        const page = await get<{ list: { fundingRate: string; fundingRateTimestamp: string }[] }>(
          'funding/history',
          { symbol, startTime: from, endTime: end, limit: 200 },
        );
        for (const row of page.list) {
          points.push({
            time: Number(row.fundingRateTimestamp),
            rate: Number(row.fundingRate) * 100,
          });
        }
        if (page.list.length < 200) break;
        end = points.at(-1)!.time - 1;
      }
      result.set(
        symbol,
        points.sort((a, b) => a.time - b.time),
      );
    });
    const tickers = await get<{
      list: { symbol: string; fundingRate: string; nextFundingTime: string }[];
    }>('tickers', {});
    for (const row of tickers.list) {
      const points = result.get(row.symbol);
      const time = Number(row.nextFundingTime);
      if (points && time > (points.at(-1)?.time ?? 0)) {
        points.push({ time, rate: Number(row.fundingRate) * 100 });
      }
    }
    return result;
  },

  fetchTrades: null,

  async fetchTradeDay(symbol: string, dayStart: number): Promise<TradeColumns | null> {
    const day = new Date(dayStart).toISOString().slice(0, 10);
    const archive = await fetchFile(`${ARCHIVE}/${symbol}/${symbol}${day}.csv.gz`);
    if (!archive) return null;
    const csv = gunzipSync(archive);
    const columns = new TradeColumns(Math.ceil(csv.length / 90) + 16);
    // timestamp in seconds, symbol, side of the aggressor, size, price, ...
    parseCsv(csv, (starts, ends) => {
      columns.push(
        Math.floor(parseDecimal(csv, starts[0]!, ends[0]!) * 1000 + 1e-3),
        parseDecimal(csv, starts[4]!, ends[4]!),
        parseDecimal(csv, starts[3]!, ends[3]!),
        csv[starts[2]!] === SELL_LETTER,
      );
    });
    return columns;
  },

  /** A finished UTC day appears in the archive a little over an hour later, so it is probed. */
  async tradesAvailableUntil(now: number): Promise<number> {
    if (availability && now - availability.checkedAt < AVAILABILITY_TTL) return availability.until;
    const today = Math.floor(now / DAY) * DAY;
    const day = new Date(today - DAY).toISOString().slice(0, 10);
    const url = `${ARCHIVE}/BTCUSDT/BTCUSDT${day}.csv.gz`;
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const until = response?.ok ? today : today - DAY;
    availability = { until, checkedAt: now };
    return until;
  },
};
