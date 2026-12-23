// What the routes do. Reads come from the index and the caches; the writes are snoozes, pins, dropping a roadmap and closing a task. One
// request goes to the Claude app, to open a session or to start a step in a new one, and one to Flightdeck.app, to show
// a screen.
import { find } from '../cli/_find.mjs';
import { reposNamed } from '../cli/close.mjs';
import { planClose } from '../cleanup/plan.mjs';
import { closeTarget } from '../cleanup/run.mjs';
import { projectRepos } from '../collect/project-view.mjs';
import { PERIODS, createRecap } from '../collect/recap.mjs';
import { collectSignals, repoRows } from '../collect/signals.mjs';
import { addDrop, removeDrop } from '../index/drops.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { wordsFor } from '../index/language.mjs';
import { nextStep, shipCommand, startPrompt } from '../index/next-step.mjs';
import { planPath } from '../index/plans.mjs';
import { isArchived } from '../index/sessions.mjs';
import { MODES, addPin, addSnooze, fingerprint, listPins, listSnoozes, removePin, removeSnooze, targetKey } from '../index/snoozes.mjs';
import { createAsks, questionsOf } from './asks.mjs';
import { canOpen, openInApp, taskSession } from './open-session.mjs';
import { createOwn, recentEvents } from './own.mjs';
import { HttpError } from './server.mjs';
import { repoView } from './repo-view.mjs';
import { mainCheckoutOf, openShip } from './ship.mjs';
import { createSnapshot } from './snapshot.mjs';
import { boardView, publicResults, publicSession, resolveId, roadmapId, roadmapView, taskKey, sessionId, targetId, taskView } from './views.mjs';

// How often a waiting question looks at its session: a record that moved on lets it go even when nobody is watching.
const SWEEP_MS = 2000;
// The session id as a hook writes it, for a question to name.
const ASKING = /^claude:[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// `openSession(command, args)`: how a session is opened, like `run` (the default).
// `showInApp({ task, roadmap })`: tells Flightdeck.app which screen to show.
export function createApi({
  db, config, env, home, now = Date.now, publish, watching, log, openSession, showInApp = () => {},
  autopilot = null, account = null, restart = null,
}) {
  const recap = createRecap();
  const own = createOwn({ db, config, env, home, now, autopilot, account, restart, log, invalidate: () => snapshot.invalidate() });
  // The questions waiting for an answer, in memory. A change in them is a change of the board.
  let reconciling = false;
  let sweep = null;
  let sweepFailed = null;
  // Fresh: a rebuild reads the session files, so a change no watcher reported still reaches the question. A failure
  // is logged once until it changes.
  const sweepOnce = () => snapshot.read({ fresh: true }).then(() => (sweepFailed = null), (error) => {
    const code = error.code ?? error.name;
    if (code !== sweepFailed) log(`server: question sweep failed (${code})`);
    sweepFailed = code;
  });
  const asks = createAsks({
    now,
    onChange: () => {
      if (!reconciling) snapshot.invalidate();
      if (asks.size() && !sweep) {
        sweep = setInterval(sweepOnce, SWEEP_MS);
        sweep.unref();
      } else if (!asks.size() && sweep) {
        clearInterval(sweep);
        sweep = null;
      }
    },
  });

  async function build() {
    const current = config();
    const at = now();
    const load = () => loadRoadmaps(db, current, { now: at });
    const signals = await collectSignals(db, current, load(), { env, home, now: at, cacheOnly: true, reload: load });
    // The sweep of the board is also where a question learns that its session moved on.
    reconciling = true;
    try {
      asks.reconcile(signals.sessions.map((s) => ({ id: sessionId(s), state: s.state, reason: s.reason, pending: s.pending, lastEvent: s.lastEvent })));
    } finally {
      reconciling = false;
    }
    // Whether, not what: the question's text is not part of the board.
    for (const session of signals.sessions) session.answerable = asks.has(sessionId(session));
    const data = { signals, pins: listPins(db), snoozes: listSnoozes(db) };
    const extra = {
      pages: own.pages(), plugins: own.plugins(), update: own.update(), account: own.account(),
      events: recentEvents(db, signals.roadmaps, { idOf: (r) => roadmapId(r.path), taskIdOf: taskKey }),
      folders: foldersOf(signals).map(({ name, project }) => ({ name, project })),
      autopilotEnabled: current.autopilot.enabled,
    };
    const board = boardView(data, { config: current, now: at, extra });
    // What the board does not show but a roadmap or task does.
    const details = signals.roadmaps.map((r) => [r.path, r.mtime, r.goal, r.releases, r.tasks, r.releasePulls,
      r.staleReleasePulls, r.tasks.map((task) => Boolean(taskSession(r, task)))]);
    const runs = signals.localci.runs?.map((r) => [r.id, r.state]) ?? null;
    return {
      data: { ...data, board },
      stamp: JSON.stringify([board, details, runs]),
      sessions: new Map(signals.sessions.map((s) => [sessionId(s), publicSession(s)])),
    };
  }

  const snapshot = createSnapshot({ build, publish, watching, log });
  const read = async (options) => (await snapshot.read(options)).data;

  // The repos a new roadmap can belong to. The app knows them by name; where they are stays here.
  function foldersOf(signals) {
    const rows = [...repoRows(db).filter((row) => row.main), ...signals.roadmaps.filter((r) => r.own).map((r) => ({ name: r.repo, project: r.project, path: r.dir }))];
    return [...new Map(rows.map((row) => [row.name, row])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function found(id, data, kind) {
    const result = resolveId(id, data.signals);
    if (!result || (kind === 'task' && !result.task) || (kind === 'roadmap' && (!result.roadmap || result.task))) {
      throw new HttpError(404, 'not found');
    }
    return result;
  }

  // A deep link may name a task as people write it: `T-02` or `<ref>:T-02`. A bare id in several roadmaps gives the
  // first in board order, which is the one that needs you most; the answer carries the full id.
  function taskNamed(id, data) {
    if (resolveId(id, data.signals)?.task) return found(id, data, 'task');
    const named = /^[\w./-]+(:[A-Z][A-Z0-9]{0,5}-\d+[a-z]?)?$/.test(id) ? find(data.signals.roadmaps, id, '/') : null;
    const match = named?.kind === 'task' ? named.matches[0] : null;
    if (!match) throw new HttpError(404, 'not found');
    return match;
  }

  // A stored snooze or pin is matched first, so that one whose target is gone can still be removed.
  async function change(body, { list, remove }, add) {
    if (typeof body.id !== 'string') throw new HttpError(400, 'id is required');
    // Fresh: a snooze that waits for a change takes its baseline from what is true now.
    const data = await read({ fresh: true });
    if (add === null) {
      const stored = list(db).filter((entry) => targetId(entry.target) === body.id);
      stored.forEach((entry) => remove(db, entry.key));
      // Nothing stored under a known id is already done; an unknown id is a 404.
      if (!stored.length) found(body.id, data);
    } else {
      const { target, label } = found(body.id, data);
      if (!target) throw new HttpError(400, 'this row has no unique task id');
      add({ target, label, key: targetKey(target) }, data);
    }
    snapshot.invalidate();
  }

  return {
    ready: () => snapshot.read(),
    invalidate: () => snapshot.invalidate(),
    async stop() {
      asks.releaseAll();
      await snapshot.stop();
    },
    // The server calls these three: a held question's end, and the end of the server.
    dropAsk: (id) => asks.drop(id),
    releaseAsks: () => asks.releaseAll(),

    async board() {
      const { version, data } = await snapshot.read();
      return { version, ...data.board };
    },
    async roadmap(id) {
      const data = await read();
      const { roadmap } = found(id, data, 'roadmap');
      return roadmapView(roadmap, data, {
        ...(roadmap.own ? own.detail(roadmap) : { own: false }), results: publicResults(roadmap, own.results(roadmap)),
      });
    },
    async repo(name) {
      const data = await read();
      return repoView(name, { db, config: config(), env, now: now(), signals: data.signals });
    },
    // One project: its repos' git state and pull requests from the caches (no gh from here), and what the board holds
    // for it. `name` is only compared with indexed project names.
    async project(name) {
      const data = await read();
      const view = await projectRepos(name, { db, config: config(), env, now: now(), cacheOnly: true });
      if (!view) throw new HttpError(404, 'not found');
      const { board } = data;
      const own = (item) => item.project === name;
      return {
        name,
        configured: view.configured,
        repos: view.repos,
        roadmaps: board.cards.filter(own),
        sessions: [...board.cards.filter(own).flatMap((card) => card.sessions), ...board.loose.filter(own)],
        waits: board.needsYou.filter(own),
      };
    },
    async task(id) {
      const data = await read();
      const { roadmap, task } = taskNamed(id, data);
      const extra = {
        own: Boolean(roadmap.own), ...(roadmap.own ? own.detail(roadmap, task.tid) : {}), results: publicResults(roadmap, own.results(roadmap, task.tid)),
      };
      return taskView(roadmap, task, data, { db, config: config(), env, now: now(), extra });
    },
    // The last days in numbers. Counted when it is asked for: it reads git and the transcripts.
    async recap(period) {
      if (!Object.hasOwn(PERIODS, period)) throw new HttpError(404, 'not found');
      return recap({ db, roadmaps: (await read()).signals.roadmaps, period, env, now: now() });
    },
    blocks: () => own.blocks(),
    welcome: (port) => own.welcome(port),

    // { action: 'create', title, goal, tasks, repo, autopilot } makes a roadmap in a repo the board knows by name.
    // { id, action, … } changes one: edit, autopilot, stop, add.
    async plan(body) {
      if (body.action === 'create') {
        const folders = new Map(foldersOf((await read()).signals).map((row) => [row.name, row.path]));
        if (body.repo !== undefined && !folders.has(body.repo)) throw new HttpError(400, 'repo is one Flightdeck knows');
        const plan = own.create({ ...body, folder: folders.get(body.repo) }, new Set(folders.values()));
        return { ok: true, id: roadmapId(planPath(plan.id)) };
      }
      return own.changePlan(found(body.id, await read({ fresh: true }), 'roadmap').roadmap, body);
    },
    // { id, action, text, … }: start, answer, block, done, reopen, drop, check, edit, move.
    async planTask(body) {
      const { roadmap, task } = found(body.id, await read({ fresh: true }), 'task');
      return own.changeTask(roadmap, task, body);
    },
    page: (body) => own.changePage(body),
    result: (body) => own.changeResult(body),
    update: (body) => own.changeUpdate(body),
    account: () => own.accountDetail(),
    changeAccount: (body) => own.changeAccount(body),

    // { id, mode }: mode null wakes it.
    async snooze(body) {
      if (body.mode !== null && !MODES.includes(body.mode)) throw new HttpError(400, `mode is one of ${MODES.join(', ')}, or null`);
      let until = null;
      await change(body, { list: listSnoozes, remove: removeSnooze }, body.mode === null ? null : ({ target, label }, data) => {
        const mark = body.mode === 'change' ? fingerprint(target, data.signals) : null;
        until = addSnooze(db, { target, label, mode: body.mode, fingerprint: mark }, now());
      });
      return { ok: true, id: body.id, mode: body.mode, until };
    },
    // { id, dropped }: retires a roadmap in Flightdeck only (true), or brings it back (false). Only a roadmap.
    async drop(body) {
      if (typeof body.dropped !== 'boolean') throw new HttpError(400, 'dropped is true or false');
      const data = await read({ fresh: true });
      const { roadmap } = found(body.id, data, 'roadmap');
      if (body.dropped) addDrop(db, { path: roadmap.path, ref: roadmap.ref }, now());
      else removeDrop(db, roadmap.path);
      snapshot.invalidate();
      return { ok: true, id: body.id, dropped: body.dropped };
    },
    // { id, dryRun, plan } closes a task; { repo, dryRun, plan } sweeps a whole repo (its folder name). A dry run returns
    // the plan; a run needs that plan's fingerprint, and when the plan worked out now differs it runs nothing and
    // returns `changed` with the new plan, for the user to look at again.
    async close(body) {
      const sweep = body.repo !== undefined;
      if ((body.id !== undefined) === sweep) throw new HttpError(400, 'send an id or a repo, one of the two');
      if (sweep ? typeof body.repo !== 'string' || !body.repo : typeof body.id !== 'string') throw new HttpError(400, `${sweep ? 'repo' : 'id'} is required`);
      if (typeof body.dryRun !== 'boolean') throw new HttpError(400, 'dryRun is true or false');
      if (!body.dryRun && typeof body.plan !== 'string') throw new HttpError(400, 'plan is the fingerprint of the dry run');
      const data = await read({ fresh: true });
      let target;
      if (sweep) {
        const named = reposNamed(repoRows(db), body.repo);
        if (!named.length) throw new HttpError(404, 'not found');
        if (named.length > 1) throw new HttpError(409, 'that name is shared by more than one repo');
        target = { label: body.repo, identity: named[0].identity, sweep: true };
      } else {
        const { roadmap, task } = taskNamed(body.id, data);
        target = { label: `${roadmap.ref}:${task.tid}`, roadmap, task };
      }
      const context = { db, config: config(), signals: data.signals, env, now: now(), log };
      if (body.dryRun) return { dryRun: true, changed: false, plan: await planClose(target, context) };
      const outcome = await closeTarget(target, context, { expect: body.plan });
      if (!outcome.changed) snapshot.invalidate();
      return { dryRun: false, ...outcome };
    },
    // { id }: a session (`tool:id`) or a task. Only the id is taken, and it is looked up in what is true now.
    async open(body) {
      if (typeof body.id !== 'string') throw new HttpError(400, 'id is required');
      const data = await read({ fresh: true });
      const named = resolveId(body.id, data.signals);
      const refused = () => new HttpError(409, 'there is no session to open in the Claude app');
      if (!named) throw isArchived(db, body.id) ? refused() : new HttpError(404, 'not found');
      if (named.roadmap && !named.task) throw new HttpError(400, 'a roadmap cannot be opened: send a session or a task');
      const session = named.session ?? taskSession(named.roadmap, named.task);
      if (!canOpen(session)) throw refused();
      const code = await openInApp(session, openSession);
      if (code !== 0) {
        // The code only: what `open` prints holds the link.
        log(`server: open failed (${code ?? 'no exit code'})`);
        throw new HttpError(502, 'could not open the Claude app');
      }
      return { ok: true, id: body.id };
    },
    // { roadmap, step }: opens a new Claude session in the roadmap's main checkout with the command of the step typed,
    // not sent. The request only chooses: the step is worked out again now, and the command and the folder come from
    // the index. Not idempotent: two requests open two sessions.
    async ship(body) {
      if (typeof body.roadmap !== 'string' || typeof body.step !== 'string') throw new HttpError(400, 'roadmap and step are texts');
      const data = await read({ fresh: true });
      const { roadmap } = found(body.roadmap, data, 'roadmap');
      const next = nextStep(roadmap, { sessions: data.signals.sessions });
      if (next?.step !== body.step) throw new HttpError(409, 'the next step is not that one');
      const command = roadmap.own ? startPrompt(roadmap, wordsFor(db, config())) : shipCommand(next.step, roadmap.path);
      const folder = roadmap.own ? roadmap.dir : mainCheckoutOf(repoRows(db), roadmap);
      if (!command) throw new HttpError(409, 'there is no command for this step');
      if (!folder) throw new HttpError(409, 'the main checkout of this roadmap is not known');
      const code = await openShip(command, folder, openSession);
      if (code !== 0) {
        // The id, the step and the code only: what `open` prints holds the link.
        log(`server: ship ${body.roadmap} ${next.step} failed (${code ?? 'no exit code'})`);
        throw new HttpError(502, 'could not open the Claude app');
      }
      log(`server: ship ${body.roadmap} ${next.step} opened`);
      return { ok: true, step: next.step };
    },
    // { task } or { roadmap }, or neither for the board. Ids as the app routes by them, never an address.
    async show(body) {
      const given = [body.task, body.roadmap].filter((value) => value !== undefined);
      if (given.length > 1) throw new HttpError(400, 'send a task or a roadmap, not both');
      if (given.some((value) => typeof value !== 'string' || !value || value.includes('://'))) {
        throw new HttpError(400, 'task and roadmap are ids');
      }
      await showInApp({ task: body.task ?? null, roadmap: body.roadmap ?? null });
      return { ok: true };
    },
    // { session, questions }: registers a question and returns its id. How it is answered is the caller's `settle`
    // (`settle(200, { answers })` or `settle(204)`, once).
    ask(body, settle) {
      if (typeof body.session !== 'string' || !ASKING.test(body.session)) throw new HttpError(400, 'session is claude:<id>');
      const questions = questionsOf(body.questions);
      if (!questions) throw new HttpError(400, 'questions are not a shape that can be answered');
      const added = asks.add(body.session, questions, settle);
      if (added.full) throw new HttpError(503, 'too many questions waiting');
      return added.id;
    },
    // { id }: the question that waits in a session.
    async question(body) {
      if (typeof body.id !== 'string') throw new HttpError(400, 'id is required');
      await read();
      const found = asks.forSession(body.id);
      if (!found) throw new HttpError(404, 'not found');
      return found;
    },
    // { ask, answers }: 200 says the hook has it, not that Claude took it.
    async answer(body) {
      if (typeof body.ask !== 'string') throw new HttpError(400, 'ask is required');
      // A question whose session moved on is let go first, so that it is not answered after the fact.
      await read({ fresh: true });
      const result = asks.answer(body.ask, body.answers);
      if (result.gone) throw new HttpError(404, 'not found');
      if (result.invalid) throw new HttpError(400, 'the answers do not fit the questions');
      return { ok: true };
    },
    // { id, pinned }
    async pin(body) {
      if (typeof body.pinned !== 'boolean') throw new HttpError(400, 'pinned is true or false');
      await change(body, { list: listPins, remove: removePin },
        body.pinned ? (target) => addPin(db, target, now()) : null);
      return { ok: true, id: body.id, pinned: body.pinned };
    },
  };
}
