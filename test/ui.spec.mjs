// The board's smoke test, against synthetic fixtures: `npx playwright test test/ui.spec.mjs`.
// It runs the real daemon and server (test/ui/fixtures.mjs), so the page, its token and the API are the real ones.
import fs from 'node:fs';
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

// Closing a finished task (T-08): the dry run, then slide to confirm by mouse, touch or keyboard. Each one closes a
// real worktree of the fixture's acme-pay repo.
const dialog = (page) => page.getByRole('dialog');
const slider = (page) => page.getByRole('slider', { name: 'Deslizá para cerrar la tarea' });

async function openFromTask(page, id) {
  await page.goto(`${board.url}#/t/${id}`);
  await page.getByRole('button', { name: 'Cerrar tarea…' }).click();
  await expect(dialog(page).getByText('se liberan')).toBeVisible();
}

async function expectClosed(page, id) {
  await expect(dialog(page).getByText(`${id} cerrada`)).toBeVisible();
  await expect(dialog(page).getByText('liberados')).toBeVisible();
  expect(fs.existsSync(board.worktrees[id])).toBe(false);
}

test('closing with the mouse: a tap only hints, a short slide goes back, a full one closes', async ({ page }) => {
  await openFromTask(page, 'T-11');
  await expect(dialog(page).getByText('feat/receipt-pdf')).toBeVisible();
  const box = await slider(page).boundingBox();
  const y = box.y + box.height / 2;

  await page.mouse.click(box.x + 23, y);
  await expect(slider(page)).toHaveClass(/hint/);
  await page.mouse.move(box.x + 23, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, y, { steps: 5 });
  await page.mouse.up();
  await expect(slider(page)).toHaveAttribute('aria-valuenow', '0');
  expect(fs.existsSync(board.worktrees['T-11'])).toBe(true);

  await page.mouse.move(box.x + 23, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 8, y, { steps: 10 });
  await page.mouse.up();
  await expectClosed(page, 'T-11');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('closing by sliding a finger', async ({ page }) => {
    await openFromTask(page, 'T-12');
    const box = await slider(page).boundingBox();
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', box.x + 23);
    for (let x = box.x + 43; x < box.x + box.width - 8; x += 20) await touch('touchMove', x);
    await touch('touchMove', box.x + box.width - 8);
    await touch('touchEnd');
    await expectClosed(page, 'T-12');
  });
});

test('closing with the keyboard, from a finished row\'s menu', async ({ page }) => {
  await page.goto(`${board.url}#/t/T-13`);
  await expect(page.getByRole('heading', { level: 1, name: 'Tax lines' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Receipts' })).toBeVisible();

  const openMenuItem = async () => {
    await page.locator('.trow', { hasText: 'Tax lines' }).locator('a.t').focus();
    await page.keyboard.press('Shift+F10');
    for (let i = 0; i < 8 && !(await page.getByRole('menuitem', { name: 'Cerrar tarea…' }).evaluate((n) => n === document.activeElement)); i++) {
      await page.keyboard.press('ArrowDown');
    }
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText('se liberan')).toBeVisible();
  };
  // Esc closes the dialog and nothing else.
  await openMenuItem();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Receipts' })).toBeVisible();

  await openMenuItem();
  await page.keyboard.press('Tab');
  await expect(slider(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(slider(page)).toHaveClass(/hint/);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect(slider(page)).toHaveAttribute('aria-valuenow', '75');
  expect(fs.existsSync(board.worktrees['T-13'])).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expectClosed(page, 'T-13');
});
