# Guide

What the app shows and does, page by page. It speaks English and Spanish: it goes by your
browser's language, and **Settings, Appearance** has a switch. These pages use its English words.

The side bar has your pages, your projects, and at the bottom the settings and the card of a new version. Each page is made
of [blocks you can change](pages.md). These come with it:

| Page | It answers |
|---|---|
| **Now** | What is each agent doing, what comes next, what needs me, what was made, what stopped? |
| **In flight** | Every session, in cards: grouped by project, roadmap, agent or state, with results or without |
| **Roadmaps** | Every roadmap, [by whether it moves](#roadmaps-by-whether-they-move) |
| **Tasks** | Every open task, in columns by status |
| **Results** | Everything your agents made, newest first |

Click to go in and press Esc to go back. Arrow keys move between items, Enter opens one, `/` or ⌘K (Ctrl K) searches, and
⌘, (Ctrl ,) opens the settings. In a narrow window the side bar opens with **Menu**.

## What each agent does

For each session, Flightdeck shows the step it is on and the one that follows. They come from, in this order: the note the
agent leaves on its task (`fdeck task note`), its own list of steps, and the last kind of thing it did ("edita
`cart.ts`"). An agent that keeps no list and leaves no notes shows only the last.

## A project and its repos

Click a project's name to see what waits on you in it and, for each of its repos, the branch, whether it
has uncommitted changes, how far it is ahead of or behind its upstream, and its open pull requests. Two lists are
called out above and below the repos: **Your review is asked for** (pull requests that ask for your review) and **PRs
abandonados** (open pull requests nobody has touched for a while, drafts included, with their author). Click a repo
to zoom into it; its back link returns to the project. A repo's ahead and behind are counted against its upstream as
last fetched: Flightdeck never runs `git fetch`.

Pull requests, review requests and abandoned ones are read only for projects you configured (`fdeck project set`, or
**Settings**), and only for repos with a GitHub remote. In the terminal, `fdeck project show <name>` prints the same. For any other project the screen says so and shows the git
state alone. When `gh` cannot answer, the screen says it could not read the pull requests rather than show a zero.

## Roadmaps by whether they move

**Roadmaps**, and the project and repo screens, put each roadmap by what it is doing:

| Section | What is in it |
|---|---|
| **In flight** | roadmaps that are moving, and ones that wait on you or can't be read but changed within `staleDays` |
| **Not moving** | work started, then nothing changed for `staleDays`; each says why: how many tasks are in progress, without a pull request or without a session, and for how many days. Also unreadable roadmaps that old |
| **Not started** | plans with nothing started, however old, and plans with only waiting or `todo` tasks left that changed lately |
| **Finished** | done roadmaps, and replaced ones, tagged "Replaced" |

A roadmap that waits on you but has not changed for `staleDays` has no card: its waits stay in **Waiting for you**. In the
command line, a roadmap with no movement has the state `stuck`. In the search box, `status:not-moving` filters to
those. The others are `waiting`, `working` and `not-started`; `agent:`, `project:` and `repo:` work the same way, and in
Spanish too (`estado:sin-movimiento`).

Two things show in **Waiting for you** in their own way:

- **Your step:** a task in progress with a `**Gate:**` in its task file and no session working on it. It is a step only
  you can do. A session Flightdeck can't link, such as a cloud one, doesn't count, so check the gate's text.
- **Child sessions:** a session started by another one that is still open is indented under it, which says "Un hijo
  pregunta" when it asks nothing itself. A permission request is never nested.

## Open questions

The open questions of an unfinished roadmap are not something waiting on you. They are not in "Waiting for you" or
`fdeck waiting`, they are not counted in the menu bar, and they don't change a roadmap's state. The board lists them
apart, under **Open questions**, one line per roadmap. In the terminal:

```bash
fdeck waiting --questions
```

Each line is one unfinished roadmap, with how many questions it has open and the first one. With sample data:

```
question   acme-web/storefront-redesign  2 open: Which breakpoint wins on tablets?
```

`--json` prints `type` (`"question"`), `ref`, `count` and `title` (the first one). Snoozed roadmaps are left out, and
the command exits 3 when there are none.

## Answer Claude's questions

When Claude Code stops to ask you a question with options, the row of that session, under **Waiting for you**, has **Answer** next to
**Open session**. It opens a panel with every question that Claude asked, its options, an **Another answer** field for
your own words (Enter starts a new line, ⌘↩ or Ctrl ↩ sends), and one **Send**. Hovering or focusing the button shows the first line of the question first.
**Open session** stays the main button.

- You can answer questions with options, one or several at once, with one choice or several. You can't answer
  permission requests, plans, or a turn that ended with a question in its text, and Cursor sessions don't have it: those
  keep **Open session**.
- The answer goes to Claude as if you had picked it there, and Claude goes on with it. The first answer wins: if you
  answer in Claude, or stop the session, the row loses **Answer** and the panel says the question is gone, without
  sending anything.
- **It needs `fdeck install` run again** after upgrading, because the answer travels through a hook that only that
  command adds, and the daemon running. Without the daemon nothing changes: Claude asks you in its own window, as
  before. A session that was already open when you ran `fdeck install` takes the hook too: you don't need to restart
  it.
- The question is held in memory by the hook and the daemon only while it waits. It is not saved to a file, to the
  index or to the log, and quitting the daemon drops it: Claude's own question stays.

## Open a session

**Open session** asks the Claude app to open the session behind an item. It is a button on each item that can be
opened, and it is also in the right-click menu and, on macOS, in the menu-bar list. Clicking the
row, or pressing Enter on it, still opens the detail.

- It is offered only for Claude Code sessions that the Claude desktop app has a record of and has not archived. Cursor
  sessions don't have it.
- For a task, it opens a session that is surely linked to it, not one shown as "probably": a live one first, else the
  one that ended last.
- Flightdeck can only ask, so it doesn't say that the session opened. If the request fails, it says so.
- It uses a link that the Claude app doesn't document, so an update of that app may stop it from working.

## The next step of a roadmap

A roadmap card, and the roadmap's own screen, can show one secondary button with what `gutix:ship` would do next, such as
**Dispatch T-02, T-03**, **Integrate T-02** or **Publish the release**. It is for a roadmap whose plan is local, a
line `Plan: local` in the roadmap file.

- Clicking it opens a new session in the Claude app, in the repo's main checkout, with the command already written in
  the box: `/gutix:ship dispatch <path to the roadmap>`. **Flightdeck never sends it.** You read it, change it if you want,
  and press Enter.
- A roadmap whose plan is in git has no button, and its screen has a quiet line that says why. So does one where the
  step cannot be known, for example when `gh` does not answer, or a `gutix:ship` session of that step is already
  running.
- The step is not something waiting on you: it is not in **Waiting for you**, in the menu-bar number or in a notification.
- If the step changed since you looked, the app says so and refreshes. Like **Open session**, it uses a link that the
  Claude app does not document, so an update of that app may stop it from working.

In the terminal, `fdeck show <roadmap>` prints the same step in a line before the rows:

```
next: dispatch T-02, T-03 · /gutix:ship dispatch <path>
```

## Snooze and focus

Right-click an item (or press Shift+F10 on it) and choose **Snooze**: 1 hour, tomorrow at 9:00, next Monday at
9:00, or until it changes. A snoozed item leaves the waiting list and sends no notifications until it wakes.
Snoozes live in Flightdeck only.

**Pin to focus** pins an item, and the **Focus** view shows only what you pinned.

```bash
fdeck snooze <id> tomorrow
```

`fdeck snoozed` lists what is snoozed, `fdeck unsnooze <id>` wakes it, and `fdeck pin <id>` pins it
(`fdeck --focus` shows the pinned items).

## Notifications

Flightdeck notifies you when a session has waited for your approval or for an answer for 5 minutes. Each wait is announced
once. A snoozed item never notifies.

| | What shows it | Clicking it |
|---|---|---|
| **macOS** | Flightdeck.app, with its own name and icon | opens the session in the Claude app when it can, or else the task, the roadmap or the board. **Snooze 1 hour** is an action of its own |
| **Linux** | `notify-send`, from the desktop's libnotify package | nothing: open Flightdeck |
| **Windows** | a system notification | opens Flightdeck |

In **Settings** you choose what notifies (a question, an approval, a task ready to integrate, changes asked, a roadmap with
no movement), after how many minutes, and whether it plays a sound. A gate ("Your step") never notifies. The same settings
are `notify` in [Settings](settings.md); `fdeck help daemon` lists every state you can put there.

If nothing appears: `fdeck doctor`, then your system's own notification settings. macOS asks for your permission when the
first notification is due. Cursor sends no approval event, so its sessions never show as waiting for approval.

## Share your week

**Share my week**, at the foot of the side bar, draws the last 7 or 30 days as a picture to post: a split-flap board with
the numbers you choose. Copy it or save it as a PNG. In the Mac app, copy it.

| Number | What it counts |
|---|---|
| Roadmaps, tasks | those finished in those days. One read from a file counts by when its pull requests were merged |
| Lines of code | what your commits added to the default branch of each repo Flightdeck knows, without lock files, minified files, `dist` or `vendor`. Yours are those with the repo's `user.name` or `user.email` |
| Tokens | what Claude Code and Codex sent, stored and answered in every session on this computer. Reading again what was already stored is not counted: it is most of what their own reports show |
| Results | those your agents added |
| Days with work | days with a finished task, a commit or a token |

The names of your projects are off until you turn them on. The picture is drawn on your computer and goes nowhere by
itself. Claude Code deletes its transcripts after 30 days unless you change it, so older tokens cannot be counted.
`fdeck recap` prints the same numbers.

## Close a finished task

Closing removes what a finished task left behind: its worktrees, the build output in them, its local and `origin`
branches, and it hides the task's sessions from the board. It deletes files and branches, so look at the list first.

- **In the app:** right-click the task, choose **Close task…**, read what will be removed and what stays, then
  slide **Slide to close**.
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

- It only touches repos and worktrees under your `roots`, and never a main checkout (**Clean repo…**, below, is the one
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

**Clean repo…** on a repo's screen lists everything finished in that repo at once, and removes it when you confirm. In
the terminal it is `fdeck close --sweep <repo>`, with the repo's folder name as the board shows it.

- **It removes:** the build output that git ignores (the folders in `buildDirs`), in every checkout of the repo, the main
  one included; worktrees whose work is merged; and local and `origin` branches whose work is merged.
- **It never removes:** a main checkout, a branch that is checked out or that a release or an open task still merges into,
  a worktree with uncommitted changes or commits that exist nowhere else, a branch with no commits of its own yet, a
  branch whose pull request was closed unmerged (it is listed, not deleted), or anything with a session open in it. A
  checkout that stays keeps everything except its build output.
- The app shows the list first, and what stays with the reason, then asks you to slide **Slide to clean**. In
  the terminal, without `--yes` the command only lists and ends with a fingerprint; `fdeck close --sweep <repo> --yes
  --fingerprint <value>` removes exactly that list, and nothing, with exit 1, if the repo changed since.
- It has nothing to remove? The dialog says so and offers no confirmation.

## When the data is old or doesn't add up

- **`gh` stops answering.** Pull requests become unknown. The app can still show what was last read, with the time
  ("PR #12 · as of …"), and the warning, in the command line and at the bottom of the board, says when that was. Old
  data is only shown: nothing is closed, notified or marked from it.
- **A row contradicts its pull request**, such as a row that says `todo` whose pull request is merged. The row keeps
  what the roadmap says, with a note next to it: "but PR merged" or "but PR open" in the app, `(PR merged)` or
  `(PR open)` in the command line. [agents.md](agents.md) has the exact cases.
- **A check never started.** When Flightdeck can confirm that a job ran no steps, the check doesn't count as failing,
  so it is not something waiting on you. `fdeck show` lists it as never started, and a warning for each repo says so,
  in the command line and at the bottom of the board. The app's list of checks for a pull request leaves it out.

## The Mac app

Flightdeck.app is the board in a window of its own, a menu-bar item and the sender of Flightdeck's notifications. shows what the daemon serves on your Mac. On Linux and Windows the same board opens in your browser.

**Menu bar.** The Flightdeck mark, with the number of things waiting on you: what `fdeck waiting` lists.

- Click it to open the window at the first item. A loose session has no screen of its own, so it opens the board.
- Right-click or Control-click it for the first five items. Each one has **Open** and **Snooze 1 hour**, and
  **Open session** first when it can be opened.
- A change normally shows within a few seconds.

**Window.** Open it from the menu bar, from Applications or Spotlight, or with `fdeck app` (`--task` or `--roadmap`
goes straight there). While it is open Flightdeck has a Dock icon; closing it removes the icon and leaves the menu
bar. Links to pull requests and other web pages open in your browser. Without a daemon the window says so and offers
**Iniciar Flightdeck**.

With the app installed, the daemon starts it in the background, without a window, when the daemon starts and when
there is something to notify, so the menu bar comes back after you log in. **Salir** quits it until one of those
happens or you open it again.

It is a native Swift app for Apple silicon and Intel, shipped in the package (`vendor/darwin.noindex/Flightdeck.app`) and built
from [`native/app/`](../native/app/) in the repository. It is ad hoc signed and not notarized. As installed by npm and
`fdeck install` it carries no quarantine mark; a copy that has one, such as a browser download, is blocked by macOS.

## What the hooks store

For each session, the hooks keep one small file in `~/.flightdeck/sessions/`:

- the tool, the session id and its title, if the tool sends one (a tool may derive the title from your first message);
- its state, why it is waiting, and when that last changed;
- the working folder, repo folder and git branch;
- the path of the session's transcript file;
- the name and time of the last question or wrap-up tool the session ran.

**They do not store prompt text, responses, tool inputs, commands or your email address.** To tell whether a
session ended by asking you something, the hook looks at the closing message and the wrap-up fields in memory and
saves only the result. The
hooks print nothing, so they add no tokens to your sessions, with one exception: the hook for
[Claude's questions](#answer-claudes-questions) prints the answer you gave in the app. It sends the question to the
daemon on your computer and keeps it in memory while it waits, and does not store it.

## What it reads to say what an agent does

To show the step a live session is on, Flightdeck reads Claude Code's own task lists (`~/.claude/tasks`) and the end of
each live session's transcript. From a transcript it takes only: the name of the last tool, the name of the file it
touches, the short description the agent gave a command, and the steps of the agent's own list. **Never what you or the
agent wrote, a command, or what came back.** It keeps them in memory while the session lives: not in the index, not in a
file, not in the log.

To count [tokens](#share-your-week), when you ask for them, it reads the transcripts of the last days whole. From them it
takes only the numbers, the model's name, the time and the id of each answer, and keeps them in memory too.

## What else stays on your machine

Everything Flightdeck writes about your work is in `~/.flightdeck/` (set `FLIGHTDECK_HOME` to move it):

- the index: your own roadmaps with what happened in them, your pages, the roadmaps and task files it read, sessions,
  snoozes and pins;
- the copies of your [results](results.md), and your [plugins](plugins.md);
- what each [autopilot](autopilot.md) run answered, for 30 days;
- cached `gh` answers, including pull request titles and descriptions, and cached localci results;
- your settings, a local log without prompt text, and files the daemon, the hooks and the app need to run (one of
  them records where Node and Flightdeck are, and the daemon's `PATH`).

Your browser, or Flightdeck.app on macOS, keeps your filters and the **Focus** view.

It also reads, without changing them:

- the Claude desktop app's session records, from which it keeps the title, folders, the needs-you and archived
  flags, which session started it, and the app's own id for the session, used to open it (the app's format is
  undocumented, so anything unreadable shows as unknown);
- each repo's `.claude/settings.json` and `settings.local.json`, for added directories that group repos.

**Flightdeck sends no telemetry.** These are the only times something leaves your computer:

- `gh`, with your own account, to read pull requests, and git against `origin` when closing a task deletes a remote branch;
- once a day, a question to the npm registry about which is the last version of Flightdeck. It carries nothing about you or
  your computer. `fdeck config set updates.check false` stops it;
- npm or git, when you press **Update**;
- if you sign in to a [Flightdeck account](account.md), what that page lists: never your roadmaps, your code or your
  conversations. There are no accounts yet, so today nothing is sent;
- what Claude Code itself sends, when you turn on autopilot.

The app's server listens on `127.0.0.1` only, and answers only programs run by your own user. See the
[API](api.md#who-may-call-it).
