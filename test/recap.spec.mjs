// The card to share, on the made-up board of test/ui/demo.mjs. The numbers are made up here: that board has no git and no
// transcripts with tokens.
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { startDemo } from './ui/demo.mjs';

let demo;
test.beforeAll(async () => {
  demo = await startDemo();
});
test.afterAll(() => demo?.stop());

const WEEK = {
  period: 'week', from: '2026-12-14T00:00:00.000Z', to: '2026-12-20T20:00:00.000Z', roadmaps: 4, tasks: 37, results: 12,
  lines: { added: 12480, removed: 310, commits: 41 }, tokens: { total: 8_240_000, claude: 8_000_000, codex: 240_000, models: [] },
  days: { active: 6, total: 7 }, agents: ['claude', 'codex'], projects: ['Tienda', 'Lámparas'], finished: [],
};
const serve = (page, data) => page.route('**/api/recap/*', (route) => route.fulfill({ json: { ...data, period: route.request().url().split('/').pop() } }));
const card = (page) => page.locator('canvas.recapcard');

test('the card shows the numbers, what the user chooses, and no project until they say so', async ({ page, context }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await serve(page, WEEK);
  await page.goto(demo.url);
  await page.getByRole('link', { name: 'Compartir mi semana' }).click();
  await expect(card(page)).toHaveAttribute('aria-label', /^Mi semana con Claude y Codex\. .*4 roadmaps\. 37 tareas\. 12\.480 líneas\. 8,2M tokens$/);
  expect(await page.evaluate(() => document.fonts.check('700 56px "Flightdeck B612 Mono"'))).toBe(true);
  await page.getByRole('checkbox', { name: 'Tokens usados' }).uncheck();
  await page.getByRole('checkbox', { name: 'Días con trabajo' }).check();
  await page.getByRole('textbox', { name: 'Título' }).fill('Lanzamos la tienda');
  await expect(card(page)).toHaveAttribute('aria-label', /^Lanzamos la tienda\. .*12\.480 líneas\. 6 días$/);
  await expect(card(page)).not.toHaveAttribute('aria-label', /Lámparas/);
  await page.getByRole('checkbox', { name: 'Mostrar los nombres de mis proyectos' }).check();
  await expect(card(page)).toHaveAttribute('aria-label', /Tienda\. Lámparas/);
  await page.getByRole('button', { name: '30 días' }).click();
  await expect(page.getByRole('button', { name: '30 días' })).toHaveAttribute('aria-pressed', 'true');
  // What was chosen is there the next time.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Título' })).toHaveValue('Lanzamos la tienda');
  await expect(page.getByRole('checkbox', { name: 'Tokens usados' })).not.toBeChecked();

  await page.getByRole('button', { name: 'Copiar la imagen' }).click();
  await expect(page.locator('.notice')).toContainText('Imagen copiada');
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toEqual(['image/png']);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Guardar' }).click()]);
  expect(saved.suggestedFilename()).toBe('flightdeck-2026-12-20.png');
  const png = fs.readFileSync(await saved.path());
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2400, 1350]);
  expect(errors).toEqual([]);
});

test('what is not known cannot be chosen, and the real numbers come from the server', async ({ page }) => {
  await page.goto(`${demo.url}#/compartir`);
  await expect(card(page)).toHaveAttribute('aria-label', /^Mi semana\. .*2 tareas\. \d resultados\. 1 día$/);
  await expect(page.getByRole('checkbox', { name: 'Líneas de código' })).toBeDisabled();
  await expect(page.locator('.recapopt', { hasText: 'Tokens usados' })).toContainText('sin datos');
  // One number at least stays.
  for (const name of ['Tareas terminadas', 'Resultados creados']) await page.getByRole('checkbox', { name }).uncheck();
  await page.getByRole('checkbox', { name: 'Días con trabajo' }).click();
  await expect(page.getByRole('checkbox', { name: 'Días con trabajo' })).toBeChecked();
});

test('when it cannot be counted it says so, and it can be tried again', async ({ page }) => {
  let fail = true;
  await page.route('**/api/recap/week', (route) => (fail ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: WEEK })));
  await page.goto(`${demo.url}#/compartir`);
  await expect(page.getByRole('heading', { name: 'No se pudo contar' })).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Probar de nuevo' }).click();
  await expect(card(page)).toBeVisible();
});
