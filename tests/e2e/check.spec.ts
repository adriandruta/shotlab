import type { APIRequestContext, Page } from '@playwright/test';
import { importMoonTrader } from '../../src/shared/moontrader.ts';
import {
  HOUR,
  defaultExecution,
  type RunRequest,
  type RunResult,
  type SimTrade,
} from '../../src/shared/types.ts';
import { expect, test } from './app.ts';

/** Settings as MoonTrader's "Copy" button writes them. */
const SETTINGS = [
  'VERSION: 2',
  '###START###',
  'algorithmName=0=Shots Group;',
  'version=0=17;',
  'info=53="e2e WL";',
  'marketType=8=3;',
  'whiteList=24="SOLUSDT,DOGEUSDT,SUIUSDT";',
  'side=8=1;',
  'distance=4=1.5;',
  'buffer=4=0.5;',
  'takeProfitIsOn=11=true;',
  'takeProfitPercentage=4=0.7;',
  'stopLossIsOn=11=true;',
  'stopLossPercentage=4=1.0;',
  'togglePriceStepFilter=33={',
  '  "toggle": false,',
  '  "min": 0.0,',
  '  "max": 0.25',
  '};',
  '',
].join('\r\n');

const EXIT_CODES: Record<SimTrade['exitReason'], string> = {
  takeProfit: 'TP',
  stopLoss: 'SL',
  secondStop: 'TS',
  liquidation: 'LIQ',
  open: 'M',
};

const two = (value: number) => String(value).padStart(2, '0');
/** The way MoonTrader writes times: yy/MM/dd HH:mm:ss. */
function reportTime(time: number): string {
  const date = new Date(time);
  return (
    `${two(date.getUTCFullYear() % 100)}/${two(date.getUTCMonth() + 1)}/${two(date.getUTCDate())} ` +
    `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`
  );
}

interface ReportTrade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  exit: string;
}

function reportOf(trades: ReportTrade[]): string {
  const header =
    'Id,Date/Time,MarketType,Symbol,Type,OpenTime,OpenPrice,ClosePrice,ExecutedQty,' +
    'ExecutedQtyUSDT,SideType,PNLUSDT,FeeUSDT,TotalUSDT,Closed,Opened,IsEmulated,Leverage';
  const rows = trades.map((trade, i) => {
    const notional = 100;
    const pnl = ((trade.exitPrice - trade.entryPrice) / trade.entryPrice) * notional;
    return [
      1000 + i,
      reportTime(trade.exitTime),
      'FUTURES',
      trade.symbol.toLowerCase(),
      'ALPHA',
      reportTime(trade.entryTime),
      trade.entryPrice,
      trade.exitPrice,
      notional / trade.entryPrice,
      notional,
      'BUY',
      pnl,
      0.08,
      pnl - 0.08,
      `"${trade.exit}"`,
      '"SG: e2e WL"',
      'False',
      10,
    ].join(',');
  });
  // A trade made by hand, which the check leaves out.
  const manual = rows[0]!.replace('"SG: e2e WL"', '"Manual"').replace(/^\d+/, '999');
  return [header, ...rows, manual].join('\r\n');
}

/** The trades ShotLab itself makes with these settings, to stand in for the real bot. */
async function simulatedTrades(request: APIRequestContext, from: number, to: number) {
  const [imported] = importMoonTrader(SETTINGS);
  const body: RunRequest = {
    exchange: 'binance-usdm',
    range: { type: 'custom', from, to },
    strategy: imported!.strategy,
    execution: defaultExecution('binance-usdm'),
    smartDownload: true,
    bybitRecent: 'binance',
  };
  const created = await request.post('/api/runs', { data: body });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/runs/${id}`)).json()) as { status: string }).status,
      {
        timeout: 30_000,
      },
    )
    .toBe('done');
  const result = (await (await request.get(`/api/runs/${id}/result`)).json()) as RunResult;
  await request.delete(`/api/runs/${id}`);
  return result.trades.filter((trade) => trade.exitReason !== 'open');
}

/** A datetime-local value some minutes after another; both are in the browser's time zone. */
function laterInput(value: string, minutes: number): string {
  const date = new Date(new Date(value).getTime() + minutes * 60_000);
  return (
    `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T` +
    `${two(date.getHours())}:${two(date.getMinutes())}`
  );
}

async function upload(page: Page, label: string, name: string, text: string) {
  await page.getByLabel(label, { exact: true }).setInputFiles({
    name,
    mimeType: name.endsWith('.csv') ? 'text/csv' : 'text/plain',
    buffer: Buffer.from(text),
  });
}

test.describe('checking against real trades', () => {
  test('compares a report with ShotLab and explains the differences', async ({ page, request }) => {
    const to = Math.floor(Date.now() / HOUR) * HOUR - 2 * HOUR;
    const from = to - 3 * HOUR;
    const trades = await simulatedTrades(request, from, to);
    expect(trades.length).toBeGreaterThanOrEqual(4);

    // The "real" bot made the same trades, but missed the last one and made one more that ShotLab
    // cannot have made: far below the price, half an hour away from any of its own trades.
    const [kept, dropped] = [trades.slice(0, -1), trades.at(-1)!];
    const lonely = kept[1]!;
    const real: ReportTrade[] = kept.map((trade) => ({
      ...trade,
      exit: EXIT_CODES[trade.exitReason],
    }));
    real.splice(2, 0, {
      symbol: lonely.symbol,
      entryTime: lonely.entryTime + 30_000,
      exitTime: lonely.entryTime + 35_000,
      entryPrice: lonely.entryPrice * 0.8,
      exitPrice: lonely.entryPrice * 0.81,
      exit: 'TP',
    });

    await page.goto('/#/check');
    await expect(
      page.getByRole('heading', { name: 'Check ShotLab against real trades' }),
    ).toBeVisible();
    await expect(page.getByText('No check yet')).toBeVisible();

    // A wrong file first: it is named, and nothing can be run.
    await upload(page, 'Trade report', 'notes.csv', 'just,some\ncolumns,here');
    await expect(page.getByRole('alert')).toContainText('not a MoonTrader trade report');
    await upload(page, 'Algorithm settings', 'algo.txt', SETTINGS);
    await expect(page.getByText(/e2e WL.*buy at 1\.5%/)).toBeVisible();
    await upload(page, 'Trade report', 'bot_report.csv', reportOf(real));
    await expect(page.getByText(`${real.length + 1} trades on`)).toBeVisible();
    await expect(page.getByText('and 1 by hand')).toBeVisible();

    const setup = page.getByRole('region', { name: 'What will be checked' });
    await expect(setup.getByLabel('Algorithm in the report', { exact: true })).toHaveValue(
      'e2e WL',
    );
    await expect(setup.getByText(/prices fit UTC/)).toBeVisible({ timeout: 15_000 });
    await expect(setup.getByText(`${real.length} real trades of “e2e WL”`)).toBeVisible();
    await expect(setup.getByText('1 other row of the report left out (1 manual)')).toBeVisible();
    await expect(setup.getByText('Leverage 10×, as in the report.')).toBeVisible();

    // Another clock moves the trades, and the period with them.
    const start = setup.getByLabel('From', { exact: true });
    const utcStart = await start.inputValue();
    await setup.getByLabel('Report times', { exact: true }).selectOption({ label: 'UTC+12' });
    await expect(setup.getByText('You chose another one.')).toBeVisible();
    await expect(start).not.toHaveValue(utcStart);
    await setup.getByLabel('Report times', { exact: true }).selectOption({ label: 'UTC' });
    await expect(start).toHaveValue(utcStart);

    // A period without the trades cannot be checked.
    const end = setup.getByLabel('To', { exact: true });
    const utcEnd = await end.inputValue();
    await end.fill(utcStart);
    await expect(setup.getByText('The check must cover at least 5 minutes')).toBeVisible();
    await expect(setup.getByRole('button', { name: 'Run the check' })).toBeDisabled();
    // The period starts a quarter of an hour before the first trade.
    await end.fill(laterInput(utcStart, 10));
    await expect(setup.getByText('No real trade lies in this period.')).toBeVisible();
    await expect(setup.getByRole('button', { name: 'Run the check' })).toBeDisabled();
    await end.fill(utcEnd);

    await setup.getByRole('button', { name: 'Run the check' }).click();
    await expect(page).toHaveURL(/#\/check\/\d/);
    const panel = page.getByRole('region', { name: 'Comparison with real trades' });
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText(
      `ShotLab made ${kept.length} of the bot’s ${real.length} trades`,
    );
    // ShotLab also trades in the margins of the period, when the bot shows no sign of running.
    await expect(panel.getByText('Bot probably not running')).toBeVisible();
    // The same settings on the same trades: only the report's made-up fees differ a little.
    await expect(panel.getByText('Close to real.')).toBeVisible();
    await expect(panel).toContainText(
      /very likely lies between [+−]0\.0\d% and [+−]0\.0\d% per trade/,
    );
    const perTrade = panel.locator('.check-figures div', { hasText: 'ShotLab per trade' });
    await expect(perTrade.locator('dd')).toHaveText(/^[+−]0\.0\d% [+−]0\.0\d% to [+−]0\.0\d%$/);
    await expect(panel.getByText('Why trades differ')).toBeVisible();

    const table = panel.getByRole('table', { name: 'Real and simulated trades' });
    await panel.getByRole('button', { name: new RegExp('^Missed ') }).click();
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table).toContainText(lonely.symbol);
    await panel.getByRole('button', { name: new RegExp('^Extra ') }).click();
    await expect(table).toContainText(dropped.symbol);
    await panel.getByRole('button', { name: new RegExp('^All ') }).click();
    expect(await table.locator('tbody tr').count()).toBeGreaterThan(real.length);

    // The missed trade: ShotLab's order was far from the fill the bot got.
    await panel.getByRole('button', { name: new RegExp('^Missed ') }).click();
    await table.locator('tbody tr').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('further away than the real fill');
    await expect(dialog.getByRole('img')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // A matched trade can be stepped through.
    await panel.getByRole('button', { name: new RegExp('^All ') }).click();
    await table.locator('tbody tr').first().click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await page.keyboard.press('Escape');

    // The check is listed on the Check page and opens again from there.
    await page.getByRole('link', { name: '← All checks' }).click();
    await page.getByRole('link', { name: 'e2e WL' }).click();
    await expect(panel).toBeVisible();

    // Nothing is cut off on a phone, neither the comparison nor a trade.
    await page.setViewportSize({ width: 390, height: 800 });
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await table.locator('tbody tr').first().click();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: '← All checks' }).click();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });

  test('stops and asks for a restart when the server is older than the page', async ({
    page,
    problems,
  }) => {
    // What a ShotLab started before the Check page existed answers.
    await page.route('**/api/checks/time-offset', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Nothing here: POST /api/checks/time-offset' }),
      }),
    );
    const now = Date.now() - 3 * HOUR;
    const trade: ReportTrade = {
      symbol: 'SOLUSDT',
      entryTime: now,
      exitTime: now + 5000,
      entryPrice: 150,
      exitPrice: 151,
      exit: 'TP',
    };
    await page.goto('/#/check');
    await upload(page, 'Algorithm settings', 'algo.txt', SETTINGS);
    await upload(page, 'Trade report', 'bot_report.csv', reportOf([trade]));
    const setup = page.getByRole('region', { name: 'What will be checked' });
    await expect(setup.getByRole('alert')).toContainText(
      'Close the ShotLab window, start it again',
    );
    await expect(setup.getByRole('button', { name: 'Run the check' })).toBeDisabled();
    // The browser logs the 404 this test asked for; nothing else may go wrong.
    const expected = problems.filter((text) => text.includes('status of 404'));
    expect(expected).toHaveLength(1);
    problems.splice(problems.indexOf(expected[0]!), 1);
  });
});
