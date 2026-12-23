// What Flightdeck asks the accounts server (docs/cloud-api.md), and nothing else does. The server's address is fixed here:
// no request, setting or answer changes it. Nothing about the user's work is ever in a request.
const ORIGIN = null; // Set when accounts open. While it is null there is no account in the app and nothing is asked.
export const CLIENT_ID = 'flightdeck';
const TIMEOUT_MS = 15_000;
const ANSWER_BYTES = 256 * 1024;

// `code`: what the app tells the user (ui/account.js). The message is for a terminal.
export class AccountError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// The server's address, or null while there are no accounts. `FLIGHTDECK_CLOUD_URL` names another one, for whoever works on
// it: https, or http on this computer only, for a token goes there.
export function cloudOrigin(env = process.env) {
  const given = env.FLIGHTDECK_CLOUD_URL || ORIGIN;
  if (!given) return null;
  let url;
  try {
    url = new URL(given);
  } catch {
    return null;
  }
  const here = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  return bare && (url.protocol === 'https:' || (url.protocol === 'http:' && here)) ? url.origin : null;
}

async function readAnswer(answer) {
  let text = '';
  const decoder = new TextDecoder();
  for await (const chunk of answer.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > ANSWER_BYTES) throw new AccountError('server', 'the accounts server sent too much');
  }
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Said below.
  }
  throw new AccountError('server', 'the accounts server gave an answer that cannot be read');
}

const text = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.replace(/[\0-\x1f\x7f-\x9f]/g, ' ').trim().slice(0, max) : null);
const date = (value) => (Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
const items = (value, make) => (Array.isArray(value) ? value.slice(0, 100).map(make).filter((each) => each.id) : []);

// Only the fields that are shown, as short texts: what the server sends beyond them is not kept.
export function accountOf(value) {
  const { user, plan, organizations } = value;
  const shown = {
    user: { id: text(user?.id), name: text(user?.name), email: text(user?.email) },
    plan: { id: text(plan?.id) ?? 'personal', name: text(plan?.name), status: text(plan?.status), renewsAt: date(plan?.renewsAt), commercial: plan?.commercial === true },
    organizations: items(organizations, (each) => ({ id: text(each?.id), name: text(each?.name), role: text(each?.role) })),
  };
  if (!shown.user.id || !shown.user.email) throw new AccountError('server', 'the accounts server gave no account');
  return shown;
}

export function createClient(origin, { get = fetch } = {}) {
  async function ask(path, { token = null, form = null, method = form ? 'POST' : 'GET', signal = null } = {}) {
    let answer;
    try {
      answer = await get(`${origin}${path}`, {
        method, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(form ? { body: new URLSearchParams(Object.entries(form).filter(([, value]) => value)) } : {}),
      });
      return { status: answer.status, value: await readAnswer(answer) };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error instanceof AccountError) throw error;
      throw new AccountError('offline', `the accounts server did not answer (${error.cause?.code ?? error.name})`);
    }
  }

  // A 401 is the only answer that says the session is over: anything else leaves it as it was.
  async function own(path, token, options) {
    const { status, value } = await ask(path, { token, ...options });
    if (status === 401) throw new AccountError('ended', 'this computer was signed out: fdeck account login');
    if (status < 200 || status > 299) throw new AccountError('server', `the accounts server answered ${status}`);
    return value;
  }

  // { token, device } of an answer that signs in. `pending`: the user has not finished yet.
  async function grant(form) {
    const { status, value } = await ask('/oauth/token', { form: { client_id: CLIENT_ID, ...form } });
    if (status === 200) {
      if (typeof value.access_token !== 'string' || !/^[\x21-\x7e]{16,4096}$/.test(value.access_token) || !text(value.device_id)) throw new AccountError('server', 'the accounts server gave no session');
      return { token: value.access_token, device: text(value.device_id) };
    }
    if (value.error === 'authorization_pending' || value.error === 'slow_down') return { pending: value.error };
    if (value.error === 'access_denied') throw new AccountError('denied', 'signing in was cancelled in the browser');
    if (value.error === 'expired_token') throw new AccountError('timeout', 'the code expired: try again');
    throw new AccountError('refused', `the accounts server refused it (${text(value.error, 60) ?? status})`);
  }

  return {
    // The page where the user signs in or up. Everything they type, they type there.
    authorizeUrl({ redirect, challenge, state, screen, provider, language }) {
      const query = new URLSearchParams({
        response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state,
        screen_hint: screen, ...(provider ? { provider } : {}), ui_locales: language,
      });
      return `${origin}/oauth/authorize?${query}`;
    },
    exchange: ({ code, verifier, redirect, device, platform }) =>
      grant({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, device_name: device, device_platform: platform }),
    // For a terminal with no browser: a code the user types in one, anywhere.
    async deviceCode({ screen, language, signal }) {
      const { status, value } = await ask('/oauth/device', { form: { client_id: CLIENT_ID, screen_hint: screen, ui_locales: language }, signal });
      const page = (given) => (typeof given === 'string' && given.startsWith(`${origin}/`) ? given.slice(0, 500) : null);
      const code = { device: value.device_code, code: text(value.user_code, 20), url: page(value.verification_uri), full: page(value.verification_uri_complete) };
      if (status !== 200 || typeof code.device !== 'string' || !code.code || !code.url) throw new AccountError('server', 'the accounts server gave no code');
      const seconds = (given, least, most, otherwise) => (Number.isFinite(given) ? Math.min(most, Math.max(least, given)) : otherwise);
      return { ...code, seconds: seconds(value.expires_in, 60, 1800, 600), every: seconds(value.interval, 1, 60, 5) };
    },
    poll: ({ code, device, platform }) =>
      grant({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code, device_name: device, device_platform: platform }),
    account: async (token, signal) => accountOf(await own('/v1/account', token, { signal })),
    devices: async (token) => items((await own('/v1/devices', token)).devices, (each) => ({ id: text(each?.id), name: text(each?.name), platform: text(each?.platform), lastSeen: date(each?.lastSeen) })),
    removeDevice: (token, id) => own(`/v1/devices/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
    async revoke(token) {
      const { status } = await ask('/oauth/revoke', { form: { client_id: CLIENT_ID, token } });
      if (status !== 200) throw new AccountError('server', `the accounts server answered ${status}`);
    },
    links: { manage: `${origin}/account`, plans: `${origin}/plans`, terms: `${origin}/terms`, privacy: `${origin}/privacy` },
  };
}
