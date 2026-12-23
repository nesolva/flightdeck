// The board's smoke test, against synthetic fixtures: `npx playwright test test/ui.spec.mjs`.
// It runs the real daemon and server (test/ui/fixtures.mjs), so the page, its token and the API are the real ones.
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { openCommand } from '../src/platform/open.mjs';
import { ASKED_SESSION, QUESTIONS, emptySweepPlan, startFixtureBoard, sweepPlan, sweepResult } from './ui/fixtures.mjs';

test.describe.configure({ mode: 'serial' });

let board;
test.beforeAll(async () => {
  board = await startFixtureBoard();
});
// A board asked for as a test ends is nobody's: its handler must not fail the test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));
test.afterAll(async () => {
  await board?.stop();
});

// The page of roadmap cards; `#/` is what is happening now.
const ROADMAPS = '#/v/roadmaps';
const needsRow = (page, text) => page.locator('.needs .nrow', { hasText: text });

test('zooms in and out with the keyboard and the mouse', async ({ page }) => {
  await page.goto(board.url);
  await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();

  // Mouse: the side bar opens a page, a card its roadmap, a row its task.
  await page.getByRole('navigation', { name: 'Páginas' }).getByRole('link', { name: 'Roadmaps' }).click();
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

test('search: a whole query typed without clicking again, its tokens filter the board', async ({ page }) => {
  await page.goto(board.url + ROADMAPS);
  const card = (name) => page.getByRole('link', { name: new RegExp(name) });
  await expect(card('Legacy cleanup')).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Buscar' });

  // Each letter re-renders the board; the box keeps the focus and every letter lands.
  await page.keyboard.press('/');
  await page.keyboard.type('cleanup');
  await expect(search).toHaveValue('cleanup');
  await expect(search).toBeFocused();
  await expect(card('Legacy cleanup')).toBeVisible();
  await expect(card('Checkout v2')).toBeHidden();

  // The caret stays where it was: a token typed at the start goes in front of the word, and it filters.
  await page.keyboard.press('Home');
  await page.keyboard.type('proyecto:acme ');
  await expect(search).toHaveValue('proyecto:acme cleanup');
  await expect(search).toBeFocused();
  await expect(card('Legacy cleanup')).toBeHidden();

  // Escape clears it and the whole board is back.
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(card('Checkout v2')).toBeVisible();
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
  // Named as the board named it, with its id underneath, so it can be told apart before waking it.
  await page.getByRole('button', { name: '1 pospuesto' }).click();
  const snoozed = page.getByRole('dialog', { name: 'Pospuestos' }).locator('.what');
  await expect(snoozed.locator('.t')).toHaveText('T-02 Pay endpoint');
  await expect(snoozed.locator('.m')).toHaveText('sesión · claude:0a0a0a0a');
  await page.keyboard.press('Escape');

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

// «Limpiar repo…» (T-21): the same dialog and slider, over a whole repo. The server's answers are synthetic: a sweep
// test never deletes anything, and the bodies the app sends are what is checked.
test.describe('repo sweep', () => {
  test.use({ serviceWorkers: 'block' });
  const sweepSlider = (page) => page.getByRole('slider', { name: 'Deslizá para limpiar el repo' });
  const sweepButton = (page) => page.getByRole('button', { name: 'Limpiar repo…' });
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

  // `answers`, one per POST in order: { json }, { status }, 'abort', or { hold, json } to answer once `hold` resolves.
  async function serve(page, answers) {
    const seen = { bodies: [], repoReads: 0, ran: false };
    // Once a sweep ran, the repo reads one branch more than before, so the screen is rebuilt as after a real one.
    await page.route('**/api/repos/acme-pay', async (route) => {
      seen.repoReads += 1;
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: seen.ran ? { ...body, more: (body.more ?? 0) + 1 } : body });
    });
    await page.route('**/api/close', async (route) => {
      const sent = route.request().postDataJSON();
      seen.bodies.push(sent);
      const answer = answers.shift();
      if (answer === 'abort') return route.abort('failed');
      await answer.hold;
      if (sent.dryRun === false && !answer.json?.changed) seen.ran = true;
      await route.fulfill({ status: answer.status ?? 200, json: answer.json ?? {} });
    });
    await page.goto(`${board.url}#/repo/acme-pay`);
    await expect(sweepButton(page)).toBeVisible();
    return seen;
  }
  const dryRun = (plan) => ({ json: { dryRun: true, changed: false, plan } });

  test('repo sweep: what goes by kind, what stays with its reason and the total; sliding sends the fingerprint shown', async ({ page }) => {
    const plan = sweepPlan();
    const seen = await serve(page, [dryRun(plan), { json: sweepResult(plan) }]);
    await sweepButton(page).click();
    const d = dialog(page);
    await expect(d.getByRole('heading', { name: 'Limpiar acme-pay' })).toBeVisible();
    await expect(d.locator('.free')).toHaveText(/1,5\s*GB/);
    await expect(d.getByText('node_modules 1 GB')).toBeVisible();
    for (const group of ['Worktrees1', 'Ramas2', 'Ramas remotas1', 'Compilaciones1', 'Se quedan8']) await expect(d.locator('.gh', { hasText: group })).toHaveText(group);
    await expect(d.getByText('feat/receipt-pdf', { exact: true }).first()).toBeVisible();
    // Each build folder that goes says where it is, the main checkout's too.
    await expect(d.locator('.g', { hasText: 'node_modules' })).toHaveText(/node_modules · en acme-pay · 1,0 GB|node_modules · en acme-pay · 1 GB/);
    for (const why of ['es la rama principal', 'hay una sesión abierta ahí', 'no tiene rama', 'su PR se cerró sin mergear', 'no está mergeada']) {
      await expect(d.getByText(why, { exact: false })).toBeVisible();
    }
    // Only five of eight: the rest is a count, never an English reason.
    await expect(d.getByText('y 3 más que se quedan')).toBeVisible();
    await expect(d.getByText('la cierra el release')).toHaveCount(0);
    await expect(d.getByText(/english words/)).toHaveCount(0);

    const reads = seen.repoReads;
    await sweepSlider(page).focus();
    await page.keyboard.press('End');
    await expect(d.getByText('acme-pay limpio')).toBeVisible();
    expect(seen.bodies).toEqual([{ repo: 'acme-pay', dryRun: true }, { repo: 'acme-pay', dryRun: false, plan: 'fp-sweep-a' }]);
    // The repo screen is asked for again once the sweep ran.
    await expect.poll(() => seen.repoReads).toBeGreaterThan(reads);
  });

  test('repo sweep: with nothing to remove it says so, lists what stays and offers no slider', async ({ page }) => {
    const seen = await serve(page, [dryRun(emptySweepPlan())]);
    await sweepButton(page).click();
    const d = dialog(page);
    await expect(d.getByText('No hay nada para quitar en acme-pay.')).toBeVisible();
    await expect(d.getByText('hay una sesión abierta ahí')).toBeVisible();
    await expect(d.getByText('y 3 más que se quedan')).toBeVisible();
    await expect(sweepSlider(page)).toHaveCount(0);
    await expect(d.getByRole('button', { name: 'Listo' })).toBeFocused();
    expect(seen.bodies).toHaveLength(1);
  });

  test('repo sweep: a plan that changed closes nothing and shows the new one, which needs its own slide', async ({ page }) => {
    const late = sweepPlan({ fingerprint: 'fp-sweep-b', extra: [{ kind: 'branch', repo: 'acme-pay', name: 'fix/late-merge', pr: { number: 15, state: 'MERGED' }, bytes: 0 }] });
    const seen = await serve(page, [dryRun(sweepPlan()), { json: { dryRun: false, changed: true, plan: late } }, { json: sweepResult(late) }]);
    await sweepButton(page).click();
    const d = dialog(page);
    await sweepSlider(page).focus();
    await page.keyboard.press('End');
    await expect(d.getByRole('alert')).toHaveText(/Algo cambió/);
    await expect(d.getByText('fix/late-merge')).toBeVisible();
    await expect(d.getByText('acme-pay limpio')).toHaveCount(0);
    await expect(sweepSlider(page)).toHaveAttribute('aria-valuenow', '0');
    await sweepSlider(page).focus();
    await page.keyboard.press('End');
    await expect(d.getByText('acme-pay limpio')).toBeVisible();
    expect(seen.bodies.map((b) => b.plan ?? null)).toEqual([null, 'fp-sweep-a', 'fp-sweep-b']);
  });

  test('repo sweep: by keyboard; Escape closes it while it computes, and the focus goes back to the button', async ({ page }) => {
    let release;
    const hold = new Promise((resolve) => (release = resolve));
    const plan = sweepPlan();
    const seen = await serve(page, [{ hold, json: { dryRun: true, changed: false, plan: emptySweepPlan() } }, dryRun(plan), { json: sweepResult(plan) }]);
    await sweepButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText('Mirando qué se puede borrar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(sweepButton(page)).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(sweepSlider(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(sweepSlider(page)).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await expect(dialog(page).getByText('acme-pay limpio')).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: 'Listo' })).toBeFocused();
    // The screen was rebuilt behind the dialog: the focus finds the new button.
    await expect(page.locator('section', { hasText: 'Ramas y worktrees' }).getByText(/rama más|ramas más/)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    await expect(sweepButton(page)).toBeFocused();
    expect(seen.bodies.at(-1)).toEqual({ repo: 'acme-pay', dryRun: false, plan: 'fp-sweep-a' });
    release();
  });

  test('repo sweep: a dry run that fails, by a 500 or with no server, says so and offers nothing to confirm', async ({ page }) => {
    await serve(page, [{ status: 500 }, 'abort']);
    for (let i = 0; i < 2; i++) {
      await sweepButton(page).click();
      await expect(dialog(page).getByRole('alert')).toHaveText('No se pudo hablar con Flightdeck. Probá de nuevo en un momento.');
      await expect(sweepSlider(page)).toHaveCount(0);
      await dialog(page).getByRole('button', { name: 'Listo' }).click();
      await expect(dialog(page)).toHaveCount(0);
    }
  });
});

// ---- on a board with globex-shop (fixtures.mjs): sessions the app can open, and a fake gh ----

const link = (name) => openCommand(`claude://claude.ai/epitaxy/${name}`);
const LOOSE = 'claude:0a0a0a0a-0000-4000-8000-000000000002';

const openStoreTask = async (page, shop, title) => {
  await page.goto(shop.url + ROADMAPS);
  await page.locator('a.card', { hasText: 'Gift shop' }).click();
  await page.locator('.trow', { hasText: title }).locator('a.t').click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
};

test.describe('open session', () => {
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });
  test.beforeEach(() => {
    shop.opens.length = 0;
    shop.opener.code = 0;
  });

  test('one POST per click and a notice; the row, by click or Enter, still goes to its detail', async ({ page }) => {
    const posted = [];
    page.on('request', (request) => request.url().endsWith('/api/open') && posted.push(request.postDataJSON()));
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/open', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(shop.url);
    const row = needsRow(page, 'Gift cards');
    const button = row.getByRole('button', { name: /Abrir sesión|Pidiendo/ });
    await button.click();
    // While the request is out the button is busy, keeps the focus and takes no second click.
    await expect(button).toHaveText('Pidiendo');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    await button.dispatchEvent('click');
    release();
    await expect(page.locator('.notice')).toHaveText('Pediste abrir la sesión en la app de Claude.');
    await expect(button).toHaveText('Abrir sesión');
    expect(posted).toHaveLength(1);
    expect(shop.opens).toEqual([link('local_globex-gifts')]);
    await expect(page).toHaveURL(shop.url);

    // The rest of the row, and Enter on it, go to the detail and ask for nothing.
    await row.locator('.what .m').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Gift cards' })).toBeVisible();
    await page.goBack();
    await row.locator('a.t').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Gift cards' })).toBeVisible();
    expect(posted).toHaveLength(1);
  });

  test('a 502 or a 409 shows the error and the item stays', async ({ page }) => {
    await page.goto(shop.url);
    const row = needsRow(page, 'Gift cards');
    shop.opener.code = 1;
    await row.getByRole('button', { name: 'Abrir sesión' }).click();
    await expect(page.locator('.notice.fail')).toHaveText(/No se pudo pedirle a la app de Claude/);
    await expect(row.getByRole('button', { name: 'Abrir sesión' })).toBeVisible();
    expect(shop.opens).toEqual([link('local_globex-gifts')]);

    // The server's own 409: the request is turned into one for a session the app does not know.
    await page.route('**/api/open', (route) => route.continue({ postData: JSON.stringify({ id: LOOSE }) }));
    const answer = page.waitForResponse('**/api/open');
    await row.getByRole('button', { name: 'Abrir sesión' }).click();
    expect((await answer).status()).toBe(409);
    await expect(page.locator('.notice.fail')).toHaveText(/ya no hay una sesión/);
    await expect(row.getByRole('button', { name: 'Abrir sesión' })).toBeVisible();
    expect(shop.opens).toHaveLength(1);
  });

  test('with a pull request too, it is in the row menu; the task screen and a roadmap row open as well', async ({ page }) => {
    await page.goto(shop.url);
    const row = needsRow(page, 'PR #5: falla build');
    await expect(row.getByRole('button', { name: 'Abrir sesión' })).toBeVisible();
    await expect(row.getByRole('link', { name: 'Ver PR' })).toHaveCount(0);
    await row.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Abrir PR' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Abrir sesión' }).click();
    await expect.poll(() => shop.opens).toEqual([link('local_globex-coupons')]);

    await openStoreTask(page, shop, 'Coupons');
    await expect(page.locator('.session').getByRole('link', { name: 'Ver PR' })).not.toHaveClass(/primary/);
    await page.locator('.session').getByRole('button', { name: 'Abrir sesión' }).click();
    await expect.poll(() => shop.opens).toHaveLength(2);

    await page.keyboard.press('Escape');
    await page.locator('.trow', { hasText: 'Gift cards' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Abrir sesión' }).click();
    await expect.poll(() => shop.opens).toEqual([link('local_globex-coupons'), link('local_globex-coupons'), link('local_globex-gifts')]);
  });

  test('an item with no session to open looks and works as before', async ({ page }) => {
    await page.goto(shop.url);
    const row = needsRow(page, 'Sesión suelta');
    await expect(row.getByRole('button')).toHaveCount(0);
    const action = row.getByRole('link', { name: 'Ver proyecto' });
    await expect(action).toHaveAttribute('tabindex', '-1');
    await row.click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Abrir sesión' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await action.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Acme' })).toBeVisible();

    await openStoreTask(page, shop, 'Search box');
    await expect(page.locator('.session').getByRole('button', { name: 'Abrir sesión' })).toHaveCount(0);
    await expect(page.locator('.session').getByRole('link', { name: 'Ver PR' })).toHaveClass(/primary/);
    expect(shop.opens).toEqual([]);
  });
});

test.describe('questions and marks', () => {
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });

  const taskRow = (page, title) => page.locator('.trow', { hasText: title });

  test('open questions sit apart and uncounted; a contradiction is marked; closed pull requests list no checks', async ({ page }) => {
    await page.goto(shop.url);
    const waiting = page.getByRole('heading', { name: /Te esperan/ });
    await expect(waiting).toBeVisible();
    await expect(waiting.locator('.n')).toHaveText(String(await page.locator('.needs .nrow').count()));
    await expect(page.locator('.needs')).not.toContainText('Which courier');
    // Right below what waits for you, with no count on its heading.
    await expect(page.locator('.block[data-kind="needs"] h2')).toHaveText([/^Te esperan/, 'Preguntas abiertas']);
    const questions = page.locator('.qrow.question');
    await expect(questions).toHaveCount(2);
    await expect(questions.filter({ hasText: 'Which courier ships first?' })).toContainText('2 abiertas');
    await expect(needsRow(page, 'Gift cards').locator('.saying')).toHaveText('Bloqueadapero PR abierto');

    await questions.filter({ hasText: 'Which courier ships first?' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Gift shop' })).toBeVisible();
    await expect(taskRow(page, 'Cart badge').locator('.saying')).toHaveText('Por hacer');
    await expect(taskRow(page, 'Search box').locator('.saying')).toHaveText('Por hacerpero PR mergeado');
    await expect(taskRow(page, 'Gift cards').locator('.saying')).toHaveText('Bloqueadapero PR abierto');
    await expect(taskRow(page, 'Order history').locator('.conflict')).toHaveCount(0);
    // The merged release pull request had a failing check.
    const release = page.locator('.side .panel', { hasText: 'Release' });
    await expect(release).toContainText('#9 mergeado');
    await expect(release).not.toContainText('Checks');

    await taskRow(page, 'Order history').locator('a.t').click();
    const pullPanel = page.locator('.side .panel', { hasText: 'Pull request' });
    await expect(pullPanel).toContainText('#4 mergeado');
    await expect(pullPanel).not.toContainText(/Checks|falla build/);
    await openStoreTask(page, shop, 'Gift cards');
    await expect(pullPanel).toContainText('Checks1 en verde');
    await expect(page.locator('.kicker')).toContainText('pero PR abierto');
    expect(shop.opens).toEqual([]);
  });

  test('once gh fails, what it last said is shown with its time, and nothing else comes of it', async ({ page }) => {
    shop.shop.breakGh();
    await shop.daemon.tick();
    const asOf = (number) => new RegExp(`^PR #${number} · dato de \\d{2}:\\d{2}$`);

    await openStoreTask(page, shop, 'Gift cards');
    const pullPanel = page.locator('.side .panel', { hasText: 'Pull request' });
    await expect(pullPanel.locator('.stale')).toHaveText(asOf(3));
    await expect(pullPanel.locator('.stale')).toHaveAttribute('href', 'https://github.com/globex/globex-shop/pull/3');
    await expect(pullPanel).not.toContainText(/Checks|sin leer/);
    await expect(page.locator('.conflict')).toHaveCount(0);
    await expect(page.locator('.session').getByRole('link', { name: 'Ver PR' })).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(taskRow(page, 'Search box').locator('.stale')).toHaveText(asOf(2));
    // Said once: the pull request column is left empty rather than repeat it or say there is none.
    await expect(taskRow(page, 'Search box').locator('> :nth-child(4)')).toHaveText('');
    await expect(page.locator('.side .panel', { hasText: 'Release' }).locator('.stale')).toHaveText(asOf(9));
    await expect(page.locator('.conflict')).toHaveCount(0);
    expect(shop.opens).toEqual([]);
  });
});

test.describe('checks that never started', () => {
  test.use({ serviceWorkers: 'block' });
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });

  // The open pull request of Gift cards, with the checks the server would have said for it.
  const detail = async (page, checks) => {
    await page.route(/\/api\/tasks\//, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.pulls = body.pulls.map((pull) => ({ ...pull, checks }));
      await route.fulfill({ response, json: body });
    });
    await openStoreTask(page, shop, 'Gift cards');
    return page.locator('.side .panel', { hasText: 'Pull request' }).locator('dd', { hasText: /en verde|no arranc|sin checks|pendientes|falla/ });
  };
  const said = { passed: 0, pending: 0, failing: [], notStarted: [] };

  test('a check that did not start is said, and the rest is not shown as all passed', async ({ page }) => {
    const mixed = await detail(page, { ...said, passed: 3, notStarted: ['lint'] });
    await expect(mixed).toHaveText('3 en verde, 1 no arrancó');
    await expect(mixed.locator('.s-ready')).toHaveCount(0);
  });

  test('only checks that did not start: they are named, not "sin checks"', async ({ page }) => {
    const none = await detail(page, { ...said, notStarted: ['lint', 'e2e'] });
    await expect(none).toHaveText('2 no arrancaron');
    await expect(none.locator('.s-ready')).toHaveCount(0);
  });

  test('a server that does not send them reads as before, and a failure still comes first', async ({ page }) => {
    const older = await detail(page, { passed: 3, pending: 0, failing: [] });
    await expect(older).toHaveText('3 en verde');
    await expect(older.locator('.s-ready')).toHaveCount(1);
  });

  test('a failing check keeps the line, with or without ones that did not start', async ({ page }) => {
    const failing = await detail(page, { ...said, passed: 1, failing: ['build'], notStarted: ['lint'] });
    await expect(failing).toHaveText('falla build');
    await expect(failing.locator('.s-fail')).toHaveCount(1);
  });
});

// A server of before this release answers with none of these, and lists open questions among what waits for you.
test.describe('older board', () => {
  test.use({ serviceWorkers: 'block' });
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });

  const NEWER = new Set(['questions', 'openable', 'conflict', 'stalePulls', 'staleReleasePulls', 'next']);
  const aged = (value) => {
    if (Array.isArray(value)) return value.map(aged);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !NEWER.has(key)).map(([key, v]) => [key, aged(v)]));
  };

  test('with none of the new fields every screen draws, as it did', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const rewritten = [];
    await page.route(/\/api\/(board|roadmaps\/|tasks\/)/, async (route) => {
      const response = await route.fetch();
      const body = aged(await response.json());
      if (body.needsYou && body.cards) {
        body.needsYou.push({ priority: 5, kind: 'question', ref: 'acme-web/redesign', id: null, status: 'question', count: 1,
          title: 'Which breakpoint wins?', project: 'Acme', roadmap: body.cards[0].id, task: null, session: null, prUrl: null, pinned: false });
      }
      rewritten.push(new URL(route.request().url()).pathname);
      await route.fulfill({ response, json: body });
    });

    await page.goto(shop.url);
    await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Preguntas abiertas' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Abrir sesión' })).toHaveCount(0);
    await expect(needsRow(page, 'Which breakpoint wins?').getByRole('link', { name: 'Ver roadmap' })).toBeVisible();
    await expect(needsRow(page, 'PR #5: falla build').getByRole('link', { name: 'Ver PR' })).toBeVisible();
    // A server with no `next` draws the card as it did: no button, no line about the step.
    await page.goto(shop.url + ROADMAPS);
    await expect(page.locator('a.card', { hasText: 'Gift shop' })).toBeVisible();
    await expect(page.locator('.btn.step')).toHaveCount(0);

    await openStoreTask(page, shop, 'Coupons');
    await expect(page.locator('.session').getByRole('link', { name: 'Ver PR' })).toHaveClass(/primary/);
    await expect(page.getByRole('button', { name: 'Abrir sesión' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.trow')).toHaveCount(5);
    await expect(page.locator('.btn.step, .why')).toHaveCount(0);
    await expect(page.locator('.conflict, .stale')).toHaveCount(0);

    expect(rewritten.some((p) => p.startsWith('/api/roadmaps/'))).toBe(true);
    expect(rewritten.some((p) => p.startsWith('/api/tasks/'))).toBe(true);
    expect(errors).toEqual([]);
    expect(shop.opens).toEqual([]);
  });
});

// The server's `next` (C43) for the Gift shop roadmap, rewritten into the board and its detail; `/api/ship` is answered here.
test.describe('next step', () => {
  test.use({ serviceWorkers: 'block' });
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });

  const SHOP = 'Gift shop';
  async function serve(page, { next, ship = { status: 200, body: { ok: true } }, hold = null }) {
    const seen = { ship: [], board: 0 };
    const withNext = (card) => (card?.title === SHOP ? { ...card, next } : card);
    await page.route('**/api/board', async (route) => {
      seen.board += 1;
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: { ...body, cards: body.cards.map(withNext) } });
    });
    await page.route('**/api/roadmaps/*', async (route) => {
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: withNext(body) });
    });
    await page.route('**/api/ship', async (route) => {
      seen.ship.push(route.request().postDataJSON());
      await hold;
      await route.fulfill({ status: ship.status, json: ship.body });
    });
    return seen;
  }
  const card = (page) => page.locator('a.card', { hasText: SHOP });
  const openShop = async (page) => {
    await card(page).click();
    await expect(page.getByRole('heading', { level: 1, name: SHOP })).toBeVisible();
  };

  test('the card and the screen say the step; one click is one POST and a notice, and the card does not open', async ({ page }) => {
    let release;
    const hold = new Promise((resolve) => (release = resolve));
    const seen = await serve(page, { next: { step: 'dispatch', tasks: ['T-02', 'T-03'], why: null }, hold });
    await page.goto(shop.url + ROADMAPS);
    const button = card(page).getByRole('button', { name: 'Despachar T-02, T-03' });
    await button.click();
    // While it answers the button keeps the focus and takes no second click; the card stays where it is.
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    await button.dispatchEvent('click');
    release();
    await expect(page.locator('.notice')).toHaveText('Quedó escrito en Claude: revisalo y envialo');
    expect(seen.ship).toEqual([{ roadmap: expect.stringMatching(/^[0-9a-f]{16}$/), step: 'dispatch' }]);
    await expect(page).toHaveURL(shop.url + ROADMAPS);
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');

    // The same step on the roadmap's own screen; the card carries no line about why or the like.
    await openShop(page);
    await expect(page.locator('.rhead').getByRole('button', { name: 'Despachar T-02, T-03' })).toBeVisible();
    await expect(page.locator('.why')).toHaveCount(0);
  });

  test('integrate, release and more than three tasks are worded as the contract says', async ({ page }) => {
    const next = { step: 'integrate', tasks: ['T-02'], why: null };
    await serve(page, { next });
    await page.goto(shop.url + ROADMAPS);
    await expect(card(page).getByRole('button', { name: 'Integrar T-02', exact: true })).toBeVisible();
    for (const [change, words] of [
      [{ step: 'dispatch', tasks: ['T-01', 'T-02', 'T-03', 'T-04', 'T-05'] }, 'Despachar 5 tareas'],
      [{ step: 'integrate', tasks: ['T-01', 'T-02', 'T-03', 'T-04'] }, 'Integrar 4 tareas'],
      [{ step: 'release', tasks: [] }, 'Publicar la release'],
    ]) {
      Object.assign(next, change);
      await page.reload();
      await expect(card(page).getByRole('button', { name: words, exact: true })).toBeVisible();
    }
  });

  test('a 409 while the card still offers the same step says the main checkout is not known, not that the step changed', async ({ page }) => {
    await serve(page, { next: { step: 'integrate', tasks: ['T-02'], why: null }, ship: { status: 409, body: {} } });
    await page.goto(shop.url + ROADMAPS);
    await card(page).getByRole('button', { name: 'Integrar T-02' }).click();
    await expect(page.locator('.notice.fail')).toHaveText('No se pudo abrir: no se conoce el checkout principal de este repo');
    await expect(card(page).getByRole('button', { name: 'Integrar T-02' })).toBeVisible();
  });

  test('a 409 says the step changed and asks for the board again; a 502 says it failed and the button stays', async ({ page }) => {
    const next = { step: 'integrate', tasks: ['T-02'], why: null };
    const seen = await serve(page, { next, ship: { status: 409, body: {} } });
    await page.unroute('**/api/ship');
    // The step moves on while the click is in flight: the board read after it offers another one.
    await page.route('**/api/ship', (route) => {
      Object.assign(next, { step: 'dispatch', tasks: ['T-03'] });
      return route.fulfill({ status: 409, json: {} });
    });
    await page.goto(shop.url + ROADMAPS);
    await expect(card(page).getByRole('button', { name: 'Integrar T-02' })).toBeVisible();
    const before = seen.board;
    await card(page).getByRole('button', { name: 'Integrar T-02' }).click();
    await expect(page.locator('.notice')).toHaveText('El paso cambió');
    await expect.poll(() => seen.board).toBeGreaterThan(before);
    const button = card(page).getByRole('button', { name: 'Despachar T-03' });
    await expect(button).toBeVisible();

    await page.unroute('**/api/ship');
    await page.route('**/api/ship', (route) => route.fulfill({ status: 502, json: {} }));
    await button.click();
    await expect(page.locator('.notice.fail')).toHaveText(/No se pudo escribir el paso en Claude/);
    await expect(button).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('with a reason and no step the screen says why, with no button; the card says nothing', async ({ page }) => {
    const WHY = {
      'plan-not-local': 'Plan en git: el paso no se calcula',
      'pulls-unknown': 'PR sin leer: paso desconocido',
      'ship-running': 'Ya hay una sesión de gutix:ship en este paso',
      path: 'La ruta del plan tiene caracteres que no se pueden escribir',
    };
    const next = { step: null, tasks: [], why: 'plan-not-local' };
    await serve(page, { next });
    await page.goto(shop.url + ROADMAPS);
    for (const [why, words] of Object.entries(WHY)) {
      next.why = why;
      await page.goto(shop.url + ROADMAPS);
      await page.reload();
      await expect(card(page)).toBeVisible();
      await expect(card(page).locator('.btn.step, .why')).toHaveCount(0);
      await expect(card(page)).not.toContainText(words);
      await openShop(page);
      await expect(page.locator('.rhead .why')).toHaveText(words);
      await expect(page.getByRole('button', { name: /Despachar|Integrar|Publicar/ })).toHaveCount(0);
    }
  });

  test('the count and the list of what waits for you are the same with and without a step', async ({ page }) => {
    const waiting = async () => {
      await page.goto(shop.url);
      await expect(page.getByRole('heading', { name: /Te esperan/ })).toBeVisible();
      return page.locator('.block[data-kind="needs"]').innerText();
    };
    await serve(page, { next: null });
    await page.goto(shop.url + ROADMAPS);
    await expect(card(page)).toBeVisible();
    await expect(page.locator('.btn.step')).toHaveCount(0);
    const without = await waiting();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await serve(page, { next: { step: 'dispatch', tasks: ['T-02'], why: null } });
    await page.goto(shop.url + ROADMAPS);
    await page.reload();
    await expect(page.locator('.btn.step')).toHaveCount(1);
    expect(await waiting()).toBe(without);
  });

  test('the keyboard reaches the button and Enter is one POST, with no trip to the roadmap', async ({ page }) => {
    const seen = await serve(page, { next: { step: 'dispatch', tasks: ['T-02'], why: null } });
    await page.goto(shop.url + ROADMAPS);
    const button = card(page).getByRole('button', { name: 'Despachar T-02' });
    await expect(button).toBeVisible();
    await page.keyboard.press('Tab');
    for (let at = 0; at < 40 && !(await button.evaluate((node) => node === document.activeElement)); at += 1) await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.notice')).toHaveText('Quedó escrito en Claude: revisalo y envialo');
    expect(seen.ship).toHaveLength(1);
    await expect(page).toHaveURL(shop.url + ROADMAPS);
  });
});

test.describe('answer from the app', () => {
  let shop;
  let asked = null;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });
  test.afterEach(async () => {
    // Whatever the test left open goes with its connection.
    asked?.abort();
    await asked?.done;
    asked = null;
  });

  const row = (page) => needsRow(page, 'Pay endpoint');
  const dialog = (page) => page.getByRole('dialog');
  const group = (page, name) => dialog(page).getByRole('group', { name });
  async function ask(page, questions = QUESTIONS) {
    asked = shop.ask(ASKED_SESSION, questions);
    await page.goto(shop.url);
    await expect(row(page).getByRole('button', { name: 'Responder' })).toBeVisible();
  }
  async function fill(page) {
    await group(page, /retry window/).getByRole('radio', { name: /^24 hours/ }).check();
    await group(page, /tax lines/).getByRole('checkbox', { name: /^Invoices/ }).check();
    await group(page, /tax lines/).getByRole('checkbox', { name: /^Credit notes/ }).check();
    await group(page, /retry job/).locator('.otext').fill('In a cron job');
  }

  test('answers a question: a simple, a multiple and an other answer in one send, and Enviar waits for each', async ({ page }) => {
    await ask(page);
    await row(page).getByRole('button', { name: 'Responder' }).click();
    const send = dialog(page).getByRole('button', { name: 'Enviar', exact: true });
    await expect(group(page, /retry window/)).toBeVisible();
    await expect(send).toBeDisabled();

    await group(page, /retry window/).getByRole('radio', { name: /^24 hours/ }).check();
    await group(page, /tax lines/).getByRole('checkbox', { name: /^Invoices/ }).check();
    await expect(send).toBeDisabled();
    // "Otra respuesta" chosen with nothing written is no answer; writing it is choosing it.
    await group(page, /retry job/).locator('input[data-other]').check();
    await expect(send).toBeDisabled();
    // An answer of its own can take more than one line: Enter starts the next one and sends nothing.
    await group(page, /retry job/).locator('.otext').fill('In a cron job');
    await page.keyboard.press('Enter');
    await page.keyboard.type('run nightly');
    await expect(send).toBeEnabled();
    await expect(dialog(page)).not.toContainText('Respuesta enviada');
    await group(page, /tax lines/).getByRole('checkbox', { name: /^Credit notes/ }).check();
    await send.click();

    expect(await asked.done).toEqual({ status: 200, body: { answers: [{ options: [0] }, { options: [0, 2] }, { options: [], other: 'In a cron job\nrun nightly' }] } });
    await expect(dialog(page)).toContainText('Respuesta enviada');
    // Handed over, not read: the words do not say Claude took it.
    await expect(dialog(page)).not.toContainText(/tomó|recibió|leyó/);
  });

  test('a question answered elsewhere: the open panel says so and sends nothing', async ({ page }) => {
    const posted = [];
    page.on('request', (request) => request.url().endsWith('/api/answer') && posted.push(request.postDataJSON()));
    await ask(page);
    await row(page).getByRole('button', { name: 'Responder' }).click();
    await fill(page);
    await expect(dialog(page).getByRole('button', { name: 'Enviar', exact: true })).toBeEnabled();

    // Answered in Claude, which ends the waiting hook: nobody waits for an answer any more.
    asked.abort();
    await expect(dialog(page)).toContainText('Esta pregunta ya no está');
    await expect(dialog(page).getByRole('button', { name: 'Enviar', exact: true })).toHaveCount(0);
    expect(posted).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Listo' }).click();
    await expect(dialog(page)).toHaveCount(0);

    // Answered elsewhere before the board said so: the server refuses the id, and that says the same.
    asked = shop.ask(ASKED_SESSION, QUESTIONS);
    await expect(row(page).getByRole('button', { name: 'Responder' })).toBeVisible();
    await row(page).getByRole('button', { name: 'Responder' }).click();
    await fill(page);
    await page.route('**/api/answer', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"gone"}' }));
    await dialog(page).getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(dialog(page)).toContainText('Esta pregunta ya no está');
  });

  test('an answer fails: what was picked stays on screen and can be sent again', async ({ page }) => {
    await ask(page);
    await row(page).getByRole('button', { name: 'Responder' }).click();
    await fill(page);
    await page.route('**/api/answer', (route) => route.abort('failed'));
    const send = dialog(page).getByRole('button', { name: 'Enviar', exact: true });
    await send.click();
    await expect(dialog(page).getByRole('alert')).toContainText('No se pudo enviar');
    await expect(group(page, /retry window/).getByRole('radio', { name: /^24 hours/ })).toBeChecked();
    await expect(group(page, /tax lines/).getByRole('checkbox', { name: /^Credit notes/ })).toBeChecked();
    await expect(group(page, /retry job/).locator('.otext')).toHaveValue('In a cron job');
    await expect(send).toBeEnabled();

    await page.unroute('**/api/answer');
    await send.click();
    expect((await asked.done).status).toBe(200);
    await expect(dialog(page)).toContainText('Respuesta enviada');
  });

  test('question text is only text: markup and Markdown are shown as typed', async ({ page }) => {
    const evil = [{
      question: '<img src=x onerror="window.pwned=1"> Ship **now**?', header: '<b>Ship</b>', multiSelect: false,
      options: [
        { label: '[Yes](https://example.com/yes)', description: '`code` and <u>markup</u>', preview: '# Heading\n<script>window.pwned=2</script>' },
        { label: '<img src=y onerror="window.pwned=3">' },
      ],
    }];
    await ask(page, evil);
    await row(page).getByRole('button', { name: 'Responder' }).click();
    const panel = dialog(page);
    await expect(group(page, /Ship/)).toContainText('<img src=x onerror="window.pwned=1"> Ship **now**?');
    await group(page, /Ship/).getByRole('radio', { name: /Yes/ }).check();
    await expect(panel.locator('.preview')).toHaveText('# Heading\n<script>window.pwned=2</script>');
    await expect(panel).toContainText('[Yes](https://example.com/yes)');
    await expect(panel).toContainText('`code` and <u>markup</u>');
    await expect(panel.locator('img, a, strong, em, u, b, code, script, h1')).toHaveCount(0);
    expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  });

  test('answer by keyboard: open, choose, send, close with Escape, and the focus goes back to the row', async ({ page }) => {
    await ask(page);
    const button = row(page).getByRole('button', { name: 'Responder' });
    await button.focus();
    await expect(page.getByRole('tooltip')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(group(page, /retry window/)).toBeVisible();
    // The first choice has the focus; Escape closes with nothing sent and the focus returns to the button.
    await expect(dialog(page).getByRole('radio').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    // Coming back from the panel is not a new look at the question.
    await expect(page.getByRole('tooltip')).toHaveCount(0);

    await page.keyboard.press('Enter');
    await expect(dialog(page).getByRole('radio').first()).toBeFocused();
    await page.keyboard.press('Space');
    const send = dialog(page).getByRole('button', { name: 'Enviar', exact: true });
    const tabTo = async (target) => {
      for (let i = 0; i < 14 && !(await target.evaluate((n) => n === document.activeElement)); i += 1) await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
    };
    await tabTo(group(page, /tax lines/).getByRole('checkbox', { name: /^Invoices/ }));
    await page.keyboard.press('Space');
    await tabTo(group(page, /retry job/).getByRole('radio', { name: /^In a worker queue|^In the API/ }).first());
    await page.keyboard.press('Space');
    await tabTo(send);
    await expect(send).toBeEnabled();
    await page.keyboard.press('Enter');
    expect(await asked.done).toEqual({ status: 200, body: { answers: [{ options: [0] }, { options: [0] }, { options: [0] }] } });
    await expect(dialog(page).getByRole('button', { name: 'Listo' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    // The question is answered, so "Responder" is gone: the focus lands on the row itself.
    await expect(row(page).locator('a.t')).toBeFocused();
  });

  test('no answer button: a server that says nothing of answerable leaves the row as it was', async ({ page }) => {
    await page.route('**/api/board', async (route) => {
      const answer = await route.fetch();
      const strip = (value) => JSON.parse(JSON.stringify(value, (key, v) => (key === 'answerable' ? undefined : v)));
      await route.fulfill({ response: answer, json: strip(await answer.json()) });
    });
    asked = shop.ask(ASKED_SESSION, QUESTIONS);
    await page.goto(shop.url);
    await expect(row(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Responder' })).toHaveCount(0);
    await expect(page.locator('.needs')).not.toHaveClass(/asks/);
    await expect(row(page).getByRole('button')).toHaveText(['Abrir sesión']);
    await expect(row(page).locator('.acts2')).toHaveCount(0);
  });

  test('the first line of the question shows on hover and on focus, as text', async ({ page }) => {
    await ask(page);
    const button = row(page).getByRole('button', { name: 'Responder' });
    await button.hover();
    await expect(page.getByRole('tooltip')).toHaveText(/Which retry window should the pay endpoint use\? \(y 2 más\)/);
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await button.focus();
    await expect(page.getByRole('tooltip')).toHaveCount(1);
    await expect(dialog(page)).toHaveCount(0);
    // Answered in Claude while the pointer rests on it: the button goes, and the question's text with it.
    await button.evaluate((node) => node.blur());
    await button.hover();
    await expect(page.getByRole('tooltip')).toHaveCount(1);
    asked.abort();
    await expect(page.getByRole('button', { name: 'Responder' })).toHaveCount(0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });
});

test.describe('a roadmap that no longer goes', () => {
  test.use({ serviceWorkers: 'block' });
  let shop;
  test.beforeAll(async () => {
    shop = await startFixtureBoard({ shop: true });
  });
  test.afterAll(async () => {
    await shop?.stop();
  });

  const row = (page) => needsRow(page, 'PR #5: falla build');

  test('«Ya no va» asks first, names the roadmap, takes its rows out of Te esperan and can be undone', async ({ page }) => {
    await page.goto(shop.url);
    await expect(row(page)).toBeVisible();
    const before = await page.locator('.needs .nrow').count();

    // Cancelling changes nothing.
    await row(page).hover();
    await row(page).getByRole('button', { name: /Ya no va/ }).click();
    const ask = page.getByRole('dialog', { name: /¿Dar de baja .+\?/ });
    await expect(ask).toContainText('No se toca ningún archivo del proyecto');
    await ask.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.needs .nrow')).toHaveCount(before);

    // Confirming drops the roadmap, and the notice offers the way back.
    await row(page).hover();
    await row(page).getByRole('button', { name: /Ya no va/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Dar de baja' }).click();
    await expect(row(page)).toHaveCount(0);
    await expect(page.locator('.notice')).toContainText('dada de baja');
    await page.locator('.notice').getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.locator('.needs .nrow')).toHaveCount(before);
    await expect(row(page)).toBeVisible();
  });

  test('a row that waited over a week asks «¿Sigue vigente?» and keeps its action in view; Deshacer brings the roadmap back', async ({ page }) => {
    await page.route(/\/api\/board$/, async (route) => {
      const body = await (await route.fetch()).json();
      const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      for (const card of body.cards) card.updatedAt = old;
      await route.fulfill({ json: body });
    });
    await page.goto(shop.url);
    const stale = page.locator('.needs .nrow', { hasText: '¿Sigue vigente?' }).first();
    await expect(stale).toBeVisible();
    await expect(stale.getByRole('button', { name: /Ya no va/ })).toBeVisible();
    await expect(stale.getByRole('button', { name: /Ya no va/ })).toHaveCSS('opacity', '1');

    const count = await page.locator('.needs .nrow').count();
    await stale.getByRole('button', { name: /Ya no va/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Dar de baja' }).click();
    // All of that roadmap's rows leave, not only this one.
    await expect(stale).toHaveCount(0);
    expect(await page.locator('.needs .nrow').count()).toBeLessThan(count - 1);
    await page.locator('.notice').getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.locator('.needs .nrow')).toHaveCount(count);
  });
});
