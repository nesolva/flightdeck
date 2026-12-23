# 0011. The same app on macOS, Linux and Windows

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
Flightdeck installed only on macOS. The people who follow agents are on Linux and Windows too.

## Decision
- What depends on the system is in `src/platform/`, `src/daemon/service.mjs` and `src/server/peer.mjs`, with the system as
  an argument so that each can be tested anywhere.
- The daemon runs from logon as a LaunchAgent, a systemd user service, or an entry in the user's Run key. None needs
  administrator rights.
- The check that a connection comes from the same user is kept on all three: `lsof`, `/proc/net/tcp`, and the owner of the
  process on Windows. What cannot be answered is refused.
- Only macOS has a native app. Elsewhere the board opens in the browser, which can install it as an app, and notifications
  go through `notify-send` or Windows' own.
- No shell anywhere: links are opened with argument arrays, and on Windows only `.exe` programs are run.

## Consequences
- The menu-bar counter, and answering a notification from itself, are only on macOS.
- Continuous integration runs the unit tests on the three systems.

## Enforcement
- `test/platform.test.mjs`, `test/server.test.mjs`, `.github/workflows/ci.yml`.
