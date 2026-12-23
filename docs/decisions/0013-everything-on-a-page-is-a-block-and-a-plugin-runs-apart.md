# 0013. Everything on a page is a block, and a plugin runs apart from the app

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
People follow different things, and want to arrange the app and to add what is missing. Code of a user, or one they were
given, must not reach a server that can delete branches. The same goes for a page or an SVG that an agent made and shows as
a result.

## Decision
- A page is a list of blocks. Flightdeck's own blocks and the user's go on a page in the same way, with a size, a title and
  options, from the app or `fdeck page`.
- A plugin is a folder of plain files. It runs in an `iframe` with `sandbox="allow-scripts"` and no `allow-same-origin`:
  an origin of its own, no network, no token. It is given what the board knows, with no path, and can ask the app only to
  show a task or a roadmap and to change its height.
- Result files are served by id with a fixed type for each extension. An SVG can run nothing. A page runs in the same kind of
  sandbox. What cannot be shown is a download.
- The app itself is still never framed. Only `/frame/<plugin>` and page results allow framing, and only by the app.

## Options considered
- Plugins as modules in the app's own page: simpler to write, but any of them could close tasks or read the token.

## Consequences
- A plugin cannot act, or load a library from the web. Actions could come later, each asked of the user.

## Enforcement
- Invariants in `.claude/review.md`.
- `test/own-api.test.mjs` (plugins, results), `test/pages.spec.mjs`.
