# 0014. One daily question about new versions, and an update only when the user says

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
People who don't use a terminal never learn of a new version. Flightdeck had no network access of its own
([0004](0004-local-only-with-no-runtime-dependencies.md)).

## Decision
- Once a day the daemon asks the npm registry which is the last version of `@nesolva/flightdeck`. The request carries nothing
  about the user or the machine. `updates.check false` stops it.
- The app shows a card. Nothing is installed until the user presses **Actualizar** or runs `fdeck update`.
- It installs the version that was found here, as a plain `x.y.z`: the request that applies it names none. It uses the npm
  prefix this copy is in, with no shell and no `sudo`. A git checkout only moves forward, and only with no changes in it.
- When it fails it says why, with the command to run by hand.

## Consequences
- An update is as trustworthy as the npm account that publishes. It is what installing it was.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/own-api.test.mjs` (update), `test/pages.spec.mjs`.
