# Changelog

## Unreleased: 0.8.0

Flightdeck for everyone who works with an agent: no format to learn, on macOS, Linux and Windows. Run `fdeck setup` once
after upgrading.

- **Say "let's use Flightdeck to keep me in the loop".** Your agent makes a roadmap, takes its tasks, and says what it is on.
  These roadmaps live in Flightdeck: nothing is written in your project, and gutix is not needed. `fdeck plan`, `fdeck task`,
  or the app. Roadmaps that are files work as before.
- **A new app.** A side bar with your pages. **Now** says what each agent does now and next, what waits for you with its
  question, what was made and what stopped. **In flight**, **Roadmaps**, **Tasks** and **Results** come with it.
- **In English and Spanish.** The app follows your browser's language, or `appearance.language`. Notifications do too: they
  were always in English before.
- **Everything on a page is a block** you can move, resize, filter and group: **Edit**, or `fdeck page`. Make your own with
  `fdeck plugin new`: it runs apart from the app, with no network.
- **Results.** Images, textures, 3D models, videos, sound, pages and documents of a task, with their versions, while they are
  made: `fdeck result add`. Each deck can show them or not.
- **Share your week.** A picture with the roadmaps and tasks you finished, your lines of code and the tokens your agents used,
  over 7 or 30 days. You choose what it shows, and it is drawn on your computer. `fdeck recap` prints the numbers.
- **Autopilot.** A switch in each of Flightdeck's own roadmaps: its tasks run one after another in Claude Code, on a branch of
  their own, within the limits you set, and it stops when it needs you. Off until you turn it on.
- **Linux and Windows.** The board opens in the browser. A systemd user service or a logon entry keeps it running.
- **Codex** sessions are followed too, with what they do now and next.
- **Update from the app.** A card says when there is a new version, and **Update** installs it. For this the daemon asks the
  npm registry once a day, saying nothing about you: `fdeck config set updates.check false` stops it.
- **Easier to ask for.** `fdeck setup` does everything a new install needs. `fdeck doctor` says what is wrong with its fix.
  `fdeck install` also puts the skill in place, for Claude Code and Codex. `fdeck mcp` is a local MCP server for apps that
  cannot run commands.
- **Accounts, ready for when they open.** Signing up and in, the plan, the teams and the computers signed in: in **Settings**
  and with `fdeck account`. There is no server yet, so nothing of it is on screen and nothing is sent. Flightdeck keeps
  working in full without one.
- **Documentation** of every command, tool, route and block, in [`docs/`](docs/README.md).
- **Changed license.** From this version on, Flightdeck is free for personal and noncommercial use, under the PolyForm
  Noncommercial License 1.0.0. [Commercial use](docs/license.md) needs a license. Versions up to 0.7.0 stay under MIT.
- **Changed: what is read.** To say what a live session is doing, Flightdeck now reads the agent's own list of steps and the
  end of its transcript, and takes only step names, the last tool and the name of its file. It is not stored.
- **Changed output:** `fdeck roadmaps --json` and `fdeck show --json` have `source` (`flightdeck` or `file`).
- **Retire a roadmap you gave up on, without touching the project.** `fdeck drop <roadmap> [--reason <text>]` makes it
  `replaced`, as if its `Status:` line said superseded, from Flightdeck's own state: no roadmap file is edited, so it
  needs no commit or push. It leaves `fdeck waiting`, “Waiting for you” and the in-flight counts; `fdeck show` still shows it
  with the reason and the date (`dropped` in `--json`). `fdeck undrop <roadmap>` brings it back. `docs/agents.md` tells
  agents to run `fdeck drop` with the reason when the user abandons a roadmap.
- **The app:** each row of “Waiting for you” that belongs to a roadmap has a quiet **No longer needed** action, with a confirmation
  that names the roadmap and an **Undo** right after. A row that has waited more than 7 days shows “Still needed?”
  beside it. A dropped roadmap is tagged “Retired” under Finished.
- **Fixed:** a roadmap whose tasks are worked straight on its release branch stayed without movement after that branch was
  merged. Its integrated rows now close with the branch's pull request.
- **Fixed:** a session in the main checkout whose title names another task or another roadmap is no longer shown as
  "probably" on the only task in progress.

## 0.7.0

The next step of a roadmap, and cleaning up a whole repo. You don't need to run `fdeck install` again. Agents: copy the
skill again after upgrading.

- **Next step.** For a roadmap whose plan is local (`Plan: local`), Flightdeck says what `gutix:ship` would do next:
  `integrate`, `dispatch` or `release`. `fdeck show <roadmap>` prints a line `next: dispatch T-02, T-03 · /gutix:ship
  dispatch <path>` before the rows, and `fdeck roadmaps --json` and `fdeck show --json` carry `next`. When there is no
  step, `next` says why: `plan-not-local`, `pulls-unknown`, `ship-running` or `path`. `null` means nothing to do, or
  nothing to say.
- **The app** shows a button with that step on the roadmap's card and on its screen («Despachar T-02, T-03»). It opens
  a new session in the Claude app with the command written and **not sent**: you send it. A roadmap whose plan is in git
  has no button, and its screen says why. The step is not counted as waiting and does not notify.
- **`fdeck close --sweep <repo>`** cleans up a whole repo in one go: the build output that git ignores in every checkout,
  the worktrees whose work is merged, and its local and `origin` branches. Without `--yes` it lists and ends with a
  fingerprint; `--yes --fingerprint <value>` runs only that list. The app has the same as **Limpiar repo…** on a repo's
  screen.
- **Rule change in cleanup.** Cleaning up used to never touch a main checkout. `fdeck close --sweep` and **Limpiar repo…**
  now remove the **build output that git ignores** (the folders in `buildDirs`) from a main checkout and from a worktree
  that stays, and only when no session is open there. Nothing else in a checkout that stays is touched, and closing a task
  (`fdeck close <task-id>`, `--merged`) is unchanged. A folder named like build output inside another ignored folder, such
  as a Python `.venv`, is not build output: it stays, and `fdeck disk` no longer counts it as such.
- **Changed output: `fdeck branches --forgotten`** now lists only repos that have a roadmap or belong to a project you
  configured. `--every-repo` lists the rest, as before. When rows are left out, the last line says how many and shows
  the command. It exits 3 when it lists nothing.
- Nothing else changes. `fdeck roadmaps` in text, `fdeck stale --json`, `fdeck --json` and `fdeck project show --json`
  have no `next`.

## 0.6.1

A finished plan no longer shows as in flight because its last rows were never edited. You don't need to run
`fdeck install` again.

- A row whose pull request is merged and on its repo's default branch (straight, or through its release branch) keeps
  nothing open: a roadmap with only such rows left is `done`. This covers pull requests merged in another repo by
  another team, and a release that shipped without its rows being set to `merged`.
- A row that reads `in progress` or `todo` with a merged pull request no longer makes the roadmap `in flight` or
  `idle`.
- `fdeck roadmaps` and `fdeck show` say how many rows the file has not caught up on:
  `15/19 merged, 4 not updated (PR merged)`. The rows print as written, with `(PR merged)`.
- Nothing changes while a pull request is open or cannot be read, for a row that reads `needs you`, or in a repo whose
  checkout does not record its default branch.

## 0.6.0

A screen per project: each repo's git state and its pull requests. You don't need to run `fdeck install` again.

- The project screen shows, per repo, its branch, uncommitted changes, ahead and behind its upstream (as last fetched:
  Flightdeck never fetches) and its open pull requests, with **Te piden revisión** (pull requests asking for your
  review) and **PRs abandonados** (open, no update for a while, with their author). Click a repo to zoom into it.
- `fdeck project show <name> [--json]` prints the same for agents. `null` means unknown, never none.
- Pull requests, review requests and abandoned ones are read only for projects set with `fdeck project set`.
- Two new settings: `reviewsIgnored` (repo-name globs whose review requests are not listed) and `abandonedDays` (default
  14, 1 to 365), set with `fdeck config set` or `config.json` (no field in **Ajustes**).
- Pull objects in `fdeck show --json` have `author`.
- Agents: copy the skill again after upgrading.

## 0.5.0

Projects and settings from the command line. You don't need to run `fdeck install` again.

- `fdeck project list|set|rm` lists, sets and removes projects, and `fdeck config get|set` reads and changes one
  setting. Writes go to `config.json` as from **Ajustes**, and a value Ajustes would refuse is refused.
- With no daemon running, a write says to run `fdeck reindex`.
- `fdeck reindex` suggestions name the `fdeck project set` command to run, and skip repos a configured project already
  holds. In `--json`, a prefix suggestion now says `"source":"prefix"`.
- Agents: copy the skill again after upgrading.

## 0.4.0

The board tells the truth: what moves, what stopped, and what is waiting on you.

### Before you upgrade

- Run `fdeck install` and `fdeck daemon install` again, as after any upgrade. Then run `fdeck reindex` once, so
  sessions already recorded learn which session started them.
- **More files can show up.** Any Markdown file with the `## Phases and tasks` heading outside a code block is now a
  roadmap, not only `ROADMAP.md`. If a template or an example of yours appears, add it to `exclude`.
- Scripts that read `--json`: `state` can be `replaced`, the order of states changed, `fdeck waiting` has `gate` items
  and `child asked` lines, and a plan never started is `idle`, no longer `stuck`.

### Roadmaps

- Roadmaps under any file name are found, several in one folder too, each on its own.
- A roadmap whose `Status:` line says deprecated or superseded is **replaced**: it asks nothing and sits with the
  finished ones, tagged "Reemplazado".
- A task row can read `done` (or `done, <note>`) and counts as closed. A `deferred` row stays listed but no longer keeps
  a roadmap open or waiting on you.

### What is stuck, and what waits on you

- **Sin movimiento** replaces "Trancado": roadmaps where work started and nothing changed for `staleDays`, in their own
  quiet section, each saying why. In the command line the state is still `stuck`.
- Plans nobody started are under **Sin empezar**, however old they are.
- A task in progress with a gate in its task file and no session on it now shows as waiting on you (**Paso tuyo**,
  `gate` in `fdeck waiting`). It sends no notification.
- A session started by another one appears under it in **Te esperan** and `fdeck waiting` when it asks. A permission
  request stays on its own.
- `fdeck sessions --json` says which session started each one (`parent`).

## 0.3.1

Answering Claude's questions from Flightdeck, smoothed out. You don't need to run `fdeck install` again.

- **Otra respuesta** takes several lines: Enter starts a new line, and ⌘↩ sends.
- A question you answer or stop in Claude leaves its row within seconds, also when the session ends its turn with a
  new question in its text.
- Closing the answer panel takes you back to **Responder** without showing the question's first line again, and that
  line goes away with the button once the question is answered.

## 0.3.0

Answer Claude's questions from Flightdeck.

### Before you upgrade

- **Run `fdeck install` again.** It adds one more hook to `~/.claude/settings.json`, the one that carries your answer
  to Claude. Without it, **Responder** doesn't appear. Your own hooks stay as they are, and `fdeck install --remove`
  takes the new one out with the rest.
- A Claude Code session that was already open when you install takes the hook too: you don't need to restart it.
- The hooks used to print nothing at all. The new one prints, when you answer in Flightdeck, the answer you gave.
  Everything else about them is the same.

### Answer from the app

- When Claude asks a question with options, its row on the board has **Responder** beside **Abrir sesión**. The panel
  shows all the questions and their options, lets you write your own answer under **Otra respuesta**, and sends them
  all with one **Enviar**. Hovering or focusing the button shows the first line of the question.
- Claude takes the answer as if you had picked it in its own window. The first answer wins: if you answer or stop the
  session in Claude, the row loses the button and the panel says the question is gone.
- Permission requests, plans, turns that end with a question in their text, and Cursor sessions aren't answerable from
  Flightdeck. They keep **Abrir sesión**.
- The question lives in memory, in the hook and in the daemon, while it waits. It is not saved anywhere. Without the
  daemon running, nothing changes: Claude asks as it always did.

## 0.2.1

- Spotlight and the Apps view could list Flightdeck twice: the installed app and the copy inside the npm package. The
  package now keeps its copy in a folder that Spotlight skips. The app itself does not change.

## 0.2.0

Fewer false waits, a native Mac app, and a way from an item to its session.

### Before you upgrade

- **`fdeck waiting` changed.** Open questions of roadmaps are no longer waits: they left `fdeck`, `fdeck waiting`, the
  app's waiting list, every counter and the roadmap states. With only questions left, `fdeck waiting` exits 3, and no
  `needs-you` object has `kind: "question"` any more. `fdeck waiting --questions` lists them, one per unfinished
  roadmap; with `--json`, objects of `type: "question"` with `ref`, `count` and `title`.
- **Flightdeck.app replaces the menu-bar helper, the notifications sent through `osascript`, and the Chrome or Edge
  window.** **Without `fdeck install` there is no app, no menu bar and no notifications.** Run `fdeck install` and then
  `fdeck daemon install` after upgrading. `fdeck app` fails until the app is installed, `window` in its `--json` is now
  `"app"` or null, and `fdeck install --json` adds a line with `tool: "app"`. A web app you added to the Dock from your
  browser is yours to remove.
- `**/templates/ROADMAP.md` is now in the default `exclude`. If your `config.json` sets its own `exclude`, it is not
  changed: add that glob by hand.

### The app

- Flightdeck.app: the board in a window of its own, the menu-bar counter and list, and notifications with Flightdeck's
  name and icon. Clicking one opens the session when it can, else the task, roadmap or board; those about a session or
  a task have a one-hour snooze. macOS asks for permission to notify when the first one is due.
- The snoozed list names each session, task or roadmap by its title, with its id under it.
- `fdeck install` copies it to `/Applications`, or to `~/Applications`, and `fdeck install --remove` deletes it. Both
  only ever replace or delete an app with Flightdeck's own bundle id.
- It needs macOS 13 or later. It is ad hoc signed and not notarized: a copy downloaded with a browser is blocked by
  macOS.
- It has not been tried on an Intel Mac or on macOS 13 to 26.

### Open a session

- "Abrir sesión", on the board, the task screen and the menu bar, asks the Claude app to open the Claude Code session
  behind an item. The app's local server takes that request as `POST /api/open`.

### What you can trust

- `conflict` (`"merged"`, `"open"` or null) says that a task row contradicts its pull request: in `--json`, as
  `(PR merged)` or `(PR open)` in text, and next to the row in the app. It changes no status.
- A check whose job never ran a step no longer counts as failing. `fdeck show` lists it as never started, with a
  warning per repo; the app shows the warning and counts it in the pull request's checks as not started, never as green.
- When `gh` fails, what was last read of a pull request is shown with the time it was read. Nothing decides from it.
- A `blocked` row that only waits for other open rows of its roadmap, with no gate, is no longer a wait. A pull request
  with a failing check is listed as `failing`, not as `ready` too.
- A struck-through open question counts as closed, a release line written as plain text is read, and ids ending in a
  letter (`T-01b`, phase `p1b`) are recognised.
- In the app, a row marked `ready` reads "Por hacer". Neither the app nor `fdeck show` lists the checks of a pull
  request that is not open.

### `fdeck show`

- `fdeck show <roadmap> --all` groups the rows by phase, each phase with its release lines. A row that is not merged
  shows its dependencies, pull requests and note, and nothing is shortened.
- Without `--all`, open rows come first, in at most 10 lines of rows as before.
- When the roadmap, or the task file of a row shown, changed or is gone since it was indexed, a line on stderr says to
  run `fdeck reindex`.
- None of these three changes what `--json` prints.

## 0.1.0

First release.

- Finds gutix roadmaps under your folders by their format and indexes them locally.
- Session hooks for Claude Code and Cursor (`fdeck install`) that print nothing and store no prompt or response
  text (only the title the tool gives a session, which it may derive from your first message), and a link from each
  session to its task where one can be told.
- `fdeck close --fingerprint <value>` runs a close only if its plan is the one a dry run showed; agents pass it.
- Command line for people and agents: `fdeck`, `waiting`, `roadmaps`, `show`, `sessions`, `stale`, `branches`,
  `disk`, `reindex` and `help`, with `--json` and stable exit codes.
- Pull requests and checks through `gh`, and test runs through localci, both optional.
- Snooze and focus (`snooze`, `snoozed`, `unsnooze`, `pin`).
- A daemon that keeps the index current and sends macOS notifications (`fdeck daemon`).
- A local app for macOS (`fdeck app`), in Spanish: board, project, repo, roadmap and task screens, filters, search,
  a right-click menu, settings and optional animated colour.
- Closing a finished task from the app or with `fdeck close`, with a dry run and guards over worktrees, branches and
  build output, and `fdeck closed`.
- A menu-bar counter on macOS: how many things wait on you, the first five with a one-hour snooze, and a click that
  opens the app at the first one (`fdeck app --task`, `--roadmap`).
- An agent skill file (`skill/SKILL.md`).
- The package installs only on macOS. The menu-bar helper is started again, with growing waits, if it stops.
