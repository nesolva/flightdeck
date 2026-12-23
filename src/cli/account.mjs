import { HOWS, PROVIDERS, createAccount } from '../account/account.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { languageOf, wordsFor } from '../index/language.mjs';
import { CliError } from './_output.mjs';

const ACTIONS = ['status', 'login', 'signup', 'logout', 'devices', 'remove'];

const object = ({ state, user, plan, organizations, checkedAt }) => ({ type: 'account', state, name: user?.name ?? null, email: user?.email ?? null, plan: plan?.id ?? null, commercial: plan?.commercial ?? false, organizations: organizations.map((each) => ({ name: each.name, role: each.role })), checkedAt });
const line = ({ user, plan }) => `signed in as ${user.name ? `${user.name} <${user.email}>` : user.email} · plan ${plan.name ?? plan.id}${plan.commercial ? ' · commercial use included' : ''}`;

export default {
  summary: 'your Flightdeck account on this computer: sign in or up, see it, sign out',
  usage: 'fdeck account [status|login|signup|logout|devices|remove <device>] [--code] [--provider <name>] [--json]',
  options: { code: { type: 'boolean' }, provider: { type: 'string' } },
  positionals: 2,
  details: [
    'Flightdeck works in full without an account. One is only for what needs a server: docs/account.md says what that is.',
    'login and signup open the browser, and wait there until you finish. You type nothing here: no password reaches Flightdeck.',
    '--code: for a computer with no browser. Prints an address and a code to enter from any other.',
    `--provider: ${PROVIDERS.join(', ')}. Goes straight to that way of signing in. Not with --code.`,
    'devices: the computers signed in. remove <device>: signs another one out.',
    'logout: this computer forgets the session, and tells the server.',
    'An autopilot run cannot sign in or out.',
    '--json fields: type "account", state ("in", "out", "waiting"), name, email, plan, commercial, organizations, checkedAt.',
    'While waiting: url and code. devices: type "device", id, name, platform, lastSeen, here',
    'Exit 3 when signed out, or while Flightdeck has no accounts yet.',
  ],
  async run(ctx) {
    const [action = 'status', device] = ctx.positionals;
    const { json, code, provider = null } = ctx.values;
    if (!ACTIONS.includes(action)) throw new CliError(`"${action}" is not one of ${ACTIONS.join(', ')}`, 2);
    if ((action === 'remove') !== Boolean(device)) throw new CliError(action === 'remove' ? 'remove needs the id of a device: fdeck account devices' : `${action} takes nothing after it`, 2);
    if (code && provider) throw new CliError('--provider is chosen in the browser with --code', 2);
    if (!['status', 'devices'].includes(action) && ctx.env.FLIGHTDECK_AUTOPILOT) throw new CliError('an autopilot run cannot change the account');
    const home = homeDir(ctx.env);
    const config = loadConfig(home, { warn: ctx.warn });
    const db = await openIndex(home);
    ctx.closeAfter(db);
    const account = createAccount({ db, home, env: ctx.env, words: () => wordsFor(db, config), language: () => languageOf(db, config) });
    if (!account.available()) {
      if (json) ctx.json({ type: 'account', state: 'closed' });
      else ctx.print('Flightdeck has no accounts yet: everything works without one');
      return 3;
    }
    const show = () => {
      const status = account.status();
      if (json) ctx.json(object(status));
      else ctx.print(status.state === 'in' ? line(status) : 'signed out: fdeck account login, or signup');
      return status.state === 'in' ? 0 : 3;
    };
    try {
      if (action === 'login' || action === 'signup') {
        const going = await account.login({ screen: action, provider, how: code ? HOWS[1] : HOWS[0] });
        if (json) ctx.json({ type: 'account', state: 'waiting', url: going.page ?? going.url, code: going.code });
        else if (going.code) ctx.print(`open ${going.page} in any browser and enter this code: ${going.code}`);
        else ctx.print(`finish in the browser. If it did not open: ${going.url}`);
        await going.done;
      } else if (action === 'logout') {
        const { told } = await account.logout();
        if (!told) ctx.warn(`the server could not be told: end this session at ${account.status().links.manage}`);
        if (json) ctx.json(object(account.status()));
        else ctx.print('signed out');
        return 0;
      } else if (action === 'devices') {
        for (const each of await account.devices()) {
          if (json) ctx.json({ type: 'device', ...each });
          else ctx.print(`${each.id}  ${each.name ?? 'computer'}${each.here ? ' (this one)' : ''}${each.lastSeen ? ` · ${each.lastSeen.slice(0, 10)}` : ''}`);
        }
        return 0;
      } else if (action === 'remove') {
        await account.revoke(device);
        if (!json) ctx.print(`signed out ${device}`);
        return 0;
      } else if (account.status().state === 'in') {
        // What was known is still worth saying.
        await account.refresh().catch((error) => ctx.warn(error.message));
      }
      return show();
    } catch (error) {
      if (error.code === 'usage') throw new CliError(error.message, 2);
      throw error;
    }
  },
};
