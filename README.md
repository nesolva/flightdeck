# Flightdeck

One board for your gutix roadmaps ([their format](#what-it-picks-up)) and your Claude Code and Cursor sessions. It
shows what is waiting on you, what is stuck or forgotten, and what is left to clean up.

Flightdeck runs on your machine. It reads your roadmaps where they already are, learns session state from small
hooks, and answers from a local index. It sends no telemetry. Agents ask it through a command line with short
output, and you get the same information in a local app.

![The Flightdeck board with sample data: three items waiting, five roadmaps in flight and one finished](docs/screenshot.png)

The app's interface is in Spanish in this version. The command line and the docs are in English.

## Requirements

- Node 24 or newer, and git. There are no runtime npm dependencies.
- macOS. Flightdeck is developed and tested there, and the package installs only on macOS.
- Optional: [`gh`](https://cli.github.com) for pull requests and checks, and
  [localci](https://github.com/nesolva/localci) for local test runs. Without them, that information shows as
  unknown.

## Install

```bash
npm i -g @nesolva/flightdeck && fdeck install && fdeck daemon install
```

- `fdeck install` adds session hooks to `~/.claude/settings.json` and `~/.cursor/hooks.json`. It keeps your own
  hooks and saves a `.flightdeck-bak` copy before it first changes an existing file.
  `fdeck install --dry-run` shows the changes first.
- `fdeck daemon install` adds a macOS LaunchAgent that watches your roadmaps, refreshes pull requests and sends
  notifications.
- `fdeck app` opens the app in its own window. Choose "Install app" in your browser (in Safari, File > Add to Dock)
  to give it a Dock icon.

Then open a new agent session, so the hooks report it. If you don't run the daemon, run `fdeck reindex` before the
first command and whenever you want the index updated.

The hooks and the LaunchAgent point at the Node and Flightdeck paths you installed with. If either path changes,
for example after switching Node versions, run `fdeck install` and `fdeck daemon install` again.

### What it picks up

Flightdeck scans the folders in `roots` (default `~/projects`). A roadmap is any Markdown file with a
`## Phases and tasks` heading and a table that has `Task` and `Status` columns, wherever it lives:

```markdown
# Checkout v2: roadmap

## Phases and tasks
| Task | Repo | Status | PR |
|---|---|---|---|
| [T-01](tasks/T-01.md) Cart service | acme-api | merged | |
| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |
```

A linked task file can add a `**Branch:**` line and `## Goal`, `## Acceptance criteria` and `## Result` sections.
The roadmap files stay the source of truth, and Flightdeck never edits them.

Repos can be grouped into projects. Flightdeck detects some groups, suggests others for you to confirm, and the
`projects` setting overrides both.

## Three zoom levels

1. **Board:** what is waiting on you ("Te esperan"), then one card per roadmap.
2. **Roadmap:** its tasks, one line each.
3. **Task:** one task in full, with its goal, acceptance criteria and result, pull requests and checks, the linked
   session and localci runs, as far as each is known.

There are also project and repo screens, filters and search. Click to zoom in and press Esc to zoom out. Arrow keys
move between items, Enter opens one, `/` or ⌘K searches, and ⌘, opens the settings ("Ajustes").

In the terminal, the same three levels are `fdeck` (or `fdeck roadmaps`), `fdeck show <roadmap>` and
`fdeck show <task-id>`.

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

## Notifications

The daemon sends a macOS notification when a session has waited for your approval or for an answer for 5 minutes.
Each wait is announced once. Cursor sends no approval event, so Cursor sessions never show as waiting for approval.

In **Ajustes** you can choose what notifies (a question, an approval, a task ready to integrate, changes asked, a
stuck roadmap), after how many minutes, and whether it plays a sound. The same settings are `notify` in `config.json`.
`fdeck help daemon` lists every state you can put there. If nothing appears, check System Settings > Notifications.

## Menu bar

On macOS 13 or later the daemon puts the Flightdeck mark in the menu bar, with the number of things waiting on you. It
shows what `fdeck waiting` lists.

- Click it to open the app at the first item. A loose session has no screen of its own, so it opens the board.
- Right-click or Control-click it for the first five items. Each one has **Abrir** and **Posponer 1 hora**.
- A change normally shows within a few seconds.

It is a small Swift program in the package (`vendor/darwin/fdeck-menubar`, for Apple silicon and Intel), built from
[`native/menubar/main.swift`](native/menubar/main.swift) in the repository. It is ad hoc signed and not notarized. As
installed by npm it carries no quarantine mark; a copy that has one, such as a browser download, is blocked by macOS.
It leaves when the daemon stops, and talks only to the daemon's server on your Mac.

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

- It only touches repos and worktrees under your `roots`, and never a main checkout.
- It keeps a worktree that has uncommitted changes, commits that exist nowhere else, or an agent working in it.
- It keeps a worktree whose branch has no commits of its own yet, one that holds an ignored git repo, one that is
  locked, one with another worktree inside it, and the branch a release merges into.
- It deletes a local branch only when its work is in the default branch, or a merged or closed pull request holds it.
- It deletes a remote branch only when its merged pull request holds exactly its latest commit.
- It deletes build output only in the folders named by `buildDirs` that git ignores.

Anything it keeps is listed with the reason. **Other ignored files inside a removed worktree, such as a local
`.env`, are deleted with it** (a worktree that holds an ignored git repo is kept instead). The list names them.

Flightdeck cannot archive a chat in the Claude or Cursor apps. It hides the session from its own board, and the
session comes back if it becomes active again. `fdeck closed` lists hidden Claude sessions that the Claude app has
not archived.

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
hooks print nothing, so they add no tokens to your sessions.

## What else stays on your machine

Everything Flightdeck writes about your work is in `~/.flightdeck/` (set `FLIGHTDECK_HOME` to move it):

- the index: parsed roadmaps and task files, sessions, snoozes and pins;
- cached `gh` answers, including pull request titles and descriptions, and cached localci results;
- your settings, a local log without prompt text, and files the daemon and hooks need to run.

It also reads, without changing them:

- the Claude desktop app's session records, from which it keeps the title, folders, and the needs-you and archived
  flags (the app's format is undocumented, so anything unreadable shows as unknown);
- each repo's `.claude/settings.json` and `settings.local.json`, for added directories that group repos.

Flightdeck sends no telemetry. Network access happens through your own tools: `gh` to read pull requests, and git
against `origin` when closing a task deletes a remote branch. The app's server listens on `127.0.0.1` only and
answers only programs run by your own macOS user.

## Settings

Change them in **Ajustes** or in `~/.flightdeck/config.json`. A missing key uses its default.

| Key | Default | What it sets |
|---|---|---|
| `roots` | `["~/projects"]` | folders to scan, and the only places closing can delete from |
| `exclude` | worktrees, `node_modules`, `.planning`, test fixtures | globs to skip |
| `projects` | none | project name to repo-name globs |
| `staleDays` | `3` | days without change before a roadmap is stuck |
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
settings, the copied skill file and an app you added to the Dock are yours to remove.

## Development

`npm test` runs the unit tests. For the app's smoke test, run `npm ci` and `npx playwright install chromium`, then
`npm run test:ui`. `node test/ui/fixtures.mjs` serves a board with sample data.

After changing `native/menubar/main.swift`, run `native/menubar/build.sh` (needs Xcode or its Command Line Tools) and
commit the binary it writes with the source.

## License

MIT. See [LICENSE](LICENSE).
