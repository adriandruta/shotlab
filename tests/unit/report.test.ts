import { describe, expect, it } from 'vitest';
import { parseCsv, parseDate, parseReport, ReportError } from '../../src/shared/report.ts';
import {
  algorithmGroups,
  checkRequest,
  defaultAlgorithm,
  defaultExchange,
  defaultPeriod,
  defaultSettings,
  manualCount,
  marketsOf,
  offsetLabel,
  offsetSamples,
  periodProblem,
  reportLeverage,
  toUtc,
  type CheckPlan,
} from '../../src/web/lib/check.ts';
import { defaultStrategy } from '../../src/shared/strategy.ts';
import { DAY, defaultExecution, MINUTE, RunRequestSchema } from '../../src/shared/types.ts';
import type { ImportedStrategy } from '../../src/shared/moontrader.ts';

const NOW = Date.UTC(2026, 11, 8, 12);

/** The layout of MoonTrader's Reports export, cut down to the columns that matter. */
const APP_HEADER =
  'Id,Date/Time,MarketType,Symbol,Type,OpenTime,OpenPrice,ClosePrice,ExecutedQty,ExecutedQtyUSDT,' +
  'SideType,PNLUSDT,FeeUSDT,TotalUSDT,Closed,Opened,IsEmulated,Leverage,T_2s_Avg';
const appRow = (cells: Partial<Record<string, string>>) =>
  [
    cells['id'] ?? '1001',
    cells['close'] ?? '26/12/07 01:33:26',
    cells['market'] ?? 'FUTURES',
    cells['symbol'] ?? 'testusdt',
    'ALPHA',
    cells['open'] ?? '26/12/07 01:33:24',
    cells['entry'] ?? '1.25',
    cells['exit'] ?? '1.242',
    '80',
    '100',
    cells['side'] ?? 'BUY',
    '-0.64',
    '0.07',
    '-0.71',
    cells['closed'] ?? '"TS"',
    cells['opened'] ?? '"SG: d1.50 test"',
    'False',
    '20',
    '0.19',
  ].join(',');

describe('reading a MoonTrader report', () => {
  it('reads the Reports export of the app', () => {
    const report = parseReport(
      [
        APP_HEADER,
        appRow({}),
        appRow({
          id: '1002',
          open: '26/12/07 07:47:10',
          close: '26/12/07 07:47:15',
          symbol: 'otherusdt',
          closed: '"TP"',
        }),
        appRow({ id: '1003', opened: '"Manual"', open: '26/12/07 09:00:00' }),
      ].join('\r\n'),
      NOW,
    );
    expect(report.dateOrder).toBe('yy/MM/dd');
    expect(report.problems).toEqual([]);
    const [first, second, third] = report.rows;
    expect(first).toMatchObject({
      id: '1001',
      symbol: 'TESTUSDT',
      side: 'buy',
      entryTime: Date.UTC(2026, 11, 7, 1, 33, 24),
      exitTime: Date.UTC(2026, 11, 7, 1, 33, 26),
      entryPrice: 1.25,
      exitPrice: 1.242,
      notional: 100,
      netPnl: -0.71,
      exit: 'stop',
      exitCode: 'TS',
      emulated: false,
      algorithm: 'd1.50 test',
      signature: 'SG',
      market: 'futures',
      leverage: 20,
    });
    expect(first!.netPercent).toBeCloseTo(-0.71, 9);
    expect(second).toMatchObject({ symbol: 'OTHERUSDT', exit: 'takeProfit' });
    expect(third).toMatchObject({ algorithm: '', signature: '' });
  });

  it('reads the report of the text client', () => {
    const report = parseReport(
      [
        'CloseTime,Symbol,Side,EntryPrice,ExitPrice,Qty,PnLUSDT,FeeUSDT,GrossUSDT,ClosedBy,AlgoSource',
        '2026-12-07T01:33:26.500Z,TESTUSDT,SELL,0.2,0.19,100,1,0.02,0.98,TP,SG: short one',
      ]
        .join('\n')
        .replace('CloseTime,', 'CloseTime,OpenTime,')
        .replace('Z,TESTUSDT', 'Z,2026-12-07 01:33:20,TESTUSDT'),
      NOW,
    );
    expect(report.dateOrder).toBe('yyyy-MM-dd');
    expect(report.rows[0]).toMatchObject({
      side: 'sell',
      entryTime: Date.UTC(2026, 11, 7, 1, 33, 20),
      exitTime: Date.UTC(2026, 11, 7, 1, 33, 26, 500),
      notional: 20,
      netPnl: 0.98,
      algorithm: 'short one',
      market: 'other',
      leverage: null,
    });
  });

  it('reads semicolons with decimal commas, a byte order mark and quoted line breaks', () => {
    const text =
      '﻿OpenTime;Date/Time;Symbol;SideType;OpenPrice;ClosePrice;ExecutedQtyUSDT;TotalUSDT;Closed;Opened\n' +
      '07/12/2026 01:00:00;07/12/2026 01:00:05;XUSDT;BUY;1,5;1,515;100;0,9;"S\nL";"SG: a"\n';
    const report = parseReport(text, NOW);
    expect(report.dateOrder).toBe('dd/MM/yyyy');
    expect(report.rows[0]).toMatchObject({ entryPrice: 1.5, exitPrice: 1.515, netPnl: 0.9 });
    expect(report.rows[0]!.exitCode).toBe('S\nL');
  });

  it('works out the order of day and month from the dates themselves', () => {
    const text = (dates: string[]) =>
      [
        'OpenTime,Date/Time,Symbol,SideType,OpenPrice,ClosePrice,Closed,Opened',
        ...dates.map((date) => `${date},${date},X,BUY,1,1,TP,SG: a`),
      ].join('\n');
    expect(parseReport(text(['11/30/26 10:00:00', '12/01/26 10:00:00']), NOW).dateOrder).toBe(
      'MM/dd/yy',
    );
    expect(parseReport(text(['31/12/25 10:00:00']), NOW).dateOrder).toBe('dd/MM/yy');
  });

  it('lists rows it cannot read and keeps the rest', () => {
    const report = parseReport(
      [APP_HEADER, appRow({}), appRow({ entry: 'abc' }), appRow({ side: 'HOLD' })].join('\n'),
      NOW,
    );
    expect(report.rows).toHaveLength(1);
    expect(report.problems).toEqual(['Row 3 could not be read.', 'Row 4 could not be read.']);
  });

  it.each([
    ['', 'empty'],
    ['Id,Symbol\n1,X', 'columns Date/Time, OpenTime, SideType'],
    [APP_HEADER, 'no trades'],
    [`${APP_HEADER}\n${appRow({ open: 'yesterday', close: 'today' })}`, 'dates'],
    [`${APP_HEADER}\n${appRow({ entry: '0' })}`, 'None of the trades'],
  ])('explains why %j cannot be read', (input, message) => {
    expect(() => parseReport(input, NOW)).toThrow(ReportError);
    expect(() => parseReport(input, NOW)).toThrow(message);
  });

  it('refuses reports that are too long to check at once', () => {
    const rows = Array.from({ length: 5001 }, () => appRow({}));
    expect(() => parseReport([APP_HEADER, ...rows].join('\n'), NOW)).toThrow('at most 5000');
  });

  it('parses CSV by the book and rejects impossible dates', () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\n1,2', ',')).toEqual([
      ['a', 'b,c', 'd "e"'],
      ['1', '2'],
    ]);
    expect(parseDate('26/02/31 10:00:00', 'yy/MM/dd')).toBeNull();
    expect(parseDate('2026-12-07 10:00', 'yyyy-MM-dd')).toBe(Date.UTC(2026, 11, 7, 10));
  });
});

describe('turning a report into a check', () => {
  const report = parseReport(
    [
      APP_HEADER,
      appRow({}),
      appRow({
        id: '2',
        symbol: 'otherusdt',
        open: '26/12/07 05:00:00',
        close: '26/12/07 05:10:00',
      }),
      appRow({ id: '3', opened: '"SG: other"', open: '26/12/07 06:00:00' }),
      appRow({ id: '4', opened: '"Manual"', open: '26/12/07 06:00:00' }),
    ].join('\n'),
    NOW,
  );
  const rows = report.rows;

  it('groups the trades by algorithm and picks the one named like the settings', () => {
    const groups = algorithmGroups(rows);
    expect(groups).toEqual([
      { label: 'd1.50 test', signature: 'SG', count: 2 },
      { label: 'other', signature: 'SG', count: 1 },
    ]);
    expect(manualCount(rows)).toBe(1);
    expect(defaultAlgorithm(groups, 'OTHER ')).toBe('other');
    expect(defaultAlgorithm(groups, 'nothing alike')).toBe('d1.50 test');
    expect(defaultAlgorithm([], 'x')).toBeNull();
    const named = (name: string) => {
      const strategy = defaultStrategy();
      strategy.general.name = name;
      return { strategy, exchange: null, warnings: [] } as ImportedStrategy;
    };
    expect(defaultSettings([named('a'), named('D1.50 TEST')], groups)).toBe(1);
    expect(defaultSettings([named('a')], groups)).toBe(0);
  });

  it('covers the trades with a margin, never into the future', () => {
    const period = defaultPeriod(rows, NOW);
    expect(period.from).toBe(Date.UTC(2026, 11, 7, 1, 18));
    expect(period.to).toBe(Date.UTC(2026, 11, 7, 6, 15));
    expect(defaultPeriod(rows, Date.UTC(2026, 11, 7, 5, 30, 30)).to).toBe(
      Date.UTC(2026, 11, 7, 5, 30),
    );
    expect(periodProblem(period, NOW)).toBeNull();
    expect(periodProblem({ from: NaN, to: 1 }, NOW)).toContain('Choose');
    expect(periodProblem({ from: 0, to: 4 * MINUTE }, NOW)).toContain('5 minutes');
    expect(periodProblem({ from: 0, to: 400 * DAY }, NOW)).toContain('at most');
    expect(periodProblem({ from: NOW, to: NOW + HOUR_MS }, NOW)).toContain('future');
  });

  it('chooses the exchange, the leverage and the clock', () => {
    expect(defaultExchange(rows, 'bybit-linear')).toBe('bybit-linear');
    expect(defaultExchange(rows, 'binance-spot')).toBe('binance-usdm');
    expect(defaultExchange([{ ...rows[0]!, market: 'spot' }], null)).toBe('binance-spot');
    expect(reportLeverage(rows)).toBe(20);
    expect(toUtc(rows[0]!, 120).entryTime).toBe(rows[0]!.entryTime - 120 * MINUTE);
    expect(offsetSamples(rows, 2).map((sample) => sample.time)).toEqual([
      rows[0]!.entryTime,
      rows[2]!.entryTime,
    ]);
    expect([0, 120, -330, 345].map(offsetLabel)).toEqual(['UTC', 'UTC+2', 'UTC−5:30', 'UTC+5:45']);
  });

  it('tests the traded markets with the settings, and the others on request', () => {
    const strategy = defaultStrategy();
    strategy.markets.whitelist = ['OTHERUSDT', 'SPAREUSDT'];
    strategy.markets.blacklist = ['OTHERUSDT'];
    const trades = rows.filter((row) => row.algorithm === 'd1.50 test');
    expect(marketsOf(trades, strategy)).toEqual({
      traded: ['OTHERUSDT', 'TESTUSDT'],
      untraded: ['SPAREUSDT'],
      notListed: ['TESTUSDT'],
    });
    const plan: CheckPlan = {
      strategy,
      exchange: 'bybit-linear',
      execution: { ...defaultExecution('binance-usdm'), orderLatencyMs: 77 },
      executionExchange: 'binance-usdm',
      bybitRecent: 'binance',
      trades,
      period: defaultPeriod(trades, NOW),
      withUntraded: false,
      offsetMinutes: 0,
      fileName: 'report.csv',
      algorithm: 'd1.50 test',
      leftOut: 2,
    };
    const request = checkRequest(plan);
    const parsed = RunRequestSchema.safeParse(request);
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(request.strategy.markets).toMatchObject({
      whitelist: ['OTHERUSDT', 'TESTUSDT'],
      blacklist: [],
      quoteAssets: [],
    });
    expect(request.execution).toMatchObject({
      orderLatencyMs: 77,
      leverage: 20,
      makerFee: defaultExecution('bybit-linear').makerFee,
      takerFee: defaultExecution('bybit-linear').takerFee,
    });
    expect(request.check).toMatchObject({ fileName: 'report.csv', leftOut: 2 });
    expect(request.check!.trades).toHaveLength(2);
    expect(strategy.markets.blacklist).toEqual(['OTHERUSDT']);

    const wider = checkRequest({ ...plan, withUntraded: true, exchange: 'binance-spot' });
    expect(wider.strategy.markets.whitelist).toEqual(['OTHERUSDT', 'TESTUSDT', 'SPAREUSDT']);
    expect(wider.execution.leverage).toBe(1);
  });
});

const HOUR_MS = 60 * MINUTE;
