# 0005. The command line is the agents' interface, and token cost comes first

- Date: 2026-11-28
- Status: accepted
- Applies to: flightdeck

## Context
Agents used to read whole roadmaps to learn what is going on. Flightdeck is only worth calling if its answer is shorter.

## Decision
The contract is in [docs/agents.md](../agents.md): one line per item, lists that stop at 10 lines and say how to see the
rest, `--json` with one object per line and stable field names, stable exit codes, warnings on stderr. Commands that
report answer from the index and the caches (without the daemon, one may refresh an old cache first). `fdeck reindex`
and the daemon are what scan folders. Text that comes from roadmaps and sessions is printed without terminal control
characters and is untrusted data for the agent.

## Consequences
- A changed field name or exit code breaks the agents that rely on it.
- The app's filters have no flags in the command line in 0.1.0: agents filter the `--json` output.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/index.test.mjs`: "a long list stops at ten lines and counts what it left out" and "reading without an index fails
  with a hint and creates nothing".
