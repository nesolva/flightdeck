# Command line

`fdeck` is the whole of Flightdeck in a terminal: everything the app shows or does with your work, an agent or a script can
do too. `fdeck help` lists the commands and `fdeck help <command>` is what is below.

**For scripts and agents**

- One line per item. Lists stop at 10 lines and end with the command that shows the rest (`--all`).
- `--json` prints one object per line. The field names are listed by each command, and don't change.
- Warnings go to stderr.
- Exit codes: `0` ok, `1` error, `2` wrong usage or several matches, `3` nothing to report.
- `--root <dir>`, repeatable, limits what is read to roadmaps in that folder.
- A text that starts with `-` goes after `--`: `fdeck task note T-02 -- "- first point"`.

[Using Flightdeck from an agent](agents.md) has the full contract. The environment variables are in
[Settings](settings.md#environment-variables).

## Every command

<!-- generated: commands -->

| Command | What it does |
|---|---|
| [`fdeck account`](#fdeck-account) | your Flightdeck account on this computer: sign in or up, see it, sign out |
| [`fdeck app`](#fdeck-app) | open the Flightdeck app, starting the daemon if needed |
| [`fdeck board`](#fdeck-board) | what needs you, then the roadmaps in flight (plain `fdeck`) |
| [`fdeck branches`](#fdeck-branches) | branches that were left behind |
| [`fdeck close`](#fdeck-close) | remove a finished task's worktree, branches and build output, and hide its sessions |
| [`fdeck closed`](#fdeck-closed) | Claude sessions of closed tasks that the app has not archived yet |
| [`fdeck config`](#fdeck-config) | read or change one setting, with the checks the app makes |
| [`fdeck daemon`](#fdeck-daemon) | watch, refresh and notify, in the foreground or as a service of your session |
| [`fdeck disk`](#fdeck-disk) | the disk your worktrees and their build output take |
| [`fdeck doctor`](#fdeck-doctor) | check that everything is in place, with the command that fixes what is not |
| [`fdeck drop`](#fdeck-drop) | retire a roadmap you gave up on, without touching the project |
| [`fdeck help`](#fdeck-help) | this list, or one command in detail |
| [`fdeck hook`](#fdeck-hook) | record a session event (run by the hooks `fdeck install` adds) |
| [`fdeck install`](#fdeck-install) | add the session hooks and the skill to Claude Code, Codex and Cursor, and the app on macOS |
| [`fdeck mcp`](#fdeck-mcp) | a local MCP server, for apps that cannot run fdeck, like Claude Desktop |
| [`fdeck page`](#fdeck-page) | shape the app's pages: which blocks each has, their size, order and options |
| [`fdeck pin`](#fdeck-pin) | pin what you are focusing on, or list the pins |
| [`fdeck plan`](#fdeck-plan) | make a roadmap in Flightdeck and work through it: new, list, next, edit, autopilot, log, export |
| [`fdeck plugin`](#fdeck-plugin) | the user's own blocks for the app: make one that works, and list them |
| [`fdeck project`](#fdeck-project) | list, set, remove or show the projects in config.json |
| [`fdeck recap`](#fdeck-recap) | the last 7 or 30 days in numbers: roadmaps, tasks, results, lines of code and tokens |
| [`fdeck reindex`](#fdeck-reindex) | scan the roots and update the index (the only command that scans) |
| [`fdeck result`](#fdeck-result) | show what a task or roadmap is making: images, videos, 3D models, sound, pages, documents, links |
| [`fdeck roadmaps`](#fdeck-roadmaps) | every roadmap with its state |
| [`fdeck sessions`](#fdeck-sessions) | every agent session with its state, age and task |
| [`fdeck setup`](#fdeck-setup) | do everything a new install needs, in one go, and open the app |
| [`fdeck show`](#fdeck-show) | one roadmap or one task in full |
| [`fdeck snooze`](#fdeck-snooze) | set a roadmap, task or session aside for a while |
| [`fdeck snoozed`](#fdeck-snoozed) | what is snoozed, its state now and when it wakes |
| [`fdeck stale`](#fdeck-stale) | unfinished roadmaps nothing has touched for N days |
| [`fdeck task`](#fdeck-task) | keep a task of a Flightdeck roadmap up to date: start, note, ask, block, done and the rest |
| [`fdeck undrop`](#fdeck-undrop) | bring back a roadmap that fdeck drop retired |
| [`fdeck unsnooze`](#fdeck-unsnooze) | wake a snoozed item now |
| [`fdeck update`](#fdeck-update) | say whether there is a newer Flightdeck, and install it |
| [`fdeck waiting`](#fdeck-waiting) | what is waiting on you, most urgent first |

## fdeck account

Your Flightdeck account on this computer: sign in or up, see it, sign out.

```text
fdeck account [status|login|signup|logout|devices|remove <device>] [--code] [--provider <name>] [--json]

Flightdeck works in full without an account. One is only for what needs a server: docs/account.md says what that is.
login and signup open the browser, and wait there until you finish. You type nothing here: no password reaches Flightdeck.
--code: for a computer with no browser. Prints an address and a code to enter from any other.
--provider: google, github, email. Goes straight to that way of signing in. Not with --code.
devices: the computers signed in. remove <device>: signs another one out.
logout: this computer forgets the session, and tells the server.
An autopilot run cannot sign in or out.
--json fields: type "account", state ("in", "out", "waiting"), name, email, plan, commercial, organizations, checkedAt.
While waiting: url and code. devices: type "device", id, name, platform, lastSeen, here
Exit 3 when signed out, or while Flightdeck has no accounts yet.
```

## fdeck app

Open the Flightdeck app, starting the daemon if needed.

```text
fdeck app [--task <id> | --roadmap <id>] [--browser] [--no-open] [--json]

macOS: opens Flightdeck.app, which fdeck install puts in /Applications (or ~/Applications). Linux and Windows,
and --browser: opens the board in your browser, which can also install it as an app.
The server listens on 127.0.0.1 only and answers only programs run by the same user as the daemon.
It runs inside the daemon: without its service (fdeck daemon install), fdeck app leaves a daemon running in
the background until you log out or end that process.
--no-open starts the server and prints its address, and opens nothing.
--task opens one task, by T-nn or the id in the app's address; --roadmap one roadmap, by that id.
--json fields: type "app", url, started, window ("app", "browser" or null)
```

## fdeck board

What needs you, then the roadmaps in flight (plain `fdeck`).

```text
fdeck [--focus] [--all] [--json] [--root <dir>]

--json: needs-you items are the objects of `fdeck waiting --json`;
in-flight roadmaps are the objects of `fdeck roadmaps --json`.
Open questions are not listed here: fdeck waiting --questions.
Exit 3 when nothing needs you and nothing is in flight.
```

## fdeck branches

Branches that were left behind.

```text
fdeck branches --forgotten [--every-repo] [--all] [--json] [--root <dir>]

Forgotten: merged and still here, or no open pull request, no commit for staleDays and no live session.
Only repos with a roadmap or in a configured project are listed; --every-repo lists the others too.
"PR unknown": the pull requests could not be read, or only the last 100 were. Merged ones come first.
--json fields: type "branch", repo, project, branch, why (merged, stale), pr, prUnknown, lastCommit, idleDays,
       worktree (path or null)
Exit 3 when there is none.
```

## fdeck close

Remove a finished task's worktree, branches and build output, and hide its sessions.

```text
fdeck close <task-id|roadmap:task-id|branch> [--repo <name>] [--dry-run] [--fingerprint <fp>] [--all] [--json]  ·  fdeck close --merged [--yes] [--fingerprint <fp>]  ·  fdeck close --sweep <repo> [--yes --fingerprint <fp>] [--all] [--json]

Removes what belongs to the task: its worktrees, its local and origin branches (from its task file's Branch:
line and its Result's "Branch to integrate" line, its pull requests and its linked sessions), the build output
in those worktrees, and hides its sessions from the board.
It follows the cleanup guards: only repos and worktrees under the roots in config.json (--root never widens
them); never the main checkout, a worktree with changes, one whose commits are on no remote and not in the
default branch, one with no commits of its own yet, one that holds an ignored git repo, a locked one, one with
another worktree inside it, the branch a release merges into, or one an agent is working in; a local branch only when merged into the default branch (a squash
merge counts) or when a merged or closed pull request holds its tip; a remote branch only when its merged pull
request holds exactly its tip, and only with cleanup.deleteRemoteBranch; build output only for buildDirs that
git ignores. Everything else is listed as kept, with the reason. Other ignored files in a worktree (a local .env)
go with it and are named on its line, unless one of them is a git repo: then the worktree stays.
A branch closes in one repo: the one you stand in, or --repo <name>.
--dry-run  list what would go, with sizes, and what stays; changes nothing
A run works the plan out again, does exactly that, stops at the first failing step and reports bytes freed.
--fingerprint <value>  the fingerprint a --dry-run ended with (for --merged, the one for the whole list): when the
       plan worked out now differs, nothing is removed and it exits 1; for --merged, a task whose plan changed during
       the run is skipped with a line saying so, the others go on, and it exits 1
--merged  every task whose pull request merged and whose worktree is still there, and every task with a branch
       from Branch: or "Branch to integrate" that is merged into the default branch and still here (as a local
       branch or a worktree), pull request or not: a dry run unless --yes
--sweep <repo>  everything finished in one repo, named as the board shows it (its folder name): the build output
       that git ignores in every checkout, the main one included, and the worktrees, local branches and origin
       branches whose work is merged. It never runs without a fingerprint: without --yes it lists what goes and what
       stays and ends with "fingerprint <value>"; --yes --fingerprint <value> runs only that list, and when the plan
       worked out now differs it removes nothing and exits 1. --yes without --fingerprint, or --sweep with a task, a
       branch, --merged or --repo, is usage (exit 2). Two repos with that folder name: exit 2 with both listed.
--json fields: type "item": task, action (remove, keep), kind (build, worktree, branch, remote, session), repo,
       path, name, branch, sha, bytes, reason and why (keep), status and error (after a run: done, failed,
       not run); then type "close": task, dryRun, removing, kept, bytes, freed, ok, fingerprint; --merged adds
       type "merged": tasks, fingerprint. With --sweep, task is null and type "close" adds repo.
Exit 0 done, 1 a step failed, 2 usage or several matches, 3 nothing to remove.
```

## fdeck closed

Claude sessions of closed tasks that the app has not archived yet.

```text
fdeck closed [--all] [--json]

Flightdeck cannot archive a session in the Claude app; closing a task hides its sessions instead. This lists
the hidden Claude sessions the app still shows, so an agent can archive them with its own tool. A session that
gets an event after it was closed is back on the board and leaves this list.
--json fields: type "session", tool, sessionId, desktopId (the app's local_… id, or null when its record was
       not seen), title, cwd, task, closedAt
Exit 3 when there is none.
```

## fdeck config

Read or change one setting, with the checks the app makes.

```text
fdeck config get <key>|set <key> <json> [--json]

get prints the value in effect (defaults applied) as JSON. set takes a JSON value (quote strings: '"dark"'),
writes config.json as the app's settings screen does and prints the new value. Keys:
  roots, exclude, projects, projectsIgnored, reviewsIgnored, notify.states
  notify.afterMinutes, staleDays, silentMinutes, abandonedDays, autopilot.parallel, autopilot.maxMinutes
  autopilot.maxBudgetUsd, appearance.theme, appearance.language, buildDirs, autopilot.permissionMode, autopilot.model
  autopilot.allowedTools, notify.sound, appearance.animateHeaders, appearance.animateCards, cleanup.deleteRemoteBranch, cleanup.hideSession
  autopilot.enabled, updates.check
Without a running daemon, set says on stderr to run fdeck reindex.
--json fields: type "config", key, value
Exit 2 on an unknown key, a value that is not JSON or one the check refuses (config.json is left as it was),
1 when config.json is invalid on disk or changed while being written. Never exits 3.
```

## fdeck daemon

Watch, refresh and notify, in the foreground or as a service of your session.

```text
fdeck daemon [install|uninstall|status] [--json]

Alone, runs in the foreground until Ctrl-C. install keeps it running from logon, with the PATH and
FLIGHTDECK_HOME of this shell: a LaunchAgent on macOS, a systemd user service on Linux, an entry in your Run key
on Windows. Run it again after moving gh, localci, node or this checkout.
It reindexes when roadmaps and task files change, refreshes gh and localci as their cache windows end, and
notifies once per state change after notify.afterMinutes for notify.states, never for a snoozed item.
notify.states: permission, asked (the defaults), done, idle, silent, ready, needs you, changes asked, blocked,
failing, stuck.
--json (status, install) fields: type "daemon", installed, running, pid, plist (the service's file), refreshedAt
Exit 3 when status finds no daemon running.
```

## fdeck disk

The disk your worktrees and their build output take.

```text
fdeck disk [--refresh] [--all] [--json] [--root <dir>]

Every worktree of the repos under the roots, main checkouts included, largest first. A worktree does not count
the ones nested in it. Build output: folders named in buildDirs that git ignores.
A size is measured the first time a worktree is seen and then kept: --refresh measures all of them again.
--json fields: type "worktree", repo, project, path, branch, main, bytes, buildBytes, buildDirs, measuredAt
Exit 3 when there is no worktree.
```

## fdeck doctor

Check that everything is in place, with the command that fixes what is not.

```text
fdeck doctor [--json]

One line each: ok, warn (works without it) or fail, and `fix:` with the command to run.
--json fields: type "check", id, state ("ok", "warn", "fail"), text, fix
Exit 1 when something fails.
```

## fdeck drop

Retire a roadmap you gave up on, without touching the project.

```text
fdeck drop <roadmap> [--reason <text>] [--json] [--root <dir>]

<roadmap> is what fdeck show takes: its repo/folder ref, its folder name, its repo, or a path.
The roadmap is then `replaced`, as if its Status line said superseded: it leaves fdeck waiting, the app's «Waiting for you»
and the in-flight counts. fdeck show still shows it, with the reason and the date. Kept in Flightdeck only: no
roadmap or task file is touched, so it needs no commit. Dropping again replaces the reason. fdeck undrop reverses it.
Agents: when the user abandons a roadmap, run this with --reason.
--json fields: type "drop", ref, reason (or null), at (ISO time)
Exit 1 when nothing matches, 2 when several do or <roadmap> is a task.
```

## fdeck help

This list, or one command in detail.

```text
fdeck help [command]
```

## fdeck hook

Record a session event (run by the hooks `fdeck install` adds).

```text
fdeck hook <claude|codex|cursor> <event>

Reads the hook payload on stdin and writes sessions/<tool>-<id>.json in the data dir.
Prints nothing and always exits 0. Errors go to flightdeck.log, without payload text.
`fdeck hook claude ask` is the one exception: it passes Claude's question to the Flightdeck app and, when you
answer there, prints that answer for Claude. With no app running it leaves at once and Claude asks as usual.
```

## fdeck install

Add the session hooks and the skill to Claude Code, Codex and Cursor, and the app on macOS.

```text
fdeck install [--dry-run] [--remove] [--json]

Merges into ~/.claude/settings.json, ~/.codex/hooks.json (when ~/.codex is there) and ~/.cursor/hooks.json, or
FLIGHTDECK_CLAUDE_SETTINGS, FLIGHTDECK_CODEX_HOOKS and FLIGHTDECK_CURSOR_HOOKS. CLAUDE_CONFIG_DIR and CODEX_HOME
are followed. Your own hooks are kept as they are. The first change of a file saves <file>.flightdeck-bak. A second
run changes nothing. Codex runs a new hook only after you trust it there.
Writes the flightdeck skill to skills/flightdeck/SKILL.md beside the settings of Claude Code and Codex, so that
"use flightdeck to keep me in the loop" is enough. A copy you changed is backed up before it is replaced.
macOS: copies Flightdeck.app to /Applications when it can be written, else to ~/Applications. It replaces, and
--remove deletes, only an app with Flightdeck's own bundle id. FLIGHTDECK_APPLICATIONS is one folder used
in place of both. Run it again after an upgrade.
--dry-run  show what would change and write nothing
--remove   take Flightdeck's hooks and app out, and delete a file that only the install had created
--json fields: type, tool ("claude", "codex", "cursor", "claude-skill", "codex-skill" or "app"), file, changed, backup, dryRun, remove
```

## fdeck mcp

A local MCP server, for apps that cannot run fdeck, like Claude Desktop.

```text
fdeck mcp [--how]

Speaks MCP on stdin and stdout. It opens no port. Claude Code and Codex do not need it: the skill and the command line
do the same with less context. --how prints how to connect it to each app, for this install.
It cannot delete work, install anything, change settings or turn autopilot on.
```

## fdeck page

Shape the app's pages: which blocks each has, their size, order and options.

```text
fdeck page <list|show|blocks|new|block|edit|order|save|reset> [...] [--json]

Everything on a page of the app is a block. An open app shows a change at once.
blocks                      every block there is, the user's plugins too, with its options.
list · show <page>          the pages, with the id of each of their blocks · one, as JSON.
new "<name>" [--icon <i>]   an empty page. Then add its blocks.
block <page> <block> [--size <s>] [--title <t>] [--set key=value]… [--place <n>] [--remove]
                            adds a block, or changes the one with that id.
edit <page> [--name <n>] [--icon <i>] [--hide|--show] · order <page>… · reset <page> (one of yours is removed)
save [<page>] --from <file.json|->   a whole page at once; without <page>, a new one.
sizes: third, half, two-thirds, full. icons: now, flight, map, agents, gallery, star, grid, chart, note, code, brush, cube.
Example: fdeck page block en-vuelo deck --set group=roadmap --set results=false
```

## fdeck pin

Pin what you are focusing on, or list the pins.

```text
fdeck pin [<id> [--remove]] [--all] [--json] [--root <dir>]

Pins drive the focus filter: fdeck waiting --focus and fdeck --focus list only what a pin covers.
<id> is what fdeck snooze takes. Without one, lists the pins.
--json (the list) fields: type "pin", id, key, kind
Exit 3 when there is no pin to list.
```

## fdeck plan

Make a roadmap in Flightdeck and work through it: new, list, next, edit, autopilot, log, export.

```text
fdeck plan <new|list|next|edit|autopilot|log|export> [...] [--json]

new "<title>" [--goal <text>] [--task <title>]… [--from <file.json|->] [--autopilot]
     A roadmap of the repo you stand in, or of the folder when it is no repo. It lives in Flightdeck: no file is
     written. --from reads { title, goal, tasks: [{ title, detail, phase, depends: ["T-01"], criteria: ["…"], id }] };
     only title is needed, and ids are given in order (T-01, T-02, …) to tasks without one.
next [<roadmap>] [--claim]   the task to go on with: yours, one a dead session left, or the first that can start.
     --claim puts it in progress in this session. Exit 3 when nothing can start: what is open is listed.
list [--all]                 the unfinished ones. fdeck show <roadmap> shows one in full.
edit [<roadmap>] --title <text> --goal <text>
autopilot [<roadmap>] on|off [--now]   the daemon runs its tasks one by one, each in a new Claude Code session, on a
     branch and worktree of the roadmap's own. Only the user decides this. off lets the current task end; --now stops it.
     What a run may do: fdeck config get autopilot.permissionMode, autopilot.allowedTools, autopilot.maxMinutes, …
log [<roadmap>]              what happened, newest first.      export [<roadmap>]   as Markdown, on stdout.
Without <roadmap> (its ref, slug or id): the one this session is on, else the only unfinished one of this folder.
fdeck drop <roadmap> retires one. Tasks are changed with fdeck task.
--json: objects of type "plan" (ref, title, goal, folder, autopilot, done, total), "plan-task" (ref, id, title, status,
phase, depends, detail, criteria, note, question, answer, result, prs, session, startedAt, finishedAt), "plan-event".
```

## fdeck plugin

The user's own blocks for the app: make one that works, and list them.

```text
fdeck plugin <new <name>|list> [--title <text>] [--json]

A plugin is a folder in <data dir>/plugins with plugin.json (title, about, size, options), index.js and style.css.
new makes one that already shows something, with the whole API written at the top of its index.js. The app reloads a
plugin when its files change. Put it on a page with fdeck page block <page> plugin:<name>.
It runs in a frame of its own: it gets what the board knows and can open a task or a roadmap in the app. It has no
network, no access to files, and cannot answer, close or change anything.
list exits 1 when one is broken, with the reason, and 3 when there is none.
```

## fdeck project

List, set, remove or show the projects in config.json.

```text
fdeck project list|set <name> <repo-glob>…|rm <name>|show <name> [--all] [--json]

A project is a named set of repos. A glob matches a repo's folder name (quote it: 'acme-*').
list  one line per project: name, globs and the indexed repos they match; 10 lines, --all for every one
set   creates the project or replaces its globs, and prints it; the other projects stay
rm    removes the project; prints nothing
show  one project: its repos with branch, changes and ahead/behind the upstream as last fetched (never fetched here),
       their open, review-requested and abandoned pull requests, then what waits on you and its roadmaps. One line
       per item, 10 lines, --all for every one. Pull requests are read for configured projects only; ? is unknown.
set and rm write config.json as the app's settings screen does. Without a running daemon they say on stderr to
run fdeck reindex.
--json (list, set) fields: type "project", name, globs, repos (null with no index yet)
--json (show) one line, fields: type "project-view", name, configured, repos [{ name, head { branch, sha },
       dirty, ahead, behind, remote, reviewsIgnored, pulls { open, reviewRequested, abandoned } }], roadmaps,
       sessions, waits (the objects of fdeck roadmaps, sessions and waiting). null is unknown, never an empty list.
Exit 3 when list has no project to show or rm or show finds no project of that name. Exit 2 on wrong usage or a value
the check refuses (config.json is left as it was), 1 when config.json is invalid on disk or changed meanwhile.
```

## fdeck recap

The last 7 or 30 days in numbers: roadmaps, tasks, results, lines of code and tokens.

```text
fdeck recap [week|month] [--json]

Counted on this computer when you ask, and sent nowhere. The app draws it as a card to share: Share my week.
lines: what your commits (git user.email or user.name) added to the default branch of each repo Flightdeck knows,
without lock files, minified files, dist or vendor. tokens: what Claude Code and Codex sent, stored and answered, from
the transcripts they keep here; reading again what was already stored is not counted.
--json fields: type "recap", period, from, to, roadmaps, tasks, results, lines { added, removed, commits }, tokens { total,
claude, codex, models }, days { active, total }, agents, projects, finished. lines or tokens is null when it cannot be known.
```

## fdeck reindex

Scan the roots and update the index (the only command that scans).

```text
fdeck reindex [--root <dir>]... [--all] [--json]

--root  scan only these folders (repeatable); what the index holds elsewhere is kept
--json fields: type, roadmaps, unparsed, duplicates, repos, parsed, unchanged, unreadable, unreadableRoots, ms, suggestions
        (each { source: "prefix", prefix, repos } or { source: "desktop", repos, added }; none names a repo that a
        configured project holds)
```

## fdeck result

Show what a task or roadmap is making: images, videos, 3D models, sound, pages, documents, links.

```text
fdeck result <add|list|path|rm> [...] [--json]

add [<task|roadmap>] <file|address> [--name <name>] [--note <text>] [--preview <image>]
     Keeps a copy and shows it on the task, the roadmap and the board. Add it again with the same name as the work
     goes on: the app shows the newest and keeps the last 20 versions to compare.
     Shown: png jpg webp gif avif svg bmp · mp4 webm mov · mp3 wav ogg m4a flac · glb stl obj (3D, can be turned)
     · html (runs on its own, with no network) · pdf · md txt json csv. Anything else (.blend, .psd, .fbx, …) is kept
     to download: export a .glb or render an image too, or pass --preview. At most 1024 MB each.
list [<task|roadmap>]   newest first; --all adds the older versions.   path <id>   where its copy is.   rm <id>
Works on any roadmap, also on one read from a file. Without a target: the roadmap this session or folder is on.
--json fields: type "result", target, id, name, kind (image, video, audio, model, page, document, text, link, file), ext,
bytes, url, note, tool, preview, tid, at, versions, older. Exit 3 when list finds none.
```

## fdeck roadmaps

Every roadmap with its state.

```text
fdeck roadmaps [--all] [--json] [--root <dir>]

States, in the order listed:
  needs you  something waits on you (fdeck waiting), a gate included
  in flight  a row in progress or a session working, changed within staleDays
  stuck      no movement: work started or was delivered, then nothing in its files, pull requests or sessions
             changed for staleDays days (fdeck show <ref> says which rows are still open)
  unparsed   its task table cannot be read; the line says why
  unknown    rows integrated or ready, or with their pull request merged; none in progress
  idle       never started (whatever its age), or only todo or waiting rows left and changed within staleDays
  replaced   the roadmap says it is deprecated or superseded, or it was dropped (fdeck drop)
  done       every row is closed or deferred, or its pull request reached the default branch
--all  every line, including roadmaps done for longer than doneHiddenDays
--json fields: type, ref, state, repo, project, title, total, merged, inProgress, questions, path, error, updatedAt, next
  next is the step gutix:ship takes now on a roadmap with a local plan, or null: { step, tasks, why, command }.
  step is integrate, dispatch or release, tasks the rows it is about (none for release) and command the line to paste;
  without a step, why says so: plan-not-local, pulls-unknown, ship-running or path. Nothing here changes the state.
Exit 3 when there is no roadmap to list.
```

## fdeck sessions

Every agent session with its state, age and task.

```text
fdeck sessions [--all] [--json] [--root <dir>]

States: permission, waiting:asked, waiting:done (ready to integrate), working, silent (working, but its
transcript stopped moving: maybe dead), waiting:idle, ended. The age counts from the last state change.
Sessions archived in the Claude desktop app are left out.
--all  every line, ended sessions included
--json fields: type, tool, sessionId, state, reason, since, lastEvent, cwd, branch, repo, project, title,
       link (title, branch, pr or checkout), probably, roadmap, task, pr (the number of the open pull request
       gh lists for its task, else null), parent (the session that started it, as { id, title } from the
       Claude desktop app, else null; id or title is null when unknown)
Exit 3 when there is no session to list.
```

## fdeck setup

Do everything a new install needs, in one go, and open the app.

```text
fdeck setup [--no-open] [--json]

For whoever installs Flightdeck, a person or an agent for them. Safe to run again: it does only what is missing.
1. fdeck install: the hooks and the skill for Claude Code, Codex and Cursor, and the app on macOS.
2. Finds the folder the projects are in, when none is set and the default is not there.
3. fdeck daemon install: keeps Flightdeck running from logon. Where that cannot be, it is started for now.
4. Opens the app, and prints what fdeck doctor would.
Then the user can say to their agent: "use flightdeck to keep me in the loop".
--json: the lines of each step, then a "check" per line of fdeck doctor. Exit 1 when something still fails.
```

## fdeck show

One roadmap or one task in full.

```text
fdeck show <roadmap|task-id|roadmap:task-id> [--all] [--json] [--root <dir>]

<roadmap> is its repo/folder ref, its folder name, its repo, or a path.
A task id found in several roadmaps narrows to the current repo, then to unfinished roadmaps.
--all  every item of every list, with no text shortened. A roadmap lists its rows under their phases, each phase
       with its release lines (what has no phase goes first). A row that is not merged adds its depends, PRs and
       note on the same line; a merged one is only id, status and title.
Without --all a roadmap lists open rows first (not merged, dropped or cancelled), in at most 10 lines. When rows
are left out, the last line says how many, and how many of them are open if any is.
When the roadmap, or the task file of a row shown, changed or is gone since it was indexed, one line on stderr says
to run fdeck reindex. The output is still what the index holds, and the exit code does not change.
--json never shortened. A task is one object: type, ref, state, id, title, status, rawStatus, phase, repo,
       depends, prs, note, conflict ("merged" or "open" when the row contradicts its pull request, else null),
       file, branch, baseBranch, gate, reviewTier, goal, criteria, result, sessions (the
       objects of `fdeck sessions --json`), pulls (number, state, checks { passed, pending, failing }, ...),
       localci (id, suite, kind, state, scope, seconds, tests, passed, failed, reason, failure; "unknown" without
       localci).
       A roadmap is one object (type, ref, state, repo, project, title, goal, plan, path, error, total, merged,
       inProgress, releases, questions, next, updatedAt) followed by one object of type "task-row" per task: type, ref,
       id, title, status, rawStatus, phase, repo, depends, prs, note, conflict.
       next is { step, tasks, why, command } or null: see fdeck help roadmaps. In text it is a line before the rows,
       outside their ten lines: `next: dispatch T-02, T-03 · <command>` or `next: none (<reason>)`.
       Several matches are objects of type "candidate": ref, path, state, id, title, status.
Exit 1 when nothing matches, 2 when several do.
```

## fdeck snooze

Set a roadmap, task or session aside for a while.

```text
fdeck snooze <id> <1h|tomorrow|monday|change> [--json] [--root <dir>]

<id> is a roadmap or task as fdeck show takes it, or a session id (the first characters the lists show).
It leaves fdeck waiting and the notifications until: 1h; tomorrow 9:00; monday 9:00, the next one; or change,
when its state or its file changes. For a task that covers its sessions; for a roadmap, everything in it.
Snoozing again replaces the snooze. Kept in Flightdeck only: no roadmap file is touched.
--json fields: type "snooze", id, kind, mode, until (ISO time, or null for change)
Exit 1 when nothing matches, 2 when several do or the mode is unknown.
```

## fdeck snoozed

What is snoozed, its state now and when it wakes.

```text
fdeck snoozed [--all] [--json] [--root <dir>]

Woken snoozes are not listed. "gone": the item is no longer there (or is outside --root).
--json fields: type "snoozed", id, key, kind, mode, until (ISO time, or null for change), state
Exit 3 when nothing is snoozed.
```

## fdeck stale

Unfinished roadmaps nothing has touched for N days.

```text
fdeck stale [--days N] [--all] [--json] [--root <dir>]

Nothing changed in its files, pull requests or sessions for N days (default: staleDays). Longest first, whatever
the state: one that needs you, or never started, is listed too. Deferred rows do not keep one unfinished.
--json fields: those of `fdeck roadmaps --json` (type "roadmap"), plus idleDays
Exit 3 when none is.
```

## fdeck task

Keep a task of a Flightdeck roadmap up to date: start, note, ask, block, done and the rest.

```text
fdeck task <add|start|note|ask|answer|block|done|check|edit|reopen|drop> [...] [--json]

start <task> ["<note>"] [--force]     it is in progress, in this session. Prints everything known about it.
note <task> "<what you do now>"       the line the user sees while you work. One short line, at each real step.
ask <task> "<question>" [--wait <s>]  only the user can answer it: the task waits under «Waiting for you». --wait stays
                                      up to that many seconds for the answer and prints it; exit 3 without one.
block <task> "<reason>"               something else holds it.
done <task> ["<result>"] [--pr <n|url>]   what was done, in one to three lines.
check <task> <n> [--no]               ticks its criterion n, or unticks it.
add [<roadmap>] "<title>" [--detail <text>] [--phase <name>] [--depends T-01,T-02] [--criterion <text>]…
edit <task> --title | --detail | --phase | --depends | --criterion | --pr | --place <n>
answer <task> "<text>" · reopen <task> ["<why>"] · drop <task> ["<why>"]
<task> is its id (T-02), of the roadmap this session or folder is on, or <roadmap>:T-02.
The session is read from the variable Claude Code and Codex set for their commands, so the board links it surely.
--json: the task as an object of type "plan-task" (fdeck help plan).
Exit 1 when it is not possible now or not there, 2 when the call is wrong.
```

## fdeck undrop

Bring back a roadmap that fdeck drop retired.

```text
fdeck undrop <roadmap> [--json] [--root <dir>]

<roadmap> is what fdeck drop takes. Its state is then what its files say again.
--json fields: type "undrop", ref
Exit 1 when it is not dropped or nothing matches, 2 when several roadmaps match or <roadmap> is a task.
```

## fdeck unsnooze

Wake a snoozed item now.

```text
fdeck unsnooze <id> [--root <dir>]

<id> is what fdeck snoozed prints, or anything fdeck snooze takes.
Exit 1 when it is not snoozed.
```

## fdeck update

Say whether there is a newer Flightdeck, and install it.

```text
fdeck update [--check] [--json]

Asks the npm registry for the last version. With --check, only says it. Otherwise installs it the way this copy was
installed (npm i -g, or a fast-forward of a git checkout with no changes), updates the hooks and the skill, and
restarts the daemon. The app does the same with its «Update» button.
The daemon asks once a day, sending nothing about you: fdeck config set updates.check false stops it.
--json fields: type "update", current, latest, available, checkedAt, how ("npm", "git" or "other"), command, error, last
Exit 3 when this is the last version.
```

## fdeck waiting

What is waiting on you, most urgent first.

```text
fdeck waiting [--questions] [--focus] [--all] [--json] [--root <dir>]

In order: sessions asking for permission or a reply; task rows that need you, asked changes or are blocked, and
gates; tasks ready to integrate; failing checks on open task or release pull requests. A ready one has no failing
check; a row blocked only on other open rows of its roadmap, with no gate, is not listed, nor is a deferred one.
gate: a row in progress whose task file has a Gate, with no linked session working or silent: a step only you
       can do. Printed "gate  <ref>:<id>  <gate text>". A session Flightdeck cannot link shows as a gate too.
children: a session that asks, started by a session that has not ended, is listed indented under that parent,
       which reads "child asked" when it waits on nothing itself. A permission request is never nested.
--json fields: type "needs-you", priority (1-4), kind (session, task, gate, ready, check), ref, id, status,
       title; plus tool and sessionId (session), gate (gate), pr (ready, check), checks (check), conflict (task,
       ready, check), parent { id, title } (a nested session only; it follows its parent's line).
conflict: "merged" or "open" when the row contradicts its pull request, else null; "(PR merged)" in text.
--questions  the open questions instead, one line per unfinished roadmap: they are not waits and are in no
       other list. --json fields: type "question", ref, count, title (the first one). Exit 3 when there are none.
Snoozed items are left out until they wake (fdeck snoozed). --focus  only what you pinned (fdeck pin).
A tool that cannot be read (gh, localci) is one line on stderr. Exit 3 when nothing is waiting.
```

<!-- end generated -->
