import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  chooseMarkets,
  draftOf,
  expect,
  openWithResult,
  runTest,
  settings,
  test,
  toast,
} from './app.ts';

const cells = (page: Page, table: string, column: number) =>
  page
    .getByRole('table', { name: table })
    .locator(`tbody tr td:nth-child(${column})`)
    .allInnerTexts();
const toNumber = (text: string) => Number(text.replace('−', '-').replace(/[^\d.-]/g, ''));

test.describe('a finished test', () => {
  test.beforeEach(({ page }) => openWithResult(page));

  test('adds up', async ({ page }) => {
    const table = page.getByRole('table', { name: 'Trades' });
    // Positions that were still open at the end are listed, but not counted.
    const reasons = await cells(page, 'Trades', 7);
    const listed = (await cells(page, 'Trades', 9)).map(toNumber);
    const profits = listed.filter((_, i) => reasons[i] !== 'Still open');
    expect(profits.length).toBeGreaterThan(20);
    const headline = page.locator('.headline');
    const total = toNumber(await headline.locator('.hero strong .num').innerText());
    expect(profits.reduce((sum, value) => sum + value, 0)).toBeCloseTo(total, 1);
    const wins = profits.filter((value) => value > 0).length;
    await expect(headline.locator('.record-text')).toContainText(`${wins} successful`);
    await expect(headline.locator('.record-text')).toContainText(`${profits.length - wins} not`);
    await expect(headline.getByText('2 of 3')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Trades' })).toContainText(String(listed.length));
    await expect(table.locator('tbody tr')).toHaveCount(listed.length);
    const exits = await page.locator('.exits li').allInnerTexts();
    expect(exits.join(' ')).toContain('Take profit');
    expect(exits.join(' ')).toContain('Stop loss');
  });

  test('the trade list can be filtered and searched', async ({ page }) => {
    const rows = page.getByRole('table', { name: 'Trades' }).locator('tbody tr');
    const all = await rows.count();
    const outcome = page.getByRole('group', { name: 'Outcome' });
    await outcome.getByRole('button', { name: 'Successful', exact: true }).click();
    const wins = await rows.count();
    expect((await cells(page, 'Trades', 9)).every((text) => text.startsWith('+'))).toBe(true);
    await outcome.getByRole('button', { name: 'Not successful' }).click();
    expect((await rows.count()) + wins).toBe(all);
    expect((await cells(page, 'Trades', 9)).every((text) => text.startsWith('−'))).toBe(true);
    await outcome.getByRole('button', { name: 'All' }).click();
    await page.getByLabel('Search market').fill('doge');
    expect(new Set(await cells(page, 'Trades', 2))).toEqual(new Set(['DOGEUSDT']));
    await page.getByLabel('Search market').fill('nothing');
    await expect(page.getByText('No trade matches')).toBeVisible();
    await page.getByLabel('Search market').fill('');
    await expect(rows).toHaveCount(all);
  });

  test('every column sorts in both directions', async ({ page }) => {
    for (const tab of ['Trades', 'Markets']) {
      await page.getByRole('tab', { name: tab }).click();
      const headers = page.getByRole('table', { name: tab }).getByRole('columnheader');
      for (let i = 0; i < (await headers.count()); i++) {
        const header = headers.nth(i);
        await header.getByRole('button').click();
        const first = await header.getAttribute('aria-sort');
        const one = await cells(page, tab, i + 1);
        await header.getByRole('button').click();
        const second = await header.getAttribute('aria-sort');
        expect([first, second].sort()).toEqual(['ascending', 'descending']);
        const two = await cells(page, tab, i + 1);
        expect([...one].sort()).toEqual([...two].sort());
        if (new Set(one).size > 1) expect(one[0]).not.toBe(two[0]);
      }
    }
  });

  test('a trade opens with its chart, which can be zoomed', async ({ page }) => {
    const rows = page.getByRole('table', { name: 'Trades' }).locator('tbody tr');
    const count = await rows.count();
    await rows.nth(1).click();
    const dialog = page.getByRole('dialog');
    const chart = dialog.getByRole('img', { name: /^Price of/ });
    await expect(chart).toBeVisible();
    await expect(dialog.getByText(`Trade 2 of ${count}`)).toBeVisible();
    await expect(dialog.locator('.marker')).toHaveCount(2);

    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + 100);
    await expect(dialog.locator('.chart-tip')).toContainText('Price');
    const labels = () => chart.locator('text').allTextContents();
    const before = await labels();
    await page.mouse.move(box.x + box.width * 0.35, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + 120, { steps: 5 });
    await expect(dialog.locator('.selection')).toBeVisible();
    await page.mouse.up();
    expect(await labels()).not.toEqual(before);
    await dialog.getByRole('button', { name: 'Show all' }).click();
    await page.mouse.move(box.x + box.width + 60, box.y);
    expect(await labels()).toEqual(before);

    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.getByText(`Trade 3 of ${count}`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Previous' }).click();
    await dialog.getByRole('button', { name: 'Previous' }).click();
    await expect(dialog.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // By keyboard as well.
    await rows.last().focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // And a click beside the window closes it.
    await rows.first().click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(dialog).toBeHidden();
  });

  test('the profit curve shows values under the pointer', async ({ page }) => {
    const chart = page.getByRole('img', { name: /^Net profit over time/ });
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.7, box.y + 80);
    await expect(page.locator('.chart-tip')).toContainText('Net profit');
    await page.mouse.move(5, 5);
    await expect(page.locator('.chart-tip')).toBeHidden();
  });

  test('tabs show markets, filters and data, also by arrow keys', async ({ page }) => {
    await page.getByRole('tab', { name: 'Trades' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Markets' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('table', { name: 'Markets' }).locator('tbody tr')).toHaveCount(3);
    await page.getByRole('tab', { name: 'Why it waited' }).click();
    await expect(page.getByText('Nothing was held back')).toBeVisible();
    await page.getByRole('tab', { name: 'Test data' }).click();
    await expect(page.getByRole('tabpanel')).toContainText('Binance USDT-M');
    await expect(page.getByRole('tabpanel')).toContainText('Busiest minute');
  });

  test('exports its trades as a table', async ({ page }) => {
    const rows = await page.getByRole('table', { name: 'Trades' }).locator('tbody tr').count();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Export CSV' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^shotlab-.*\.csv$/);
    const lines = (await readFile(await download.path(), 'utf8')).trimEnd().split('\r\n');
    expect(lines).toHaveLength(rows + 1);
    expect(lines[0]).toContain('symbol,side,entry_time_utc');
  });

  test('hands its settings back, with the exact period', async ({ page }) => {
    const distance = page.getByLabel('Distance', { exact: true });
    await distance.fill('7');
    await page.getByRole('button', { name: 'Use these settings' }).click();
    await expect(distance).toHaveValue('1.5');
    await expect(toast(page, 'Settings loaded')).toBeVisible();
    expect((await draftOf(page)).range.type).toBe('custom');
    const net = page.locator('.hero strong');
    const first = await net.innerText();
    const address = page.url();
    await runTest(page);
    await expect.poll(() => page.url()).not.toBe(address);
    await expect(net).toHaveText(first);
  });

  test('can be deleted after a confirmation', async ({ page }) => {
    await page.getByRole('button', { name: 'Delete this test' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this test?' });
    await dialog.getByRole('button', { name: 'Keep' }).click();
    await expect(dialog).toBeHidden();
    const address = page.url();
    await page.getByRole('button', { name: 'Delete this test' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('heading', { name: 'Test your shots before' })).toBeVisible();
    await page.goto(address);
    await expect(page.getByText('This test no longer exists')).toBeVisible();
  });
});

test.describe('other outcomes', () => {
  test('a test without trades explains itself', async ({ page }) => {
    await page.goto('/');
    await chooseMarkets(page, ['CALMUSDT']);
    await page.getByRole('switch', { name: 'Symbol delta filter' }).click();
    await page.getByRole('button', { name: 'Add delta filter' }).click();
    await page.getByLabel('Delta, from').fill('50');
    await page.getByLabel('Delta, to').fill('60');
    await runTest(page);
    await expect(page.getByRole('heading', { name: 'No trade was completed' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Why it waited' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.waiting li')).toContainText('100.0%');
    await expect(page.locator('.headline-empty')).toContainText(
      'What stopped it most: Symbol delta filter',
    );
    await page.getByRole('tab', { name: 'Trades' }).click();
    await expect(page.getByRole('heading', { name: 'No trades' })).toBeVisible();
  });

  test('a running test shows its progress and can be cancelled', async ({ page }) => {
    await page.goto('/');
    await chooseMarkets(page, ['SLOWUSDT']);
    await page.getByRole('button', { name: '1h', exact: true }).click();
    await page.getByRole('switch', { name: 'Fast mode' }).click();
    await page.getByRole('button', { name: 'Run test' }).click();
    await expect(page.locator('.steps li[data-state=now]')).toContainText('Loading trades');
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', /^[1-9]/);
    const first = page.url();

    // A second one waits in line; data cannot be cleared meanwhile.
    await page.getByRole('button', { name: 'Run test' }).click();
    await expect(page.getByText('Waiting for the running test')).toBeVisible();
    await page.getByRole('link', { name: 'Data' }).click();
    await expect(page.getByRole('button', { name: 'Clear downloaded data' })).toBeDisabled();
    await page.getByRole('link', { name: 'History' }).click();
    await expect(page.locator('.status').first()).toHaveText('Waiting');
    await page.goBack();
    await page.goBack();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'The test was cancelled' })).toBeVisible();
    await page.goto(first);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'The test was cancelled' })).toBeVisible();
  });

  test('an unknown market is reported', async ({ page }) => {
    await page.goto('/');
    await chooseMarkets(page, ['SOLUSDT', 'NOPEUSDT']);
    await page.getByRole('switch', { name: 'Price step filter' }).click();
    await runTest(page);
    await expect(page.getByRole('note')).toContainText('left out: NOPEUSDT');
  });

  test('a lost server is reported', async ({ page, problems }) => {
    await page.goto('/');
    await expect(settings(page)).toBeVisible();
    await page.route('**/api/runs', (route) => route.abort());
    await page.getByRole('button', { name: 'Run test' }).click();
    await expect(page.locator('.toast-error')).toContainText('ShotLab');
    expect(problems.splice(0).every((text) => text.includes('net::ERR_FAILED'))).toBe(true);
  });

  test('many trades are shown page by page', async ({ page }) => {
    await page.goto('/');
    await chooseMarkets(page, ['SOLUSDT', 'DOGEUSDT', 'SUIUSDT']);
    await page.getByRole('switch', { name: 'Price step filter' }).click();
    // A whole day that is already in Binance's daily files: the recent-trades API allows only
    // about 100 requests a minute, which would make the test depend on the time of day.
    const day = new Date(Date.now() - 4 * 86_400_000);
    const local = (hours: number) =>
      `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}T${String(hours).padStart(2, '0')}:00`;
    await page.getByRole('button', { name: 'Custom' }).click();
    await page.getByLabel('From', { exact: true }).fill(local(0));
    await page.getByLabel('Until', { exact: true }).fill(local(23));
    await runTest(page);
    const rows = page.getByRole('table', { name: 'Trades' }).locator('tbody tr');
    await expect(rows).toHaveCount(100);
    await page.getByRole('button', { name: /^Show \d+ more$/ }).click();
    expect(await rows.count()).toBeGreaterThan(100);
  });
});
