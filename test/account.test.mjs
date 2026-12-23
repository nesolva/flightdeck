// The account, against a stand-in for its server. Nothing here reaches the network or opens a browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { accountFile, createAccount } from '../src/account/account.mjs';
import { cloudOrigin } from '../src/account/client.mjs';
import { main } from '../src/cli/_main.mjs';
import { openIndex } from '../src/index/db.mjs';
import { wordsIn } from '../src/ui/words.js';
import { startCloud } from './ui/cloud.mjs';

const ends = [];
after(async () => {
  for (const end of ends.reverse()) await end();
});

async function setup(options) {
  const cloud = await startCloud(options);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-account-'));
  const db = await openIndex(home);
  ends.push(() => {
    db.close();
    fs.rmSync(home, { recursive: true, force: true });
    return cloud.stop();
  });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_CLOUD_URL: cloud.origin };
  const logs = [];
  const opened = [];
  const make = (more = {}) => createAccount({ db, home, env, words: () => wordsIn('es'), language: () => 'es', openUrl: async (url) => opened.push(url), log: (line) => logs.push(line), sleep: () => new Promise(setImmediate), ...more });
  const signedIn = async (account = make()) => {
    const { url, done } = await account.login({});
    await cloud.follow(url);
    await done;
    return account;
  };
  const file = () => (fs.existsSync(accountFile(home)) ? JSON.parse(fs.readFileSync(accountFile(home), 'utf8')) : null);
  return { cloud, home, db, env, logs, opened, make, signedIn, file };
}

test('with no server there are no accounts, and only a safe address is one', async () => {
  assert.equal(cloudOrigin({}), null);
  for (const bad of ['http://acme.example', 'https://acme.example/path', 'https://a:b@acme.example', 'https://acme.example?x', 'ftp://acme.example', 'nothing', 'http://127.0.0.1.acme.example']) assert.equal(cloudOrigin({ FLIGHTDECK_CLOUD_URL: bad }), null, bad);
  assert.equal(cloudOrigin({ FLIGHTDECK_CLOUD_URL: 'https://acme.example/' }), 'https://acme.example');
  assert.equal(cloudOrigin({ FLIGHTDECK_CLOUD_URL: 'http://127.0.0.1:9' }), 'http://127.0.0.1:9');
  const { db, home } = await setup();
  const none = createAccount({ db, home, env: {}, words: () => wordsIn('es'), get: () => assert.fail('asked') });
  assert.deepEqual([none.available(), none.status()], [false, null]);
  await assert.rejects(none.login(), { code: 'closed' });
  await none.refresh({ force: false });
});

test('signing up in the browser leaves a session only the user can read, and says nothing of it', async () => {
  const s = await setup({ plan: { id: 'pro', status: 'active', renewsAt: '2027-01-15T00:00:00Z', commercial: true, secret: 'x' }, organizations: [{ id: 'org_1', name: 'Acme\u001b[31m', role: 'owner' }] });
  const account = s.make();
  assert.equal(account.status().state, 'out');
  const { url, done } = await account.login({ screen: 'signup', provider: 'github' });
  assert.deepEqual([s.opened, account.status().state, account.status().waiting.url], [[url], 'waiting', url]);
  assert.match(await s.cloud.follow(url), /Sesión iniciada/);
  await done;
  const status = account.status();
  assert.deepEqual([status.state, status.user.email, status.plan, status.organizations[0].role], ['in', 'alex@acme.example', { id: 'pro', name: null, status: 'active', renewsAt: '2027-01-15T00:00:00.000Z', commercial: true }, 'owner']);
  assert.ok(!status.organizations[0].name.includes('\u001b'));
  const { query } = s.cloud.calls[0];
  assert.deepEqual([query.screen_hint, query.provider, query.ui_locales, query.code_challenge_method], ['signup', 'github', 'es', 'S256']);
  const { token } = s.file();
  assert.ok(!JSON.stringify([status, s.logs, s.cloud.calls.map((each) => each.path)]).includes(token));
  if (process.platform !== 'win32') assert.equal(fs.statSync(accountFile(s.home)).mode & 0o777, 0o600);
  // The listener is gone.
  await assert.rejects(fetch(query.redirect_uri));
});

test('the browser is believed only with the state of this sign-in, and once', async () => {
  const s = await setup();
  const account = s.make();
  const { url, done } = await account.login({});
  const back = new URL(url).searchParams.get('redirect_uri');
  for (const wrong of ['?code=x', '?code=x&state=wrong', '']) assert.equal((await fetch(back + wrong)).status, 404);
  assert.equal(account.status().state, 'waiting');
  // Another server's answer, with the right state.
  const state = new URL(url).searchParams.get('state');
  const page = fetch(`${back}?code=x&state=${state}&iss=https://evil.example`).then((answer) => answer.text());
  await assert.rejects(done, { code: 'refused' });
  assert.match(await page, /No se pudo iniciar sesión/);
  assert.deepEqual([account.status().state, account.status().error, s.file()], ['out', 'refused', null]);
});

test('the browser is told how it ended also when the command that asked has closed its index by then', async () => {
  const s = await setup();
  let closed = false;
  const open = (value) => () => {
    assert.ok(!closed, 'the index is closed');
    return value;
  };
  const { url, done } = await s.make({ words: open(wordsIn('es')), language: open('es') }).login({});
  done.then(() => (closed = true));
  assert.match(await s.cloud.follow(url), /Sesión iniciada/);
});

test('denied, too late, cancelled and refused each end the sign-in and say so', async () => {
  const s = await setup();
  const account = s.make();
  const first = await account.login({});
  await s.cloud.follow(first.url, { yes: false });
  await assert.rejects(first.done, { code: 'denied' });
  assert.equal(account.status().error, 'denied');
  const second = await account.login({});
  assert.equal(account.status().error, null);
  account.cancel();
  await assert.rejects(second.done, { code: 'cancelled' });
  assert.deepEqual([account.status().state, account.status().error], ['out', null]);
  // A new try takes the place of the one before.
  const third = await account.login({});
  const fourth = await account.login({});
  await assert.rejects(third.done, { code: 'cancelled' });
  await s.cloud.follow(fourth.url);
  await fourth.done;
  await assert.rejects(account.login({}), { code: 'already' });
  await assert.rejects(s.make().login({ screen: 'other' }), { code: 'usage' });
});

test('cancelled while the session is on its way, the session is given back', async () => {
  const s = await setup();
  const account = s.make();
  const { url, done } = await account.login({});
  let release;
  s.cloud.hold['/oauth/token'] = new Promise((resolve) => (release = resolve));
  const page = s.cloud.follow(url);
  while (!s.cloud.calls.some((each) => each.path === '/oauth/token')) await new Promise(setImmediate);
  account.cancel();
  release();
  await assert.rejects(done, { code: 'cancelled' });
  await page;
  assert.deepEqual([s.file(), s.cloud.sessions.size, account.status().state], [null, 0, 'out']);
});

test('a code signs in a computer with no browser', async () => {
  const s = await setup();
  const account = s.make();
  const { code, page, done } = await account.login({ how: 'code' });
  assert.deepEqual([code, page, s.opened], ['WXYZ-2345', `${s.cloud.origin}/device`, []]);
  while (s.cloud.calls.filter((each) => each.path === '/oauth/token').length < 3) await new Promise(setImmediate);
  s.cloud.answerCode('approved');
  await done;
  assert.equal(account.status().state, 'in');
  const other = await setup();
  const denied = await other.make().login({ how: 'code' });
  other.cloud.answerCode('access_denied');
  await assert.rejects(denied.done, { code: 'denied' });
});

test('signing out forgets the session here even when the server cannot be told', async () => {
  const s = await setup();
  const account = await s.signedIn();
  s.cloud.down = true;
  assert.deepEqual([await account.logout(), s.file(), account.status().state], [{ told: false }, null, 'out']);
  s.cloud.down = false;
  await s.signedIn(account);
  const before = s.cloud.sessions.size;
  assert.deepEqual([await account.logout(), s.cloud.sessions.size], [{ told: true }, before - 1]);
  await assert.rejects(account.logout(), { code: 'out' });
});

test('what the account says is asked once a day; no answer changes nothing, and a session that ended there ends here', async () => {
  const s = await setup();
  let clock = Date.now();
  const account = s.make({ now: () => clock });
  await s.signedIn(account);
  const asked = () => s.cloud.calls.filter((each) => each.path === '/v1/account').length;
  await account.refresh({ force: false });
  assert.equal(asked(), 1);
  s.cloud.plan = { id: 'team' };
  clock += 25 * 60 * 60 * 1000;
  await account.refresh({ force: false });
  assert.equal(account.status().plan.id, 'team');
  s.cloud.down = true;
  await assert.rejects(account.refresh(), { code: 'offline' });
  assert.equal(account.status().state, 'in');
  s.cloud.down = false;
  s.cloud.sessions.clear();
  await assert.rejects(account.refresh(), { code: 'ended' });
  assert.deepEqual([account.status().state, account.status().error, s.file()], ['out', 'ended', null]);
});

test('signed out while an answer is on its way, it stays signed out', async () => {
  const s = await setup();
  const account = await s.signedIn();
  let release;
  s.cloud.hold['/v1/account'] = new Promise((resolve) => (release = resolve));
  const going = account.refresh();
  while (s.cloud.calls.filter((each) => each.path === '/v1/account').length < 2) await new Promise(setImmediate);
  // From a terminal, say.
  await s.make().logout();
  release();
  await going.catch(() => {});
  assert.deepEqual([s.file(), account.status().state], [null, 'out']);
});

test('the session of another server is not used, and a redirect is not followed', async () => {
  const s = await setup();
  await s.signedIn();
  const other = await setup();
  fs.copyFileSync(accountFile(s.home), accountFile(other.home));
  assert.equal(other.make().status().state, 'out');
  assert.equal(other.cloud.calls.length, 0);
  const seen = [];
  const account = s.make({ get: (url, options) => {
    seen.push([new URL(url).origin, options.redirect]);
    return fetch(url, options);
  } });
  await account.refresh();
  assert.deepEqual(seen, [[s.cloud.origin, 'error']]);
});

test('the other computers of the account are listed and signed out', async () => {
  const s = await setup();
  const account = await s.signedIn();
  const { device_id: id } = s.cloud.signIn({ name: 'estudio', platform: 'linux' });
  assert.deepEqual((await account.devices()).map((each) => [each.id === id, each.here]), [[false, true], [true, false]]);
  await assert.rejects(account.revoke(account.status().device), { code: 'usage' });
  await account.revoke(id);
  assert.equal((await account.devices()).length, 1);
});

test('fdeck account: closed, signed in with a code, shown and signed out, and never by an autopilot run', async () => {
  const s = await setup();
  const run = async (argv, env = s.env) => {
    let out = '';
    const write = (text) => {
      out += text;
      if (text.includes('WXYZ-2345')) s.cloud.answerCode('approved');
    };
    return [await main(['account', ...argv], { env, stdout: { write }, stderr: { write } }), out];
  };
  assert.deepEqual(await run([], { FLIGHTDECK_HOME: s.home }), [3, 'Flightdeck has no accounts yet: everything works without one\n']);
  assert.equal((await run(['login', '--code'], { ...s.env, FLIGHTDECK_AUTOPILOT: '1' }))[0], 1);
  assert.equal((await run(['nothing']))[0], 2);
  assert.equal((await run([]))[0], 3);
  const [code, out] = await run(['signup', '--code']);
  assert.equal(code, 0, out);
  assert.match(out, /enter this code: WXYZ-2345\nsigned in as Alex Acme <alex@acme\.example> · plan personal\n$/);
  assert.equal(JSON.parse((await run(['--json']))[1]).email, 'alex@acme.example');
  assert.match((await run(['devices']))[1], /^device_1 {2}\S.* \(this one\)/);
  assert.deepEqual([await run(['logout']), s.file()], [[0, 'signed out\n'], null]);
});
