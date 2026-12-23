// The account in the app, with a stand-in for its server. The browser that signs in is this one: a page of the test follows
// what Flightdeck would have opened.
import { expect, test } from '@playwright/test';
import { startCloud } from './ui/cloud.mjs';
import { startDemo } from './ui/demo.mjs';

test.describe.configure({ mode: 'serial' });

let cloud;
let demo;
test.beforeAll(async () => {
  cloud = await startCloud({ plan: { id: 'pro', status: 'active', renewsAt: '2027-01-15T12:00:00Z', commercial: true }, organizations: [{ id: 'org_1', name: 'Acme', role: 'owner' }] });
  demo = await startDemo({ cloud: cloud.origin });
});
test.afterAll(async () => {
  await demo?.stop();
  await cloud?.stop();
});

const pane = (page, name = 'Cuenta') => page.getByRole('region', { name });
const signIn = async (page, context) => {
  const other = await context.newPage();
  await other.goto(await page.getByRole('link', { name: 'Abrir de nuevo' }).getAttribute('href'));
  return other;
};

test('with no accounts nothing of them is on screen', async ({ page }) => {
  const plain = await startDemo({ empty: true });
  try {
    await page.goto(plain.url);
    await expect(page.getByRole('link', { name: 'Ajustes' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Entrar o crear cuenta' })).toHaveCount(0);
    await page.goto(`${plain.url}#/ajustes/cuenta`);
    await expect(pane(page, 'General')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Ajustes' }).getByRole('link', { name: 'Cuenta' })).toHaveCount(0);
  } finally {
    await plain.stop();
  }
});

test('signing up from the side bar, cancelling once, ends with the account on screen by itself', async ({ page, context }) => {
  await page.goto(demo.url);
  await page.getByRole('link', { name: 'Entrar o crear cuenta' }).click();
  await expect(pane(page).getByRole('heading', { name: 'Creá tu cuenta' })).toBeVisible();
  await page.getByRole('button', { name: 'Seguir con Google' }).click();
  await expect(page.getByRole('heading', { name: 'Seguí en el navegador' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('heading', { name: 'Creá tu cuenta' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.getByRole('button', { name: 'Seguir con GitHub' }).click();
  const denied = await signIn(page, context);
  await expect(denied.getByRole('heading', { name: 'Sign up' })).toBeVisible();
  await expect(denied.getByText('with github')).toBeVisible();
  await denied.getByRole('link', { name: 'Cancel' }).click();
  await expect(denied.getByRole('heading', { name: 'No se pudo entrar' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('Cancelaste el ingreso en el navegador.');

  await page.getByRole('button', { name: 'Seguir con tu correo' }).click();
  const other = await signIn(page, context);
  await other.getByRole('link', { name: 'Continue' }).click();
  await expect(other.getByRole('heading', { name: 'Listo, ya entraste' })).toBeVisible();
  await expect(pane(page)).toContainText('alex@acme.example');
  await expect(pane(page)).toContainText('Se renueva el 15 de enero de 2027 · Incluye uso comercial');
  await expect(pane(page)).toContainText('Titular');
  await expect(page.getByRole('link', { name: 'Alex Acme' })).toHaveAttribute('aria-current', 'page');
});

test('another computer is signed out from here, and then this one, asking first', async ({ page }) => {
  cloud.signIn({ name: 'estudio', platform: 'linux' });
  await page.goto(`${demo.url}#/ajustes/cuenta`);
  await page.getByRole('button', { name: 'Cerrar la sesión en estudio' }).click();
  await expect(pane(page).getByText('estudio')).toHaveCount(0);
  expect(cloud.sessions.size).toBe(1);
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByText('¿Cerrar la sesión en esta computadora?')).toBeVisible();
  expect(cloud.sessions.size).toBe(1);
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Entrá a tu cuenta' })).toBeVisible();
  expect(cloud.sessions.size).toBe(0);
});

test('with a code, from the keyboard and on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(`${demo.url}#/ajustes/cuenta`);
  await page.getByRole('button', { name: 'Usar un código' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('WXYZ-2345')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await fetch(await page.getByRole('link', { name: '/device' }).getAttribute('href'));
  await expect(pane(page)).toContainText('alex@acme.example', { timeout: 10_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a session ended somewhere else says so, and a server that is down does not sign out', async ({ page }) => {
  await page.goto(`${demo.url}#/ajustes/cuenta`);
  await expect(pane(page)).toContainText('alex@acme.example');
  cloud.down = true;
  await page.reload();
  await expect(pane(page)).toContainText('alex@acme.example');
  cloud.down = false;
  cloud.sessions.clear();
  await page.reload();
  await expect(page.getByRole('alert')).toHaveText('Se cerró tu sesión en esta computadora. Volvé a entrar cuando quieras.');
});

test('in English too', async ({ page }) => {
  const english = await startDemo({ empty: true, language: 'en', cloud: cloud.origin });
  try {
    await page.goto(`${english.url}#/ajustes/cuenta`);
    const spanish = /[áéíóúñ¿¡]|\b(cuenta|Seguir|Entrar|con|tu)\b/;
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(spanish);
    await page.getByRole('button', { name: 'Use a code' }).click();
    await expect(page.getByText('WXYZ-2345')).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(spanish);
    cloud.answerCode('approved');
    await expect(page.getByText('Renews on')).toBeVisible({ timeout: 10_000 });
    expect(await page.locator('body').innerText()).not.toMatch(spanish);
  } finally {
    await english.stop();
  }
});
