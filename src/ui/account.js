// The Flightdeck account in the app: the pane of Ajustes to sign in or up, see it and sign out, and its row in the side bar.
// Signing in happens in the browser, on the page of the accounts server: nothing is typed here. While there are no accounts
// (`board.account` is null) none of this is on screen.
import { ago, el, getJson, icon, postJson } from './dom.js';
import { language, tr } from './words.js';

const WHY = {
  offline: tr('No pudimos comunicarnos. Revisá tu conexión y probá de nuevo.'),
  denied: tr('Cancelaste el ingreso en el navegador.'),
  timeout: tr('Pasó mucho tiempo sin terminar. Probá de nuevo.'),
  refused: tr('No se pudo entrar. Probá de nuevo.'),
  server: tr('Algo falló de nuestro lado. Probá en un rato.'),
  ended: tr('Se cerró tu sesión en esta computadora. Volvé a entrar cuando quieras.'),
  already: tr('Esta computadora ya tiene una cuenta abierta.'),
  out: tr('No hay ninguna cuenta abierta en esta computadora.'),
  closed: tr('Todavía no hay cuentas de Flightdeck.'),
};
const whyOf = (error) => WHY[error.code] ?? WHY.server;
const PROVIDERS = [['google', tr('Seguir con Google')], ['github', tr('Seguir con GitHub')], ['email', tr('Seguir con tu correo')]];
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
    el('h2', signup ? tr('Creá tu cuenta') : tr('Entrá a tu cuenta')),
    el('p.muted', tr('Flightdeck funciona completo sin cuenta. Sirve para tu plan y para lo que use la nube.')),
    why ? el('p.ferr', { role: 'alert' }, why) : null,
    el('div.ways', PROVIDERS.map(([provider, label]) => el('button.btn.big', { type: 'button', disabled: Boolean(busy), 'data-key': `with:${provider}`, onclick: () => start({ provider }) }, busy === provider ? tr('Abriendo el navegador…') : label))),
    signup ? el('p.muted.small', tr('Al crearla aceptás los '), away(account.links.terms, tr('términos'), 'a.inlink'), tr(' y la '), away(account.links.privacy, tr('política de privacidad'), 'a.inlink'), '.') : null,
    el('p', signup ? tr('¿Ya tenés cuenta? ') : tr('¿No tenés cuenta? '), el('button.textbtn.link', { type: 'button', 'data-key': 'swap', onclick: swap }, signup ? tr('Entrar') : tr('Crear una'))),
    el('p.muted.small', tr('¿Esta computadora no tiene navegador? '), el('button.textbtn.link', { type: 'button', disabled: Boolean(busy), 'data-key': 'with:code', onclick: () => start({ how: 'code' }) }, tr('Usar un código'))),
  )];
}

// ---- in the browser ----

function waiting(view, { waiting: going }) {
  const byCode = going.how === 'code';
  return [el('div.signin', { role: 'status' },
    el('h2', byCode ? tr('Ingresá este código') : tr('Seguí en el navegador')),
    byCode ? el('p.usercode', { 'aria-label': tr`Código ${[...going.code].join(' ')}` }, going.code) : null,
    byCode ? el('p.muted', tr('Abrí '), away(going.url, going.page.replace(/^https?:\/\//, ''), 'a.inlink'), tr(' en cualquier dispositivo y escribilo ahí.'))
      : el('p.muted', tr('Terminá ahí y esta pantalla sigue sola.')),
    el('p.waitline', el('i.live', { 'aria-hidden': 'true' }), tr('Esperando que termines…')),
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
    label(tr('Dónde está abierta')),
    group(
      row(lines(here?.name ?? tr('Esta computadora'), tr('Esta computadora'))),
      devices === null ? row(lines(tr('Buscando las demás…'))) : others.map((each) => row(lines(each.name ?? tr('Otra computadora'), each.lastSeen ? tr`Usada ${ago(each.lastSeen)}` : null),
        el('button.btn.w', { type: 'button', disabled: Boolean(busy), 'data-key': `drop:${each.id}`, 'aria-label': tr`Cerrar la sesión en ${each.name ?? tr('la otra computadora')}`, onclick: () => drop(each) }, tr('Cerrar sesión')))),
    ),
    group(row(lines(leaving ? tr('¿Cerrar la sesión en esta computadora?') : tr('Salir de esta computadora'), tr('Tus roadmaps y ajustes quedan en esta computadora.')), el('div.acts',
      leaving ? el('button.btn.w', { type: 'button', 'data-key': 'stay', onclick: () => { leaving = false; view.redraw(); } }, tr('Cancelar')) : null,
      el('button.btn.w', { type: 'button', class: leaving ? 'danger' : null, disabled: Boolean(busy), 'data-key': 'leave', onclick: leave }, tr('Cerrar sesión'))))),
    el('p.muted.note', tr('Tu cuenta sabe tu nombre, tu correo, tu plan y qué computadoras usás. Tus roadmaps, tu código y tus conversaciones no se le envían.')),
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
  return el('a.navrow', { href: '#/ajustes/cuenta', 'aria-current': current ? 'page' : null, 'data-key': 'account' }, signed ? avatar(account) : icon('person'), el('span', signed ? nameOf(account) : tr('Entrar o crear cuenta')));
}
