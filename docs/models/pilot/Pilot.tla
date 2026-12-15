---------------------------- MODULE Pilot ----------------------------
(***************************************************************************)
(* Autopilot lock and reconciliation protocol: the labels A3 (resume), A7  *)
(* (the reservation lock) and A8 (reconcile) are those of the autopilot    *)
(* plan. It checks the protocol, not the code.                             *)
(*                                                                         *)
(* Run: one `pilot_runs` row per attempt to start a step or a worker.      *)
(*   rstate: none | claimed | running | resuming | ended | failed          *)
(*   Active = claimed, running, resuming (the other active states of A7 -- *)
(*   asking, asleep, handed -- are user-facing reasons and are left out;    *)
(*   `resuming` is proposed, see ResumeClaim).                              *)
(*   Keys: the single step of the roadmap (StepKey) and one per task.      *)
(* Session: a `claude --bg` session named after the run (the A5 mark). The *)
(*   number of live processes of a session is procs[r]; 2 = a duplicate.   *)
(*                                                                         *)
(* Actions and the code they stand for (T-02, T-03, T-06, T-07):           *)
(*   Decide      decide(): sees no active row for the key (a read)         *)
(*   Insert      INSERT into pilot_runs; the partial unique index (A7)     *)
(*   StartOk / StartHang / StartFail                                       *)
(*               runner.start(): `claude --bg`; HANG = the call timed out  *)
(*               and the id is lost, the session may still appear later    *)
(*   SaveId      UPDATE bg_id, state = running                             *)
(*   ReconFound / ReconTimeout / MarkEnded / Reap                          *)
(*               the three clauses of A8 (mark found, 60 s timeout, turn   *)
(*               ended, session with mark and no active row is stopped)    *)
(*   ResumeBegin / ResumeClaim / ResumeStop / ResumeCheck / ResumeStart    *)
(*               A8 "running whose session is not alive" + A3 resume():    *)
(*               stop, check with list() that it is not alive, resume      *)
(*   Crash / Restart / MacReboot   the daemon dies at any point           *)
(*   Tick        the 60 s of A8, as Grace ticks (one clock for all)       *)
(*   SelfStop / TurnDone / Materialise / Drop   what `claude` does on its  *)
(*               own                                                       *)
(*   UserStart / UserEnd   the user starts the same step by hand in the app   *)
(*                                                                         *)
(* Left out: a `fdeck pilot worker` killed half way (it is a daemon crash  *)
(* for the rows: claimed, no session), asking/asleep/handed, A13 retries, usage and machine limits,  *)
(* the decision (A10 to A14), PRs and CI. Bounds: see the .cfg files.      *)
(* Last compared with: flightdeck 0.7.0 (3ba415d), A3, A7, A8 as written   *)
(* on 2026-12-15 (no code exists yet: the autopilot is not built).         *)
(***************************************************************************)
EXTENDS Naturals, TLC

\* `version` of a row is only compared for equality with what a daemon read, so
\* it is kept modulo 4: a daemon would need 4 changes between its read and its
\* claim to be fooled, more than the bounds allow.

CONSTANTS Daemons, Clis, StepKey, WorkerKeys, None,
          MaxRuns, Grace, MaxCrashes, MaxHangs, MaxSelfStops,
          UseIndex,    \* A7: partial unique index on active rows
          UseCheck,    \* A3: "check with list() that it is not alive"
          ResumeCAS,   \* proposed: compare-and-swap on the row before a resume
          LateStart,   \* a hung `claude --bg` may still create the session later
          StartBound,  \* proposed: the start call has a timeout shorter than the A8
                       \* 60 s, and the call is killed when it expires
          UserCase,    \* the user can start the same step by hand in the app
          CanResume,   \* resume() is part of the run (kept apart to keep the runs small)
          UseReap,     \* A8: a session with a mark and no active row is stopped
          UseTimeout   \* A8: claimed without bg_id and no mark after 60 s -> failed

Starters == Daemons \cup Clis
Keys     == {StepKey} \cup WorkerKeys
Runs     == 1..MaxRuns
Targets(s) == IF s \in Clis THEN WorkerKeys ELSE Keys
Min(a, b) == IF a < b THEN a ELSE b

VARIABLES rkey, rstate, age, procs, spawn, turnDone, tok,
          sage,   \* time since this starter claimed a resume (its own clock)
          pc, ctx, seen, up, nextRun,
          crashes, hangs, selfstops, userLive, userSeen
vars == <<rkey, rstate, age, procs, spawn, turnDone, tok, sage,
          pc, ctx, seen, up, nextRun,
          crashes, hangs, selfstops, userLive, userSeen>>

Active(r)    == rstate[r] \in {"claimed", "resuming", "running"}
ActiveFor(k) == \E r \in Runs : rkey[r] = k /\ Active(r)
Working(r)   == procs[r] > 0 /\ ~turnDone[r]
Orphan(r)    == procs[r] > 0 /\ rstate[r] \in {"ended", "failed"}

Init ==
  /\ rkey = [r \in Runs |-> None]
  /\ rstate = [r \in Runs |-> "none"]
  /\ age = [r \in Runs |-> 0]
  /\ procs = [r \in Runs |-> 0]
  /\ spawn = [r \in Runs |-> FALSE]
  /\ turnDone = [r \in Runs |-> FALSE]
  /\ tok = [r \in Runs |-> 0]
  /\ sage = [s \in Starters |-> 0]
  /\ pc = [s \in Starters |-> "idle"]
  /\ ctx = [s \in Starters |-> None]
  /\ seen = [s \in Starters |-> 0]
  /\ up = [s \in Starters |-> TRUE]
  /\ nextRun = 1
  /\ crashes = 0 /\ hangs = 0 /\ selfstops = 0
  /\ userLive = FALSE /\ userSeen = FALSE

\* A starter ends its path: a daemon goes back to its loop, a CLI exits.
Finish(s) ==
  /\ pc' = [pc EXCEPT ![s] = "idle"]
  /\ ctx' = [ctx EXCEPT ![s] = None]
  /\ up' = IF s \in Clis THEN [up EXCEPT ![s] = FALSE] ELSE up

\* ---------------------------------------------------------------- start
\* decide(): a read. Nothing is held between this and Insert.
Decide(s, k) ==
  /\ up[s] /\ pc[s] = "idle"
  /\ k \in Targets(s)
  /\ nextRun <= MaxRuns
  /\ ~ActiveFor(k)
  /\ (k = StepKey /\ UserCase) => ~userLive        \* A11 ship-running
  /\ pc' = [pc EXCEPT ![s] = "decided"]
  /\ ctx' = [ctx EXCEPT ![s] = k]
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* The INSERT is the lock (A7). With UseIndex a second active row for the
\* same key is refused; without it the INSERT always succeeds.
Insert(s) ==
  /\ up[s] /\ pc[s] = "decided"
  /\ IF (UseIndex /\ ActiveFor(ctx[s])) \/ nextRun > MaxRuns
       THEN /\ Finish(s)
            /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, seen,
                           nextRun, crashes, hangs, selfstops, userLive, userSeen>>
       ELSE /\ rkey' = [rkey EXCEPT ![nextRun] = ctx[s]]
            /\ rstate' = [rstate EXCEPT ![nextRun] = "claimed"]
            /\ nextRun' = nextRun + 1
            /\ pc' = [pc EXCEPT ![s] = "claimed"]
            /\ ctx' = [ctx EXCEPT ![s] = nextRun]
            /\ UNCHANGED <<sage, age, procs, spawn, turnDone, tok, seen, up,
                           crashes, hangs, selfstops, userLive, userSeen>>

\* runner.start(), answered: the session exists and the id is in hand.
StartOk(s) ==
  /\ up[s] /\ pc[s] = "claimed"
  /\ (StartBound => age[ctx[s]] < Grace)
  /\ procs' = [procs EXCEPT ![ctx[s]] = 1]
  /\ pc' = [pc EXCEPT ![s] = "started"]
  /\ UNCHANGED <<sage, rkey, rstate, age, spawn, turnDone, tok, ctx, seen, up, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* runner.start() that does not answer (dependency down): the id is lost;
\* with LateStart the session may still appear later (Materialise).
StartHang(s) ==
  /\ up[s] /\ pc[s] = "claimed"
  /\ hangs < MaxHangs
  /\ hangs' = hangs + 1
  /\ spawn' = [spawn EXCEPT ![ctx[s]] = LateStart]
  /\ Finish(s)
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, turnDone, tok, seen, nextRun,
                 crashes, selfstops, userLive, userSeen>>

\* runner.start() fails with a closed error (not-trusted, no-claude, failed).
StartFail(s) ==
  /\ up[s] /\ pc[s] = "claimed"
  /\ rstate' = [rstate EXCEPT ![ctx[s]] = IF rstate[ctx[s]] = "claimed" THEN "failed" ELSE rstate[ctx[s]]]
  /\ Finish(s)
  /\ UNCHANGED <<sage, rkey, age, procs, spawn, turnDone, tok, seen, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* UPDATE bg_id, state = running. Matches nothing if the row is no longer claimed.
SaveId(s) ==
  /\ up[s] /\ pc[s] = "started"
  /\ rstate' = [rstate EXCEPT ![ctx[s]] = IF rstate[ctx[s]] = "claimed" THEN "running" ELSE rstate[ctx[s]]]
  /\ Finish(s)
  /\ UNCHANGED <<sage, rkey, age, procs, spawn, turnDone, tok, seen, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* ---------------------------------------------------------- reconcile (A8)
\* claimed without bg_id and the mark is in list(): save the id. A `resuming`
\* row (proposed) whose resume was left half done, with the session alive.
ReconFound(d, r) ==
  /\ d \in Daemons /\ up[d] /\ pc[d] = "idle"
  /\ procs[r] > 0
  /\ \/ rstate[r] = "claimed"
     \/ rstate[r] = "resuming" /\ age[r] >= Grace
  /\ rstate' = [rstate EXCEPT ![r] = "running"]
  /\ tok' = [tok EXCEPT ![r] = (tok[r] + 1) % 4]
  /\ UNCHANGED <<sage, rkey, age, procs, spawn, turnDone, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* claimed without bg_id, no mark in list() after the 60 s: failed. A `resuming`
\* row (proposed) that did not come back in time: running again, resumable.
ReconTimeout(d, r) ==
  /\ (UseTimeout \/ rstate[r] = "resuming")
  /\ d \in Daemons /\ up[d] /\ pc[d] = "idle"
  /\ rstate[r] \in {"claimed", "resuming"} /\ procs[r] = 0 /\ age[r] >= Grace
  /\ rstate' = [rstate EXCEPT ![r] = IF rstate[r] = "claimed" THEN "failed" ELSE "running"]
  /\ tok' = [tok EXCEPT ![r] = (tok[r] + 1) % 4]
  /\ UNCHANGED <<sage, rkey, age, procs, spawn, turnDone, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* a step whose turn ended closes its row.
MarkEnded(d, r) ==
  /\ d \in Daemons /\ up[d] /\ pc[d] = "idle"
  /\ rstate[r] = "running" /\ turnDone[r]
  /\ rstate' = [rstate EXCEPT ![r] = "ended"]
  /\ tok' = [tok EXCEPT ![r] = (tok[r] + 1) % 4]
  /\ UNCHANGED <<sage, rkey, age, procs, spawn, turnDone, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* a session with a mark and no active row is stopped.
Reap(d, r) ==
  /\ UseReap
  /\ d \in Daemons /\ up[d] /\ pc[d] = "idle"
  /\ Orphan(r)
  /\ procs' = [procs EXCEPT ![r] = 0]
  /\ UNCHANGED <<sage, rkey, rstate, age, spawn, turnDone, tok, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* ------------------------------------------------- resume (A8 clause 2, A3)
\* Two reasons to call resume() on a row that is still `running`, both read
\* without holding anything: its session is not alive (the Mac restarted, A8),
\* or its turn ended and it must be nudged with a fixed text (A13).
ResumeBegin(d, r) ==
  /\ CanResume
  /\ d \in Daemons /\ up[d] /\ pc[d] = "idle"
  /\ rstate[r] = "running"
  /\ (~turnDone[r] /\ procs[r] = 0) \/ (turnDone[r] /\ procs[r] > 0)
  /\ pc' = [pc EXCEPT ![d] = IF ResumeCAS THEN "rclaim" ELSE "rstop"]
  /\ ctx' = [ctx EXCEPT ![d] = r]
  /\ seen' = [seen EXCEPT ![d] = tok[r]]
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, up, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* Proposed: UPDATE pilot_runs SET state = 'resuming', version = version + 1
\* WHERE id = ? AND state = 'running' AND version = <seen>. Only the daemon that
\* changed one row goes on, and no other step touches the row while it resumes.
ResumeClaim(d) ==
  /\ up[d] /\ pc[d] = "rclaim"
  /\ IF rstate[ctx[d]] = "running" /\ tok[ctx[d]] = seen[d]
       THEN /\ rstate' = [rstate EXCEPT ![ctx[d]] = "resuming"]
            /\ tok' = [tok EXCEPT ![ctx[d]] = (tok[ctx[d]] + 1) % 4]
            /\ age' = [age EXCEPT ![ctx[d]] = 0]
            /\ pc' = [pc EXCEPT ![d] = "rstop"]
            /\ UNCHANGED <<sage, ctx, up>>
       ELSE /\ Finish(d)
            /\ UNCHANGED <<sage, rstate, tok, age>>
  /\ sage' = [sage EXCEPT ![d] = 0]
  /\ UNCHANGED <<rkey, procs, spawn, turnDone, seen, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* `claude stop`: it either takes effect or does not.
ResumeStop(d) ==
  /\ up[d] /\ pc[d] = "rstop"
  /\ \/ procs' = [procs EXCEPT ![ctx[d]] = 0]
     \/ UNCHANGED procs
  /\ pc' = [pc EXCEPT ![d] = "rcheck"]
  /\ UNCHANGED <<sage, rkey, rstate, age, spawn, turnDone, tok, ctx, seen, up, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* list(): "not alive", or do not resume (A3).
ResumeCheck(d) ==
  /\ up[d] /\ pc[d] = "rcheck"
  /\ IF UseCheck /\ procs[ctx[d]] > 0
       THEN /\ Finish(d)
       ELSE /\ pc' = [pc EXCEPT ![d] = "rgo"]
            /\ UNCHANGED <<sage, ctx, up>>
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, seen, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>

\* claude --bg --resume <sessionId>: a new process of the same session
\* (observed: with the session alive it starts a copy). Can also hang. With the
\* claim it also has a deadline, and on success the row goes back to running.
ResumeStart(d) ==
  /\ up[d] /\ pc[d] = "rgo"
  /\ \/ /\ (ResumeCAS /\ StartBound) => sage[d] < Grace
        /\ procs' = [procs EXCEPT ![ctx[d]] = Min(procs[ctx[d]] + 1, 2)]
        /\ turnDone' = [turnDone EXCEPT ![ctx[d]] = FALSE]
        /\ rstate' = [rstate EXCEPT ![ctx[d]] = IF rstate[ctx[d]] = "resuming" THEN "running" ELSE rstate[ctx[d]]]
        /\ UNCHANGED <<sage, spawn, hangs>>
     \/ /\ hangs < MaxHangs /\ hangs' = hangs + 1
        /\ spawn' = [spawn EXCEPT ![ctx[d]] = LateStart]
        /\ UNCHANGED <<sage, procs, turnDone, rstate>>
  /\ Finish(d)
  /\ UNCHANGED <<sage, rkey, age, tok, seen, nextRun, crashes, selfstops,
                 userLive, userSeen>>

\* ------------------------------------------------------------ environment
\* Time passes, for every row and every starter at once: the 60 s of A8 are
\* Grace ticks, and a resume that was claimed Grace ticks ago has run out of time.
Tick ==
  /\ \/ \E r \in Runs : rstate[r] \in {"claimed", "resuming"} /\ age[r] < Grace
     \/ \E s \in Starters : pc[s] \in {"rstop", "rcheck", "rgo"} /\ sage[s] < Grace
  /\ age' = [r \in Runs |-> IF rstate[r] \in {"claimed", "resuming"} /\ age[r] < Grace THEN age[r] + 1 ELSE age[r]]
  /\ sage' = [s \in Starters |-> IF pc[s] \in {"rstop", "rcheck", "rgo"} /\ sage[s] < Grace THEN sage[s] + 1 ELSE sage[s]]
  /\ UNCHANGED <<rkey, rstate, procs, spawn, turnDone, tok, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* `claude` stops a session on its own.
SelfStop(r) ==
  /\ procs[r] > 0 /\ selfstops < MaxSelfStops
  /\ procs' = [procs EXCEPT ![r] = 0]
  /\ selfstops' = selfstops + 1
  /\ UNCHANGED <<sage, rkey, rstate, age, spawn, turnDone, tok, pc, ctx, seen, up,
                 nextRun, crashes, hangs, userLive, userSeen>>

\* The session finishes its turn and sits idle, still alive.
TurnDone(r) ==
  /\ procs[r] > 0 /\ ~turnDone[r]
  /\ turnDone' = [turnDone EXCEPT ![r] = TRUE]
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, tok, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* A hung `claude --bg` creates its session late, or never.
Materialise(r) ==
  /\ spawn[r]
  /\ spawn' = [spawn EXCEPT ![r] = FALSE]
  /\ procs' = [procs EXCEPT ![r] = Min(procs[r] + 1, 2)]
  /\ turnDone' = [turnDone EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<sage, rkey, rstate, age, tok, pc, ctx, seen, up, nextRun,
                 crashes, hangs, selfstops, userLive, userSeen>>
Drop(r) ==
  /\ spawn[r]
  /\ spawn' = [spawn EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, turnDone, tok, pc, ctx, seen, up,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

Crash(d) ==
  /\ d \in Daemons /\ up[d] /\ crashes < MaxCrashes
  /\ up' = [up EXCEPT ![d] = FALSE]
  /\ pc' = [pc EXCEPT ![d] = "idle"]
  /\ ctx' = [ctx EXCEPT ![d] = None]
  /\ crashes' = crashes + 1
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, seen, nextRun,
                 hangs, selfstops, userLive, userSeen>>

Restart(d) ==
  /\ d \in Daemons /\ ~up[d]
  /\ up' = [up EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, pc, ctx, seen,
                 nextRun, crashes, hangs, selfstops, userLive, userSeen>>

\* The Mac restarts: every session and every daemon dies, in-flight starts too.
MacReboot ==
  /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ procs' = [r \in Runs |-> 0]
  /\ spawn' = [r \in Runs |-> FALSE]
  /\ up' = [s \in Starters |-> FALSE]
  /\ pc' = [s \in Starters |-> "idle"]
  /\ ctx' = [s \in Starters |-> None]
  /\ UNCHANGED <<sage, rkey, rstate, age, turnDone, tok, seen, nextRun, hangs,
                 selfstops, userLive, userSeen>>

UserStart ==
  /\ UserCase /\ ~userSeen
  /\ userLive' = TRUE /\ userSeen' = TRUE
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, pc, ctx, seen,
                 up, nextRun, crashes, hangs, selfstops>>
UserEnd ==
  /\ userLive
  /\ userLive' = FALSE
  /\ UNCHANGED <<sage, rkey, rstate, age, procs, spawn, turnDone, tok, pc, ctx, seen,
                 up, nextRun, crashes, hangs, selfstops, userSeen>>

Next ==
  \/ \E s \in Starters, k \in Keys : Decide(s, k)
  \/ \E s \in Starters : Insert(s) \/ StartOk(s) \/ StartHang(s) \/ StartFail(s) \/ SaveId(s)
  \/ \E d \in Daemons, r \in Runs :
        ReconFound(d, r) \/ ReconTimeout(d, r) \/ MarkEnded(d, r) \/ Reap(d, r) \/ ResumeBegin(d, r)
  \/ \E d \in Daemons : ResumeClaim(d) \/ ResumeStop(d) \/ ResumeCheck(d) \/ ResumeStart(d)
                        \/ Crash(d) \/ Restart(d)
  \/ \E r \in Runs : SelfStop(r) \/ TurnDone(r) \/ Materialise(r) \/ Drop(r)
  \/ Tick
  \/ MacReboot
  \/ UserStart \/ UserEnd

\* Weak fairness for what must happen if it stays possible. Crashes, hangs,
\* self-stops and user actions are bounded, so they stop eventually.
Fairness ==
  /\ \A s \in Starters : WF_vars(Insert(s) \/ StartOk(s) \/ StartHang(s) \/ StartFail(s) \/ SaveId(s))
  /\ \A d \in Daemons : WF_vars(ResumeClaim(d) \/ ResumeStop(d) \/ ResumeCheck(d) \/ ResumeStart(d) \/ Restart(d))
  /\ \A d \in Daemons, r \in Runs :
        WF_vars(ReconFound(d, r) \/ ReconTimeout(d, r) \/ MarkEnded(d, r) \/ Reap(d, r) \/ ResumeBegin(d, r))
  /\ WF_vars(Tick)
  /\ \A r \in Runs : WF_vars(Materialise(r) \/ Drop(r))

Perms == Permutations(Daemons) \cup Permutations(Clis) \cup Permutations(WorkerKeys)

Spec == Init /\ [][Next]_vars
LiveSpec == Spec /\ Fairness

TypeOK ==
  /\ rkey \in [Runs -> Keys \cup {None}]
  /\ rstate \in [Runs -> {"none", "claimed", "running", "resuming", "ended", "failed"}]
  /\ procs \in [Runs -> 0..2]
  /\ pc \in [Starters -> {"idle", "decided", "claimed", "started", "rclaim", "rstop", "rcheck", "rgo"}]

\* ------------------------------------------------------------- properties
\* Safety 1: never two sessions working on the same step or the same task
\* (two runs of one key, or two processes of one session).
NoDuplicateWork ==
  \A r1, r2 \in Runs :
    /\ (rkey[r1] # None /\ r1 < r2 /\ rkey[r1] = rkey[r2]) => ~(Working(r1) /\ Working(r2))
    /\ ~(procs[r1] > 1 /\ ~turnDone[r1])

\* The lock itself: never two active rows for one key.
OneActiveRowPerKey ==
  \A r1, r2 \in Runs :
    (r1 < r2 /\ rkey[r1] # None /\ rkey[r1] = rkey[r2]) => ~(Active(r1) /\ Active(r2))

\* The user started the step by hand in the app while (or before) the autopilot ran the step.
NoUserOverlap ==
  ~(userLive /\ \E r \in Runs : rkey[r] = StepKey /\ Working(r))

\* Safety 2 (as a liveness property): a live session never stays without an
\* active row for ever.
NoOrphanForever == \A r \in Runs : [](Orphan(r) => <>~Orphan(r))

\* Progress: a reservation does not stay `claimed` for ever.
NoStuckClaim == \A r \in Runs : [](rstate[r] = "claimed" => <>(rstate[r] # "claimed"))
=============================================================================
