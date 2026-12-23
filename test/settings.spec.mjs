// Ajustes in the app: `npx playwright test test/settings.spec.mjs`, over the synthetic fixtures with the real daemon
// and server, so every save goes through the guarded write to config.json.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startFixtureBoard } from './ui/fixtures.mjs';

test.describe.configure({ mode: 'serial' });

let board;
test.beforeAll(async () => {
  board = await startFixtureBoard();
  // A roadmap in one of the two globex-* repos, so a confirmed group shows on the board after the rescan.
  const plan = path.join(board.root, 'globex-ios', 'docs', 'plan');
  fs.mkdirSync(plan, { recursive: true });
  fs.writeFileSync(path.join(plan, 'ROADMAP.md'), '# Globex launch: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
    '| [T-01](tasks/T-01.md) Store listing | globex-ios | in progress | |\n');
});
test.afterAll(async () => {
  await board?.stop();
});

const config = () => JSON.parse(fs.readFileSync(path.join(board.home, 'config.json'), 'utf8'));
const PANES = ['General', 'Proyectos', 'Notificaciones', 'Apariencia', 'Autopilot', 'Integraciones', 'Limpieza', 'Actualización'];

test('⌘, opens Ajustes, the side nav reaches every pane by click and by keyboard, Esc goes back', async ({ page }) => {
  await page.goto(`${board.url}#/v/roadmaps`);
  await page.locator('a.card', { hasText: 'Checkout v2' }).click();
  await expect(page).toHaveURL(/#\/r\//);
  const roadmap = page.url();
  await page.keyboard.press('Meta+Comma');
  await expect(page).toHaveURL(/#\/ajustes\/general$/);
  const nav = page.getByRole('navigation', { name: 'Ajustes' });
  for (const name of PANES) {
    await nav.getByRole('link', { name }).click();
    await expect(page.getByRole('region', { name })).toBeVisible();
  }
  await nav.getByRole('link', { name: 'General' }).focus();
  for (const name of PANES.slice(1)) {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name })).toBeVisible();
    await expect(nav.getByRole('link', { name })).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(roadmap);
});

test('Tarjetas on moves the board cards without a reload and is saved to config.json', async ({ page }) => {
  await page.goto(`${board.url}#/ajustes/apariencia`);
  const cards = page.getByRole('switch', { name: 'Tarjetas' });
  await expect(cards).toHaveAttribute('aria-checked', 'false');
  await cards.click();
  await expect(cards).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => config().appearance?.animateCards).toBe(true);
  await page.goto(`${board.url}#/v/roadmaps`);
  const blob = page.locator('a.card.anim .drift .blob').first();
  await expect(blob).toBeVisible();
  const before = await blob.getAttribute('style');
  await expect.poll(() => blob.getAttribute('style')).not.toBe(before);
  await page.goto(`${board.url}#/ajustes/apariencia`);
  await page.getByRole('switch', { name: 'Tarjetas' }).click();
  await expect.poll(() => config().appearance?.animateCards).toBe(false);
});

test('Tema Oscuro reaches a second open page through the event stream', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto(`${board.url}#/v/roadmaps`);
  await expect(other.locator('a.card').first()).toBeVisible();
  await page.goto(`${board.url}#/ajustes/apariencia`);
  await page.getByRole('group', { name: 'Tema' }).getByRole('button', { name: 'Oscuro' }).click();
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark', { timeout: 2000 });
  await page.getByRole('group', { name: 'Tema' }).getByRole('button', { name: 'Sistema' }).click();
  await expect(other.locator('html')).not.toHaveAttribute('data-theme', /./, { timeout: 2000 });
});

test('Agregar carpeta with a path that does not exist shows the server\'s words and adds nothing', async ({ page }) => {
  const before = config().roots;
  await page.goto(`${board.url}#/ajustes/general`);
  const field = page.getByRole('textbox', { name: 'Agregar carpeta' });
  await field.fill('~/no-such-folder-for-flightdeck');
  await page.getByRole('button', { name: 'Agregar' }).click();
  await expect(page.getByRole('alert')).toHaveText('Esa carpeta no existe.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(config().roots).toEqual(before);
  await expect(page.locator('.srow .mono', { hasText: 'no-such-folder' })).toHaveCount(0);
});

test('Agrupar on a prefix suggestion confirms the project and the board groups its repos', async ({ page }) => {
  await page.goto(`${board.url}#/ajustes/proyectos`);
  const suggestion = page.locator('.srow', { hasText: 'con el prefijo globex-' });
  await expect(suggestion).toBeVisible();
  await suggestion.getByRole('button', { name: 'Agrupar globex' }).click();
  await expect.poll(() => config().projects?.globex).toEqual(['globex-*']);
  await expect(page.locator('.srow', { hasText: 'globex-* · confirmado' })).toContainText('2 repos');
  await expect(suggestion).toHaveCount(0);
  await page.goto(`${board.url}#/v/roadmaps`);
  await expect(page.locator('a.card', { hasText: 'Globex launch' }).locator('.proj')).toHaveText('globex · globex-ios');
});

test('the first click after typing in a list editor lands: Listo closes it and the list is saved', async ({ page }) => {
  await page.goto(`${board.url}#/ajustes/general`);
  await page.getByRole('button', { name: 'Editar: Excluir' }).click();
  const area = page.getByRole('textbox', { name: 'Patrones a excluir, uno por línea' });
  await area.press('End');
  await area.pressSequentially('\n**/tmp/**');
  await page.getByRole('button', { name: 'Listo: Excluir' }).click();
  await expect(area).toHaveCount(0);
  await expect.poll(() => config().exclude.at(-1)).toBe('**/tmp/**');
});
