import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapters } from '../../src/server/exchanges/index.ts';
import { fetchSpotSeconds } from '../../src/server/exchanges/binance.ts';
import { TradeColumns } from '../../src/server/exchanges/types.ts';
import { CandleStore, toSeries } from '../../src/server/store/candles.ts';
import { MarketStore } from '../../src/server/store/markets.ts';
import { MissingTradesError, TradeStore, sortByTime } from '../../src/server/store/trades.ts';
import { DAY, HOUR, MINUTE } from '../../src/shared/types.ts';
import { MARKETS, fakeFetch, tradesOfMinute } from '../fake/exchange.ts';

const requests: string[] = [];
let dir: string;
let folder = 0;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'shotlab-data-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  requests.length = 0;
  vi.stubGlobal('fetch', (url: string) => {
    requests.push(url);
    return fakeFetch(url);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const freshRoot = () => path.join(dir, String(folder++));
const NOW = Date.UTC(2026, 2, 10, 15, 30, 20);
const today = Math.floor(NOW / DAY) * DAY;
const oldDay = today - 5 * DAY;
/** A finished hour that is not in the daily archives yet. */
const recent = today + 13 * HOUR;

function expected(symbol: string, from: number, to: number) {
  const market = MARKETS.find((item) => item.symbol === symbol)!;
  const trades = [];
  for (let start = from; start < to; start += MINUTE) {
    trades.push(...tradesOfMinute(market, start));
  }
  return trades;
}

describe('trade store', () => {
  it.each(['binance-usdm', 'binance-spot', 'bybit-linear'] as const)(
    'reads a finished day of %s from the public archive',
    async (exchange) => {
      const root = freshRoot();
      const store = new TradeStore(root, adapters);
      const from = oldDay + 5 * HOUR;
      const chunk = await store.load(exchange, 'SOLUSDT', from, from + 10 * MINUTE);
      const trades = expected('SOLUSDT', from, from + 10 * MINUTE);
      expect([...chunk.time]).toEqual(trades.map((trade) => trade.time));
      expect([...chunk.price]).toEqual(trades.map((trade) => trade.price));
      expect([...chunk.buyerMaker]).toEqual(trades.map((trade) => Number(trade.buyerMaker)));
      chunk.qty.forEach((qty, i) => expect(qty).toBeCloseTo(trades[i]!.qty, 4));
      expect(await readdir(path.join(root, exchange, 'SOLUSDT'))).toHaveLength(24);

      requests.length = 0;
      const again = new TradeStore(root, adapters);
      await again.load(exchange, 'SOLUSDT', oldDay + 23 * HOUR, today - 4 * DAY);
      expect(requests).toEqual([]);
    },
  );

  it('downloads only the missing part of a recent hour', async () => {
    const store = new TradeStore(freshRoot(), adapters);
    const at = recent + 10 * MINUTE;
    expect(await store.isStored('binance-usdm', 'SOLUSDT', at, at + 5 * MINUTE)).toBe(false);
    await store.load('binance-usdm', 'SOLUSDT', at, at + 5 * MINUTE);
    expect(await store.isStored('binance-usdm', 'SOLUSDT', at, at + 5 * MINUTE)).toBe(true);

    requests.length = 0;
    const chunk = await store.load('binance-usdm', 'SOLUSDT', at - 5 * MINUTE, at + 10 * MINUTE);
    const spans = requests
      .filter((url) => url.includes('aggTrades') && url.includes('startTime'))
      .map((url) => {
        const query = new URL(url).searchParams;
        return [Number(query.get('startTime')), Number(query.get('endTime'))];
      });
    expect(spans).toEqual([
      [at - 5 * MINUTE, at - 1],
      [at + 5 * MINUTE, at + 10 * MINUTE - 1],
    ]);
    const trades = expected('SOLUSDT', at - 5 * MINUTE, at + 10 * MINUTE);
    expect([...chunk.time]).toEqual(trades.map((trade) => trade.time));
    expect([...chunk.price]).toEqual(trades.map((trade) => trade.price));
  });

  it('follows the pages of a busy stretch', async () => {
    const store = new TradeStore(freshRoot(), adapters);
    const chunk = await store.load('binance-usdm', 'DOGEUSDT', recent, recent + HOUR);
    expect(chunk.time).toHaveLength(1200);
    expect(requests.some((url) => url.includes('fromId'))).toBe(true);
  });

  it('shares one download between parallel requests', async () => {
    const store = new TradeStore(freshRoot(), adapters);
    await Promise.all(
      [0, 1, 2, 3].map((i) =>
        store.load('binance-usdm', 'SOLUSDT', oldDay + i * HOUR, oldDay + (i + 1) * HOUR),
      ),
    );
    expect(requests.filter((url) => url.endsWith('.zip'))).toHaveLength(1);
  });

  it('loads ahead when asked to', async () => {
    const store = new TradeStore(freshRoot(), adapters);
    await store.load('binance-usdm', 'SOLUSDT', recent, recent + 5 * MINUTE, recent + 20 * MINUTE);
    const stored = await store.isStored('binance-usdm', 'SOLUSDT', recent, recent + 20 * MINUTE);
    expect(stored).toBe(true);
  });

  it('replaces a damaged file', async () => {
    const root = freshRoot();
    await new TradeStore(root, adapters).load('binance-usdm', 'SOLUSDT', oldDay, oldDay + HOUR);
    const folderPath = path.join(root, 'binance-usdm', 'SOLUSDT');
    const [first] = await readdir(folderPath);
    await writeFile(path.join(folderPath, first!), 'broken');
    const store = new TradeStore(root, adapters);
    const chunk = await store.load('binance-usdm', 'SOLUSDT', oldDay, oldDay + HOUR);
    expect(chunk.time).toHaveLength(1200);
  });

  it('says so when Bybit has not published a day yet', async () => {
    const store = new TradeStore(freshRoot(), adapters);
    const load = store.load('bybit-linear', 'SOLUSDT', today, today + 5 * MINUTE);
    await expect(load).rejects.toBeInstanceOf(MissingTradesError);
  });

  it('puts trades in order', () => {
    const columns = (times: number[]) => {
      const list = new TradeColumns();
      times.forEach((time, i) => list.push(time, i, 1, false));
      return sortByTime(list);
    };
    expect([...columns([3, 2, 1]).time]).toEqual([1, 2, 3]);
    expect([...columns([1, 3, 2, 3]).price]).toEqual([0, 2, 1, 3]);
    expect([...columns([1, 1, 2]).price]).toEqual([0, 1, 2]);
  });
});

describe('candle store', () => {
  it.each(['binance-usdm', 'bybit-linear'] as const)('matches the trades on %s', async (id) => {
    const store = new CandleStore(freshRoot(), adapters);
    const from = oldDay + 22 * HOUR;
    const series = (await store.load(id, 'SOLUSDT', from, from + 5 * HOUR, 'last'))!;
    expect(series.close).toHaveLength(300);
    const minute = 150;
    const prices = expected('SOLUSDT', from + minute * MINUTE, from + (minute + 1) * MINUTE).map(
      (trade) => trade.price,
    );
    expect(series.open[minute]).toBe(prices[0]);
    expect(series.high[minute]).toBe(Math.max(...prices));
    expect(series.low[minute]).toBe(Math.min(...prices));
    expect(series.close[minute]).toBe(prices.at(-1));
  });

  it('asks the exchange once and then extends what it has', async () => {
    const root = freshRoot();
    const load = (from: number, to: number) =>
      new CandleStore(root, adapters).load('binance-usdm', 'SOLUSDT', from, to, 'last');
    await load(oldDay + 2 * HOUR, oldDay + 3 * HOUR);
    const first = requests.length;
    await load(oldDay + 2 * HOUR, oldDay + 3 * HOUR);
    expect(requests).toHaveLength(first);
    const wider = (await load(oldDay + HOUR, oldDay + 4 * HOUR))!;
    expect(requests.length).toBeGreaterThan(first);
    expect(wider.low.every((low) => low > 0)).toBe(true);
    expect(wider.volume.every((volume) => volume > 0)).toBe(true);
  });

  it('keeps last and mark prices apart', async () => {
    const store = new CandleStore(freshRoot(), adapters);
    await store.load('binance-usdm', 'SOLUSDT', oldDay, oldDay + HOUR, 'mark');
    expect(requests.every((url) => url.includes('markPriceKlines'))).toBe(true);
    await store.load('binance-usdm', 'SOLUSDT', oldDay, oldDay + HOUR, 'last');
    expect(requests.some((url) => url.includes('/klines'))).toBe(true);
  });

  it('fills minutes without trades with the previous close', () => {
    const series = toSeries(
      [
        [MINUTE, 10, 12, 9, 11, 100, 5],
        [3 * MINUTE, 11, 13, 11, 13, 50, 2],
      ],
      0,
      5 * MINUTE,
    );
    expect([...series.close]).toEqual([10, 11, 11, 13, 13]);
    expect([...series.high]).toEqual([10, 12, 11, 13, 13]);
    expect([...series.volume]).toEqual([0, 100, 0, 50, 0]);
  });
});

describe('market store', () => {
  it('reads the trading rules of every exchange', async () => {
    const store = new MarketStore(freshRoot(), adapters);
    const futures = await store.load('binance-usdm');
    expect(futures.find((item) => item.symbol === 'SOLUSDT')).toMatchObject({
      base: 'SOL',
      quote: 'USDT',
      tickSize: 0.0075,
      minNotional: 5,
      maxLeverage: 75,
      maintenanceRate: 0.005,
      types: ['Layer-1'],
    });
    const spot = await store.load('binance-spot');
    expect(spot.map((item) => item.symbol)).toContain('ETHBTC');
    expect(spot[0]!.maxLeverage).toBe(1);
    const bybit = await store.load('bybit-linear');
    expect(bybit.find((item) => item.symbol === 'SOLUSDT')?.maxLeverage).toBe(50);
  });

  it('asks again after an hour and survives an outage', async () => {
    const root = freshRoot();
    const store = new MarketStore(root, adapters);
    await Promise.all([store.load('binance-spot'), store.load('binance-spot')]);
    expect(requests).toHaveLength(1);
    await store.load('binance-spot');
    expect(requests).toHaveLength(1);

    vi.setSystemTime(NOW + 2 * HOUR);
    vi.stubGlobal('fetch', async () => new Response('down', { status: 400 }));
    expect(await store.load('binance-spot')).not.toHaveLength(0);
  });
});

describe('reference coins and funding', () => {
  it('turns one-second candles into gap-free seconds', async () => {
    const seconds = await fetchSpotSeconds('BTCUSDT', oldDay);
    expect(requests).toHaveLength(4);
    expect(seconds.close.every((close) => close > 50_000 && close < 70_000)).toBe(true);
    const trades = expected('BTCUSDT', oldDay, oldDay + HOUR);
    expect(seconds.close[3599]).toBe(trades.at(-1)!.price);
    const at = trades[200]!;
    expect(seconds.low[Math.floor((at.time - oldDay) / 1000)]).toBeLessThanOrEqual(at.price);
  });

  it('includes past payments and the next one', async () => {
    const { fetchFunding } = adapters['binance-usdm'];
    const points = await fetchFunding.call(
      adapters['binance-usdm'],
      ['SOLUSDT', 'DOGEUSDT'],
      today - DAY,
      Date.now() + 9 * HOUR,
    );
    const times = points.get('SOLUSDT')!.map((point) => point.time);
    expect(times.length).toBeGreaterThanOrEqual(4);
    expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
    expect(times.at(-1)).toBeGreaterThan(Date.now());
    expect(points.get('DOGEUSDT')![0]!.rate).toBeCloseTo(0.01);
  });

  it('knows no funding on spot', async () => {
    const points = await adapters['binance-spot'].fetchFunding(['SOLUSDT'], 0, Date.now());
    expect(points.get('SOLUSDT')).toEqual([]);
    expect(requests).toEqual([]);
  });
});
