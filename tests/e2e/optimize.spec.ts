import type { Page } from '@playwright/test';
import type { SearchSetup } from '../../src/web/lib/search.ts';
import { chooseMarkets, draftOf, expect, test, toast } from './app.ts';

const setupOf = (page: Page): Promise<SearchSetup> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('shotlab.search') ?? 'null') as SearchSetup);

const panel = (page: Page) => page.getByLabel('Search settings');

/** Test settings with trades on the offline exchange, then the Optimize page. */
async function openOptimize(page: Page, name = 'Search me', markets = ['SOLUSDT', 'DOGEUSDT']) {
  await page.goto('/');
  await page.getByLabel('Name of these settings').fill(name);
  await chooseMarkets(page, markets);
  await page.getByRole('button', { name: '4h', exact: true }).click();
  const priceStep = page.getByRole('switch', { name: 'Price step filter' });
  if (await priceStep.isChecked()) await priceStep.click();
  await page.getByRole('link', { name: 'Optimize' }).click();
  await expect(page.getByRole('heading', { name: 'Find the best settings' })).toBeVisible();
}

async function startSearch(page: Page) {
  await panel(page).getByLabel('At least this many trades', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Start search' }).click();
  await expect(page.getByRole('heading', { name: /^Search for/ })).toBeVisible({ timeout: 30_000 });
}

test.describe('the search setup', () => {
  test.beforeEach(({ page }) => openOptimize(page));

  test('starts from the test settings', async ({ page }) => {
    const start = panel(page).locator('.start-point');
    await expect(start).toContainText('Search me');
    await expect(start).toContainText('Binance USDT-M');
    await expect(start).toContainText('The last 4 h');
    await expect(start).toContainText('SOLUSDT, DOGEUSDT');
    // The suggested ranges contain the current values.
    const draft = await draftOf(page);
    const setup = await setupOf(page);
    expect(setup.parameters.map((parameter) => parameter.id)).toEqual([
      'shot.distance',
      'takeProfit.percent',
    ]);
    const [distance] = setup.parameters;
    expect(distance!.min).toBeLessThanOrEqual(draft.strategy.shot.distance);
    expect(distance!.max).toBeGreaterThanOrEqual(draft.strategy.shot.distance);
    await expect(panel(page).getByText('All 25 combinations')).toBeVisible();

    await panel(page).getByRole('link', { name: 'Test page' }).click();
    await expect(page.getByLabel('Test settings')).toBeVisible();
  });

  test('checks the ranges before a search can start', async ({ page }) => {
    const start = page.getByRole('button', { name: 'Start search' });
    const from = panel(page).getByLabel('Distance, from');
    const step = panel(page).getByLabel('Distance, step');
    await step.fill('0');
    await expect(panel(page).getByText('Must be more than 0')).toBeVisible();
    await expect(start).toBeDisabled();
    await step.fill('0.001');
    await expect(panel(page).getByText(/at most 40 are allowed/)).toBeVisible();
    await step.fill('0.2');
    await from.fill('9');
    await expect(panel(page).getByText('Must not be smaller than “from”')).toBeVisible();
    await from.fill('0.5');
    await expect(start).toBeEnabled();
    await panel(page).getByLabel('At least this many trades', { exact: true }).fill('0');
    await expect(start).toBeDisabled();
    await panel(page).getByLabel('At least this many trades', { exact: true }).fill('3');
    await expect(start).toBeEnabled();
    expect((await setupOf(page)).minTrades).toBe(3);
  });

  test('settings can be added, swapped and removed', async ({ page }) => {
    const add = panel(page).getByRole('button', { name: 'Add a setting' });
    await add.click();
    await add.click();
    await expect(panel(page).locator('.search-parameter')).toHaveCount(4);
    await expect(add).toBeDisabled();
    await expect(panel(page).getByText(/of [\d,]+ combinations/)).toBeVisible();

    await panel(page).getByLabel('Setting 1', { exact: true }).selectOption('Stop loss');
    await expect(panel(page).getByLabel('Stop loss, from')).toBeVisible();
    // A setting that is already searched is not offered twice.
    await expect(
      panel(page)
        .getByLabel('Setting 2', { exact: true })
        .locator('option', { hasText: 'Stop loss' }),
    ).toHaveCount(0);

    await panel(page).getByRole('button', { name: 'Remove Stop loss' }).click();
    await expect(panel(page).locator('.search-parameter')).toHaveCount(3);
    await expect(add).toBeEnabled();
    expect((await setupOf(page)).parameters.map((parameter) => parameter.id)).not.toContain(
      'stopLoss.percent',
    );
  });

  test('the goal, check part and budget are remembered', async ({ page }) => {
    await panel(page).getByRole('button', { name: 'Profit factor' }).click();
    await panel(page).getByRole('button', { name: 'Off' }).click();
    await panel(page).getByLabel('Try at most', { exact: true }).selectOption('1,000 variants');
    await page.reload();
    const setup = await setupOf(page);
    expect(setup).toMatchObject({
      objective: 'profitFactor',
      validationPercent: 0,
      maxVariants: 1000,
    });
    await expect(panel(page).getByRole('button', { name: 'Profit factor' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('waits for the test settings to be fixed', async ({ page }) => {
    await page.getByRole('link', { name: 'Test', exact: true }).click();
    await page.getByRole('button', { name: 'Clear whitelist' }).click();
    await page.getByRole('link', { name: 'Optimize' }).click();
    await expect(panel(page).getByText(/on the Test page must be fixed first/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start search' })).toBeDisabled();
  });
});

test.describe('a finished search', () => {
  test('compares, maps and lists its variants and hands one back', async ({ page }) => {
    await openOptimize(page, 'Found it');
    await startSearch(page);
    await expect(
      page.getByText(/25 variants of 25 tried in .*, .* of it calculating on \d+ threads?/),
    ).toBeVisible();

    const comparison = page.getByRole('region', {
      name: 'Best variant compared with your settings',
    });
    await expect(comparison.getByRole('heading', { name: 'Best variant' })).toBeVisible();
    await expect(comparison.getByText(/^Check part \(from/)).toBeVisible();
    await expect(
      comparison.getByText('The best of 25 variants with at least 1 trade'),
    ).toBeVisible();
    await expect(page.getByText(/marked “too few”/)).toBeHidden();
    await expect(comparison.locator('.verdict')).toBeVisible();

    const map = page.getByRole('figure', { name: 'Net profit by Distance and Take profit' });
    const cells = map.locator('button.heat-cell');
    await expect(cells).toHaveCount(25);
    await expect(map.locator('[data-marked]')).toHaveCount(1);
    await cells.nth(3).hover();
    await expect(map.locator('output')).toContainText('Distance');

    const rows = page.getByRole('table', { name: 'Variants' }).locator('tbody tr');
    await expect(rows).toHaveCount(25);
    await rows.nth(4).click();
    await expect(rows.nth(4)).toHaveAttribute('aria-selected', 'true');
    await expect(comparison.getByRole('heading', { name: 'Chosen variant' })).toBeVisible();
    const distance = Number.parseFloat((await rows.nth(4).locator('td').nth(1).innerText()) ?? '');
    const takeProfit = Number.parseFloat(
      (await rows.nth(4).locator('td').nth(2).innerText()) ?? '',
    );

    // Rows also answer to the keyboard, and cells of the map choose their variant.
    await rows.nth(0).press('Enter');
    await expect(comparison.getByRole('heading', { name: 'Best variant' })).toBeVisible();
    await map.locator('button.heat-cell:not([data-marked])').first().click();
    await expect(comparison.getByRole('heading', { name: 'Chosen variant' })).toBeVisible();
    await rows.nth(4).press(' ');
    await expect(rows.nth(4)).toHaveAttribute('aria-selected', 'true');

    await comparison.getByRole('button', { name: 'Use this variant' }).click();
    await expect(toast(page, 'Settings loaded on the Test page')).toBeVisible();
    await expect(page).toHaveURL(/#\/test$/);
    const draft = await draftOf(page);
    expect(draft.strategy.shot.distance).toBe(distance);
    expect(draft.strategy.takeProfit.percent).toBe(takeProfit);
    expect(draft.strategy.general.name).toBe('Found it');
    expect(draft.range.type).toBe('custom');
  });

  test('one setting shows as a strip, more as chosen pairs', async ({ page }) => {
    await openOptimize(page, 'Axes');
    await panel(page).getByRole('button', { name: 'Remove Take profit' }).click();
    await startSearch(page);
    await expect(page.getByRole('figure', { name: 'Net profit by Distance' })).toBeVisible();
    await expect(page.locator('button.heat-cell')).toHaveCount(5);

    await page.getByRole('link', { name: 'All searches' }).click();
    const add = panel(page).getByRole('button', { name: 'Add a setting' });
    await add.click();
    await add.click();
    await panel(page).getByLabel('Setting 2', { exact: true }).selectOption('Take profit');
    await panel(page).getByLabel('Setting 3', { exact: true }).selectOption('Buffer');
    await panel(page).getByLabel('Buffer, step').fill('0.5');
    await panel(page).getByLabel('Distance, step').fill('0.8');
    await panel(page).getByLabel('Take profit, step').fill('0.4');
    await startSearch(page);
    const across = page.getByLabel('Setting across');
    await expect(across).toHaveValue('0');
    await page.getByLabel('Setting up').selectOption('Buffer');
    await expect(
      page.getByRole('figure', { name: 'Net profit by Distance and Buffer' }),
    ).toBeVisible();
    await across.selectOption('Take profit');
    await expect(
      page.getByRole('figure', { name: 'Net profit by Take profit and Buffer' }),
    ).toBeVisible();
  });

  test('explains variants with too few trades', async ({ page }) => {
    await openOptimize(page, 'Too few');
    await panel(page).getByLabel('At least this many trades', { exact: true }).fill('10000');
    await page.getByRole('button', { name: 'Start search' }).click();
    await expect(
      page.getByRole('heading', { name: 'No variant reached 10,000 trades' }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByText(
        /^All 25 variants made fewer than 10,000 trades in the searched part, so none can be the best/,
      ),
    ).toBeVisible();
    const rows = page.getByRole('table', { name: 'Variants' }).locator('tbody tr');
    await expect(rows.first()).toContainText('too few');
    await expect(rows.first()).toHaveAttribute('data-ineligible', 'true');

    await rows.first().click();
    const comparison = page.getByRole('region', {
      name: 'Best variant compared with your settings',
    });
    await expect(comparison.getByRole('heading', { name: 'Chosen variant' })).toBeVisible();
    await expect(comparison.locator('.verdict')).toContainText('Too few trades to count');
    await expect(comparison.locator('.verdict')).toContainText('at least 10,000');

    await page.getByRole('button', { name: 'About With neighbours' }).click();
    await expect(page.getByText(/averaged with the variants one step up or down/)).toBeVisible();
  });

  test('is listed and can be deleted after a confirmation', async ({ page }) => {
    await openOptimize(page, 'Listed');
    await startSearch(page);
    await page.getByRole('button', { name: 'Delete this search' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep' }).click();
    await page.getByRole('link', { name: 'All searches' }).click();

    const rows = page.getByRole('table', { name: 'Searches' }).locator('tbody tr');
    await expect(rows.first()).toContainText('Listed');
    await expect(rows.first()).toContainText('Distance, Take profit');
    const before = await rows.count();
    await rows.first().getByRole('button', { name: 'Delete the search for Listed' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(rows).toHaveCount(before - 1);

    await page.goto('/#/optimize/20990101000000-00000000');
    await expect(page.getByRole('heading', { name: 'This search no longer exists' })).toBeVisible();
  });
});

test('a search shows its progress and can be cancelled while it loads', async ({ page }) => {
  await openOptimize(page, 'Slow', ['SLOWUSDT']);
  await page.getByRole('link', { name: 'Test', exact: true }).click();
  await page.getByRole('button', { name: '1h', exact: true }).click();
  await page.getByRole('switch', { name: 'Fast mode' }).click();
  await page.getByRole('link', { name: 'Optimize' }).click();
  await page.getByRole('button', { name: 'Start search' }).click();
  await expect(page.getByRole('heading', { name: 'Searching settings for Slow' })).toBeVisible();
  await expect(page.locator('.steps li[data-state=now]')).toContainText('Loading trades');

  // Data cannot be cleared while a search runs.
  await page.getByRole('link', { name: 'Data' }).click();
  await expect(page.getByRole('button', { name: 'Clear downloaded data' })).toBeDisabled();
  await page.goBack();

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'The search was cancelled' })).toBeVisible();
});
