# 0017. An account is optional, and says nothing of the work

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
Plans, teams and anything shared between computers need to know who the user is. Flightdeck had no account and no server
([0004](0004-local-only-with-no-runtime-dependencies.md)), and that is a reason people trust it.

## Decision
- Everything Flightdeck does works signed out. The plan is shown, and nothing is locked by it.
- The user signs in and up in their browser, on the page of the accounts server: OAuth's authorization code with PKCE, back to
  a listener on `127.0.0.1` that lives for one sign-in. Where there is no browser, a code is entered from another device. No
  password is ever typed in Flightdeck, and it never uses the user's Claude or Codex sign-in.
- The server gives one opaque session for each computer. It is kept in a file only the user can read, is sent only to the
  server that gave it, and can be ended from any other computer. Signing out forgets it here first, whether the server
  answers or not.
- Only `src/account/client.mjs` talks to that server. What it sends is written in [Your account](../account.md): the user's
  work is never in it.
- The address is built in, and is empty until there is a server. Until then the app shows nothing of accounts and asks nobody.
- The server is not here. [What it has to answer](../cloud-api.md) is, with a stand-in for tests.

## Consequences
- What is sent can be read in this repository, by anyone.
- With the server down, the app goes on with what it knew of the account.
- Something that sends the user's work, such as keeping computers in step, needs a decision of its own.
- No system keychain: a program of the same user can read the session, as it can the ones of `gh` and npm.

## Enforcement
- Invariant in `.claude/review.md`; the model in `docs/models/account`.
- `test/account.test.mjs`, `test/account.spec.mjs`.
