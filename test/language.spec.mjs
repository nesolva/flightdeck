// The app in English, and changing the language. The other screen tests run in Spanish.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { startDemo } from './ui/demo.mjs';

let demo;
test.beforeAll(async () => {
  demo = await startDemo({ language: 'en', update: '99.0.0' });
});
test.afterAll(() => demo?.stop());

// Letters and words English does not use. The demo's own words are in English too.
const SPANISH = /[áéíóúñ¿¡«»]|\b(el|la|los|las|una|que|para|con|sin|por|hace|esperan?|tarea|sesi|Sesi|Ajustes|Abrir|Cerrar|Editar|Ver|Listo)\b/;
const spoken = (page) => page.evaluate(() => [
  document.title, document.body.innerText,
  ...[...document.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((node) => ['aria-label', 'title', 'placeholder'].map((name) => node.getAttribute(name))),
].filter(Boolean).flatMap((text) => text.split('\n')));

test('in English no screen has Spanish in it', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const board = await (await fetch(`${demo.url}api/board`)).json();
  const wrong = [];
  const look = async (where) => wrong.push(...(await spoken(page)).filter((text) => SPANISH.test(text) && text !== 'Español').map((text) => `${where}: ${text}`));
  const hashes = ['#/', ...board.pages.map((each) => `#/v/${each.id}`), `#/r/${encodeURIComponent(board.cards[0].id)}`, `#/t/${encodeURIComponent(board.tasks[0].id)}`,
    ...['Lamps', 'nothing'].map((name) => `#/p/${name}`), '#/repo/acme-lamps', '#/compartir', ...['general', 'proyectos', 'notificaciones', 'apariencia', 'autopilot', 'integraciones', 'limpieza', 'actualizacion'].map((id) => `#/ajustes/${id}`)];
  await page.goto(demo.url);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Claude and Codex are working on 3 things.');
  for (const hash of hashes) {
    await page.goto(`${demo.url}${hash}`);
    await expect(page.locator('main, .settings').first()).toBeVisible();
    await page.waitForTimeout(150);
    await look(hash);
  }
  await page.goto(`${demo.url}#/`);
  await page.getByRole('button', { name: 'Edit this page' }).click();
  await page.getByRole('button', { name: 'Add a block' }).first().click();
  await look('blocks');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Options of/ }).first().click();
  await look('options');
  expect(wrong).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
});

test('the filters written in English work', async ({ page }) => {
  await page.goto(`${demo.url}#/v/roadmaps`);
  const cards = page.locator('main [data-key^="card:"]');
  await expect(cards.first()).toBeVisible();
  const all = await cards.count();
  await page.getByRole('searchbox').fill('project:globex');
  await expect.poll(() => cards.count()).toBeLessThan(all);
  await expect(cards.first()).toContainText('Offline mode');
});

test('the language is chosen in the settings, and auto follows the browser', async ({ browser }) => {
  const file = path.join(demo.home, 'config.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).appearance.language;
  const context = await browser.newContext({ locale: 'es-AR' });
  const page = await context.newPage();
  await page.goto(`${demo.url}#/ajustes/apariencia`);
  await page.getByRole('group', { name: 'Language' }).getByRole('button', { name: 'Automatic' }).click();
  await expect(page.getByRole('group', { name: 'Idioma' }).getByRole('button', { name: 'Automático' })).toHaveAttribute('aria-pressed', 'true');
  expect(saved()).toBe('auto');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('group', { name: 'Language' })).toBeVisible();
  expect(saved()).toBe('en');
  await context.close();
});
