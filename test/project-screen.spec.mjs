// The project screen: git state and pull requests per repo, from /api/project/<name>. `npx playwright test
// test/project-screen.spec.mjs`. Real daemon and server over synthetic repositories and a fake gh (test/ui/fixtures.mjs).
import { expect, test } from '@playwright/test';
import { startFixtureBoard } from './ui/fixtures.mjs';

test.describe.configure({ mode: 'serial' });

const boards = [];
const start = async (options) => {
  const board = await startFixtureBoard(options);
  boards.push(board);
  return board;
};
test.afterAll(async () => {
  await Promise.all(boards.map((board) => board.stop()));
});

const row = (page, repo) => page.locator('a.rrow', { hasText: repo });
const section = (page, title) => page.locator('section', { has: page.getByRole('heading', { name: title }) });

test('project screen: repos show git state, open, review and abandoned PRs', async ({ page }) => {
  const board = await start({ project: true });
  await page.goto(`${board.url}#/p/Storefront`);
  await expect(page.getByRole('heading', { level: 1, name: 'Storefront' })).toBeVisible();

  // Both repos, also the one with no roadmap or session.
  const repos = section(page, 'Repos');
  await expect(repos.locator('a.rrow')).toHaveCount(2);
  await expect(row(page, 'globex-front')).toContainText('con cambios');
  await expect(row(page, 'globex-front')).toContainText('1 adelante');
  await expect(row(page, 'globex-front')).toContainText('3 abiertos');
  await expect(row(page, 'globex-back')).toContainText('limpio');
  await expect(row(page, 'globex-back')).toContainText('Nada pendiente');
  await expect(row(page, 'globex-back')).toContainText('sin PRs abiertos');

  const reviews = section(page, 'Te piden revisión').locator('a.pullrow');
  await expect(reviews).toHaveCount(1);
  await expect(reviews).toContainText('globex-back#7');
  await expect(reviews).toContainText('kai-dev');
  await expect(reviews).toContainText('hace 2 días');
  await expect(reviews).toHaveAttribute('href', 'https://github.com/globex/globex-back/pull/7');

  const abandoned = section(page, 'PRs abandonados').locator('a.pullrow');
  await expect(abandoned).toHaveCount(1);
  await expect(abandoned).toContainText('globex-front#9');
  await expect(abandoned).toContainText('borrador');
  await expect(abandoned).toContainText('octo-dev');
  await expect(abandoned).toContainText('sin cambios hace 30 días');

  // What waits on the user and the roadmap still come from the board; nothing is unknown here.
  await expect(section(page, 'Te esperan')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('No se pudieron leer');
  await expect(page.locator('body')).not.toContainText('fdeck project set');
});

test('project screen: a repo row opens the repo screen and back returns', async ({ page }) => {
  const board = await start({ project: true });
  await page.goto(`${board.url}#/p/Storefront`);
  // globex-back has no card and no session: the board does not know its project.
  for (const repo of ['globex-front', 'globex-back']) {
    await row(page, repo).click();
    await expect(page).toHaveURL(new RegExp(`#/repo/${repo}$`));
    await expect(page.getByRole('heading', { name: /Ramas y worktrees/ })).toBeVisible();
    await page.getByRole('main').or(page.getByRole('banner')).getByRole('link', { name: 'Storefront', exact: true }).click();
    await expect(page).toHaveURL(/#\/p\/Storefront$/);
  }
  // The back link names the project once the repo's own answer is in, so Esc waits for it.
  await row(page, 'globex-back').click();
  await expect(page.locator('a.back')).toContainText('Storefront');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/p\/Storefront$/);
});

test('project screen: a detected project says its PRs are not read', async ({ page }) => {
  const board = await start({ project: true });
  await page.goto(`${board.url}#/p/globex-tools`);
  await expect(page.getByRole('heading', { level: 1, name: 'globex-tools' })).toBeVisible();
  await expect(row(page, 'globex-tools')).toContainText('limpio');
  // Unknown pull requests are not "nothing pending": the row is not the quiet one.
  await expect(row(page, 'globex-tools')).not.toHaveClass(/\bq\b/);
  await expect(page.getByText('fdeck project set')).toHaveCount(1);
  const text = await section(page, 'Repos').innerText();
  expect(text).not.toMatch(/\b0\b/);
  expect(text).not.toContain('No se pudieron leer');
  expect(text).not.toContain('abiertos');
  await expect(page.locator('a.pullrow')).toHaveCount(0);
});

test('project screen: gh down or no answer says unknown', async ({ page }) => {
  const down = await start({ project: { down: true } });
  await page.goto(`${down.url}#/p/Storefront`);
  await expect(page.getByText('No se pudieron leer los PRs de globex-back, globex-front')).toHaveCount(1);
  await expect(page.getByText('No se pudieron leer')).toHaveCount(1);
  await expect(row(page, 'globex-front')).toContainText('con cambios');
  await expect(page.locator('body')).not.toContainText('0 abiertos');
  await expect(page.locator('a.pullrow')).toHaveCount(0);
  await expect(section(page, 'Te esperan')).toBeVisible();

  // The route answers 404: the board's sections stay and the repos say they could not be read.
  const up = await start({ project: true });
  await page.route('**/api/project/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' }));
  await page.goto(`${up.url}#/p/Storefront`);
  await expect(page.getByText('No se pudieron leer los repos')).toHaveCount(1);
  await expect(section(page, 'Te esperan')).toBeVisible();
  await expect(page.locator('a.rrow')).toHaveCount(0);
});

test('project screen: a repo with no remote says so and is not reported unread', async ({ page }) => {
  const board = await start({ project: { noRemote: true } });
  await page.goto(`${board.url}#/p/Storefront`);
  await expect(row(page, 'globex-local')).toContainText('sin remoto');
  await expect(row(page, 'globex-local')).not.toContainText('abiertos');
  // No remote is not an unknown: the screen does not claim it could not read the PRs of that repo.
  await expect(page.locator('body')).not.toContainText('No se pudieron leer');
});

test('project screen: a repo in reviewsIgnored is left out of review requests, not reported unread', async ({ page }) => {
  const board = await start({ project: true, config: { reviewsIgnored: ['globex-back'] } });
  await page.goto(`${board.url}#/p/Storefront`);
  await expect(row(page, 'globex-back')).toBeVisible();
  await expect(section(page, 'Te piden revisión').locator('a.pullrow')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('globex-back#7');
  await expect(page.locator('body')).not.toContainText('No se pudieron leer');
});

test('project screen: a pull request link that is not https is plain text', async ({ page }) => {
  const board = await start({ project: true });
  await page.route('**/api/project/**', async (route) => {
    const response = await route.fetch();
    const text = (await response.text()).replaceAll('https://github.com/globex/globex-back/pull/7', 'javascript:alert(1)');
    await route.fulfill({ response, body: text });
  });
  await page.goto(`${board.url}#/p/Storefront`);
  const reviews = section(page, 'Te piden revisión');
  await expect(reviews).toContainText('globex-back#7');
  await expect(reviews.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(reviews.locator('a.pullrow')).toHaveCount(0);
  await expect(reviews.locator('.pullrow')).toHaveCount(1);
  // https links stay links.
  await expect(section(page, 'PRs abandonados').locator('a.pullrow')).toHaveAttribute('href', /^https:\/\//);
});
