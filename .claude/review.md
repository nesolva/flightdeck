# Review rules: flightdeck

## Invariants (a violation is at least high)
- Nothing writes to a roadmap file, a task file or another app's session records. Unreadable data is unknown, never a guess
  ([decision 0001](../docs/decisions/0001-roadmaps-are-the-source-of-truth.md)).
- A hook prints nothing, exits 0 whatever it is given, and stores or logs no prompt, response, tool input or command
  text. It opens no database
  ([decision 0002](../docs/decisions/0002-hooks-are-silent-and-store-no-text.md)).
- The one exception is the `ask` hook: it may print only an answer the user gave in the app, built from the question
  it received, and it stores and logs no text of it. Any other hook that prints is a violation
  ([decision 0006](../docs/decisions/0006-one-hook-may-print-the-answer-the-user-gave.md)).
- A close removes only what its plan listed, only under `roots` from `config.json`, and never a main checkout, except
  that of a main checkout, and of a worktree that stays, the build that git ignores goes, and only without a session
  open there. A sweep removes a branch only when it is merged (in the default branch, or a merged pull request holds its
  tip), never one that a row not closed, a release line not merged or an open pull request merges into. A check
  that cannot be answered keeps the item. New deletions get a guard, a reason and a test
  ([decision 0003](../docs/decisions/0003-closing-removes-only-what-was-shown-and-is-safe-elsewhere.md)).
- No runtime npm dependency, no telemetry, and no network access except through `gh` and git, and one question a day to
  the npm registry that says nothing about the user
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md),
  [0014](../docs/decisions/0014-one-daily-question-about-new-versions.md)), and, for a user who signed in, the accounts
  server. Loopback is not network access:
  Flightdeck.app, the only native part, reaches Flightdeck's own server there and nothing else, and a web link the user
  follows goes to their browser.
- Only `fdeck install`, run in a terminal, writes to an Applications folder, and it replaces or removes only a bundle
  with Flightdeck's id. The permission to notify is the user's: nothing grants it for them or works around its absence
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md)).
- Every request passes the server's one check before routing and before its body is read; the server listens on
  loopback only, sends no CORS header and is never framed. Only plugin frames and page results may be framed, by the app
  alone, in a sandbox without `allow-same-origin` and with no network
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md),
  [0013](../docs/decisions/0013-everything-on-a-page-is-a-block-and-a-plugin-runs-apart.md)).
- Everything works without an account, and nothing of Flightdeck is held back for want of one. Only `src/account/client.mjs`
  talks to the accounts server, at the one address it is built with, and only for who signs in; what it sends is the list in
  `docs/account.md`, never a roadmap, a path, a title or a count of them. No password is typed in Flightdeck. The session
  stays in `account.json`, is sent only to the server that gave it, and is in no answer, log, argument or message. An
  autopilot run and the MCP server cannot sign in or out. A change to how a session is kept or dropped goes through its model
  ([decision 0017](../docs/decisions/0017-an-account-is-optional-and-says-nothing-of-the-work.md)).
- External programs run with an argument array, never through a shell or a built script string.
- Flightdeck's own roadmaps are the user's data: a reindex or a migration never drops them, and each change says who made it
  ([decision 0010](../docs/decisions/0010-flightdeck-has-roadmaps-of-its-own.md)).
- Autopilot is off until the user turns it on in a roadmap. Nothing an agent, a run or the MCP server can call turns it on
  for them, no setting skips every permission, the prompt carries no text of a task, and a run never pushes or merges on its
  own ([decision 0012](../docs/decisions/0012-autopilot-is-turned-on-by-the-user-and-bounded.md)). A change to when a run
  starts, ends or is stopped, or to the daemon's lock, goes through its [model](../docs/models/README.md) first.
- What a session does is read from its tool's own files: only step names, the last tool and the name of its file, kept in
  memory. To count tokens, only the numbers, the model, the time and the id of each answer. Never a prompt, an answer, a
  command or its output.
- The recap is counted when the user asks, stays on the machine, and names no project until they say so. What cannot be
  known is `null`, never 0 ([decision 0016](../docs/decisions/0016-a-week-in-numbers-is-counted-here-and-shared-by-the-user.md)).
- An update installs only the version found here, and only when the user asks.
- Agent-facing output keeps the contract in `docs/agents.md`
  ([decision 0005](../docs/decisions/0005-the-cli-is-the-agents-interface.md)).
- Closed and parked row statuses are defined once, in the parser; a replaced roadmap is never in flight, a never-started
  one is `idle`, a gated row with no live session waits on the user, and a row closes on its pull request only when
  that is known to be on the default branch
  ([decision 0007](../docs/decisions/0007-a-roadmap-says-where-it-stands-without-guessing.md)).
- Pull requests are fetched per repo only for configured projects, and what `gh` could not answer is `null`, never `[]`
  ([decision 0008](../docs/decisions/0008-a-project-is-a-configured-set-of-repos.md)).
- The next step is computed only for `Plan: local` roadmaps and never sent: `POST /api/ship` recomputes it, builds the
  link from the fixed `/gutix:ship <step> <path>` template and indexed values only, and opens Claude with it unsent. It
  never counts in «Te esperan» or notifies, and the board's JSON has no path or command
  ([decision 0009](../docs/decisions/0009-the-next-step-is-written-never-sent.md)).
- A new command, tool, route, action, block, setting or environment variable is documented in `docs/` in the same change;
  `test/docs.test.mjs` fails when it is not.
- Every text of the app is inside `tr`, with its English in `src/ui/words-en.js`
  ([0015](../docs/decisions/0015-the-app-speaks-english-and-spanish-from-one-dictionary.md)). What a person or an agent wrote is not translated.
- Fixtures, tests, docs and screenshots use synthetic data: no real project, path, host or person.

## Human-read paths (read line by line before merge)
- `src/cleanup/**`: what a close deletes
- `src/hooks/**`: what runs inside agent sessions and edits other tools' settings
- `src/server/**`: the local server's checks, and what may be framed
- `src/daemon/autopilot.mjs`: what runs with nobody watching
- `src/platform/update.mjs`: what installs a new version

## Where the design lives
- `README.md`, `docs/`, `docs/decisions/`, `docs/design/IDENTITY.md` (with `tokens.css` and `brand/`)
