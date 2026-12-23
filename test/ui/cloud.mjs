// A stand-in for the accounts server, as docs/cloud-api.md says it answers: for the tests, and for whoever works on the app
// or on the server without the real one. In memory, on this computer, with made-up people. `node test/ui/cloud.mjs` runs it:
// give its address to Flightdeck in FLIGHTDECK_CLOUD_URL.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const REDIRECT = /^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/;
const secret = () => randomBytes(24).toString('base64url');

// `plan`: what the account has. `calls`: every request, to look at in a test. `down`: answers nothing. `hold`: a promise
// each answer to a path in it waits for.
export async function startCloud({ plan = { id: 'personal' }, organizations = [], interval = 1 } = {}) {
  const user = { id: 'user_1', name: 'Alex Acme', email: 'alex@acme.example' };
  const codes = new Map(); // of a browser: code → { challenge, redirect }
  const devices = new Map(); // of a terminal: device code → { user, state }
  const sessions = new Map(); // token → { id, name, platform, lastSeen }
  const cloud = { calls: [], down: false, hold: {}, sessions, user, plan, organizations };
  const signIn = ({ name, platform }) => {
    const token = secret();
    sessions.set(token, { id: `device_${sessions.size + 1}`, name, platform, lastSeen: new Date().toISOString() });
    return { access_token: token, token_type: 'Bearer', device_id: sessions.get(token).id };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = Object.fromEntries(new URLSearchParams(body));
    cloud.calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), form, headers: req.headers });
    if (cloud.down) return req.socket.destroy();
    await cloud.hold[url.pathname];
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const page = (html) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>Accounts (stand-in)</title>${html}`);
    };
    const back = (answer) => {
      const to = new URL(url.searchParams.get('redirect_uri'));
      Object.entries({ ...answer, state: url.searchParams.get('state'), iss: cloud.origin }).forEach(([name, value]) => to.searchParams.set(name, value));
      return to.href;
    };
    const route = `${req.method} ${url.pathname}`;

    if (route === 'GET /oauth/authorize') {
      const query = url.searchParams;
      if (query.get('client_id') !== 'flightdeck' || query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' || !query.get('state') || !REDIRECT.test(query.get('redirect_uri') ?? '')) return json(400, { error: 'invalid_request' });
      const code = secret();
      codes.set(code, { challenge: query.get('code_challenge'), redirect: query.get('redirect_uri') });
      return page(`<h1>${query.get('screen_hint') === 'signup' ? 'Sign up' : 'Sign in'}</h1><p>${user.name}, with ${/^[a-z]+$/.exec(query.get('provider') ?? '') ?? 'anything'}</p><a id="yes" href="${back({ code })}">Continue</a> <a id="no" href="${back({ error: 'access_denied' })}">Cancel</a>`.replaceAll('&', '&amp;'));
    }
    if (route === 'POST /oauth/token') {
      if (form.client_id !== 'flightdeck') return json(400, { error: 'invalid_client' });
      const device = { name: form.device_name, platform: form.device_platform };
      if (form.grant_type === 'authorization_code') {
        const given = codes.get(form.code);
        // Once, whether it is right or not.
        codes.delete(form.code);
        const challenge = createHash('sha256').update(form.code_verifier ?? '').digest('base64url');
        return given && given.challenge === challenge && given.redirect === form.redirect_uri ? json(200, signIn(device)) : json(400, { error: 'invalid_grant' });
      }
      const asked = devices.get(form.device_code);
      if (form.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code' || !asked) return json(400, { error: 'invalid_grant' });
      if (asked.state !== 'approved') return json(400, { error: asked.state });
      devices.delete(form.device_code);
      return json(200, signIn(device));
    }
    if (route === 'POST /oauth/device') {
      const code = secret();
      devices.set(code, { user: 'WXYZ-2345', state: 'authorization_pending' });
      return json(200, { device_code: code, user_code: 'WXYZ-2345', verification_uri: `${cloud.origin}/device`, verification_uri_complete: `${cloud.origin}/device?code=WXYZ-2345`, expires_in: 600, interval });
    }
    if (route === 'GET /device') {
      cloud.answerCode('approved');
      return page('<h1>Done</h1>');
    }
    if (route === 'POST /oauth/revoke') {
      sessions.delete(form.token);
      return json(200, {});
    }
    if (url.pathname.startsWith('/v1/')) {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!sessions.has(token)) return json(401, { error: 'invalid_token' });
      if (route === 'GET /v1/account') return json(200, { user, plan: cloud.plan, organizations: cloud.organizations });
      if (route === 'GET /v1/devices') return json(200, { devices: [...sessions.values()] });
      const [, id] = /^DELETE \/v1\/devices\/([\w-]+)$/.exec(route) ?? [];
      const found = [...sessions].find(([, each]) => each.id === id);
      if (found) {
        sessions.delete(found[0]);
        return json(200, {});
      }
    }
    return json(404, { error: 'not_found' });
  });
  await new Promise((resolve) => server.listen(Number(process.env.PORT) || 0, '127.0.0.1', resolve));
  cloud.origin = `http://127.0.0.1:${server.address().port}`;
  cloud.answerCode = (state) => devices.forEach((each) => (each.state = state));
  cloud.signIn = signIn;
  // As a browser does: the page, then the link the user follows. Returns the page Flightdeck shows at the end.
  cloud.follow = async (address, { yes = true } = {}) => {
    const html = await (await fetch(address)).text();
    const href = new RegExp(`id="${yes ? 'yes' : 'no'}" href="([^"]+)"`).exec(html)[1].replaceAll('&amp;', '&');
    return (await fetch(href)).text();
  };
  cloud.stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return cloud;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cloud = await startCloud({ plan: { id: 'pro', status: 'active', renewsAt: '2027-01-15T00:00:00Z', commercial: true }, organizations: [{ id: 'org_1', name: 'Acme', role: 'owner' }] });
  process.stdout.write(`${cloud.origin}\n`);
}
