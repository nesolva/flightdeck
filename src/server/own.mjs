// What the app may do with Flightdeck's own things: its roadmaps and tasks, the pages, the results and the update. Each
// write is the CLI's own function with the user as who did it, and a PlanError is said with the status that fits.
import { AccountError } from '../account/client.mjs';
import { checks } from '../cli/_checks.mjs';
import { waitsOn } from '../daemon/autopilot.mjs';
import { holder } from '../index/holder.mjs';
import { BLOCKS, ICONS, SIZES, listPages, orderPages, resetPage, savePage } from '../index/pages.mjs';
import {
  PlanError, addTasks, answerTask, blockTask, checkCriterion, createPlan, dropTask, editPlan, editTask, finishTask, moveTask, placeOf,
  planEvents, planRuns, readPlan, reopenTask, setAutopilot, startTask, stopRuns,
} from '../index/plans.mjs';
import { listPlugins, pluginMap } from '../index/plugins.mjs';
import { listResults, removeResult } from '../index/results.mjs';
import { applyUpdate, checkUpdate, updateStatus } from '../platform/update.mjs';
import { HttpError } from './server.mjs';

const STATUS = { usage: 400, missing: 404, conflict: 409 };
function said(work) {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    throw Object.assign(new HttpError(STATUS[error.kind], error.message), { detail: { message: error.message } });
  }
}
// The same for the account. The page says what each code means.
const ACCOUNT_STATUS = { usage: 400, already: 409, out: 409, closed: 409, ended: 409 };
async function told(work) {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
    throw Object.assign(new HttpError(ACCOUNT_STATUS[error.code] ?? 502, error.message), { detail: { code: error.code } });
  }
}
const iso = (at) => (at ? new Date(at).toISOString() : null);

export const publicEvent = (each) => ({ tid: each.tid, at: iso(each.at), kind: each.kind, actor: each.actor.split(':')[0], text: each.text });
const publicRun = (run) => ({ id: run.id, tid: run.tid, session: `claude:${run.session_id}`, state: run.state, startedAt: iso(run.started), endedAt: iso(run.ended), cost: run.cost, turns: run.turns, error: run.error });

// The last things that happened in any own roadmap, with what they are about.
export function recentEvents(db, roadmaps, { idOf, taskIdOf }, limit = 100) {
  const byId = new Map(roadmaps.filter((roadmap) => roadmap.own).map((roadmap) => [roadmap.id, roadmap]));
  if (!byId.size) return [];
  return db.prepare('SELECT * FROM plan_events ORDER BY id DESC LIMIT ?').all(limit).flatMap((each) => {
    const roadmap = byId.get(each.plan);
    if (!roadmap) return [];
    const task = each.tid ? roadmap.tasks.find((one) => one.tid === each.tid) : null;
    return [{ ...publicEvent(each), roadmap: idOf(roadmap), roadmapTitle: roadmap.title, project: roadmap.project, task: task ? taskIdOf(roadmap, task) : null, taskTitle: task?.title ?? null }];
  });
}

// `autopilot`: the daemon's (createAutopilot), or null. `roadmapOf(id)`: the roadmap an API id names, or a 404.
export function createOwn({ db, config, env, home, now, autopilot, account = null, invalidate, restart, log }) {
  const plugins = () => pluginMap(home);
  let updating = null;

  // Where the autopilot of a roadmap is: { on, enabled, available, why, run }.
  function autopilotOf(plan) {
    const { autopilot: settings, ...rest } = config();
    const run = db.prepare("SELECT * FROM plan_runs WHERE plan = ? AND state IN ('running', 'stopping') LIMIT 1").get(plan.id);
    const out = { on: plan.autopilot, enabled: settings.enabled, available: autopilot ? autopilot.available() : null, run: run ? publicRun(run) : null, why: null };
    if (plan.autopilot && !run) out.why = waitsOn(db, readPlan(db, plan.id), { held: holder(home, rest, now()) });
    return out;
  }

  const planActions = {
    edit: (id, { title, goal }) => editPlan(db, id, { title, goal }, now()),
    autopilot: (id, { on }) => {
      if (typeof on !== 'boolean') throw new PlanError('on is true or false');
      return setAutopilot(db, id, on, {}, now());
    },
    // Ends the run that is going now; the roadmap waits for the user after it.
    stop: (id) => stopRuns(db, id),
    add: (id, { tasks }) => addTasks(db, id, tasks, {}, now()),
  };
  const taskActions = {
    start: (id, tid, { force }) => startTask(db, id, tid, { force: force === true }, now()),
    answer: (id, tid, { text }) => answerTask(db, id, tid, text, {}, now()),
    block: (id, tid, { text }) => blockTask(db, id, tid, text, {}, now()),
    done: (id, tid, { text, pr }) => finishTask(db, id, tid, { result: text, pr }, now()),
    reopen: (id, tid, { text }) => reopenTask(db, id, tid, text, {}, now()),
    drop: (id, tid, { text }) => dropTask(db, id, tid, text, {}, now()),
    check: (id, tid, { number, checked }) => checkCriterion(db, id, tid, number, checked === true, {}, now()),
    edit: (id, tid, { title, detail, phase, depends, criteria }) => editTask(db, id, tid, { title, detail, phase, depends, criteria }, now()),
    move: (id, tid, { place }) => moveTask(db, id, tid, place, {}, now()),
  };
  const pick = (actions, name) => {
    if (typeof name !== 'string' || !Object.hasOwn(actions, name)) throw new HttpError(400, `action is one of ${Object.keys(actions).join(', ')}`);
    return actions[name];
  };
  const after = () => {
    invalidate();
    autopilot?.poke();
  };

  return {
    autopilotOf,
    pages: () => listPages(db),
    plugins: () => listPlugins(home),
    // `byHand`: what to run when it cannot update itself.
    update() {
      const { command, ...status } = updateStatus(home);
      return { ...status, byHand: command, updating: Boolean(updating) };
    },
    detail: (roadmap, tid) => ({
      own: true, folder: roadmap.dir, branch: roadmap.branch, worktree: roadmap.worktree, autopilot: autopilotOf(roadmap),
      events: planEvents(db, roadmap.id, { tid, limit: 60 }).map(publicEvent), runs: planRuns(db, roadmap.id, { tid }).map(publicRun),
    }),
    results: (roadmap, tid) => listResults(db, roadmap.path, tid === undefined ? {} : { tid }),

    // The definition of every block, for the picker and the forms.
    blocks: () => ({ blocks: BLOCKS, icons: ICONS, sizes: SIZES }),
    welcome: async (server) => checks(env, { server, gh: false }),

    // { title, goal, tasks, folder }: `folder` is one the board already knows; without it, the user's home.
    create({ title, goal, tasks, folder, autopilot: on }, known) {
      if (folder !== undefined && !known.has(folder)) throw new HttpError(400, 'folder is one of the projects Flightdeck knows');
      const plan = said(() => createPlan(db, { title, goal, tasks, autopilot: on === true, place: placeOf(db, folder ?? (env.HOME || env.USERPROFILE || home)) }, now()));
      after();
      return plan;
    },
    changePlan(roadmap, body) {
      const work = pick(planActions, body.action);
      if (!roadmap.own) throw new HttpError(409, 'that roadmap is a file of yours: Flightdeck does not change it');
      said(() => work(roadmap.id, body));
      after();
      return { ok: true };
    },
    changeTask(roadmap, task, body) {
      const work = pick(taskActions, body.action);
      if (!roadmap.own) throw new HttpError(409, 'that roadmap is a file of yours: Flightdeck does not change it');
      said(() => work(roadmap.id, task.tid, body));
      after();
      return { ok: true };
    },
    changePage(body) {
      const page = said(() => pick({
        save: () => savePage(db, { ...body.page, id: body.page?.id ?? null }, { plugins: plugins() }, now()),
        reset: () => resetPage(db, body.id),
        order: () => orderPages(db, body.order, now()),
      }, body.action)());
      invalidate();
      return { ok: true, page };
    },
    changeResult(body) {
      pick({ remove: true }, body.action);
      said(() => removeResult(db, home, body.id));
      invalidate();
      return { ok: true };
    },
    // The account of Flightdeck: null while there are none.
    account: () => account?.status() ?? null,
    // With the other computers of the account, asked for now.
    async accountDetail() {
      const status = account?.status() ?? null;
      if (status?.state !== 'in') return { account: status, devices: [] };
      const devices = await told(() => account.devices());
      return { account: account.status(), devices };
    },
    // `login` answers as soon as there is a page to open: the board says how it goes on.
    async changeAccount({ action, screen, provider, how, device }) {
      const work = pick({
        login: async () => {
          const { url, page, code } = await account.login({ screen, provider, how });
          return { url, page, code };
        },
        cancel: () => account.cancel(), logout: () => account.logout(), refresh: () => account.refresh(), revoke: () => account.revoke(device),
      }, action);
      if (!account?.available()) throw Object.assign(new HttpError(409, 'Flightdeck has no accounts yet'), { detail: { code: 'closed' } });
      return { ok: true, ...(await told(work)) };
    },
    // `check` asks again now. `apply` installs what was found: the body names no version. The daemon starts again after
    // the answer, and the open page loads itself anew.
    async changeUpdate(body) {
      const check = async () => ({ ok: true, ...(await checkUpdate(home, { force: true })) });
      const apply = async () => {
        if (updating) throw new HttpError(409, 'an update is already going');
        updating = applyUpdate(home, { env }).finally(() => (updating = null));
        invalidate();
        const done = await updating;
        log(`server: update ${done.ok ? `to ${done.version}` : 'failed'}`);
        invalidate();
        if (done.ok) restart?.();
        return { ...done, restarting: Boolean(done.ok && restart) };
      };
      return pick({ check, apply }, body.action)();
    },
  };
}
