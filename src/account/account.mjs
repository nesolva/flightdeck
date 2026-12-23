// The user's Flightdeck account, as this computer has it: signing in and up, which happens in the browser, and what the
// account says. Everything works without one. The session is in `account.json`, that only the user can read; it is never
// logged, printed or sent anywhere but to the server that gave it.
//
// The daemon and a command may both be at it, and the user may cancel or sign out while an answer is on its way:
// docs/models/account has the model this was checked with.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readJson, writeJson } from '../hooks/session-files.mjs';
import { transaction } from '../index/db.mjs';
import { openLink } from '../platform/open.mjs';
import { AccountError, cloudOrigin, createClient } from './client.mjs';
import { listenOnce } from './loopback.mjs';

const WAIT_MS = 10 * 60 * 1000;
const FRESH_MS = 24 * 60 * 60 * 1000;
export const SCREENS = ['login', 'signup'];
export const PROVIDERS = ['google', 'github', 'email'];
export const HOWS = ['browser', 'code'];

export const accountFile = (home) => path.join(home, 'account.json');
const deviceName = () => os.hostname().split('.')[0].slice(0, 60) || 'computer';

// `words` gives the texts in the user's language, and `language` says which one it is. `openUrl(url)`: opens the browser.
export function createAccount({
  db, home, env = process.env, now = Date.now, get = fetch, openUrl = openLink, words, language = () => 'en', changed = () => {}, log = () => {},
  platform = process.platform, sleep = wait,
}) {
  const origin = cloudOrigin(env);
  const client = origin && createClient(origin, { get });
  const file = accountFile(home);
  let pending = null; // the sign-in that is going: { how, url, code, until, stop, done }
  let error = null; // the code of what went wrong last, until the next try

  // Of another server it is as none: a token goes only to the one that gave it.
  const read = () => {
    const kept = readJson(file);
    return kept?.origin === origin && typeof kept.token === 'string' ? kept : null;
  };
  // The index's write lock is what keeps the daemon and a command from writing over each other. `token`: the session this
  // change is about; null for none. False when that is not the one there any more.
  const change = (token, next) => transaction(db, () => {
    if ((read()?.token ?? null) !== token) return false;
    if (next) writeJson(file, next);
    else fs.rmSync(file, { force: true });
    return true;
  });
  const needed = () => {
    if (!client) throw new AccountError('closed', 'Flightdeck has no accounts yet: everything works without one');
    return client;
  };
  const session = () => {
    needed();
    const kept = read();
    if (!kept) throw new AccountError('out', 'not signed in: fdeck account login');
    return kept;
  };
  // Best effort: whether the server heard.
  const revoke = (token) => client.revoke(token).then(() => true, () => false);

  // Asks with this session. One that ended there ends here.
  async function using(kept, work) {
    try {
      return await work(kept.token);
    } catch (failed) {
      if (failed.code === 'ended' && change(kept.token, null)) {
        error = 'ended';
        changed();
      }
      throw failed;
    }
  }

  // From an answer that signs in to a session on this computer. One that nobody waits for any more is given back,
  // which is why the question that brings it is never cut short.
  async function accept(mine, { token, device }) {
    try {
      const account = await client.account(token, mine.stop.signal);
      if (pending !== mine) throw mine.stop.signal.reason;
      if (!change(null, { origin, token, device, account, checkedAt: new Date(now()).toISOString() })) throw new AccountError('already', 'this computer is signed in already');
    } catch (failed) {
      await revoke(token);
      throw failed;
    }
    log('account: signed in');
  }

  async function throughBrowser(mine, { screen, provider }) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    let came;
    const answer = new Promise((resolve) => (came = resolve));
    const listener = await listenOnce({
      state,
      finish: async (query) => {
        // Asked before it ends: a command closes its index as soon as it has.
        const tr = words();
        const said = language();
        came(query);
        const failed = await mine.done.then(() => null, (reason) => reason);
        return failed ? { language: said, title: tr('No se pudo entrar'), text: tr('Volvé a Flightdeck para ver qué pasó.') }
          : { language: said, title: tr('Listo, ya entraste'), text: tr('Podés cerrar esta pestaña y volver a Flightdeck.') };
      },
    });
    mine.stop.signal.addEventListener('abort', listener.close);
    mine.url = client.authorizeUrl({ redirect: listener.redirect, challenge: createHash('sha256').update(verifier).digest('base64url'), state, screen, provider, language: language() });
    return async () => {
      try {
        const query = await Promise.race([answer, mine.gone]);
        if (query.error === 'access_denied') throw new AccountError('denied', 'signing in was cancelled in the browser');
        if (query.error || !query.code) throw new AccountError('refused', 'the accounts server refused it');
        // Said by the server that is asked, not by another one the browser was also at (RFC 9207).
        if (query.iss !== undefined && query.iss !== origin) throw new AccountError('refused', 'the answer came from another server');
        const granted = await client.exchange({ code: query.code, verifier, redirect: listener.redirect, device: deviceName(), platform });
        await accept(mine, granted);
      } finally {
        listener.close();
      }
    };
  }

  async function throughCode(mine, { screen }) {
    const given = await client.deviceCode({ screen, language: language(), signal: mine.stop.signal });
    Object.assign(mine, { url: given.full ?? given.url, page: given.url, code: given.code, until: Math.min(mine.until, now() + given.seconds * 1000) });
    let { every } = given;
    return async () => {
      for (;;) {
        await Promise.race([sleep(every * 1000, null, { signal: mine.stop.signal }), mine.gone]);
        if (now() > mine.until) throw new AccountError('timeout', 'the code expired: try again');
        let granted;
        try {
          granted = await client.poll({ code: given.device, device: deviceName(), platform });
        } catch (failed) {
          // The next question may get through.
          if (failed.code === 'offline') continue;
          throw failed;
        }
        if (!granted.pending) return accept(mine, granted);
        if (granted.pending === 'slow_down') every += 5;
      }
    };
  }

  function end(reason) {
    const mine = pending;
    pending = null;
    mine?.stop.abort(reason);
  }

  const api = {
    available: () => Boolean(client),
    // What the app shows, or null while there are no accounts. Never the token.
    status() {
      if (!client) return null;
      const kept = read();
      return {
        state: kept ? 'in' : pending ? 'waiting' : 'out', error,
        waiting: pending && !kept ? { how: pending.how, screen: pending.screen, url: pending.url, page: pending.page ?? null, code: pending.code ?? null, until: new Date(pending.until).toISOString() } : null,
        user: kept?.account.user ?? null, plan: kept?.account.plan ?? null, organizations: kept?.account.organizations ?? [],
        device: kept?.device ?? null, checkedAt: kept?.checkedAt ?? null, links: client.links,
      };
    },
    // Resolves once there is a page to open; `done` when the user finished there. A new try takes the place of the last one.
    async login({ screen = 'login', provider = null, how = 'browser' } = {}) {
      needed();
      if (!SCREENS.includes(screen)) throw new AccountError('usage', `screen is one of ${SCREENS.join(', ')}`);
      if (provider !== null && !PROVIDERS.includes(provider)) throw new AccountError('usage', `provider is one of ${PROVIDERS.join(', ')}`);
      if (!HOWS.includes(how)) throw new AccountError('usage', `how is one of ${HOWS.join(', ')}`);
      if (read()) throw new AccountError('already', 'this computer is signed in already: fdeck account logout first');
      end(new AccountError('cancelled', 'another sign-in took its place'));
      error = null;
      const mine = { how, screen, url: null, until: now() + WAIT_MS, stop: new AbortController() };
      mine.gone = new Promise((_, reject) => mine.stop.signal.addEventListener('abort', () => reject(mine.stop.signal.reason)));
      mine.gone.catch(() => {});
      pending = mine;
      const failed = (reason) => {
        if (pending === mine) {
          pending = null;
          error = reason.code ?? 'server';
          log(`account: sign-in failed (${error})`);
        }
        mine.stop.abort(reason);
        changed();
        throw reason;
      };
      let go;
      try {
        go = await (how === 'code' ? throughCode : throughBrowser)(mine, { screen, provider });
        if (pending !== mine) throw mine.stop.signal.reason;
      } catch (reason) {
        return failed(reason);
      }
      const timer = setTimeout(() => mine.stop.abort(new AccountError('timeout', 'nobody finished signing in: try again')), Math.max(0, mine.until - now()));
      timer.unref?.();
      mine.done = go().then(() => {
        if (pending === mine) pending = null;
        changed();
      }, failed).finally(() => clearTimeout(timer));
      // Whoever does not wait for it sees it in `status`.
      mine.done.catch(() => {});
      changed();
      // Where no browser opens, the page is still there to be followed.
      if (how === 'browser') await Promise.resolve(openUrl(mine.url)).catch(() => null);
      return { url: mine.url, page: mine.page ?? null, code: mine.code ?? null, done: mine.done };
    },
    cancel() {
      if (pending) end(new AccountError('cancelled', 'cancelled'));
      error = null;
      changed();
    },
    // This computer forgets the session first, whether the server can be told or not.
    async logout() {
      const { token } = session();
      change(token, null);
      error = null;
      changed();
      log('account: signed out');
      return { told: await revoke(token) };
    },
    // Asks again what the account says.
    async refresh({ force = true } = {}) {
      if (!force && (!client || !read() || now() - (Date.parse(read().checkedAt) || 0) < FRESH_MS)) return;
      const kept = session();
      const account = await using(kept, (token) => client.account(token));
      // Only on the session it was asked with: the user may have signed out meanwhile.
      if (change(kept.token, { ...kept, account, checkedAt: new Date(now()).toISOString() })) error = null;
      changed();
    },
    async devices() {
      const kept = session();
      return (await using(kept, (token) => client.devices(token))).map((each) => ({ ...each, here: each.id === kept.device }));
    },
    async revoke(id) {
      const kept = session();
      if (typeof id !== 'string' || !id || id === kept.device) throw new AccountError('usage', 'device is another computer of this account');
      await using(kept, (token) => client.removeDevice(token, id));
    },
    stop: () => end(new AccountError('cancelled', 'Flightdeck is closing')),
  };
  return api;
}
