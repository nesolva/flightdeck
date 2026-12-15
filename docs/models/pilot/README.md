# Pilot: model of the autopilot lock and reconciliation

A TLA+ model of how the autopilot keeps two sessions from doing the same step or the same task. It checks the protocol, not the code (nothing in `src/` implements it yet), and it is not run in CI. Read it before changing the start, reconcile or resume logic; the header of `Pilot.tla` lists the function each action stands for.

## The protocol

- **Lock.** A start first reserves a row in `pilot_runs` (`claimed`), then runs `claude --bg`, then saves the session id (`running`). A partial unique index on active rows allows one active row per step of a roadmap and one per (roadmap, task). The `INSERT` is the lock.
- **Reconcile**, at daemon start and every loop: a `claimed` row with no id looks for its mark in the session list and is failed after 60 s without one; a `running` row whose session is not alive is resumed; a session with a mark and no active row is stopped; a row whose turn ended is closed.
- **Resume** = `claude stop`, check the session is not alive, `claude --bg --resume`. Resuming a live session starts a copy (observed), so the check matters.

Actors: up to two daemons, two `fdeck pilot worker` calls (the dispatch session calling twice), the user starting the same step by hand in the app, and `claude --bg`, which can fail, not answer, create its session late, or stop one on its own.

## Run it

TLC 2.19 (`tla2tools.jar` v1.7.4) and Java 21:

```bash
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers 2 -config Pilot.cfg Pilot.tla
```

Each `.cfg` is one variant, run from this folder. The first line says what it should do.

| Config | What it checks | Expected |
| --- | --- | --- |
| `Pilot` | start path with the proposed changes below: 2 daemons, 2 worker calls, 1 step, 2 tasks, 3 runs | holds (24 min, 76.5 M states) |
| `PilotResume` | resume path with the proposed row claim: 2 daemons, 2 runs | holds (11 min, 65.9 M states) |
| `PilotLive` | with late sessions: a session without an active row is always stopped, a reservation never stays `claimed` | holds |
| `PilotOneDaemon` | the contracts as written, one daemon, no worker calls, resume included | holds |
| `PilotNoIndex` | `Pilot` without the unique index | fails: two active rows for one key |
| `PilotNoCheck` | `PilotResume` without the "not alive" check | fails: two processes of one session |
| `PilotLiveNoReap`, `PilotLiveNoTimeout` | `PilotLive` without the reap, without the 60 s timeout | fails |
| `PilotAsWritten` | the contracts as written, start path | fails: slow start, see 1 |
| `PilotResumeAsWritten` | the contracts as written (start timeout aside), resume path | fails: see 2 |
| `PilotOneDaemonCli` | `PilotOneDaemon` plus one worker call that can be slow | fails: see 1 |
| `PilotLate` | `Pilot` with a start that gives up and creates its session late | fails: see 3 |
| `PilotUser` | the user starts the step by hand | fails: see 4 |

Counterexamples are short (5 to 14 states) because TLC is breadth-first.

## What the model says

1. **A slow start can double a step or a task.** A starter reserves a row and its `claude --bg` call takes longer than the 60 s. A second actor (a daemon reconciling while a worker call is in flight, or a second daemon) fails the row, the key is free, a new run starts, then the slow call returns with a live session: two sessions on one key. With one daemon and no worker calls it cannot happen (`PilotOneDaemon`). *Change:* the start call has its own timeout, shorter than 60 s, and the caller kills it; a call that returns after the deadline is treated as lost.
2. **Resume is not covered by the lock.** Two daemons read a `running` row whose session is dead, both stop, both check "not alive" (true for both), both resume: two processes of one session. The check only helps a single actor. *Change:* claim the row before stopping: `UPDATE ... SET state = 'resuming', version = version + 1 WHERE id = ? AND state = 'running' AND version = <read>`; only the daemon that changed one row goes on, and `resuming` is an active state, so no other step closes or restarts the row meanwhile. After the resume, back to `running`. A `resuming` row that did not come back in 60 s returns to `running`. The resume call has its own deadline, as in 1. Keep the "not alive" check: with the claim it still guards a `stop` that does not take effect (`PilotNoCheck`).
3. **A start that never answered may still create its session later** (`PilotLate`). If it can, no rule can keep two sessions from running for one key for a moment; what holds is that the later session has no active row and is stopped on the next pass, and that a row never stays reserved (`PilotLive`). The proposed protocol assumes it cannot, and that has to be tested against the real `claude` before the engine is built on it: kill a `claude --bg` mid-call, wait, list sessions.
4. **The user starting the same step by hand cannot be excluded** (`PilotUser`). The autopilot can refuse to start a step when it sees a session of the user's, and does, but the user can start one a second later. The model returns the shortest order: start, then the user's session. If that overlap must not happen, it needs a rule outside the lock: when a session that is not the autopilot's runs the same step, the autopilot stops its own and hands the row back.

## Bounds and what is left out

Two daemons, two worker calls (one in `PilotOneDaemonCli`), one step, two tasks; at most 3 runs, one crash or Mac restart, one hung start, one session stopped by `claude` itself, 60 s as a single tick. The row version is kept modulo 4.

Start and resume are checked in separate runs to keep each below 100 M states, so an order that mixes a start of a new run with a resume of another row of the same key is covered only as far as one config reaches. Left out: the user-facing states (`asking`, `asleep`, `handed`), the retries of the decision, usage and machine limits, pull requests and CI, a worker call killed half way (for the rows it is a daemon crash: claimed, no session). Symmetry reduction is on for the safety runs and off for the liveness runs.

TLC's own optimistic estimate that a fingerprint collision hid a state is 0.14 % for `Pilot` and 0.08 % for `PilotResume` (below 0.002 % for the others).
