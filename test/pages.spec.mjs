// The pages, the blocks, own roadmaps, results and the update card, on the made-up board of test/ui/demo.mjs with the
// real daemon and server: `npx playwright test test/pages.spec.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startDemo } from './ui/demo.mjs';

let demo;
test.beforeAll(async () => {
  demo = await startDemo({ update: '99.0.0' });
});
test.afterAll(async () => {
  await demo?.stop();
});

// Every page here ends with no error of its own.
let errors;
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const block = (page, kind) => page.locator(`.block[data-kind="${kind}"]`);
const sheet = (page) => page.locator('dialog.sheet');
const pages = (page) => page.getByRole('navigation', { name: 'Páginas' });

test('Ahora says in one look what each agent does, what comes next and what waits', async ({ page }) => {
  await page.goto(demo.url);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Claude y Codex están trabajando en 3 cosas.');
  const lamp = block(page, 'agents').locator('.flight', { hasText: 'Lámparas' });
  await expect(lamp.locator('.now')).toHaveText('Ajustando la luz cálida de la escena');
  await expect(lamp.locator('.next')).toHaveText('DespuésRenderizar las tres vistas');
  await expect(lamp).toContainText('2 de 5');
  await expect(lamp.locator('.thumb')).toHaveCount(1);
  await expect(block(page, 'agents').locator('.flight', { hasText: 'Codex' }).locator('.now')).toHaveText('Traducir los avisos al portugués');
  await expect(block(page, 'next')).toContainText('Video que la muestra girando');
  await expect(block(page, 'stuck')).toContainText('Falta la clave del servidor de pruebas');
  // The question itself is on the row, not only that there is one.
  await expect(block(page, 'needs')).toContainText('¿Usamos el correo más barato, que tarda 5 días, o el que llega en 2 y cuesta el doble?');
});

test('a question is answered in the app, and the task can go on', async ({ page }) => {
  await page.goto(demo.url);
  await page.locator('.nrow', { hasText: 'Elegir el correo' }).getByRole('link', { name: 'Responder' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Elegir el correo' })).toBeVisible();
  const answer = page.getByRole('textbox', { name: 'Tu respuesta' });
  await answer.pressSequentially('El que llega ');
  // A change on the board while it is being written leaves the text and the focus alone.
  await demo.fdeck('acme-lamps', ['task', 'note', 'T-03', 'Pruebo otra luz']);
  await demo.daemon.tick();
  await expect(answer).toBeFocused();
  await answer.pressSequentially('en 2 días');
  await page.getByRole('button', { name: 'Responder' }).click();
  await expect(page.locator('.notice')).toContainText('Respuesta guardada');
  await expect(answer).toHaveCount(0);
  await expect(page.locator('.logside')).toContainText('El que llega en 2 días');
  expect(await demo.fdeck('acme-shop', ['show', 'T-03'])).toContain('El que llega en 2 días');
});

test('a roadmap is made with the form, and its tasks are changed and finished', async ({ page }) => {
  await page.goto(demo.url);
  await page.getByRole('button', { name: 'Nuevo roadmap' }).click();
  await sheet(page).getByLabel('¿Qué querés lograr?').fill('Página de la panadería');
  await sheet(page).getByRole('textbox', { name: /^Tareas/ }).fill('- Elegir las fotos\n2. Escribir los horarios\n');
  await sheet(page).getByRole('button', { name: 'Crear roadmap' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Página de la panadería' })).toBeVisible();
  await expect(page.locator('.trow a.t')).toHaveText(['Elegir las fotos', 'Escribir los horarios']);

  await page.getByRole('button', { name: 'Agregar tareas' }).click();
  await sheet(page).getByRole('textbox', { name: /^Tareas/ }).fill('Publicarla');
  await sheet(page).getByRole('button', { name: 'Agregar' }).click();
  await expect(page.locator('.trow')).toHaveCount(3);

  // The switch of the autopilot says what it does and what is going on.
  const auto = page.getByRole('switch', { name: 'Autopilot' });
  await auto.click();
  await expect(auto).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.autopilot')).toContainText('Empieza en un momento');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-checked', 'false');

  await page.locator('.trow', { hasText: 'Elegir las fotos' }).locator('a.t').click();
  await page.getByRole('button', { name: 'Editar' }).click();
  await sheet(page).getByLabel('Cómo se sabe que está lista').fill('Hay cuatro fotos');
  await sheet(page).getByRole('button', { name: 'Guardar' }).click();
  const ready = page.getByRole('checkbox', { name: 'Hay cuatro fotos' });
  await ready.click();
  await expect(ready).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Marcar lista' }).click();
  await sheet(page).getByLabel('¿Qué se hizo?').fill('Cuatro fotos del horno');
  await sheet(page).getByRole('button', { name: 'Marcar lista' }).click();
  await expect(page.locator('.kicker')).toContainText('Lista');
  await expect(page.getByText('Cuatro fotos del horno').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reabrir' })).toBeVisible();
});

test('a form left with Escape sends nothing, and gives the focus back', async ({ page }) => {
  const posted = [];
  page.on('request', (request) => request.method() === 'POST' && posted.push(request.url()));
  await page.goto(demo.url);
  await page.getByRole('button', { name: 'Nuevo roadmap' }).click();
  await expect(sheet(page).getByLabel('¿Qué querés lograr?')).toBeFocused();
  await page.keyboard.type('/r');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nuevo roadmap' })).toBeFocused();
  expect(posted).toEqual([]);
});

test('results: each opens in the viewer, with its versions, and a 3D model is drawn', async ({ page }) => {
  await page.goto(`${demo.url}#/v/resultados`);
  await page.getByRole('button', { name: 'Ver Imagen: Vista de frente' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Vista de frente' })).toBeVisible();
  await expect(sheet(page).getByRole('group', { name: 'Versiones' }).getByRole('button')).toHaveCount(3);
  await expect(sheet(page)).toContainText('Luz cálida de verdad');
  await expect.poll(() => sheet(page).locator('img.whole').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  await sheet(page).getByRole('group', { name: 'Versiones' }).getByRole('button').last().click();
  await expect(sheet(page)).toContainText('Muy amarilla');
  await page.keyboard.press('ArrowRight');
  await expect(sheet(page).getByRole('heading', { name: 'Vista de frente' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Ver Modelo 3D: Base torneada' }).click();
  // Drawn, or said that this browser cannot: never an empty box.
  await expect(sheet(page)).toContainText(/3840 triángulos|3\.840 triángulos|no puede/);
});

test('two blocks added one after the other both stay, also when the board was read again in between', async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(...args) {
        super(...args);
        window.boardEvents = this;
      }
    };
  });
  const id = JSON.parse(await demo.fdeck('acme-lamps', ['page', 'new', 'Dos bloques', '--json'])).id;
  await demo.daemon.tick();
  await page.goto(`${demo.url}#/v/${id}`);
  await page.getByRole('button', { name: 'Editar esta página' }).click();
  await expect(page.getByRole('button', { name: 'Agregar un bloque' })).toBeVisible();
  // The same board once more: nothing to draw, but another object.
  await Promise.all([page.waitForResponse('**/api/board'), page.evaluate(() => window.boardEvents.dispatchEvent(new MessageEvent('board')))]);
  await page.waitForTimeout(100);
  // The saves are held, so that no board comes to put things right.
  let release;
  const held = new Promise((done) => (release = done));
  await page.route('**/api/page', async (route) => {
    await held;
    await route.continue();
  });
  for (const name of ['Resultados', 'Mi semana']) {
    await page.getByRole('button', { name: 'Agregar un bloque' }).click();
    await sheet(page).locator('.pickcard', { has: page.getByText(name, { exact: true }) }).click();
  }
  await expect(page.locator('.block')).toHaveCount(2);
  release();
  await expect.poll(async () => (await (await fetch(`${demo.url}api/board`)).json()).pages.find((each) => each.id === id).blocks.length).toBe(2);
  await demo.fdeck('acme-lamps', ['page', 'reset', id]);
});

test('a page is arranged where it is shown, and stays so', async ({ page }) => {
  await page.goto(`${demo.url}#/v/roadmaps`);
  await pages(page).getByRole('button', { name: 'Nueva página' }).click();
  await sheet(page).getByLabel('Nombre').fill('Diseño');
  await sheet(page).getByRole('button', { name: 'Crear página' }).click();
  await expect(pages(page).getByRole('link', { name: 'Diseño' })).toHaveAttribute('aria-current', 'page');

  const add = async (name) => {
    await page.getByRole('button', { name: 'Agregar un bloque' }).click();
    await sheet(page).locator('.pickcard', { has: page.getByText(name, { exact: true }) }).click();
    await expect(sheet(page)).toHaveCount(0);
  };
  await add('Resultados');
  await add('Mi semana');
  await expect(page.locator('.block')).toHaveCount(2);
  // The plugin runs in a frame of its own and is given the board.
  const frame = page.frameLocator('.block .plugin iframe');
  await expect(frame.locator('body')).toContainText('Ajustando la luz cálida de la escena');
  await page.getByRole('button', { name: 'Subir Mi semana' }).click();
  await expect(page.locator('.block').first()).toHaveAttribute('data-kind', 'plugin:semana');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.locator('.editbar')).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.block')).toHaveCount(2);
  await expect(page.locator('.block').first()).toHaveAttribute('data-kind', 'plugin:semana');

  // A re-render with new data leaves the frame in place: it is given the data, not loaded again.
  await expect(frame.locator('body')).toContainText('Ajustando');
  await page.locator('.plugin iframe').evaluate((node) => (node.dataset.same = 'yes'));
  await demo.fdeck('acme-lamps', ['task', 'note', 'T-03', 'Cierro la escena']);
  await demo.daemon.tick();
  await page.waitForTimeout(300);
  await expect(page.locator('.plugin iframe')).toHaveAttribute('data-same', 'yes');
  // An edit of the plugin loads it again.
  const file = path.join(demo.home, 'plugins', 'semana', 'index.js');
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8')}\ndocument.body.append('versión dos');\n`);
  await demo.fdeck('acme-lamps', ['task', 'note', 'T-03', 'Escena lista']);
  await demo.daemon.tick();
  await expect(frame.locator('body')).toContainText('versión dos');

  await page.getByRole('button', { name: 'Más de esta página' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar página' }).click();
  await expect(pages(page).getByRole('link', { name: 'Diseño' })).toHaveCount(0);
});

test('En vuelo is grouped, listed and stripped of results from its own bar, and remembers it', async ({ page }) => {
  await page.goto(`${demo.url}#/v/en-vuelo`);
  const headings = page.locator('.block h2');
  await expect(headings).toHaveText([/^App Globex/, /^Tienda/, /^Lámparas/]);
  await expect(page.locator('.work .strip')).not.toHaveCount(0);
  await page.getByRole('button', { name: 'Resultados', exact: true }).click();
  await expect(page.locator('.work .strip')).toHaveCount(0);
  await page.getByLabel('Agrupar').selectOption('roadmap');
  await expect(headings.first()).toHaveText(/^(Envíos|Lámpara)/);
  await page.getByLabel('Ver como').selectOption('list');
  await expect(page.locator('.wrow').first()).toBeVisible();
  await page.getByRole('group', { name: 'Qué mostrar' }).getByRole('button', { name: 'Tareas' }).click();
  await expect(page.locator('.wrow', { hasText: 'Luz y vistas finales' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Agrupar')).toHaveValue('roadmap');
  await expect(page.locator('.wrow', { hasText: 'Luz y vistas finales' })).toBeVisible();
  // The way back to how it came.
  await page.getByRole('button', { name: 'Más de esta página' }).click();
  await page.getByRole('menuitem', { name: 'Volver a como venía' }).click();
  await expect(page.getByLabel('Agrupar')).toHaveValue('project');
});

test('a new version is one click; when it fails it says why and leaves the command', async ({ page }) => {
  let answer = { ok: false, error: 'npm no respondió', restarting: false };
  await page.route('**/api/update', (route) => route.fulfill({ json: answer }));
  await page.goto(demo.url);
  const card = page.locator('.newver');
  await expect(card).toContainText('Hay una versión nueva');
  await expect(card).toContainText('99.0.0');
  await card.getByRole('button', { name: 'Actualizar' }).click();
  await expect(card).toContainText('npm no respondió');
  await expect(card.getByRole('button', { name: 'Copiar el comando' })).toBeVisible();
  answer = { ok: true, version: '99.0.0', restarting: true };
  await card.getByRole('button', { name: 'Probar de nuevo' }).click();
  await expect(card).toContainText('Actualizando…');
  await page.goto(`${demo.url}#/ajustes/actualizacion`);
  await expect(page.getByRole('region', { name: 'Actualización' })).toContainText('99.0.0');
});

test('in a narrow window the side bar opens over the page and closes on the way', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto(demo.url);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(pages(page)).toBeHidden();
  await page.getByRole('button', { name: 'Menú' }).click();
  await pages(page).getByRole('link', { name: 'Tareas' }).click();
  await expect(page).toHaveURL(/#\/v\/tareas$/);
  await expect(pages(page)).toBeHidden();
  // Nothing sticks out of the window on any page.
  for (const id of ['ahora', 'en-vuelo', 'roadmaps', 'tareas', 'resultados']) {
    await page.goto(`${demo.url}#/v/${id}`);
    await expect(page.locator('.block').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), id).toBeLessThanOrEqual(0);
  }
});

test('an install with nothing yet says how to begin', async ({ page }) => {
  const fresh = await startDemo({ empty: true });
  try {
    await page.goto(fresh.url);
    await expect(page.getByRole('heading', { level: 1, name: 'Acá vas a ver qué hacen tus agentes' })).toBeVisible();
    await expect(page.locator('blockquote')).toContainText('Usemos Flightdeck');
    await expect(page.locator('.checks')).toContainText('Falta conectar Claude Code');
    await page.getByRole('button', { name: 'Crear un roadmap' }).click();
    await sheet(page).getByLabel('¿Qué querés lograr?').fill('Primer roadmap');
    await sheet(page).getByRole('button', { name: 'Crear roadmap' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Primer roadmap' })).toBeVisible();
    await expect(page.locator('.trow a.t')).toHaveText(['Armar el plan']);
  } finally {
    await fresh.stop();
  }
});
