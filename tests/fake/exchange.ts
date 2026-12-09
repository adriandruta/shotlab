/**
 * An offline stand-in for the public Binance and Bybit endpoints. All answers are derived from one
 * deterministic stream of trades, so candles, archives and trades always agree with each other.
 */
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const IDS_PER_MINUTE = 100;
const TRADES_PER_MINUTE = 20;

export interface FakeTrade {
  id: number;
  time: number;
  price: number;
  qty: number;
  buyerMaker: boolean;
}

interface FakeMarket {
  symbol: string;
  base: string;
  quote: string;
  price: number;
  /** Minutes between two sharp drops. */
  dropEvery: number;
  category: string;
}

const market = (
  base: string,
  price: number,
  dropEvery: number,
  category: string,
  quote = 'USDT',
): FakeMarket => ({ symbol: base + quote, base, quote, price, dropEvery, category });

export const MARKETS: FakeMarket[] = [
  market('BTC', 60_000, 1e9, 'PoW'),
  market('SOL', 150, 7, 'Layer-1'),
  market('DOGE', 0.2, 11, 'Meme'),
  market('SUI', 3, 13, 'Layer-1'),
  market('CALM', 10, 1e9, 'AI'),
  market('SLOW', 5, 5, 'AI'),
  market('SOL', 150, 7, 'Layer-1', 'USDC'),
  market('ETH', 0.04, 9, 'Layer-1', 'BTC'),
];
const bySymbol = new Map(MARKETS.map((item) => [item.symbol, item]));

/** Repeatable pseudo-random number in [0, 1). */
function noise(...seeds: number[]): number {
  let state = 2_166_136_261;
  for (const seed of seeds) state = Math.imul(state ^ seed, 16_777_619) ^ (state >>> 13);
  state = Math.imul(state ^ (state >>> 15), 2_246_822_507);
  return ((state ^ (state >>> 16)) >>> 0) / 4_294_967_296;
}

const round = (value: number) => Number(value.toPrecision(7));

export function tradesOfMinute(
  { symbol, price, dropEvery }: FakeMarket,
  start: number,
): FakeTrade[] {
  const minute = start / MINUTE;
  const seed = [...symbol].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7) | 0;
  const trend = (at: number) => price * (1 + 0.004 * Math.sin(at / (37 * MINUTE)));
  const drops = minute % dropEvery === 3;
  /** Every third drop does not come back, which makes the trade lose. */
  const recovers = Math.floor(minute / dropEvery) % 3 !== 0;
  const trades: FakeTrade[] = [];
  for (let i = 0; i < TRADES_PER_MINUTE; i++) {
    const time = start + i * 3000 + Math.floor(noise(seed, minute, i) * 500);
    let value = trend(time) * (1 + (noise(seed, minute, i, 1) - 0.5) * 0.0006);
    let at = time;
    if (drops && i >= 8 && i <= 11) {
      // A fall of 2.3 % within 30 ms, faster than an order can be moved away.
      at = start + 24_000 + (i - 8) * 15;
      value *= 1 - 0.0115 * Math.min(2, i - 8) - (i === 11 ? 0.001 : 0);
    } else if (drops && i > 11) {
      value *= recovers ? 1 - 0.004 : 1 - 0.045;
    }
    trades.push({
      id: minute * IDS_PER_MINUTE + i,
      time: at,
      price: round(value),
      qty: round(1 + noise(seed, minute, i, 2) * 10),
      buyerMaker: noise(seed, minute, i, 3) < 0.5,
    });
  }
  return trades;
}

function tradesBetween(symbol: string, from: number, to: number): FakeTrade[] {
  const found = bySymbol.get(symbol);
  if (!found) return [];
  const trades: FakeTrade[] = [];
  for (let start = Math.floor(from / MINUTE) * MINUTE; start <= to; start += MINUTE) {
    for (const trade of tradesOfMinute(found, start)) {
      if (trade.time >= from && trade.time <= to) trades.push(trade);
    }
  }
  return trades;
}

function candle(symbol: string, start: number, span: number) {
  const trades = tradesBetween(symbol, start, start + span - 1);
  const prices = trades.map((trade) => trade.price);
  return {
    start,
    open: prices[0] ?? 0,
    high: Math.max(...prices),
    low: Math.min(...prices),
    close: prices.at(-1) ?? 0,
    volume: trades.reduce((sum, trade) => sum + trade.price * trade.qty, 0),
    count: trades.length,
  };
}

// --- answers -------------------------------------------------------------------------------------

const json = (value: unknown, status = 200) => Response.json(value, { status });

function binanceInfo(futures: boolean) {
  return {
    symbols: MARKETS.filter((item) => !futures || item.quote !== 'BTC').map((item) => ({
      symbol: item.symbol,
      status: 'TRADING',
      ...(futures ? { contractType: 'PERPETUAL', onboardDate: 1_600_000_000_000 } : {}),
      baseAsset: item.base,
      quoteAsset: item.quote,
      maintMarginPercent: '2.5',
      underlyingSubType: futures ? [item.category] : [],
      filters: [
        { filterType: 'PRICE_FILTER', tickSize: String(round(item.price / 20_000)) },
        { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
        { filterType: 'MIN_NOTIONAL', notional: '5' },
      ],
    })),
  };
}

function klines(symbol: string, interval: string, from: number, to: number, limit: number) {
  const span = interval === '1s' ? 1000 : MINUTE;
  const rows: unknown[] = [];
  for (
    let start = Math.ceil(from / span) * span;
    start <= to && rows.length < limit;
    start += span
  ) {
    if (span === 1000 && tradesBetween(symbol, start, start + 999).length === 0) continue;
    const { open, high, low, close, volume, count } = candle(symbol, start, span);
    const text = [open, high, low, close].map(String);
    rows.push([start, ...text, '0', start + span - 1, String(volume), count]);
  }
  return rows;
}

async function binance(url: URL, futures: boolean): Promise<Response> {
  const get = (name: string) => url.searchParams.get(name) ?? '';
  const symbol = get('symbol');
  const from = Number(get('startTime'));
  const to = Number(get('endTime'));
  const limit = Number(get('limit') || 500);
  switch (url.pathname.split('/').at(-1)) {
    case 'exchangeInfo':
      return json(binanceInfo(futures));
    case 'price':
      return json(MARKETS.map((item) => ({ symbol: item.symbol, price: String(item.price) })));
    case 'klines':
    case 'markPriceKlines':
      return json(klines(symbol, get('interval'), from, to, limit));
    case 'fundingRate': {
      const rows: unknown[] = [];
      for (let time = Math.ceil(from / (8 * HOUR)) * 8 * HOUR; time <= to; time += 8 * HOUR) {
        if (time < Date.now()) rows.push({ symbol, fundingTime: time, fundingRate: '0.0001' });
      }
      return json(rows);
    }
    case 'premiumIndex': {
      const nextFundingTime = Math.ceil(Date.now() / (8 * HOUR)) * 8 * HOUR;
      return json(
        MARKETS.map((item) => ({
          symbol: item.symbol,
          lastFundingRate: '0.0001',
          nextFundingTime,
        })),
      );
    }
    case 'aggTrades': {
      if (symbol === 'SLOWUSDT') await sleep(1500);
      const fromId = get('fromId');
      const start = fromId ? Math.floor(Number(fromId) / IDS_PER_MINUTE) * MINUTE : from;
      const trades = tradesBetween(symbol, start, fromId ? start + 2 * HOUR : to)
        .filter((trade) => !fromId || trade.id >= Number(fromId))
        .slice(0, limit);
      return json(
        trades.map((trade) => ({
          a: trade.id,
          p: String(trade.price),
          q: String(trade.qty),
          T: trade.time,
          m: trade.buyerMaker,
        })),
      );
    }
    default:
      return json({ msg: `Unknown path ${url.pathname}` }, 404);
  }
}

function bybit(url: URL): Response {
  const get = (name: string) => url.searchParams.get(name) ?? '';
  const answer = (result: unknown) => json({ retCode: 0, retMsg: 'OK', result });
  const listed = MARKETS.filter((item) => item.quote === 'USDT');
  switch (url.pathname.split('/').slice(3).join('/')) {
    case 'instruments-info':
      return answer({
        nextPageCursor: '',
        list: listed.map((item) => ({
          symbol: item.symbol,
          contractType: 'LinearPerpetual',
          status: 'Trading',
          baseCoin: item.base,
          quoteCoin: item.quote,
          symbolType: '',
          launchTime: '1600000000000',
          leverageFilter: { maxLeverage: '50' },
          priceFilter: { tickSize: String(round(item.price / 20_000)) },
          lotSizeFilter: { minOrderQty: '0.001', qtyStep: '0.001', minNotionalValue: '5' },
        })),
      });
    case 'tickers':
      return answer({
        list: listed.map((item) => ({
          symbol: item.symbol,
          lastPrice: String(item.price),
          fundingRate: '0.0001',
          nextFundingTime: String(Math.ceil(Date.now() / (8 * HOUR)) * 8 * HOUR),
        })),
      });
    case 'kline':
    case 'mark-price-kline': {
      const rows = klines(get('symbol'), '1m', Number(get('start')), Number(get('end')), 1000);
      const list = (rows as [number, string, string, string, string, string, number, string][])
        .map(([start, open, high, low, close, , , volume]) => [
          String(start),
          open,
          high,
          low,
          close,
          '0',
          volume,
        ])
        .reverse();
      return answer({ list });
    }
    case 'funding/history':
      return answer({ list: [] });
    default:
      return json({ retCode: 1, retMsg: `Unknown path ${url.pathname}` });
  }
}

/** A zip archive with one deflated file, as published by Binance. */
export function zipFile(name: string, content: string): Buffer {
  const data = Buffer.from(content);
  const packed = deflateRawSync(data);
  const file = Buffer.from(name);
  const shared = Buffer.alloc(26);
  shared.writeUInt16LE(20, 0); // version
  shared.writeUInt16LE(8, 4); // deflate
  shared.writeUInt32LE(crc32(data), 10);
  shared.writeUInt32LE(packed.length, 14);
  shared.writeUInt32LE(data.length, 18);
  shared.writeUInt16LE(file.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, file, packed]);
  const central = Buffer.concat([
    Buffer.from('PK\x01\x02\x14\x00', 'latin1'),
    shared,
    Buffer.alloc(14),
    file,
  ]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

const isPublished = (day: number) => day + DAY <= Math.floor(Date.now() / DAY) * DAY;

/** Daily files exist for every finished day. */
function archive(url: URL): Response {
  const missing = () => new Response('Not found', { status: 404 });
  const name = url.pathname.split('/').at(-1)!;
  const date = /(\d{4}-\d{2}-\d{2})/.exec(name)?.[1];
  const day = date ? Date.parse(`${date}T00:00:00Z`) : NaN;
  const symbol = url.pathname.split('/').at(-2)!;
  if (!isPublished(day) || !bySymbol.has(symbol)) return missing();
  const trades = tradesBetween(symbol, day, day + DAY - 1);
  if (url.host === 'public.bybit.com') {
    const lines = trades.map(({ time, price, qty, buyerMaker }) =>
      [
        time / 1000,
        symbol,
        buyerMaker ? 'Sell' : 'Buy',
        qty,
        price,
        'PlusTick',
        'id',
        0,
        0,
        0,
      ].join(','),
    );
    const header = 'timestamp,symbol,side,size,price,tickDirection,trdMatchID,a,b,c';
    return new Response(new Uint8Array(gzipSync([header, ...lines, ''].join('\n'))));
  }
  const lines = trades.map(({ id, time, price, qty, buyerMaker }) =>
    [id, price, qty, id, id, time, buyerMaker].join(','),
  );
  const header =
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker';
  const csv = name.replace(/\.zip.*$/, '.csv');
  const zip = zipFile(csv, [header, ...lines, ''].join('\n'));
  if (!name.endsWith('.CHECKSUM')) return new Response(new Uint8Array(zip));
  const hash = createHash('sha256').update(zip).digest('hex');
  return new Response(`${hash}  ${name.replace('.CHECKSUM', '')}\n`);
}

export async function fakeFetch(input: string | URL | Request): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  switch (url.host) {
    case 'fapi.binance.com':
      return binance(url, true);
    case 'api.binance.com':
      return binance(url, false);
    case 'www.binance.com':
      return json({
        data: {
          brackets: MARKETS.map((item) => ({
            symbol: item.symbol,
            riskBrackets: [{ maxOpenPosLeverage: 75, bracketMaintenanceMarginRate: 0.005 }],
          })),
        },
      });
    case 'api.bybit.com':
      return bybit(url);
    case 'data.binance.vision':
    case 'public.bybit.com':
      return archive(url);
    default:
      throw new Error(`The tests must not reach ${url.host}`);
  }
}
