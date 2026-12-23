# Local HTTP API

What the app talks to: a small server inside the Flightdeck daemon, on `127.0.0.1` only.

**It is for the app, not for scripts.** For a script or an agent use the [command line](cli.md) or the
[MCP server](mcp.md): they do the same, need no running daemon for most things, and keep their output stable. For
something to look at inside the app, make a [plugin](plugins.md). The fields below can change between versions. This page is
for whoever works on Flightdeck, and for whoever wants to know what the server lets through.

## Who may call it

Every request passes one check before anything else is looked at. What does not pass gets `403`.

1. `Host` is exactly `127.0.0.1:<port>` or `localhost:<port>`, so a page that points its name at your computer is refused.
2. The program at the other end of the connection belongs to the same user as the daemon.
3. A browser that says the request comes from another site (`Sec-Fetch-Site`) is refused under `/api/`, `/files/` and
   `/frame/`.
4. A write also needs `Origin: http://127.0.0.1:<port>` and the header `X-Flightdeck-Token`. The token is new each time
   the daemon starts, and is in the app's page.

There are no CORS headers. The app cannot be put in a frame. `~/.flightdeck/server.json` says which port it is on, and
`fdeck app --no-open` prints the address.

## Shape

- Reads are `GET`. Writes are `POST` with a JSON object of at most 8 KB, or 512 KB where it says **large**.
- Answers are JSON. An error is `{ "error": "…" }`, with `message` when it has something for the user to read.
- `400` the request is wrong, `403` refused, `404` there is no such thing, `405` wrong method, `409` not possible now,
  `413` too long, `500` a failure of the server, `502` another app did not open or the accounts server did not answer, `503` too many at once.
- Dates are ISO text. `null` is unknown or none, never zero.
- An id is given by the server, and is not the name people write. Encode it in an address.

## Reads

| Route | What it gives |
|---|---|
| `GET /api/health` | `{ app: "flightdeck", pid }` |
| `GET /api/board` | everything the pages show: [below](#the-board) |
| `GET /api/roadmaps/<id>` | a roadmap: its card, `goal`, `tasks`, `phases`, `results` with their older versions, `releases`, `openQuestions`. One of Flightdeck's own also has `folder`, `branch`, `worktree`, `autopilot`, `events` and `runs`; a file has its `markdown` |
| `GET /api/tasks/<id>` | a task in full: `goal`, `criteria`, `depends`, `note`, `question`, `answer`, `result`, `results`, `sessions`, `pulls`, `localci`, and `events` and `runs` for an own one. It also takes `T-02` and `<ref>:T-02` |
| `GET /api/project/<name>` | `{ name, configured, repos, roadmaps, sessions, waits }` |
| `GET /api/repos/<name>` | `{ name, project, head, branches, buildBytes, pulls, more }` |
| `GET /api/recap/<period>` | `week` or `month`: the last 7 or 30 days in numbers, as [`fdeck recap --json`](cli.md#fdeck-recap) without `type`. Counted when asked: it reads git and the tools' transcripts |
| `GET /api/blocks` | `{ blocks, icons, sizes }`: what a page can be made of. The same as in [Pages and blocks](pages.md) |
| `GET /api/account` | `{ account, devices }`: `account` as in the board, and the computers of the account, `id`, `name`, `platform`, `lastSeen`, `here`. It asks the accounts server; signed out, `devices` is empty and nothing is asked |
| `GET /api/welcome` | what `fdeck doctor` checks: `[{ id, state, text, fix }]` |
| `GET /api/settings` | `{ version, config, sources, roots, integrations, daemon, projects }` |
| `GET /api/events` | a [stream](#events) |
| `GET /files/<id>` | the file of a [result](results.md). `<id>.preview` is its preview. Takes `Range`; `?download` offers it as a file |
| `GET /frame/<plugin>` | the page a [plugin](plugins.md) runs in |

`/` and the files of the app are served from the package. Nothing else is: no route takes a path.

### The board

| Field | What it is |
|---|---|
| `version` | goes up each time anything here changes |
| `needsYou` | what waits on the user, most urgent first: `kind` (`session`, `task`, `gate`, `ready`, `check`), `status`, `title`, `question`, `project`, `roadmap`, `task`, `session`, `answerable`, `openable`, `pinned` |
| `cards` | the roadmaps: `id`, `ref`, `title`, `state`, `project`, `repo`, `own`, `autopilot`, `total`, `merged`, `inProgress`, `segments` (the status of each task), `upNext`, `sessions`, `next`, `updatedAt`, `quiet` |
| `loose` | the sessions on no roadmap. A session has `id`, `tool`, `state`, `reason`, `since`, `title`, `project`, `repo`, `branch`, `activity` (`now`, `next`, `done`, `total`, `act`), `taskId`, `roadmapId`, `note` |
| `tasks` | every task of the roadmaps shown: `id`, `tid`, `title`, `status`, `note`, `question`, `roadmap`, `project`, `sessions` |
| `results` | the last results, newest first: `id`, `name`, `kind`, `src`, `previewSrc`, `note`, `versions`, `task`, `roadmap`, `at` |
| `events` | the last things that happened in own roadmaps: `kind`, `actor`, `text`, `task`, `roadmap`, `at` |
| `pages`, `plugins` | the pages with their blocks, and the user's plugins with their options and `error` |
| `update` | `current`, `latest`, `available`, `checkedAt`, `error`, `byHand` (the command), `updating` |
| `account` | `null` while Flightdeck has no accounts. Else `state` (`out`, `waiting`, `in`), `error` (why the last try ended), `waiting` (`how`, `url`, `page`, `code`, `until`), `user`, `plan`, `organizations`, `device`, `checkedAt`, `links`. Never the session itself |
| `folders` | the repos a new roadmap can be made in, by name |
| `questions`, `snoozed`, `pins`, `warnings`, `staleDays`, `autopilotEnabled` | the rest of what the pages need |

## Writes

### Flightdeck's own roadmaps and tasks

Large. A roadmap that is a file gives `409`: Flightdeck does not change it.

`POST /api/plan`, with `action`:

| `action` | Body | It does |
|---|---|---|
| `create` | `title`, `goal`, `tasks`, `repo`, `autopilot` | makes one, and answers its `id`. `tasks` is a list of titles or of `{ title, detail, phase, depends, criteria }`. `repo` is one of the board's `folders` |
| `edit` | `id`, `title`, `goal` | |
| `add` | `id`, `tasks` | adds tasks at the end |
| `autopilot` | `id`, `on` | turns [autopilot](autopilot.md) on or off |
| `stop` | `id` | ends the run that is going now |

`POST /api/task`, with `id` and `action`:

| `action` | Body | It does |
|---|---|---|
| `start` | `force` | in progress. `force` takes it from another session |
| `answer` | `text` | answers its question |
| `block` | `text` | blocked, with the reason |
| `done` | `text`, `pr` | done, with what was done |
| `reopen` | `text` | back to the list, with why |
| `drop` | `text` | not going to be done |
| `check` | `number`, `checked` | ticks or unticks a criterion, the first is 1 |
| `edit` | `title`, `detail`, `phase`, `depends`, `criteria` | only what is sent changes |
| `move` | `place` | its place in the list, the first is 1 |

### Pages, results and the update

`POST /api/page`, large, with `action`:

| `action` | Body | It does |
|---|---|---|
| `save` | `page`: `{ id, name, icon, hidden, blocks }` | saves one, or makes one when it has no `id`. Answers the `page` |
| `reset` | `id` | puts a page back to how it came; removes one of the user's |
| `order` | `order`: list of ids | the order of the side bar |

`POST /api/result`, with `action`:

| `action` | Body | It does |
|---|---|---|
| `remove` | `id` | removes one version of a result |

There is no route that adds a result: the server takes no path and no file. `fdeck result add` does it.

`POST /api/update`, with `action`:

| `action` | Body | It does |
|---|---|---|
| `check` | | asks the npm registry now |
| `apply` | | installs the version that was found, and starts the daemon again. `{ ok, version, error, restarting }`. The body cannot name a version |

`POST /api/account`, with `action`. See [Your account](account.md):

| `action` | Body | It does |
|---|---|---|
| `login` | `screen` (`login`, `signup`), `provider` (`google`, `github`, `email`), `how` (`browser`, `code`), all optional | opens the browser, or gets a code. Answers `{ ok, url, page, code }` at once: the board says how it ends. Takes the place of a sign-in that was going |
| `cancel` | | ends the sign-in that is going |
| `logout` | | forgets the session here and tells the server. `told` is whether it heard |
| `refresh` | | asks what the account says now |
| `revoke` | `device` | signs out another computer |

`code` in an error says why: `usage` (`400`), `closed` (no accounts yet), `already`, `out`, `ended` (`409`), `offline`, `server`,
`refused` (`502`).

### What waits on the user

| Route | Body | It does |
|---|---|---|
| `POST /api/snooze` | `id`, `mode` (`1h`, `tomorrow`, `monday`, `change`, or `null` to wake it) | |
| `POST /api/pin` | `id`, `pinned` | |
| `POST /api/drop` | `id`, `dropped` | retires a roadmap in Flightdeck only, or brings it back |
| `POST /api/question` | `id` of a session | the question Claude is waiting on: `{ ask, questions }` |
| `POST /api/answer` | `ask`, `answers` | Gives the answer to Claude through the hook that waits for it |
| `POST /api/ask` | `session`, `questions` | At most 40 KB. For Flightdeck's own hook: left open until the user answers |

### Opening and closing

| Route | Body | It does |
|---|---|---|
| `POST /api/open` | `id` of a session or a task | asks the Claude app to open the session |
| `POST /api/ship` | `roadmap`, `step` | opens a new Claude session with the next step written and **not sent**. The step and the command are worked out again here: the body only chooses |
| `POST /api/show` | `task` or `roadmap`, or neither | the Mac app's window goes there |
| `POST /api/close` | `id` or `repo`, `dryRun`, `plan` | removes what a finished task, or a whole repo, left behind. A dry run answers the plan with its fingerprint; a run needs that fingerprint in `plan`, and removes nothing when the plan is another one now (`changed: true`) |

### Settings

| Route | Body | It does |
|---|---|---|
| `POST /api/settings` | `version`, `patch` | `patch` is a part of the [settings](settings.md). `409` when the file changed since `version` |
| `POST /api/daemon/restart` | | starts the daemon again once it has answered |

## Events

`GET /api/events` is a stream of server-sent events. They say that something changed, not what: read again.

| Event | Data | When |
|---|---|---|
| `hello` | `boot`, `version` | on connecting. Another `boot` than the page's means that the daemon started again: reload |
| `board` | `version` | the board changed |
| `session` | a session | one changed its state. `state: "gone"` when it left |
| `settings` | `version` | the settings changed |
| `notify`, `show` | | only for Flightdeck.app |

## Files and frames

- `/files/` gives each type its fixed `Content-Type`, with `nosniff`. An SVG comes with a policy that lets it run nothing.
  A page runs its own scripts in a sandbox, with an origin of its own and no network. What the app cannot show is always a
  download.
- `/frame/` puts a plugin's code and styles in one page with the same kind of sandbox. It can only talk to the app with
  [`flightdeck`](plugins.md#indexjs).
