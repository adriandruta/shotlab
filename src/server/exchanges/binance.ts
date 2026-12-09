import type { FundingPoint } from '../../engine/types.ts';
import { SecondBuckets } from '../../engine/seconds.ts';
import { HOUR, MINUTE, type ExchangeId, type SymbolInfo } from '../../shared/types.ts';
import { RateLimiter, fetchFile, fetchJson } from '../http.ts';
import { assertChecksum, parseCsv, parseDecimal, unzipSingleFile } from './csv.ts';
import { TradeColumns, type CandleKind, type CandleRow, type ExchangeAdapter } from './types.ts';

const FUTURES = 'https://fapi.binance.com';
const SPOT = 'https://api.binance.com';
const ARCHIVE = 'https://data.binance.vision/data';
const PAGE = 1000;
const TRUE_LETTER = 't'.charCodeAt(0);

// The real limits are 2400 and 6000; other programs on this connection need some room.
const futuresLimiter = new RateLimiter({
  capacity: 2000,
  windowMs: MINUTE,
  usedHeader: 'x-mbx-used-weight-1m',
});
const spotLimiter = new RateLimiter({
  capacity: 4800,
  windowMs: MINUTE,
  usedHeader: 'x-mbx-used-weight-1m',
});
const fundingLimiter = new RateLimiter({ capacity: 400, windowMs: 5 * MINUTE });

interface ExchangeFilter {
  filterType: string;
  tickSize?: string;
  stepSize?: string;
  minQty?: string;
  notional?: string;
  minNotional?: string;
}

interface ExchangeSymbol {
  symbol: string;
  status: string;
  contractType?: string;
  baseAsset: string;
  quoteAsset: string;
  onboardDate?: number;
  maintMarginPercent?: string;
  underlyingSubType?: string[];
  filters: ExchangeFilter[];
}

interface AggregateTrade {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

type RawCandle = [number, string, string, string, string, string, number, string, number];

interface Bracket {
  symbol: string;
  riskBrackets: { maxOpenPosLeverage: number; bracketMaintenanceMarginRate: number }[];
}

function toSymbolInfo(item: ExchangeSymbol, futures: boolean): SymbolInfo {
  const filter = (type: string) => item.filters.find((entry) => entry.filterType === type);
  const notional = filter('MIN_NOTIONAL') ?? filter('NOTIONAL');
  return {
    symbol: item.symbol,
    base: item.baseAsset,
    quote: item.quoteAsset,
    tickSize: Number(filter('PRICE_FILTER')?.tickSize ?? 0),
    stepSize: Number(filter('LOT_SIZE')?.stepSize ?? 0),
    minQty: Number(filter('LOT_SIZE')?.minQty ?? 0),
    minNotional: Number(notional?.notional ?? notional?.minNotional ?? 0),
    maxLeverage: futures ? null : 1,
    maintenanceRate: futures ? Number(item.maintMarginPercent ?? 2.5) / 100 : 0,
    onboardDate: item.onboardDate ?? 0,
    types: item.underlyingSubType ?? [],
  };
}

/** Leverage limits come from the public endpoint behind Binance's own trading-rules page. */
async function loadBrackets(): Promise<Map<string, Bracket['riskBrackets'][number]>> {
  const url = 'https://www.binance.com/bapi/futures/v1/friendly/future/common/brackets';
  try {
    const response = await fetchJson<{ data: { brackets: Bracket[] } }>(url, {
      method: 'POST',
      body: '{}',
    });
    return new Map(
      response.data.brackets.flatMap((item) => {
        const first = item.riskBrackets[0];
        return first ? [[item.symbol, first] as const] : [];
      }),
    );
  } catch {
    // Not part of the official API: without it the leverage filter simply cannot judge.
    return new Map();
  }
}

function fromCandle(row: RawCandle): CandleRow {
  const [time, open, high, low, close, , , quoteVolume, trades] = row;
  return [
    time,
    Number(open),
    Number(high),
    Number(low),
    Number(close),
    Number(quoteVolume),
    trades,
  ];
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Some newer files use microseconds. */
const toMilliseconds = (time: number) => (time > 1e14 ? Math.floor(time / 1000) : time);

class BinanceAdapter implements ExchangeAdapter {
  readonly id: ExchangeId;
  private readonly futures: boolean;
  private readonly limiter: RateLimiter;

  constructor(id: ExchangeId, futures: boolean) {
    this.id = id;
    this.futures = futures;
    this.limiter = futures ? futuresLimiter : spotLimiter;
  }

  private url(path: string, query: Record<string, string | number>): string {
    const base = this.futures ? `${FUTURES}/fapi/v1` : `${SPOT}/api/v3`;
    const search = new URLSearchParams(
      Object.entries(query).map(([key, value]) => [key, String(value)]),
    );
    return `${base}/${path}?${search}`;
  }

  async loadMarkets(): Promise<SymbolInfo[]> {
    const [info, brackets] = await Promise.all([
      fetchJson<{ symbols: ExchangeSymbol[] }>(
        this.url('exchangeInfo', this.futures ? {} : { permissions: 'SPOT' }),
        { limiter: this.limiter, weight: this.futures ? 1 : 20 },
      ),
      this.futures ? loadBrackets() : Promise.resolve(new Map<string, never>()),
    ]);
    return info.symbols
      .filter((item) => item.status === 'TRADING')
      .filter((item) => !this.futures || item.contractType?.endsWith('PERPETUAL'))
      .map((item) => {
        const market = toSymbolInfo(item, this.futures);
        const bracket = brackets.get(item.symbol);
        if (bracket) {
          market.maxLeverage = bracket.maxOpenPosLeverage;
          market.maintenanceRate = bracket.bracketMaintenanceMarginRate;
        }
        return market;
      });
  }

  async fetchPrices(): Promise<Map<string, number>> {
    const list = await fetchJson<{ symbol: string; price: string }[]>(
      this.url('ticker/price', {}),
      { limiter: this.limiter, weight: this.futures ? 2 : 4 },
    );
    return new Map(list.map((row) => [row.symbol, Number(row.price)]));
  }

  async fetchCandles(
    symbol: string,
    from: number,
    to: number,
    kind: CandleKind,
  ): Promise<CandleRow[]> {
    const path = kind === 'mark' ? 'markPriceKlines' : 'klines';
    const rows: CandleRow[] = [];
    let start = from;
    while (start < to) {
      const minutes = Math.ceil((to - start) / MINUTE);
      const limit = Math.min(PAGE, minutes);
      const query = { symbol, interval: '1m', startTime: start, endTime: to - 1, limit };
      // Binance charges futures candles by page size: <100, <500, <=1000.
      const weight = !this.futures ? 2 : limit < 100 ? 1 : limit < 500 ? 2 : 5;
      const page = await fetchJson<RawCandle[]>(this.url(path, query), {
        limiter: this.limiter,
        weight,
      });
      rows.push(...page.map(fromCandle));
      if (page.length < limit) break;
      start = page[page.length - 1]![0] + MINUTE;
    }
    return rows;
  }

  async fetchFunding(
    symbols: string[],
    from: number,
    to: number,
  ): Promise<Map<string, FundingPoint[]>> {
    const wanted = new Set(symbols);
    const result = new Map<string, FundingPoint[]>(symbols.map((symbol) => [symbol, []]));
    if (!this.futures) return result;
    // One paged request covers every market; few markets over long periods are cheaper one by one.
    const queries = symbols.length <= 20 ? symbols.map((symbol) => ({ symbol })) : [{}];
    for (const extra of queries) {
      let start = from;
      while (start <= to) {
        const page = await fetchJson<
          { symbol: string; fundingTime: number; fundingRate: string }[]
        >(this.url('fundingRate', { ...extra, startTime: start, endTime: to, limit: PAGE }), {
          limiter: fundingLimiter,
        });
        for (const row of page) {
          if (!wanted.has(row.symbol)) continue;
          const points = result.get(row.symbol)!;
          const time = Math.round(row.fundingTime / MINUTE) * MINUTE;
          if (points.at(-1)?.time !== time) {
            points.push({ time, rate: Number(row.fundingRate) * 100 });
          }
        }
        if (page.length < PAGE) break;
        // Rows of one funding event share a timestamp, so the last one is requested again.
        const last = page[page.length - 1]!.fundingTime;
        start = last > start ? last : last + 1;
      }
    }
    const upcoming = await fetchJson<
      { symbol: string; lastFundingRate: string; nextFundingTime: number }[]
    >(this.url('premiumIndex', {}), { limiter: this.limiter, weight: 10 });
    for (const row of upcoming) {
      const points = result.get(row.symbol);
      if (points && row.nextFundingTime > (points.at(-1)?.time ?? 0)) {
        points.push({ time: row.nextFundingTime, rate: Number(row.lastFundingRate) * 100 });
      }
    }
    return result;
  }

  fetchTrades = async (symbol: string, from: number, to: number): Promise<TradeColumns> => {
    const columns = new TradeColumns();
    const weight = this.futures ? 20 : 4;
    let query: Record<string, string | number> = {
      symbol,
      startTime: from,
      endTime: Math.min(to, from + HOUR - 1),
      limit: PAGE,
    };
    for (;;) {
      const page = await fetchJson<AggregateTrade[]>(this.url('aggTrades', query), {
        limiter: this.limiter,
        weight,
      });
      for (const trade of page) {
        if (trade.T > to) return columns;
        columns.push(trade.T, Number(trade.p), Number(trade.q), trade.m);
      }
      if (page.length < PAGE) return columns;
      query = { symbol, fromId: page[page.length - 1]!.a + 1, limit: PAGE };
    }
  };

  async fetchTradeDay(symbol: string, dayStart: number): Promise<TradeColumns | null> {
    const market = this.futures ? 'futures/um' : 'spot';
    const name = `${symbol}-aggTrades-${isoDay(dayStart)}.zip`;
    const url = `${ARCHIVE}/${market}/daily/aggTrades/${symbol}/${name}`;
    const archive = await fetchFile(url);
    if (!archive) return null;
    const checksum = await fetchFile(`${url}.CHECKSUM`);
    if (checksum) assertChecksum(archive, checksum);
    const csv = unzipSingleFile(archive);
    const columns = new TradeColumns(Math.ceil(csv.length / 60) + 16);
    parseCsv(csv, (starts, ends) => {
      columns.push(
        toMilliseconds(parseDecimal(csv, starts[5]!, ends[5]!)),
        parseDecimal(csv, starts[1]!, ends[1]!),
        parseDecimal(csv, starts[2]!, ends[2]!),
        (csv[starts[6]!]! | 32) === TRUE_LETTER,
      );
    });
    return columns;
  }

  async tradesAvailableUntil(now: number): Promise<number> {
    return now;
  }
}

export const binanceFutures: ExchangeAdapter = new BinanceAdapter('binance-usdm', true);
export const binanceSpot: ExchangeAdapter = new BinanceAdapter('binance-spot', false);

/**
 * One hour of one-second candles from Binance Spot. Used for reference coins in the "other
 * symbols" delta filters: four requests per hour instead of hundreds for the raw trades.
 */
export async function fetchSpotSeconds(symbol: string, hourStart: number): Promise<SecondBuckets> {
  const buckets = new SecondBuckets(hourStart, 3600);
  let last = 0;
  let filled = 0;
  const fillUntil = (second: number) => {
    for (; filled < second; filled++) {
      buckets.high[filled] = buckets.low[filled] = buckets.close[filled] = last;
    }
  };
  const starts: number[] = [];
  for (let start = hourStart; start < hourStart + HOUR; start += PAGE * 1000) starts.push(start);
  const pages = await Promise.all(
    starts.map((start) => {
      const query = new URLSearchParams({
        symbol,
        interval: '1s',
        startTime: String(start),
        endTime: String(Math.min(start + PAGE * 1000, hourStart + HOUR) - 1),
        limit: String(PAGE),
      });
      return fetchJson<RawCandle[]>(`${SPOT}/api/v3/klines?${query}`, {
        limiter: spotLimiter,
        weight: 2,
      });
    }),
  );
  for (const page of pages) {
    for (const row of page) {
      const second = (row[0] - hourStart) / 1000;
      if (last === 0) last = Number(row[1]);
      fillUntil(second);
      buckets.high[second] = Number(row[2]);
      buckets.low[second] = Number(row[3]);
      buckets.close[second] = last = Number(row[4]);
      buckets.volume[second] = Number(row[7]);
      filled = second + 1;
    }
  }
  fillUntil(3600);
  return buckets;
}
