# Flightdeck

One board for your gutix roadmaps ([their format](#what-it-picks-up)) and your Claude Code and Cursor sessions. It
shows what is waiting on you, what is stuck or forgotten, and what is left to clean up.

Flightdeck runs on your machine. It reads your roadmaps where they already are, learns session state from small
hooks, and answers from a local index. It sends no telemetry. Agents ask it through a command line with short
output, and you get the same information in Flightdeck, a Mac app with a window, a menu-bar counter and notifications.

The app's interface is in Spanish in this version. The command line and the docs are in English.

## Requirements

- Node 24 or newer, and git. There are no runtime npm dependencies.
- macOS. Flightdeck is developed and tested there, and the package installs only on macOS. The
  [Flightdeck app](#the-flightdeck-app) needs macOS 13 or later.
- Optional: [`gh`](https://cli.github.com) for pull requests and checks, and
  [localci](https://github.com/nesolva/localci) for local test runs. Without them, that information shows as
  unknown.

## Install

```bash
npm i -g @nesolva/flightdeck && fdeck install && fdeck daemon install
```

- `fdeck install` does two things. It adds session hooks to `~/.claude/settings.json` and `~/.cursor/hooks.json`
  (one of them is what lets you [answer Claude's questions](#answer-claudes-questions) from the app), keeping your own
  hooks and saving a `.flightdeck-bak` copy before it first changes an existing file. And it installs
  Flightdeck.app in `/Applications`, or in `~/Applications` when it can't write there, so it shows up with your other
  apps. If a `Flightdeck.app` that isn't this one is already there, it leaves it alone and stops with an error.
  `fdeck install --dry-run` shows the changes first.

  Besides the hooks that report a session's state, it adds one for Claude's questions, in its own group. With
  `--dry-run`, that group looks like this, among other fields (the paths are the ones you installed with):

  ```json
  {
    "matcher": "AskUserQuestion",
    "hooks": [
      {
        "type": "command",
        "command": "'/usr/local/bin/node' '/usr/local/lib/node_modules/@nesolva/flightdeck/bin/deck.mjs' hook claude ask 2>/dev/null || true"
      }
    ]
  }
  ```
- `fdeck daemon install` adds a macOS LaunchAgent that watches your roadmaps, refreshes pull requests and decides what
  to notify.
- `fdeck app` opens Flightdeck, starting the daemon if it has to. You can also open it from Applications or Spotlight.

**Without `fdeck install` there is no app, no menu-bar item and no notifications.** The npm install alone gives you
the command line.

Then open a new agent session, so the hooks report it. If you don't run the daemon, run `fdeck reindex` before the
first command and whenever you want the index updated.

The hooks and the LaunchAgent point at the Node and Flightdeck paths you installed with. If either path changes,
for example after switching Node versions, run `fdeck install` and `fdeck daemon install` again. Run both after an
upgrade too: the first one updates the app. If it says Flightdeck is open, quit it and open it again.

### What it picks up

Flightdeck scans the folders in `roots` (default `~/projects`). A roadmap is any Markdown file with a
`## Phases and tasks` heading outside code blocks and comments, wherever it lives and whatever its name, with a table
that has `Task` and `Status` columns:

```markdown
# Checkout v2: roadmap

## Phases and tasks
| Task | Repo | Status | PR |
|---|---|---|---|
| [T-01](tasks/T-01.md) Cart service | acme-api | merged | |
| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |
```

A linked task file can add `**Branch:**` and `**Gate:**` lines and `## Goal`, `## Acceptance criteria` and
`## Result` sections. The roadmap files stay the source of truth, and Flightdeck never edits them.

- Each file is its own roadmap, also when several share a folder. A `ROADMAP.md` is named after its folder; any other
  file after itself, in lower case without `.md`.
- A file with the heading and no table that can be read is listed as unparsed, not skipped. So is a template or an
  example that carries the heading outside a code block: add it to `exclude` if you don't want it.
- A line that starts with `Status:` before the first `##` heading and says `deprecated` or `superseded` makes the
  roadmap **replaced**: it is never waiting on you or in flight.
- A row is closed when its status is `merged`, `dropped`, `cancelled` or `done` (also `done, <note>`). A `deferred`
  row stays listed, but doesn't keep the roadmap open.

Repos can be grouped into projects. Flightdeck detects some groups, suggests others for you to confirm, and the
`projects` setting overrides both. You can set it from the command line too (`fdeck project set acme 'acme-*'`).

## Three zoom levels

1. **Board:** what is waiting on you ("Te esperan"), the [open questions](#open-questions), then the roadmaps, in
   [sections](#board-sections) by whether they move.
2. **Roadmap:** its tasks, one line each.
3. **Task:** one task in full, with its goal, acceptance criteria and result, pull requests and checks, the linked
   session and localci runs, as far as each is known.

There are also filters and search. Click to zoom in and press Esc to zoom out. Arrow keys move between items, Enter
opens one, `/` or ⌘K searches, and ⌘, opens the settings ("Ajustes").

**Project:** click a project's name to see what waits on you in it and, for each of its repos, the branch, whether it
has uncommitted changes, how far it is ahead of or behind its upstream, and its open pull requests. Two lists are
called out above and below the repos: **Te piden revisión** (pull requests that ask for your review) and **PRs
abandonados** (open pull requests nobody has touched for a while, drafts included, with their author). Click a repo
to zoom into it; its back link returns to the project. A repo's ahead and behind are counted against its upstream as
last fetched: Flightdeck never runs `git fetch`.

Pull requests, review requests and abandoned ones are read only for projects you configured (`fdeck project set`, or
**Ajustes**), and only for repos with a GitHub remote. In the terminal, `fdeck project show <name>` prints the same. For any other project the screen says so and shows the git
state alone. When `gh` cannot answer, the screen says it could not read the pull requests rather than show a zero.

In the terminal, the same three levels are `fdeck` (or `fdeck roadmaps`), `fdeck show <roadmap>` and
`fdeck show <task-id>`. A roadmap lists its open rows first, in at most 10 lines; `fdeck show <roadmap> --all` lists
every row under its phase.

## Board sections

The board, and the project and repo screens, put each roadmap by what it is doing:

| Section | What is in it |
|---|---|
| **En vuelo** | roadmaps that are moving, and ones that wait on you or can't be read but changed within `staleDays` |
| **Sin movimiento** | work started, then nothing changed for `staleDays`; each says why: how many tasks are in progress, without a pull request or without a session, and for how many days. Also unreadable roadmaps that old |
| **Sin empezar** | plans with nothing started, however old, and plans with only waiting or `todo` tasks left that changed lately |
| **Terminados** | done roadmaps, and replaced ones, tagged "Reemplazado" |

A roadmap that waits on you but has not changed for `staleDays` has no card: its waits stay in **Te esperan**. In the
command line, a roadmap with no movement has the state `stuck`. In the search box, `estado:sin-movimiento` filters to
those (`estado:trancado` still works).

Two things show in **Te esperan** in their own way:

- **Paso tuyo:** a task in progress with a `**Gate:**` in its task file and no session working on it. It is a step only
  you can do. A session Flightdeck can't link, such as a cloud one, doesn't count, so check the gate's text.
- **Child sessions:** a session started by another one that is still open is indented under it, which says "Un hijo
  pregunta" when it asks nothing itself. A permission request is never nested.

## Open questions

The open questions of an unfinished roadmap are not something waiting on you. They are not in "Te esperan" or
`fdeck waiting`, they are not counted in the menu bar, and they don't change a roadmap's state. The board lists them
apart, under **Preguntas abiertas**, one line per roadmap. In the terminal:

```bash
fdeck waiting --questions
```

Each line is one unfinished roadmap, with how many questions it has open and the first one. With sample data:

```
question   acme-web/storefront-redesign  2 open: Which breakpoint wins on tablets?
```

`--json` prints `type` (`"question"`), `ref`, `count` and `title` (the first one). Snoozed roadmaps are left out, and
the command exits 3 when there are none.

## Open a session

**Abrir sesión** asks the Claude app to open the session behind an item. It is a button on each item that can be
opened, on the board and on the task screen, and it is also in the right-click menu and the menu-bar list. Clicking the
row, or pressing Enter on it, still opens the detail.

- It is offered only for Claude Code sessions that the Claude desktop app has a record of and has not archived. Cursor
  sessions don't have it.
- For a task, it opens a session that is surely linked to it, not one shown as "probably": a live one first, else the
  one that ended last.
- Flightdeck can only ask, so it doesn't say that the session opened. If the request fails, it says so.
- It uses a link that the Claude app doesn't document, so an update of that app may stop it from working.

## The next step of a roadmap

A roadmap card, and the roadmap's own screen, can show one secondary button with what `gutix:ship` would do next, such as
**Despachar T-02, T-03**, **Integrar T-02** or **Publicar la release**. It is for a roadmap whose plan is local, a
line `Plan: local` in the roadmap file.

- Clicking it opens a new session in the Claude app, in the repo's main checkout, with the command already written in
  the box: `/gutix:ship dispatch <path to the roadmap>`. **Flightdeck never sends it.** You read it, change it if you want,
  and press Enter.
- A roadmap whose plan is in git has no button, and its screen has a quiet line that says why. So does one where the
  step cannot be known, for example when `gh` does not answer, or a `gutix:ship` session of that step is already
  running.
- The step is not something waiting on you: it is not in **Te esperan**, in the menu-bar number or in a notification.
- If the step changed since you looked, the app says so and refreshes. Like **Abrir sesión**, it uses a link that the
  Claude app does not document, so an update of that app may stop it from working.

In the terminal, `fdeck show <roadmap>` prints the same step in a line before the rows:

```
next: dispatch T-02, T-03 · /gutix:ship dispatch <path>
```

## Answer Claude's questions

When Claude Code stops to ask you a question with options, the board's row for that session has **Responder** next to
**Abrir sesión**. It opens a panel with every question that Claude asked, its options, an **Otra respuesta** field for
your own words (Enter starts a new line, ⌘↩ sends), and one **Enviar**. Hovering or focusing the button shows the first line of the question first.
**Abrir sesión** stays the main button.

- You can answer questions with options, one or several at once, with one choice or several. You can't answer
  permission requests, plans, or a turn that ended with a question in its text, and Cursor sessions don't have it: those
  keep **Abrir sesión**.
- The answer goes to Claude as if you had picked it there, and Claude goes on with it. The first answer wins: if you
  answer in Claude, or stop the session, the row loses **Responder** and the panel says the question is gone, without
  sending anything.
- **It needs `fdeck install` run again** after upgrading, because the answer travels through a hook that only that
  command adds, and the daemon running. Without the daemon nothing changes: Claude asks you in its own window, as
  before. A session that was already open when you ran `fdeck install` takes the hook too: you don't need to restart
  it.
- The question is held in memory by the hook and the daemon only while it waits. It is not saved to a file, to the
  index or to the log, and quitting the daemon drops it: Claude's own question stays.

## When the data is old or doesn't add up

- **`gh` stops answering.** Pull requests become unknown. The app can still show what was last read, with the time
  ("PR #12 · dato de …"), and the warning, in the command line and at the bottom of the board, says when that was. Old
  data is only shown: nothing is closed, notified or marked from it.
- **A row contradicts its pull request**, such as a row that says `todo` whose pull request is merged. The row keeps
  what the roadmap says, with a note next to it: "pero PR mergeado" or "pero PR abierto" in the app, `(PR merged)` or
  `(PR open)` in the command line. [docs/agents.md](docs/agents.md) has the exact cases.
- **A check never started.** When Flightdeck can confirm that a job ran no steps, the check doesn't count as failing,
  so it is not something waiting on you. `fdeck show` lists it as never started, and a warning for each repo says so,
  in the command line and at the bottom of the board. The app's list of checks for a pull request leaves it out.

## Snooze and focus

Right-click an item (or press Shift+F10 on it) and choose **Posponer**: 1 hour, tomorrow at 9:00, next Monday at
9:00, or until it changes. A snoozed item leaves the waiting list and sends no notifications until it wakes.
Snoozes live in Flightdeck only.

**Fijar en foco** pins an item, and the **Foco** view shows only what you pinned.

```bash
fdeck snooze <id> tomorrow
```

`fdeck snoozed` lists what is snoozed, `fdeck unsnooze <id>` wakes it, and `fdeck pin <id>` pins it
(`fdeck --focus` shows the pinned items).

## Retire a roadmap you gave up on

A roadmap you abandoned stays in **Te esperan** until it is retired. Retire it from Flightdeck without touching the
project: each row of **Te esperan** that belongs to a roadmap has a quiet **Ya no va** button (on hover; always shown
once the row has waited more than 7 days, next to «¿Sigue vigente?»). It asks first, names the roadmap, and the notice
that follows has **Deshacer**. From the terminal:

```bash
fdeck drop <roadmap> --reason "superseded by the new checkout"
fdeck undrop <roadmap>
```

A dropped roadmap is **replaced**, as if its `Status:` line said so: it leaves `fdeck waiting`, **Te esperan** and the
in-flight counts, is tagged "Dado de baja" under **Terminados**, and `fdeck show` still shows it with the reason and the
date. This lives in Flightdeck only: no roadmap or task file is written, so it needs no commit. A row of a session
that asks has no button, since it is a live session and not a plan.

## The Flightdeck app

Flightdeck.app is the board in a window of its own, a menu-bar item and the sender of Flightdeck's notifications. It
shows what the daemon serves on your Mac.

**Menu bar.** The Flightdeck mark, with the number of things waiting on you: what `fdeck waiting` lists.

- Click it to open the window at the first item. A loose session has no screen of its own, so it opens the board.
- Right-click or Control-click it for the first five items. Each one has **Abrir** and **Posponer 1 hora**, and
  **Abrir sesión** first when it can be opened.
- A change normally shows within a few seconds.

**Window.** Open it from the menu bar, from Applications or Spotlight, or with `fdeck app` (`--task` or `--roadmap`
goes straight there). While it is open Flightdeck has a Dock icon; closing it removes the icon and leaves the menu
bar. Links to pull requests and other web pages open in your browser. Without a daemon the window says so and offers
**Iniciar Flightdeck**.

With the app installed, the daemon starts it in the background, without a window, when the daemon starts and when
there is something to notify, so the menu bar comes back after you log in. **Salir** quits it until one of those
happens or you open it again.

It is a native Swift app for Apple silicon and Intel, shipped in the package (`vendor/darwin.noindex/Flightdeck.app`) and built
from [`native/app/`](native/app/) in the repository. It is ad hoc signed and not notarized. As installed by npm and
`fdeck install` it carries no quarantine mark; a copy that has one, such as a browser download, is blocked by macOS.

## Notifications

With the daemon running and the app installed, Flightdeck sends a macOS notification, with its own name and icon, when
a session has waited for your approval or for an answer for 5 minutes. Each wait is announced once. Cursor sends no
approval event, so Cursor sessions never show as waiting for approval.

- Clicking a notification opens the session in the Claude app when it can, and otherwise opens Flightdeck at the task,
  the roadmap or the board.
- A notification about a session or a task also has a **Posponer 1 hora** action.
- macOS asks for your permission when the first notification is due. If notifications are off, the menu-bar list says
  "Avisos desactivados en Ajustes", and you can turn them on in System Settings > Notifications.

In **Ajustes** you can choose what notifies (a question, an approval, a task ready to integrate, changes asked, a
roadmap with no movement), after how many minutes, and whether it plays a sound. A gate ("Paso tuyo") never notifies.
The same settings are `notify` in `config.json`.
`fdeck help daemon` lists every state you can put there. If nothing appears, check that you ran `fdeck install`, then
System Settings > Notifications.

## Close a finished task

Closing removes what a finished task left behind: its worktrees, the build output in them, its local and `origin`
branches, and it hides the task's sessions from the board. It deletes files and branches, so look at the list first.

- **In the app:** right-click the task, choose **Cerrar tarea…**, read what will be removed and what stays, then
  slide **Deslizá para cerrar**.
- **In the terminal:**

```bash
fdeck close <task-id> --dry-run
```

`fdeck close <task-id>` runs it, with no further question. `fdeck close --merged` is a dry run over every task whose
pull request merged and still has a worktree, and every task whose `Branch:` (or "Branch to integrate") branch is
merged into the default branch and still here, with no pull request; add `--yes` to run it. A dry run ends with a
fingerprint: pass it as `--fingerprint <value>` and the run removes nothing, and exits 1, if the plan has changed
since; with `--merged`, a task whose plan changes during the run is skipped, the others go on, and it exits 1.

The guards, in short:

- It only touches repos and worktrees under your `roots`, and never a main checkout (**Limpiar repo…**, below, is the one
  that removes build output there).
- It keeps a worktree that has uncommitted changes, commits that exist nowhere else, or an agent working in it.
- It keeps a worktree whose branch has no commits of its own yet, one that holds an ignored git repo, one that is
  locked, one with another worktree inside it, and the branch a release merges into.
- It deletes a local branch only when its work is in the default branch, or a merged or closed pull request holds it.
- It deletes a remote branch only when its merged pull request holds exactly its latest commit.
- It deletes build output only in the folders named by `buildDirs` that git ignores, and never one inside another ignored
  folder, such as a Python `.venv`.

Anything it keeps is listed with the reason. **Other ignored files inside a removed worktree, such as a local
`.env`, are deleted with it** (a worktree that holds an ignored git repo is kept instead). The list names them.

Flightdeck cannot archive a chat in the Claude or Cursor apps. It hides the session from its own board, and the
session comes back if it becomes active again. `fdeck closed` lists hidden Claude sessions that the Claude app has
not archived.

## Clean up a whole repo

**Limpiar repo…** on a repo's screen lists everything finished in that repo at once, and removes it when you confirm. In
the terminal it is `fdeck close --sweep <repo>`, with the repo's folder name as the board shows it.

- **It removes:** the build output that git ignores (the folders in `buildDirs`), in every checkout of the repo, the main
  one included; worktrees whose work is merged; and local and `origin` branches whose work is merged.
- **It never removes:** a main checkout, a branch that is checked out or that a release or an open task still merges into,
  a worktree with uncommitted changes or commits that exist nowhere else, a branch with no commits of its own yet, a
  branch whose pull request was closed unmerged (it is listed, not deleted), or anything with a session open in it. A
  checkout that stays keeps everything except its build output.
- The app shows the list first, and what stays with the reason, then asks you to slide **Deslizá para limpiar**. In
  the terminal, without `--yes` the command only lists and ends with a fingerprint; `fdeck close --sweep <repo> --yes
  --fingerprint <value>` removes exactly that list, and nothing, with exit 1, if the repo changed since.
- It has nothing to remove? The dialog says so and offers no confirmation.

## What the hooks store

For each session, the hooks keep one small file in `~/.flightdeck/sessions/`:

- the tool, the session id and its title, if the tool sends one (a tool may derive the title from your first message);
- its state, why it is waiting, and when that last changed;
- the working folder, repo folder and git branch;
- the path of Claude Code's transcript file;
- the name and time of the last question or wrap-up tool the session ran.

**They do not store prompt text, responses, tool inputs, commands or your email address.** To tell whether a
session ended by asking you something, the hook looks at the closing message and the wrap-up fields in memory and
saves only the result. Flightdeck never reads the transcript file; it only checks when it was last modified. The
hooks print nothing, so they add no tokens to your sessions, with one exception: the hook for
[Claude's questions](#answer-claudes-questions) prints the answer you gave in the app. It sends the question to the
daemon on your Mac and keeps it in memory while it waits, and does not store it.

## What else stays on your machine

Everything Flightdeck writes about your work is in `~/.flightdeck/` (set `FLIGHTDECK_HOME` to move it):

- the index: parsed roadmaps and task files, sessions, snoozes and pins;
- cached `gh` answers, including pull request titles and descriptions, and cached localci results;
- your settings, a local log without prompt text, and files the daemon, the hooks and the app need to run (one of
  them records where Node and Flightdeck are, and the daemon's `PATH`).

Outside that folder, macOS keeps what it keeps for any app: Flightdeck.app's window position and web storage (your
filters and the **Foco** view), under `~/Library`, and the notifications it delivered, in Notification Center.

It also reads, without changing them:

- the Claude desktop app's session records, from which it keeps the title, folders, the needs-you and archived
  flags, which session started it, and the app's own id for the session, used to open it (the app's format is
  undocumented, so anything unreadable shows as unknown);
- each repo's `.claude/settings.json` and `settings.local.json`, for added directories that group repos.

Flightdeck sends no telemetry. Network access happens through your own tools: `gh` to read pull requests, and git
against `origin` when closing a task deletes a remote branch. The app's server listens on `127.0.0.1` only and
answers only programs run by your own macOS user. Flightdeck.app talks only to that server; a web link you follow
opens in your browser.

## Settings

Change them in **Ajustes** or in `~/.flightdeck/config.json` (`reviewsIgnored` and `abandonedDays` have no field in **Ajustes**: use `fdeck config set` or the file). A missing key uses its default.

`fdeck config get|set` and `fdeck project list|set|rm` read and change them from the command line, with the same checks
as **Ajustes**. `fdeck help config` lists the key names (`notify.states`, for one).

| Key | Default | What it sets |
|---|---|---|
| `roots` | `["~/projects"]` | folders to scan, and the only places closing can delete from |
| `exclude` | `**/.claude/worktrees/**`, `**/node_modules/**`, `**/.planning/**`, `**/test/fixtures/**`, `**/templates/ROADMAP.md` | globs to skip. Your list replaces the default one |
| `projects` | none | project name to repo-name globs |
| `reviewsIgnored` | none | repo-name globs: pull requests asking for your review in those repos are not listed. Their open and abandoned pull requests still are |
| `abandonedDays` | `14` | days (1 to 365) with no update before an open pull request, by anyone, draft or not, counts as abandoned |
| `staleDays` | `3` | days without change before a started roadmap is "Sin movimiento" (`stuck`) |
| `silentMinutes` | `20` | a working session this quiet shows as silent |
| `notify` | `permission` and `asked`, after 5 min, no sound | notifications |
| `appearance` | system theme, animated headers, still cards | theme and motion |
| `buildDirs` | `target`, `node_modules`, `dist`, `.next`, `build` | build output folders |
| `cleanup` | delete remote branch, hide session | what closing does |

## For agents

[`skill/SKILL.md`](skill/SKILL.md) is a short instruction file that tells an agent which command answers which
question. For Claude Code, after a global install:

```bash
mkdir -p ~/.claude/skills/flightdeck && cp "$(npm root -g)/@nesolva/flightdeck/skill/SKILL.md" ~/.claude/skills/flightdeck/
```

Any agent that reads Markdown instructions can use the same file. [docs/agents.md](docs/agents.md) has the output
contract, and `fdeck help <command>` documents each command and its `--json` fields.

## Uninstall

Run these in order, before removing the package:

```bash
fdeck install --remove
```

This takes out the hooks and Flightdeck.app. If it says Flightdeck is still open, quit it from the menu bar. Then:

```bash
fdeck daemon uninstall
```

If you ran `fdeck app` without installing the LaunchAgent, a daemon is still running in the background:
`fdeck daemon status` shows its process id, so you can end it. Then delete the data and the package:

```bash
rm -rf ~/.flightdeck
```

```bash
npm uninstall -g @nesolva/flightdeck
```

If you moved the data with `FLIGHTDECK_HOME`, delete that folder instead. The `.flightdeck-bak` copies of your hook
settings and the copied skill file are yours to remove. `fdeck` doesn't clear what macOS keeps for the app: its data
under `~/Library` and its entry in System Settings > Notifications.

## Development

`npm test` runs the unit tests. For the app's smoke test, run `npm ci` and `npx playwright install chromium`, then
`npm run test:ui`. `node test/ui/fixtures.mjs` serves a board with sample data.

After changing `native/app/main.swift`, `Info.plist`, `build.sh` or the icon, run `npm run build:app` (needs Xcode or
its Command Line Tools) and commit the app it writes with the source.

## License

MIT. See [LICENSE](LICENSE).
