// Where the board puts each roadmap and each wait: `npx playwright test test/board-states.spec.mjs`. The page, its
// code and its token are the real server's; `/api/board` is the synthetic payload of `statesBoard` (ui/fixtures.mjs).
import { expect, test } from '@playwright/test';
import { startFixtureBoard, statesBoard } from './ui/fixtures.mjs';

const ROADMAPS = '#/v/roadmaps';

let board;
test.beforeAll(async () => {
  board = await startFixtureBoard();
});
test.afterAll(async () => {
  await board?.stop();
});

// Opens the app on the payload, after `change` edits it. Returns the page's errors as they come.
async function open(page, change = () => {}, hash = '') {
  const payload = statesBoard();
  change(payload);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await page.route('**/api/board', (route) => route.fulfill({ json: payload }));
  await page.goto(`${board.url}${hash}`);
  await expect(page.locator('main h2').first()).toBeVisible();
  return errors;
}

const section = (page, name) => page.locator('main section:not(.block)', { has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });
const titles = (page, name) => section(page, name).locator('.card .title, .road .name > span:first-child');
const needsRow = (page, text) => page.locator('.needs .nrow', { has: page.locator('a.t', { hasText: text }) });

test('board states: sections', async ({ page }) => {
  await open(page, undefined, ROADMAPS);
  await expect(page.locator('main h2')).toHaveText(['En vuelo4', 'Sin movimiento2', 'Sin empezar1', 'Terminados']);
  await expect(titles(page, 'En vuelo')).toHaveText(['Invoice export', 'Checkout v2', 'Mobile sync', 'Audit trail']);
  await expect(titles(page, 'Sin movimiento')).toHaveText(['Search rewrite', 'Catalog importer']);
  await expect(titles(page, 'Sin empezar')).toHaveText(['Loyalty points']);
  await expect(titles(page, 'Terminados')).toHaveText(['Billing v1', 'Onboarding']);
  // Big cards only for what moves.
  await expect(page.locator('a.card')).toHaveCount(4);
  // An old `needs you` roadmap is drawn nowhere but in the wait it has.
  await expect(page.locator('a.card, a.road', { hasText: 'Refund rules' })).toHaveCount(0);

  await page.goto(board.url);
  await expect(page.getByRole('heading', { name: /^Te esperan/ })).toHaveText('Te esperan6');
  await expect(needsRow(page, 'Refund window')).toContainText('Refund rules');

  // The project screen splits the same way.
  await page.goto(`${board.url}#/p/Acme`);
  await expect(page.getByRole('heading', { level: 1, name: 'Acme' })).toBeVisible();
  await expect(titles(page, 'En vuelo')).toHaveText(['Invoice export', 'Checkout v2', 'Audit trail']);
  await expect(titles(page, 'Sin movimiento')).toHaveText(['Catalog importer']);
  await expect(titles(page, 'Sin empezar')).toHaveText(['Loyalty points']);
  await expect(titles(page, 'Terminados')).toHaveText(['Billing v1']);
  await expect(page.locator('.band .stats')).toContainText('3 roadmaps en vuelo');
});

test('board states: why', async ({ page }) => {
  await open(page, (payload) => {
    const idle = { ...payload.cards.find((c) => c.id === 'search'), id: 'docs', title: 'Docs site', quiet: { days: 20, inProgress: 0, withoutPull: 0, withoutSession: 0 } };
    payload.cards.push(idle);
  }, ROADMAPS);
  const row = (title) => section(page, 'Sin movimiento').locator('a.road', { hasText: title }).locator('.say');
  await expect(row('Search rewrite')).toHaveText('5 en curso, 3 sin PR, 4 sin sesión · sin cambios hace 20 días');
  await expect(page.getByText('5 en curso')).toHaveCount(1);
  await expect(row('Docs site')).toHaveText('sin cambios hace 20 días');
  await expect(row('Catalog importer')).toHaveText('No se pudo leer');

  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page.getByRole('dialog', { name: 'Filtros' })).toContainText('Sin movimiento');
  await expect(page.locator('body')).not.toContainText(/trancad/i);
  await page.keyboard.press('Escape');
  for (const pane of ['notificaciones', 'limpieza']) {
    await page.goto(`${board.url}#/ajustes/${pane}`);
    await expect(page.locator('main')).toContainText('sin movimiento');
    await expect(page.locator('body')).not.toContainText(/tranc/i);
  }
});

test('board states: gate', async ({ page }) => {
  await open(page);
  const row = needsRow(page, 'T-04 Go live');
  await expect(row.locator('.state')).toHaveText('Paso tuyo');
  await expect(row.locator('.gate')).toHaveText('turn on the live payment keys');
  await expect(row.locator('a.t')).toHaveAttribute('href', '#/t/checkout.T-04');
});

test('board states: children', async ({ page }) => {
  await open(page);
  const rows = page.locator('.needs .nrow');
  const parent = rows.filter({ hasText: 'Un hijo pregunta' });
  const child = needsRow(page, 'T-03 Pay button');
  const alone = needsRow(page, 'Dependency bump');
  await expect(parent).toHaveCount(1);
  // The child comes right under its parent, further in; a child on its own is a row like the parent's.
  await expect(parent.locator('+ .nrow')).toContainText('T-03 Pay button');
  const left = async (row) => (await row.locator('.saying').boundingBox()).x;
  expect(await left(child)).toBeGreaterThan(await left(parent) + 16);
  expect(await left(alone)).toBe(await left(parent));
  await expect(alone.locator('.state')).toHaveText('Pide permiso');

  // Without its parent on screen the child is a plain row.
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('T-03');
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toHaveClass(/child/);
});

test('board states: several children', async ({ page }) => {
  await open(page, (payload) => {
    const at = payload.needsYou.findIndex((i) => i.parent);
    payload.needsYou.splice(at + 1, 0, { ...payload.needsYou[at], session: 'claude:c3', id: 'T-05', task: 'checkout.T-05', title: 'T-05 Receipt' });
  });
  await expect(page.locator('.needs .nrow', { hasText: '2 hijos preguntan' })).toHaveCount(1);
  await expect(page.locator('.needs .nrow.child')).toHaveCount(2);
});

test('board states: replaced', async ({ page }) => {
  await open(page, undefined, ROADMAPS);
  const done = section(page, 'Terminados');
  await expect(done.locator('a.road', { hasText: 'Billing v1' }).locator('.tag')).toHaveText('Reemplazado');
  await expect(done.locator('.tag')).toHaveCount(1);
  await expect(page.locator('a.card', { hasText: 'Billing v1' })).toHaveCount(0);
});

test('board states: filter alias', async ({ page }) => {
  await open(page, undefined, ROADMAPS);
  const search = page.getByRole('searchbox', { name: 'Buscar' });
  const roadmaps = page.locator('main a.card, main a.road');
  for (const typed of ['estado:sin-movimiento', 'estado:trancado']) {
    await search.fill('');
    await expect(roadmaps).toHaveCount(9);
    await search.fill(typed);
    await expect(roadmaps).toHaveText([/Search rewrite/]);
  }
  // A filter saved under the old name keeps working, and says its new one.
  await search.fill('');
  await page.evaluate(() => localStorage.setItem('fdeck.filters', JSON.stringify({ states: ['trancado'] })));
  await page.reload();
  await expect(roadmaps).toHaveText([/Search rewrite/]);
  await expect(page.locator('.chip')).toContainText('Sin movimiento');
});

test('board states: old payload', async ({ page }) => {
  const errors = await open(page, (payload) => {
    delete payload.staleDays;
    for (const card of payload.cards) delete card.quiet;
  }, ROADMAPS);
  await expect(section(page, 'Sin movimiento').locator('a.road', { hasText: 'Search rewrite' }).locator('.say'))
    .toHaveText('sin cambios hace 20 días');
  // With no `staleDays`, nothing is taken for old.
  await expect(titles(page, 'En vuelo')).toHaveCount(6);
  expect(errors).toEqual([]);
});
