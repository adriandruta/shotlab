import type { Locator } from '@playwright/test';
import { chooseMarkets, draftOf, expect, section, settings, test } from './app.ts';

/** Switches on everything and adds one entry to every list, so that all controls are on screen. */
async function openEverything(panel: Locator): Promise<void> {
  const off = panel.locator('[role=switch][aria-checked=false]');
  const switchOn = async () => {
    while ((await off.count()) > 0) await off.first().click();
  };
  await switchOn();
  const add = panel.getByRole('button', { name: /^Add / });
  for (let i = 0; i < (await add.count()); i++) await add.nth(i).click();
  await switchOn();
  const closed = panel.locator('.section-title[aria-expanded=false]');
  while ((await closed.count()) > 0) await closed.first().click();
}

test.describe('every control changes the settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openEverything(settings(page));
  });

  test('switches', async ({ page }) => {
    const switches = settings(page).getByRole('switch');
    const count = await switches.count();
    expect(count).toBeGreaterThan(35);
    for (let i = 0; i < count; i++) {
      const item = switches.nth(i);
      const name = `${i} ${await item.getAttribute('aria-label')}`;
      const before = await draftOf(page);
      await item.click();
      await expect(item, name).toHaveAttribute('aria-checked', 'false');
      expect(await draftOf(page), name).not.toEqual(before);
      await item.click();
      await expect(item, name).toHaveAttribute('aria-checked', 'true');
      expect(await draftOf(page), name).toEqual(before);
    }
  });

  test('number fields', async ({ page }) => {
    const inputs = settings(page).locator('.number input');
    const count = await inputs.count();
    expect(count).toBeGreaterThan(55);
    for (let i = 0; i < count; i++) {
      const input = inputs.nth(i);
      const name = `${i} ${await input.getAttribute('aria-label')}`;
      const old = await input.inputValue();
      const before = JSON.stringify(await draftOf(page));
      // The lower end of a range moves down, everything else up, which keeps all values valid.
      const value = Number(old) + (name.endsWith(', from') ? -1 : 1);
      await input.fill(String(value));
      await expect(input, name).not.toHaveAttribute('aria-invalid');
      const after = JSON.stringify(await draftOf(page));
      expect(after, name).not.toBe(before);
      expect(after, name).toContain(String(value));
    }
    await expect(page.getByRole('button', { name: 'Run test' })).toBeEnabled();
  });

  test('drop-down lists', async ({ page }) => {
    const lists = settings(page).locator('select:not(:has(option[value="bybit-linear"]))');
    const count = await lists.count();
    expect(count).toBeGreaterThan(20);
    for (let i = 0; i < count; i++) {
      const list = lists.nth(i);
      const old = await list.inputValue();
      const values = await list
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      for (const value of values.filter((item) => item !== old).slice(0, 3)) {
        const before = JSON.stringify(await draftOf(page));
        await list.selectOption(value);
        await expect(list).toHaveValue(value);
        expect(JSON.stringify(await draftOf(page)), `${i} ${value}`).not.toBe(before);
      }
      await list.selectOption(old);
    }
  });

  test('button groups', async ({ page }) => {
    const groups = settings(page).locator('.segmented');
    const count = await groups.count();
    expect(count).toBeGreaterThanOrEqual(7);
    for (let i = 0; i < count; i++) {
      const group = groups.nth(i);
      const name = await group.getAttribute('aria-label');
      const buttons = group.getByRole('button');
      const first = await group.locator('[aria-pressed=true]').innerText();
      for (let b = 0; b < (await buttons.count()); b++) {
        const button = buttons.nth(b);
        if ((await button.getAttribute('aria-pressed')) === 'true') continue;
        const before = JSON.stringify(await draftOf(page));
        await button.click();
        await expect(button, `${name} ${b}`).toHaveAttribute('aria-pressed', 'true');
        await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
        expect(JSON.stringify(await draftOf(page)), `${name} ${b}`).not.toBe(before);
      }
      await group.getByRole('button', { name: first, exact: true }).click();
    }
  });

  test('help buttons explain their setting', async ({ page }) => {
    const buttons = settings(page).locator('.help');
    const count = await buttons.count();
    expect(count).toBeGreaterThan(40);
    for (let i = 0; i < count; i++) {
      const button = buttons.nth(i);
      const tip = button.locator('xpath=following-sibling::*[1]');
      await button.scrollIntoViewIfNeeded();
      await button.hover();
      await expect(tip).toBeVisible();
      expect((await tip.innerText()).length).toBeGreaterThan(15);
      const box = (await tip.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
      await page.mouse.move(1000, 300);
      await expect(tip).toBeHidden();
    }
  });

  test('lists can be shortened again', async ({ page }) => {
    const remove = settings(page).locator('.rule .icon-button, .interval .icon-button');
    let left = await remove.count();
    expect(left).toBeGreaterThan(7);
    while (left > 0) {
      const before = JSON.stringify(await draftOf(page));
      await remove.first().click();
      await expect(remove).toHaveCount(--left);
      expect(JSON.stringify(await draftOf(page))).not.toBe(before);
    }
  });
});

test.describe('markets', () => {
  test.beforeEach(({ page }) => page.goto('/'));

  test('are found while typing, by mouse and keyboard', async ({ page }) => {
    await chooseMarkets(page, []);
    const input = page.getByRole('combobox', { name: 'Whitelist' });
    await input.fill('do');
    const options = page.getByRole('listbox', { name: 'Whitelist suggestions' });
    await expect(options.getByRole('option')).toHaveText(['DOGEUSDT']);
    await options.getByRole('option', { name: 'DOGEUSDT' }).click();
    await input.fill('s');
    await input.press('ArrowDown');
    await input.press('ArrowDown');
    await input.press('ArrowUp');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    expect((await draftOf(page)).strategy.markets.whitelist).toHaveLength(2);
    await input.press('Backspace');
    expect((await draftOf(page)).strategy.markets.whitelist).toEqual(['DOGEUSDT']);
    await input.press('Escape');
    await expect(options).toBeHidden();
  });

  test('can be pasted as a list, copied, removed and cleared', async ({ page }) => {
    await chooseMarkets(page, []);
    await page.evaluate(() => navigator.clipboard.writeText('solusdt, SUIUSDT;BTCUSDT  XYZUSDT'));
    const input = page.getByRole('combobox', { name: 'Whitelist' });
    await input.focus();
    await page.keyboard.press('ControlOrMeta+V');
    const list = async () => (await draftOf(page)).strategy.markets.whitelist;
    expect(await list()).toEqual(['SOLUSDT', 'SUIUSDT', 'BTCUSDT', 'XYZUSDT']);
    await expect(page.locator('.chip[data-unknown=true]')).toHaveText('XYZUSDT');
    await page.getByRole('button', { name: 'Remove XYZUSDT' }).click();
    await page.getByRole('button', { name: 'Copy whitelist' }).click();
    await expect(page.getByRole('status')).toContainText('Whitelist copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'SOLUSDT, SUIUSDT, BTCUSDT',
    );
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.toast')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear whitelist' }).click();
    await expect(page.getByText('Choose markets or a quote asset')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run test' })).toBeDisabled();
  });

  test('fold up when there are many', async ({ page }) => {
    const many = Array.from({ length: 40 }, (_, i) => `COIN${i}USDT`);
    await chooseMarkets(page, []);
    await page.evaluate((text) => navigator.clipboard.writeText(text), many.join(','));
    await page.getByRole('combobox', { name: 'Whitelist' }).focus();
    await page.keyboard.press('ControlOrMeta+V');
    await expect(page.locator('.chip')).toHaveCount(24);
    await page.getByRole('button', { name: 'Show all 40' }).click();
    await expect(page.locator('.chip')).toHaveCount(40);
    await page.getByRole('button', { name: 'Show fewer' }).click();
    await expect(page.locator('.chip')).toHaveCount(24);
  });

  test('of a whole quote asset replace the list without losing it', async ({ page }) => {
    const markets = async () => (await draftOf(page)).strategy.markets;
    const { whitelist } = await markets();
    await page.getByRole('button', { name: 'All of a quote asset' }).click();
    expect(await markets()).toMatchObject({ whitelist: [], quoteAssets: ['USDT'] });
    await expect(page.getByText('6 markets. The first test')).toBeVisible();
    const blacklist = page.getByRole('combobox', { name: 'Blacklist' });
    await blacklist.fill('SLOWUSDT');
    await blacklist.press('Enter');
    await expect(page.getByText('5 markets. The first test')).toBeVisible();
    const types = page.getByRole('combobox', { name: 'Types' });
    await types.fill('meme');
    await types.press('Enter');
    expect((await markets()).types).toEqual(['Meme']);
    await page.getByRole('button', { name: 'Chosen markets' }).click();
    expect(await markets()).toMatchObject({ whitelist, quoteAssets: [] });
  });
});

test.describe('period and exchange', () => {
  test.beforeEach(({ page }) => page.goto('/'));

  test('a custom period starts from the chosen one and is checked', async ({ page }) => {
    await page.getByRole('button', { name: '4h', exact: true }).click();
    await page.getByRole('button', { name: 'Custom' }).click();
    const range = async () => (await draftOf(page)).range as { from: number; to: number };
    const { from, to } = await range();
    expect(to - from).toBe(4 * 3_600_000);
    await page.getByLabel('From', { exact: true }).fill('2026-03-01T10:00');
    await page.getByLabel('Until', { exact: true }).fill('2026-03-01T12:30');
    await expect(page.getByText('1 Mar, 10:00 – 12:30, your local time')).toBeVisible();
    expect((await range()).to - (await range()).from).toBe(2.5 * 3_600_000);
    await page.getByLabel('Until', { exact: true }).fill('2026-03-01T09:00');
    await expect(page.getByText('The test must cover at least 5 minutes')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run test' })).toBeDisabled();
    await page.getByLabel('Until', { exact: true }).fill('2026-06-01T09:00');
    await expect(page.getByText('The test can cover at most 31 days')).toBeVisible();
    await page.getByLabel('Until', { exact: true }).fill('');
    await expect(page.getByText('Choose a date and time')).toBeVisible();
    await page.getByRole('button', { name: '1h', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Run test' })).toBeEnabled();
  });

  test('spot allows no short selling and has its own fees', async ({ page }) => {
    const side = page.getByRole('group', { name: 'Side' });
    await side.getByRole('button', { name: 'Sell' }).click();
    await page.getByLabel('Exchange', { exact: true }).selectOption('binance-spot');
    await expect(side.getByRole('button')).toHaveText(['Buy']);
    expect(await draftOf(page)).toMatchObject({
      strategy: { order: { side: 'buy' } },
      execution: { makerFee: 0.1, leverage: 1 },
    });
    await expect(page.getByLabel('Leverage', { exact: true })).toHaveCount(0);
    await page.getByLabel('Exchange', { exact: true }).selectOption('binance-usdm');
    await expect(side.getByRole('button')).toHaveCount(2);
  });

  test('Bybit asks what to do with days that are not published yet', async ({ page }) => {
    await page.getByLabel('Exchange', { exact: true }).selectOption('bybit-linear');
    await expect(page.getByText('Bybit publishes its trades once a day')).toBeVisible();
    await page.getByRole('button', { name: 'Do not run' }).click();
    expect((await draftOf(page)).bybitRecent).toBe('block');
    await page.getByRole('button', { name: 'Run test' }).click();
    await expect(page.getByRole('heading', { name: 'The test stopped' })).toBeVisible();
    await expect(page.getByText('Bybit USDT perps has published its trades up to')).toBeVisible();
    await page.getByRole('button', { name: 'Use Binance trades' }).click();
    expect((await draftOf(page)).bybitRecent).toBe('binance');
  });
});

test.describe('working hours', () => {
  test('are set per day, with several intervals', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('switch', { name: 'Working hours' }).click();
    const hours = section(page, 'Working hours');
    const value = async () => (await draftOf(page)).strategy.workingHours;
    await hours.getByRole('button', { name: 'Sun' }).click();
    expect((await value()).days).toEqual([1, 2, 3, 4, 5, 6]);
    await hours.getByLabel('Every day, interval 1, from').fill('22:00');
    await hours.getByLabel('Every day, interval 1, to').fill('02:30');
    await hours.getByRole('button', { name: 'Add interval' }).click();
    expect((await value()).weekly).toEqual([
      { from: '22:00', to: '02:30' },
      { from: '09:00', to: '18:00' },
    ]);
    await hours.getByRole('button', { name: 'Each day its own' }).click();
    await expect(hours.locator('.intervals')).toHaveCount(6);
    await hours.getByLabel('Wed, interval 1, from').fill('07:15');
    expect((await value()).daily[3]![0]!.from).toBe('07:15');
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
      await hours.getByRole('button', { name: day, exact: true }).click();
    }
    await expect(hours.getByText('No day is chosen')).toBeVisible();
  });
});

test.describe('the panel', () => {
  test.beforeEach(({ page }) => page.goto('/'));

  test('keeps the settings after a reload', async ({ page }) => {
    await page.getByLabel('Name of these settings').fill('Kept');
    await page.getByLabel('Distance', { exact: true }).fill('2,75');
    await page.getByLabel('Distance', { exact: true }).blur();
    await expect(page.getByLabel('Distance', { exact: true })).toHaveValue('2.75');
    await page.reload();
    await expect(page.getByLabel('Name of these settings')).toHaveValue('Kept');
    await expect(page.getByLabel('Distance', { exact: true })).toHaveValue('2.75');
  });

  test('points to the first mistake', async ({ page }) => {
    await page.getByLabel('Slippage', { exact: true }).fill('abc');
    await page.getByLabel('Leverage', { exact: true }).fill('500');
    await expect(page.getByText('Enter a number')).toBeVisible();
    await expect(page.getByText('At most 200')).toBeVisible();
    await page.getByRole('button', { name: 'Period', exact: true }).click();
    await page.getByRole('button', { name: '2 settings to fix' }).click();
    await expect(page.getByLabel('Leverage', { exact: true })).toBeFocused();
    await expect(page.getByLabel('Leverage', { exact: true })).toBeInViewport();
    await page.getByLabel('Leverage', { exact: true }).fill('10');
    await page.getByLabel('Slippage', { exact: true }).fill('0');
    await expect(page.getByRole('button', { name: 'Run test' })).toBeEnabled();
  });

  test('requires a name', async ({ page }) => {
    await page.getByLabel('Name of these settings').fill(' ');
    await expect(page.getByText('Give the strategy a name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  });

  test('jumps to every group', async ({ page }) => {
    const jump = page.getByRole('navigation', { name: 'Settings groups' });
    const titles = {
      Account: 'Account and conditions',
      General: 'General settings',
      Filters: 'Filters',
      Exits: 'Take profit and stop loss',
      Shot: 'Shot order',
      Markets: 'Markets',
      Period: 'Exchange and period',
    };
    for (const [label, title] of Object.entries(titles)) {
      const button = jump.getByRole('button', { name: label });
      await button.click();
      await expect(
        settings(page).getByRole('heading', { name: title, exact: true }),
      ).toBeInViewport();
      await expect(button).toHaveAttribute('aria-current', 'true');
    }
  });

  test('folds sections up and shows their values', async ({ page }) => {
    const title = page.getByRole('button', { name: /^Price step filter/ });
    await expect(title).toHaveText('Price step filter0 to 0.25%');
    await title.click();
    await expect(page.getByLabel('Price step, to')).toBeVisible();
    await title.click();
    await expect(page.getByLabel('Price step, to')).toBeHidden();
    // Clicking the title of something that is off also switches it on.
    await page.getByRole('button', { name: 'Listing filter', exact: true }).click();
    await expect(page.getByRole('switch', { name: 'Listing filter' })).toBeChecked();
  });
});
