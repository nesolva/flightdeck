// The board's smoke test, against synthetic fixtures: `npx playwright test test/ui.spec.mjs`.
// It runs the real daemon and server (test/ui/fixtures.mjs), so the page, its token and the API are the real ones.
import { expect, test } from '@playwright/test';
import { startFixtureBoard } from './ui/fixtures.mjs';

test.describe.configure({ mode: 'serial' });

let board;
test.beforeAll(async () => {
  board = await startFixtureBoard();
});
test.afterAll(async () => {
  await board?.stop();
});

const needsRow = (page, text) => page.locator('.needs .nrow', { hasText: text });

test('zooms in and out with the keyboard and the mouse', async ({ page }) => {
  await page.goto(board.url);
  await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();

  // Mouse: a card opens its roadmap, a row its task.
  await page.locator('a.card', { hasText: 'Checkout v2' }).click();
  await expect(page).toHaveURL(/#\/r\/[0-9a-f]{16}$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Checkout v2' })).toBeVisible();
  await page.locator('.trow', { hasText: 'Pay endpoint' }).click();
  await expect(page).toHaveURL(/#\/t\/[0-9a-f]{16}\.T-02$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Pay endpoint' })).toBeVisible();

  // Esc zooms out one level at a time, back to the board.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Checkout v2' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Acme' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();

  // Keyboard: arrows move between rows and cards, Enter zooms in.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator(':focus')).toHaveText(/T-02 Pay endpoint/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Pay endpoint' })).toBeVisible();

  // History: back returns to the board.
  await page.goBack();
  await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();
});

test('a deep link with a bare task id renders the task', async ({ page }) => {
  await page.goto(`${board.url}#/t/T-02`);
  await expect(page.getByRole('heading', { level: 1, name: 'Pay endpoint' })).toBeVisible();
  await expect(page.locator('.kicker')).toHaveText(/T-02/);
  // The link is rewritten to the task's full id, so a reload shows the same task.
  await expect(page).toHaveURL(/#\/t\/[0-9a-f]{16}\.T-02$/);
});

test('snoozing from the context menu hides the item', async ({ page }) => {
  await page.goto(board.url);
  const row = needsRow(page, 'T-02 Pay endpoint');
  await expect(row).toBeVisible();

  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Posponer' }).hover();
  await page.getByRole('menuitem', { name: '1 hora' }).click();

  await expect(row).toHaveCount(0);
  // The server agrees: after a reload it is still gone, and it is in the snoozed list.
  await page.reload();
  await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();
  await expect(needsRow(page, 'T-02 Pay endpoint')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '1 pospuesto' })).toBeVisible();

  // And the keyboard reaches the same menu: Shift+F10 on a focused row.
  await page.locator('.needs a.t').first().focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});
