// The animated glass (IDENTITY.md, Motion): `npx playwright test test/drift.spec.mjs`, over the synthetic fixtures.
// What it guards: motion only where the settings ask, nothing under Reduce Motion, off screen or hidden, compositor-only
// writes at 30 fps, no layout per frame, and no jump when the page re-renders.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startFixtureBoard } from './ui/fixtures.mjs';

test.describe.configure({ mode: 'serial' });

let board;
test.beforeAll(async () => {
  board = await startFixtureBoard({ config: { appearance: { animateHeaders: true, animateCards: false } } });
});
test.afterAll(async () => {
  await board?.stop();
});

// A hand edit of config.json, read by the next page load.
function appearance(values) {
  const file = path.join(board.home, 'config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.appearance = { ...config.appearance, ...values };
  fs.writeFileSync(file, JSON.stringify(config));
}

async function openRoadmap(page) {
  await page.goto(`${board.url}#/v/roadmaps`);
  await page.locator('a.card', { hasText: 'Checkout v2' }).click();
  await expect(page.locator('.band.anim .drift .blob').first()).toBeVisible();
}

const styles = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((n) => n.getAttribute('style')));

// Style writes per blob over `ms`, with the properties each write changed.
const watchWrites = (page, selector, ms) => page.evaluate(([sel, wait]) => new Promise((resolve) => {
  const blobs = [...document.querySelectorAll(sel)];
  const counts = blobs.map(() => 0);
  const changed = new Set();
  const parse = (text) => Object.fromEntries((text ?? '').split(';').filter(Boolean).map((d) => d.split(':').map((x) => x.trim())));
  const observer = new MutationObserver((records) => records.forEach((r) => {
    counts[blobs.indexOf(r.target)] += 1;
    const before = parse(r.oldValue);
    const after = parse(r.target.getAttribute('style'));
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[key] !== after[key]) changed.add(key);
  }));
  blobs.forEach((b) => observer.observe(b, { attributes: true, attributeFilter: ['style'], attributeOldValue: true }));
  setTimeout(() => {
    observer.disconnect();
    resolve({ blobs: blobs.length, counts, changed: [...changed] });
  }, wait);
}), [selector, ms]);

test('headers drift and cards stay still with the default switches', async ({ page }) => {
  await page.goto(`${board.url}#/v/roadmaps`);
  const card = page.locator('a.card').first();
  await expect(card).toBeVisible();
  await expect(page.locator('a.card.anim')).toHaveCount(0);
  // Its glass is drawn once it is laid out.
  await expect(card).toHaveAttribute('style', /--blobs/);
  const cardBefore = await card.getAttribute('style');
  await page.waitForTimeout(500);
  expect(await card.getAttribute('style')).toBe(cardBefore);

  await openRoadmap(page);
  const before = await styles(page, '.band .drift .blob');
  await page.waitForTimeout(500);
  expect(await styles(page, '.band .drift .blob')).not.toEqual(before);
});

test('only transform and opacity change, at most 31 writes a second, with no blur on an animated band', async ({ page }) => {
  await openRoadmap(page);
  const result = await watchWrites(page, '.band .drift .blob', 1000);
  expect(result.blobs).toBeGreaterThan(2);
  expect(result.changed.sort()).toEqual(['opacity', 'transform']);
  expect(Math.max(...result.counts)).toBeLessThanOrEqual(31);
  expect(Math.min(...result.counts)).toBeGreaterThan(10);
  const filters = await page.locator('.band.anim').evaluate((band) => [null, '::before', '::after'].flatMap((pseudo) => {
    const style = getComputedStyle(band, pseudo);
    return [style.filter, style.backdropFilter];
  }));
  expect(new Set(filters)).toEqual(new Set(['none']));
});

test('nothing moves under Reduce Motion, and motion comes back without a reload', async ({ page }) => {
  await openRoadmap(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  const still = await watchWrites(page, '.band .drift .blob', 1000);
  expect(still.counts.every((n) => n === 0)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const moving = await watchWrites(page, '.band .drift .blob', 500);
  expect(Math.min(...moving.counts)).toBeGreaterThan(0);
});

test('a band off screen, and every band while the page is hidden, gets no writes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await openRoadmap(page);
  await page.evaluate(() => {
    document.querySelector('main > .wrap').append(Object.assign(document.createElement('div'), { style: 'height:3000px' }));
    window.scrollTo(0, 2500);
  });
  await page.waitForTimeout(150);
  const offScreen = await watchWrites(page, '.band .drift .blob', 1000);
  expect(offScreen.counts.every((n) => n === 0)).toBe(true);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hidden = await watchWrites(page, '.band .drift .blob', 1000);
  expect(hidden.counts.every((n) => n === 0)).toBe(true);
});

test('an event-stream update re-renders the page without a jump in the motion', async ({ page }) => {
  await openRoadmap(page);
  // Each frame, the first blob's position and which band it belongs to.
  await page.evaluate(() => {
    window.trail = [];
    const step = () => {
      const band = document.querySelector('.band.anim');
      const blob = band?.querySelector('.drift .blob');
      const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(blob?.style.transform ?? '');
      if (match) window.trail.push({ band, x: Number(match[1]), y: Number(match[2]) });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await page.waitForTimeout(300);
  await board.hook('PermissionRequest', { session_id: '0a0a0a0a-0000-4000-8000-0000000000aa', tool_name: 'Bash', tool_input: { command: 'synthetic' } });
  await board.daemon.tick();
  await page.waitForFunction(() => new Set(window.trail.map((t) => t.band)).size > 1, null, { timeout: 5000 });
  await page.waitForTimeout(200);
  const jump = await page.evaluate(() => {
    const at = window.trail.findIndex((t, i) => i && t.band !== window.trail[i - 1].band);
    const [a, b] = [window.trail[at - 1], window.trail[at]];
    const steps = window.trail.slice(1, at).map((t, i) => Math.hypot(t.x - window.trail[i].x, t.y - window.trail[i].y));
    return { across: Math.hypot(b.x - a.x, b.y - a.y), largest: Math.max(...steps) };
  });
  // Within one frame's step of where the old band was (plus rounding).
  expect(jump.across).toBeLessThanOrEqual(jump.largest + 0.2);
});

test('a board of 40 animated cards adds no layout per frame', async ({ page }) => {
  appearance({ animateHeaders: true, animateCards: true });
  try {
    await page.route('**/api/board', async (route) => {
      const answer = await route.fetch();
      const data = await answer.json();
      const live = data.cards.filter((card) => ['in flight', 'needs you'].includes(card.state));
      const cards = Array.from({ length: 40 }, (_, i) => ({ ...live[i % live.length], id: `${live[i % live.length].id}${i}` }));
      await route.fulfill({ response: answer, json: { ...data, cards } });
    });
    await page.goto(`${board.url}#/v/roadmaps`);
    await expect(page.locator('a.card.anim')).toHaveCount(40);
    await page.waitForTimeout(500);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount').value;
    const before = await layouts();
    const writes = await watchWrites(page, 'a.card .drift .blob', 2000);
    expect(writes.counts.some((n) => n > 0)).toBe(true);
    expect(await layouts()).toBe(before);
  } finally {
    appearance({ animateCards: false });
  }
});
