// The Flightdeck account in the app: the pane of Ajustes to sign in or up, see it and sign out, and its row in the side bar.
// Signing in happens in the browser, on the page of the accounts server: nothing is typed here. While there are no accounts
// (`board.account` is null) none of this is on screen.
import { ago, el, getJson, icon, postJson } from './dom.js';
import { language, tr } from './words.js';

const WHY = {
  offline: tr('No hay conexión con el servidor. Revisá tu internet y probá de nuevo.'),
  denied: tr('Cancelaste el inicio de sesión.'),
  timeout: tr('El inicio de sesión venció. Probá de nuevo.'),
  refused: tr('No se pudo iniciar sesión. Probá de nuevo.'),
  server: tr('Hubo un problema en el servidor. Probá en unos minutos.'),
  ended: tr('Se cerró la sesión en esta computadora.'),
  already: tr('Ya iniciaste sesión en esta computadora.'),
  out: tr('No iniciaste sesión en esta computadora.'),
  closed: tr('Todavía no hay cuentas de Flightdeck.'),
};
const whyOf = (error) => WHY[error.code] ?? WHY.server;
const PROVIDERS = [['google', tr('Continuar con Google')], ['github', tr('Continuar con GitHub')], ['email', tr('Continuar con tu correo')]];
const PLANS = { personal: tr('Personal'), pro: 'Pro', team: tr('Equipo'), enterprise: tr('Empresa') };
const ROLES = { owner: tr('Titular'), admin: tr('Administra'), member: tr('Miembro'), billing: tr('Facturación') };
const STATES = { past_due: tr('Hay un pago pendiente'), trialing: tr('En período de prueba'), canceled: tr('Cancelado') };

let screen = 'signup';
let busy = null; // the action that is on its way
let failed = null;
let devices = null; // null until asked for
let asked = null; // the session the devices were asked with
let leaving = false; // «Cerrar sesión» was pressed once

const nameOf = (account) => account.user.name ?? account.user.email;
const initials = (account) => nameOf(account).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((each) => [...each][0].toUpperCase()).join('');
export const avatar = (account) => el('span.avatar', { 'aria-hidden': 'true' }, initials(account));
export const planName = (plan) => PLANS[plan.id] ?? plan.name ?? plan.id;
export const accountStamp = () => [screen, busy, failed, devices, leaving];

const away = (href, label, spec = 'a.btn.w') => el(spec, { href, target: '_blank', rel: 'noopener noreferrer' }, label);

async function act(view, action, more = {}) {
  if (busy) return null;
  busy = more.provider ?? more.device ?? more.how ?? action;
  failed = null;
  view.redraw();
  let done = null;
  try {
    done = await postJson('/api/account', { action, ...more });
  } catch (error) {
    failed = whyOf(error);
  }
  busy = null;
  await view.refresh();
  view.redraw();
  return done;
}

function askDevices(view, account) {
  if (asked === account.device) return;
  asked = account.device;
  devices = null;
  getJson('/api/account').then((value) => (devices = value.devices), () => (devices = [])).then(() => view.redraw());
}

// ---- signed out ----

function out(view, account) {
  const signup = screen === 'signup';
  const start = (more) => act(view, 'login', { screen, ...more });
  const swap = () => {
    screen = signup ? 'login' : 'signup';
    failed = null;
    view.redraw();
  };
  const why = failed ?? (account.error ? WHY[account.error] ?? WHY.server : null);
  return [el('div.signin',
    el('h2', signup ? tr('Creá tu cuenta') : tr('Iniciá sesión')),
    signup ? el('p.muted', tr('Solo la necesitás para un plan pago o un equipo.')) : null,
    why ? el('p.ferr', { role: 'alert' }, why) : null,
    el('div.ways', PROVIDERS.map(([provider, label]) => el('button.btn.big', { type: 'button', disabled: Boolean(busy), 'data-key': `with:${provider}`, onclick: () => start({ provider }) }, busy === provider ? tr('Abriendo el navegador…') : label))),
    signup ? el('p.muted.small', tr('Al continuar aceptás los '), away(account.links.terms, tr('términos'), 'a.inlink'), tr(' y la '), away(account.links.privacy, tr('política de privacidad'), 'a.inlink'), '.') : null,
    el('p', signup ? tr('¿Ya tenés cuenta? ') : tr('¿No tenés cuenta? '), el('button.textbtn.link', { type: 'button', 'data-key': 'swap', onclick: swap }, signup ? tr('Iniciá sesión') : tr('Creá una'))),
    el('p.muted.small', tr('¿No hay navegador en esta computadora? '), el('button.textbtn.link', { type: 'button', disabled: Boolean(busy), 'data-key': 'with:code', onclick: () => start({ how: 'code' }) }, tr('Usá un código'))),
  )];
}

// ---- in the browser ----

function waiting(view, { waiting: going }) {
  const byCode = going.how === 'code';
  return [el('div.signin', { role: 'status' },
    el('h2', byCode ? tr('Ingresá este código') : tr('Continuá en el navegador')),
    byCode ? el('p.usercode', { 'aria-label': tr`Código ${[...going.code].join(' ')}` }, going.code) : null,
    byCode ? el('p.muted', tr('Abrí '), away(going.url, going.page.replace(/^https?:\/\//, ''), 'a.inlink'), tr(' en cualquier dispositivo y escribilo ahí.'))
      : el('p.muted', tr('Abrimos una página para que inicies sesión.')),
    el('p.waitline', el('i.live', { 'aria-hidden': 'true' }), tr('Esperando…')),
    el('div.ways.side', byCode ? el('button.btn.big', { type: 'button', 'data-key': 'copycode', onclick: () => view.copy(going.code) }, tr('Copiar el código')) : away(going.url, tr('Abrir de nuevo'), 'a.btn.big'),
      el('button.btn.big', { type: 'button', 'data-key': 'cancel', onclick: () => act(view, 'cancel') }, tr('Cancelar'))),
  )];
}

// ---- signed in ----

const day = (iso) => new Date(iso).toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' });

function inside(view, account, { row, lines, group, label }) {
  askDevices(view, account);
  const { user, plan, organizations, links } = account;
  const said = STATES[plan.status] ?? (plan.renewsAt ? tr`Se renueva el ${day(plan.renewsAt)}` : plan.id === 'personal' ? tr('Gratis, para uso personal') : null);
  const others = devices?.filter((each) => !each.here) ?? [];
  const here = devices?.find((each) => each.here);
  const drop = async (each) => {
    if (await act(view, 'revoke', { device: each.id })) {
      devices = devices.filter((one) => one !== each);
      view.tell(tr`Cerraste la sesión en ${each.name ?? tr('la otra computadora')}.`);
      view.redraw();
    }
  };
  const leave = async () => {
    if (!leaving) {
      leaving = true;
      return view.redraw();
    }
    leaving = false;
    const done = await act(view, 'logout');
    if (done) {
      asked = null;
      screen = 'login';
      view.tell(done.told ? tr('Cerraste la sesión. Tus roadmaps siguen acá.') : tr('Cerraste la sesión acá, pero no pudimos avisar. Revisá tus computadoras desde la web.'));
    }
    return view.redraw();
  };
  return [
    failed ? el('p.ferr', { role: 'alert' }, failed) : null,
    group(row([el('div.who', avatar(account), el('div', lines(nameOf(account), user.name ? user.email : null)))], away(links.manage, tr('Administrar')))),
    label('Plan'),
    group(row(lines(planName(plan), [said, plan.commercial ? tr('Incluye uso comercial') : null].filter(Boolean).join(' · ')), away(links.plans, plan.id === 'personal' ? tr('Ver planes') : tr('Cambiar')))),
    organizations.length ? label(tr('Equipos')) : null,
    organizations.length ? group(organizations.map((each) => row(lines(each.name ?? each.id, ROLES[each.role] ?? each.role)))) : null,
    label(tr('Computadoras')),
    group(
      row(lines(here?.name ?? tr('Esta computadora'), tr('Esta computadora'))),
      devices === null ? row(lines(tr('Buscando las demás…'))) : others.map((each) => row(lines(each.name ?? tr('Otra computadora'), each.lastSeen ? tr`Usada ${ago(each.lastSeen)}` : null),
        el('button.btn.w', { type: 'button', disabled: Boolean(busy), 'data-key': `drop:${each.id}`, 'aria-label': tr`Cerrar la sesión en ${each.name ?? tr('la otra computadora')}`, onclick: () => drop(each) }, tr('Cerrar sesión')))),
    ),
    group(row(lines(leaving ? tr('¿Cerrar la sesión en esta computadora?') : tr('Cerrar sesión acá'), tr('Tus roadmaps y ajustes quedan en esta computadora.')), el('div.acts',
      leaving ? el('button.btn.w', { type: 'button', 'data-key': 'stay', onclick: () => { leaving = false; view.redraw(); } }, tr('Cancelar')) : null,
      el('button.btn.w', { type: 'button', class: leaving ? 'danger' : null, disabled: Boolean(busy), 'data-key': 'leave', onclick: leave }, tr('Cerrar sesión'))))),
    el('p.muted.note', tr('Guardamos tu nombre, tu correo, tu plan y tus computadoras. Tus roadmaps, tu código y tus conversaciones no se envían.')),
  ];
}

// `parts`: the pieces a pane of Ajustes is made of.
export function accountPane(view, parts) {
  const { account } = view.board;
  if (account.state === 'in') return inside(view, account, parts);
  asked = null;
  return account.state === 'waiting' ? waiting(view, account) : out(view, account);
}

export function accountRow(view, current) {
  const { account } = view.board;
  if (!account) return null;
  const signed = account.state === 'in';
  return el('a.navrow', { href: '#/ajustes/cuenta', 'aria-current': current ? 'page' : null, 'data-key': 'account' }, signed ? avatar(account) : icon('person'), el('span', signed ? nameOf(account) : tr('Iniciar sesión')));
}
