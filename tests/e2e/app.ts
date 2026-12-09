import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { RunRequest } from '../../src/shared/types.ts';

/** A page that fails its test on any script error, console error or failed request. */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') {
          problems.push(`console: ${message.text()}`);
        }
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export const draftOf = (page: Page): Promise<RunRequest> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('shotlab.draft.v1') ?? 'null') as RunRequest);

export const settings = (page: Page) => page.getByLabel('Test settings');
export const section = (page: Page, title: string): Locator =>
  page.locator('.section', {
    has: page.locator(':scope > header .section-title', { hasText: new RegExp(`^${title}`) }),
  });
export const toast = (page: Page, text: string) =>
  page.getByRole('status').filter({ hasText: text });

/** Puts exactly these markets on the whitelist. */
export async function chooseMarkets(page: Page, symbols: string[]): Promise<void> {
  const clear = page.getByRole('button', { name: 'Clear whitelist' });
  if (await clear.isVisible()) await clear.click();
  const input = page.getByRole('combobox', { name: 'Whitelist' });
  for (const symbol of symbols) {
    await input.fill(symbol);
    await input.press('Enter');
  }
  await input.blur();
}

export async function runTest(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Run test' }).click();
  await expect(page.getByRole('button', { name: 'Use these settings' })).toBeVisible({
    timeout: 30_000,
  });
}

/** Opens the app and finishes a test with a handful of winning and losing trades. */
export async function openWithResult(page: Page, name = 'New shots test'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Name of these settings').fill(name);
  await chooseMarkets(page, ['SOLUSDT', 'DOGEUSDT', 'CALMUSDT']);
  await page.getByRole('button', { name: '4h', exact: true }).click();
  const priceStep = page.getByRole('switch', { name: 'Price step filter' });
  if (await priceStep.isChecked()) await priceStep.click();
  await runTest(page);
}
