# 0004. Flightdeck is local only: no telemetry, no runtime dependencies, one user

- Date: 2026-11-28
- Status: accepted
- Amended: 2026-12-01, for 0.2.0: Flightdeck.app replaces the menu-bar helper.
- Amended: 2026-12-23: Linux and Windows too ([0011](0011-one-app-on-three-systems.md)), and one daily question to the npm registry ([0014](0014-one-daily-question-about-new-versions.md)).
- Amended: 2026-12-23: an account, only for who signs in, and off until there is a server for it ([0017](0017-an-account-is-optional-and-says-nothing-of-the-work.md)).
- Applies to: flightdeck

## Context
Flightdeck reads every roadmap and session on a machine, and its app can delete files. It has to be small enough to
read and to install with one command.

In 0.1.0 the only native part was a menu-bar helper. The board opened in a browser window, and notifications did not
carry Flightdeck's name or lead back to it.

## Decision
- No telemetry. The network is used only through the user's own tools: `gh`, and git when a close deletes a remote
  branch. Both `gh` and localci are optional, and without them their data is unknown.
- No runtime npm dependencies: Node 24 or newer and its built-in modules. The only native part is Flightdeck.app (a
  WKWebView window on the board, the menu-bar item and the notifications), shipped with its source and built from it.
- Flightdeck.app uses no network beyond loopback: it talks to Flightdeck's own server, and a web link the user follows
  goes to their browser.
- The permission to notify is the user's: macOS asks them, and when it is off the app says so and sends nothing.
- The app is a web app served on the loopback address to the same macOS user only. Every request passes one check
  before routing, and no answer allows another site to read or frame it.
- The server writes nothing outside the data folder except what a close removes. Hooks are installed only by
  `fdeck install` in a terminal, because it edits other tools' settings. The same command, in a terminal, is the only
  thing that writes to an Applications folder, and it replaces or removes only an app with Flightdeck's bundle id.

## Consequences
- The package installs only on macOS, and the app needs macOS 13 or later.
- The app is ad hoc signed and not notarized.
- Without `fdeck install` there is no app, no menu-bar item and no notifications.
- Outside the data folder, macOS keeps the app's window position, web storage and delivered notifications.

## Enforcement
- Invariants in `.claude/review.md`.
- `test/server.test.mjs` (requests, headers, address).
- `test/native.test.mjs`: "the committed app was built from the source next to it".
- `test/app.test.mjs`: how the daemon launches the app, and that `fdeck install` replaces and removes only its own
  bundle.
- No test covers the app's network use or the notification permission: the invariants in `.claude/review.md` do, by
  reading the diff.
