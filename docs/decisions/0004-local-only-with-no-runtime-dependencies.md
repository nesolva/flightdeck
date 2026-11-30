# 0004. Flightdeck is local only: no telemetry, no runtime dependencies, one user

- Date: 2026-11-28
- Status: accepted
- Applies to: flightdeck

## Context
Flightdeck reads every roadmap and session on a machine, and its app can delete files. It has to be small enough to
read and to install with one command.

## Decision
- No telemetry. The network is used only through the user's own tools: `gh`, and git when a close deletes a remote
  branch. Both `gh` and localci are optional, and without them their data is unknown.
- No runtime npm dependencies: Node 24 or newer and its built-in modules. The one native part is the macOS menu-bar
  helper, shipped with its source and built from it.
- The app is a web app served on the loopback address to the same macOS user only. Every request passes one check
  before routing, and no answer allows another site to read or frame it.
- The server writes nothing outside the data folder except what a close removes. Hooks are installed only by
  `fdeck install` in a terminal, because it edits other tools' settings.

## Consequences
- The package installs only on macOS.
- The helper is ad hoc signed and not notarized.

## Enforcement
- Invariants in `.claude/review.md`.
- `test/server.test.mjs` (requests, headers, address) and `test/native.test.mjs`: "the committed menu-bar helper was
  built from the source next to it".
