import type { Page } from '@playwright/test';
import { chooseMarkets, draftOf, expect, openWithResult, runTest, test, toast } from './app.ts';
import { exportOf } from './moontrader-export.ts';

test.describe('history', () => {
  test('lists, compares and deletes tests', async ({ page }) => {
    await openWithResult(page, 'First');
    await page.getByRole('button', { name: 'Use these settings' }).click();
    await page.getByLabel('Name of these settings').fill('Second');
    await page.getByLabel('Distance', { exact: true }).fill('1');
    await runTest(page);
    await expect(page.getByRole('heading', { name: 'Second' })).toBeVisible();

    await page.getByRole('link', { name: 'History' }).click();
    const rows = page.getByRole('table', { name: 'Tests' }).locator('tbody tr');
    await expect(rows.nth(0)).toContainText('Second');
    await expect(rows.nth(1)).toContainText('First');
    const compare = page.getByRole('button', { name: /^Compare/ });
    await expect(compare).toBeDisabled();
    await rows.nth(0).getByRole('checkbox').check();
    await rows.nth(1).getByRole('checkbox').check();
    await compare.click();

    const dialog = page.getByRole('dialog', { name: 'Compare 2 tests' });
    await expect(dialog.getByRole('row', { name: /^Shot, distance/ })).toContainText('1');
    await expect(dialog.getByRole('row', { name: /^Net profit/ })).toContainText('Best');
    await expect(dialog.getByText('different periods')).toBeHidden();
    await dialog.getByRole('button', { name: 'First' }).click();
    await expect(page.getByRole('heading', { name: 'First' })).toBeVisible();

    await page.goBack();
    const before = await rows.count();
    await rows
      .nth(0)
      .getByRole('button', { name: /^Delete Second/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep' }).click();
    await expect(rows).toHaveCount(before);
    await rows
      .nth(0)
      .getByRole('button', { name: /^Delete Second/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(rows).toHaveCount(before - 1);
    await rows.nth(0).getByRole('link', { name: 'First' }).click();
    await expect(page.locator('.headline')).toBeVisible();
  });

  test('compares at most four', async ({ page }) => {
    await page.goto('/');
    await chooseMarkets(page, ['CALMUSDT']);
    for (let i = 0; i < 5; i++) {
      const address = page.url();
      await page.getByRole('button', { name: 'Run test' }).click();
      await expect.poll(() => page.url()).not.toBe(address);
      await expect(page.getByRole('heading', { name: 'No trade was completed' })).toBeVisible();
    }
    await page.getByRole('link', { name: 'History' }).click();
    const boxes = page.getByRole('checkbox');
    for (let i = 0; i < 4; i++) await boxes.nth(i).check();
    await expect(boxes.nth(4)).toBeDisabled();
    await boxes.nth(0).uncheck();
    await expect(boxes.nth(4)).toBeEnabled();
  });
});

test.describe('presets', () => {
  test('are saved, replaced, loaded and deleted', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Presets' }).click();
    await expect(page.getByText('No presets yet')).toBeVisible();
    await page.keyboard.press('Escape');

    const name = page.getByLabel('Name of these settings');
    const distance = page.getByLabel('Distance', { exact: true });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await name.fill('Fast coins');
    await distance.fill('2.2');
    await save.click();
    await expect(toast(page, 'Saved “Fast coins”')).toBeVisible();

    await distance.fill('3.3');
    await save.click();
    const replace = page.getByRole('dialog', { name: 'Replace “Fast coins”?' });
    await replace.getByRole('button', { name: 'Keep' }).click();
    await save.click();
    await replace.getByRole('button', { name: 'Replace' }).click();
    await expect(replace).toBeHidden();

    await name.fill('Something else');
    await distance.fill('9');
    await page.getByRole('button', { name: 'Presets' }).click();
    const list = page.getByRole('dialog', { name: 'Presets' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await list.getByRole('button', { name: /^Fast coins/ }).click();
    await expect(list).toBeHidden();
    await expect(name).toHaveValue('Fast coins');
    await expect(distance).toHaveValue('3.3');

    await page.getByRole('button', { name: 'Presets' }).click();
    await list.getByRole('button', { name: 'Delete preset Fast coins' }).click();
    await page
      .getByRole('dialog', { name: 'Delete “Fast coins”?' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(list.getByText('No presets yet')).toBeVisible();
    await list.getByRole('button', { name: 'Close' }).click();
    await expect(list).toBeHidden();
  });
});

test.describe('import from MoonTrader', () => {
  const openImport = async (page: Page) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Import from MoonTrader' }).click();
    return page.getByRole('dialog', { name: 'Import from MoonTrader' });
  };

  test('rejects what is not an algorithm', async ({ page }) => {
    const dialog = await openImport(page);
    const use = dialog.getByRole('button', { name: 'Use these settings' });
    await expect(use).toBeDisabled();
    await dialog.getByLabel('Copied algorithm').fill('hello');
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(use).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('reads a pasted export and lets one be chosen', async ({ page }) => {
    const dialog = await openImport(page);
    const text = exportOf([
      { name: 'Night', distance: 2.5 },
      { name: 'Day', distance: 4 },
    ]);
    await dialog.getByLabel('Copied algorithm').fill(text);
    await expect(dialog.getByRole('radio')).toHaveCount(2);
    await dialog.getByRole('radio', { name: 'Day' }).check();
    await expect(dialog.getByRole('heading', { name: 'Day' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Use these settings' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel('Name of these settings')).toHaveValue('Day');
    await expect(page.getByLabel('Distance', { exact: true })).toHaveValue('4');
    expect((await draftOf(page)).strategy.markets.whitelist).toEqual(['SOLUSDT', 'DOGEUSDT']);
    await runTest(page);
  });

  test('reads a file', async ({ page }) => {
    const dialog = await openImport(page);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      dialog.getByRole('button', { name: 'Open a file' }).click(),
    ]);
    const buffer = Buffer.from(exportOf([{ name: 'From a file', distance: 3 }]));
    await chooser.setFiles({ name: 'algo.json', mimeType: 'application/json', buffer });
    await expect(dialog.getByRole('heading', { name: 'From a file' })).toBeVisible();
  });
});

test.describe('the rest of the app', () => {
  test('downloaded data can be cleared', async ({ page }) => {
    await openWithResult(page);
    await page.getByRole('link', { name: 'Data' }).click();
    const clear = page.getByRole('button', { name: 'Clear downloaded data' });
    await expect(page.locator('.facts')).toContainText('shotlab-e2e');
    await clear.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Keep' }).click();
    await clear.click();
    await dialog.getByRole('button', { name: 'Clear' }).click();
    await expect(toast(page, 'Downloaded market data cleared')).toBeVisible();
    await expect(clear).toBeDisabled();
    await expect(page.locator('.facts dd').first()).toHaveText('0 B 0 files');
  });

  test('the guide and the logo lead where they say', async ({ page }) => {
    await page.goto('/#/guide');
    await expect(page.getByRole('heading', { name: 'How the test works' })).toBeVisible();
    await page.getByRole('link', { name: 'ShotLab' }).click();
    await expect(page.getByRole('heading', { name: 'Test your shots before' })).toBeVisible();
    await page.goto('/#/nowhere');
    await expect(page.getByRole('heading', { name: 'Test your shots before' })).toBeVisible();
  });

  test('the theme can be changed and is remembered', async ({ page }) => {
    await page.goto('/');
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Use the light theme' }).click();
    await expect(root).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(root).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Use the dark theme' }).click();
    await expect(root).toHaveAttribute('data-theme', 'dark');
  });

  for (const size of [
    { width: 390, height: 800 },
    { width: 820, height: 1000 },
    { width: 1100, height: 700 },
  ]) {
    test(`nothing is cut off at ${size.width} pixels`, async ({ page }) => {
      await page.setViewportSize(size);
      await openWithResult(page);
      const overflow = () =>
        page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(await overflow()).toBeLessThanOrEqual(0);
      if (size.width < 940) {
        const run = page.getByRole('button', { name: 'Run test' });
        await expect(run).toBeHidden();
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        await expect(run).toBeVisible();
        await expect(page.locator('.headline')).toBeHidden();
        await page.getByRole('button', { name: 'Result', exact: true }).click();
      }
      await expect(page.locator('.headline')).toBeVisible();
      await page.getByRole('table', { name: 'Trades' }).locator('tbody tr').first().click();
      await expect(page.getByRole('img', { name: /^Price of/ })).toBeVisible();
      const box = (await page.getByRole('dialog').boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      await page.keyboard.press('Escape');
      for (const name of ['Optimize', 'Check', 'History', 'Data', 'Guide']) {
        await page.getByRole('link', { name }).click();
        expect(await overflow(), name).toBeLessThanOrEqual(0);
      }
    });
  }
});
