# Review rules: flightdeck

## Invariants (a violation is at least high)
- Nothing writes to a roadmap, a task file or another app's session records. Unreadable data is unknown, never a guess
  ([decision 0001](../docs/decisions/0001-roadmaps-are-the-source-of-truth.md)).
- A hook prints nothing, exits 0 whatever it is given, and stores or logs no prompt, response, tool input or command
  text. It opens no database. The `usage` status-line command keeps only two percentages, two reset times and the
  time of the reading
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
- No runtime npm dependency, no telemetry, and no network access except through `gh` and git
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md)). Loopback is not network access:
  Flightdeck.app, the only native part, reaches Flightdeck's own server there and nothing else, and a web link the user
  follows goes to their browser.
- Only `fdeck install`, run in a terminal, writes to an Applications folder, and it replaces or removes only a bundle
  with Flightdeck's id. The permission to notify is the user's: nothing grants it for them or works around its absence
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md)).
- Every request passes the server's one check before routing and before its body is read; the server listens on
  loopback only, sends no CORS header and is never framed
  ([decision 0004](../docs/decisions/0004-local-only-with-no-runtime-dependencies.md)).
- External programs run with an argument array, never through a shell or a built script string.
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
- Fixtures, tests, docs and screenshots use synthetic data: no real project, path, host or person.

## Human-read paths (read line by line before merge)
- `src/cleanup/**`: what a close deletes
- `src/hooks/**`: what runs inside agent sessions and edits other tools' settings
- `src/server/**`: the local server's checks

## Where the design lives
- `README.md`, `docs/agents.md`, `docs/decisions/`, `docs/design/IDENTITY.md` (with `tokens.css` and `brand/`)
