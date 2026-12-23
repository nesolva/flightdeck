----------------------------- MODULE Autopilot -----------------------------
(* The autopilot of one roadmap (src/daemon/autopilot.mjs), its tasks (src/index/plans.mjs) and the daemon's heartbeat  *)
(* lock (src/daemon/daemon.mjs, src/collect/keeper.mjs). A step is what happens with nothing able to come in between:    *)
(* one transaction, or the code between two awaits. Another process, or a crash, may come between any two steps.         *)
(* Each Fix* constant turns one rule of the code on. With all of them FALSE this is the code before the review.          *)
EXTENDS Naturals, FiniteSets

CONSTANTS Daemons, NoOne, MaxTask, MaxRun, MaxUser, MaxCrash, MaxTakeover, MaxBusy,
  FixLock,    \* a daemon whose heartbeat is another's leaves, in place of writing its own over it
  FixClaim,   \* the claim looks again, in its own transaction, at whether the roadmap may go on
  FixLaunch,  \* a run is started and its pid kept in one transaction, and only while nobody ended or stopped it
  FixScan,    \* a run with no pid is looked for by its session id
  FixFinish,  \* a run ends once, as it was when it was looked at, in the same transaction that holds its task
  FixHand     \* a task the user began by hand, with no session, is the user's

VARIABLES up, beat, pc, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy
vars == <<up, beat, pc, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>

Tasks == 1..MaxTask
Runs == 1..MaxRun
None == 0
Hand == 100      \* begun by the user, with no session
Session == 101   \* a live session of the user's
Idle == [at |-> "idle", run |-> None, pid |-> FALSE]    \* `pid`: whether the run had one when it was looked at
Active(r) == row[r].st \in {"running", "stopping"}

Init ==
  /\ up = [d \in Daemons |-> FALSE] /\ beat = NoOne
  /\ pc = [d \in Daemons |-> Idle] /\ mine = [d \in Daemons |-> {}]
  /\ row = [r \in Runs |-> [st |-> "none", tid |-> None, pid |-> FALSE]]
  /\ proc = [r \in Runs |-> "none"]
  /\ task = [t \in Tasks |-> [st |-> "todo", own |-> None]]
  /\ waiting = [t \in Tasks |-> FALSE]     \* history: a run left it, or asked, and the user has not acted since
  /\ bad = {}                              \* history: what must never happen, once it has
  /\ user = 0 /\ crashes = 0 /\ takeovers = 0 /\ busy = 0

---- \* The daemon: open, leave, crash
Free == IF beat = NoOne THEN TRUE ELSE ~up[beat]
Open(d) == /\ ~up[d] /\ Free /\ up' = [up EXCEPT ![d] = TRUE] /\ beat' = d
           /\ UNCHANGED <<pc, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>
\* The computer slept: the heartbeat is old, though its daemon is there and goes on.
Takeover(d) == /\ ~up[d] /\ ~Free /\ takeovers < MaxTakeover /\ takeovers' = takeovers + 1
               /\ up' = [up EXCEPT ![d] = TRUE] /\ beat' = d
               /\ UNCHANGED <<pc, mine, row, proc, task, waiting, bad, user, crashes, busy>>
Leave(d) == /\ FixLock /\ up[d] /\ beat # d /\ pc[d].at = "idle"      \* stop() waits for the step that is going
            /\ up' = [up EXCEPT ![d] = FALSE] /\ mine' = [mine EXCEPT ![d] = {}]
            /\ UNCHANGED <<beat, pc, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>
Crash(d) == /\ up[d] /\ crashes < MaxCrash /\ crashes' = crashes + 1
            /\ up' = [up EXCEPT ![d] = FALSE] /\ pc' = [pc EXCEPT ![d] = Idle] /\ mine' = [mine EXCEPT ![d] = {}]
            /\ UNCHANGED <<beat, row, proc, task, waiting, bad, user, takeovers, busy>>

---- \* Why the next task is not started (waitsOn) and which one is (pickNext). `late`: a dead session still counts as held.
Ran(t) == \E r \in Runs : row[r].st # "none" /\ row[r].tid = t
Held(t, late) == task[t].own = Session \/ (task[t].own \in Runs /\ (proc[task[t].own] = "live" \/ late))
ByHand(t) == task[t].st = "prog" /\ task[t].own \in {None, Hand}
Waits(late) == \/ \E t \in Tasks : task[t].st \in {"needs", "blocked"} /\ Ran(t)
               \/ \E t \in Tasks : task[t].st = "prog" /\ task[t].own \notin {None, Hand} /\ Held(t, late)
               \/ FixHand /\ \E t \in Tasks : ByHand(t)
First(S) == CHOOSE t \in S : \A u \in S : t <= u
Pick(late) == LET left == {t \in Tasks : task[t].st = "prog" /\ (ByHand(t) \/ ~Held(t, late))}
                  todo == {t \in Tasks : task[t].st = "todo"}
              IN IF left # {} THEN First(left) ELSE IF todo # {} THEN First(todo) ELSE None
MayStart(late) == ~(\E r \in Runs : Active(r)) /\ ~Waits(late) /\ Pick(late) # None

Look(d) == /\ up[d] /\ pc[d].at = "idle" /\ (\E late \in BOOLEAN : MayStart(late))
           /\ pc' = [pc EXCEPT ![d] = [at |-> "looked", run |-> None, pid |-> FALSE]]
           /\ UNCHANGED <<up, beat, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>
Claim(d) == /\ up[d] /\ pc[d].at = "looked"
            /\ \E late \in BOOLEAN :
                 LET t == Pick(late)
                     fresh == {r \in Runs : row[r].st = "none"}
                 IN IF t = None \/ fresh = {} \/ (FixClaim /\ ~MayStart(late))
                    THEN pc' = [pc EXCEPT ![d] = Idle] /\ UNCHANGED <<row, task, bad>>
                    ELSE LET r == First(fresh) IN
                         /\ row' = [row EXCEPT ![r] = [st |-> "running", tid |-> t, pid |-> FALSE]]
                         /\ task' = [task EXCEPT ![t] = [st |-> "prog", own |-> r]]
                         /\ pc' = [pc EXCEPT ![d] = [at |-> "placing", run |-> r, pid |-> FALSE]]
                         /\ bad' = bad \cup (IF waiting[t] THEN {"went on without the user"} ELSE {})
                                       \cup (IF ByHand(t) THEN {"took the user's task"} ELSE {})
            /\ UNCHANGED <<up, beat, mine, proc, waiting, user, crashes, takeovers, busy>>

---- \* Starting it: the worktree (slow), the process, its pid
PlaceFails(d) == /\ up[d] /\ pc[d].at = "placing" /\ pc' = [pc EXCEPT ![d].at = "ending"]
                 /\ UNCHANGED <<up, beat, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>
\* A process that dies with its task still open leaves it to the user.
Die(r) == /\ proc' = [proc EXCEPT ![r] = "dead"]
          /\ waiting' = [t \in Tasks |-> waiting[t] \/ (task[t].st = "prog" /\ task[t].own = r)]
\* With the rule, the look at the row, the start and the pid are one transaction. The index may stay locked by another
\* process (`busy`): then nothing starts. The computer may stop after the start and before the pid is kept.
Launch(d) == /\ up[d] /\ pc[d].at = "placing"
             /\ LET r == pc[d].run IN
                \/ /\ ~FixLaunch
                   /\ pc' = [pc EXCEPT ![d].at = "launched"] /\ proc' = [proc EXCEPT ![r] = "live"]
                   /\ UNCHANGED <<up, mine, row, busy, crashes>>
                \/ /\ FixLaunch /\ row[r].st # "running"
                   /\ pc' = [pc EXCEPT ![d].at = "ending"] /\ UNCHANGED <<up, mine, row, proc, busy, crashes>>
                \/ /\ FixLaunch /\ row[r].st = "running"
                   /\ pc' = [pc EXCEPT ![d] = Idle] /\ proc' = [proc EXCEPT ![r] = "live"]
                   /\ row' = [row EXCEPT ![r].pid = TRUE] /\ mine' = [mine EXCEPT ![d] = @ \cup {r}]
                   /\ UNCHANGED <<up, busy, crashes>>
                \/ /\ FixLaunch /\ row[r].st = "running" /\ crashes < MaxCrash /\ crashes' = crashes + 1
                   /\ up' = [up EXCEPT ![d] = FALSE] /\ pc' = [pc EXCEPT ![d] = Idle] /\ mine' = [mine EXCEPT ![d] = {}]
                   /\ proc' = [proc EXCEPT ![r] = "live"] /\ UNCHANGED <<row, busy>>
                \/ /\ FixLaunch /\ busy < MaxBusy /\ busy' = busy + 1
                   /\ pc' = [pc EXCEPT ![d] = Idle] /\ UNCHANGED <<up, mine, row, proc, crashes>>
             /\ UNCHANGED <<beat, task, waiting, bad, user, takeovers>>
SavePid(d) == /\ up[d] /\ pc[d].at = "launched"
              /\ \/ row' = [row EXCEPT ![pc[d].run].pid = TRUE] /\ UNCHANGED busy
                 \/ busy < MaxBusy /\ busy' = busy + 1 /\ UNCHANGED row
              /\ mine' = [mine EXCEPT ![d] = @ \cup {pc[d].run}] /\ pc' = [pc EXCEPT ![d] = Idle]
              /\ UNCHANGED <<up, beat, proc, task, waiting, bad, user, crashes, takeovers>>

---- \* Following it
Seen(d, r) == IF r \in mine[d] THEN proc[r] = "live" ELSE (row[r].pid \/ FixScan) /\ proc[r] = "live"
Gone(d, r) == /\ up[d] /\ pc[d].at = "idle" /\ Active(r) /\ ~Seen(d, r)
              /\ pc' = [pc EXCEPT ![d] = [at |-> "ending", run |-> r, pid |-> row[r].pid]]
              /\ UNCHANGED <<up, beat, mine, row, proc, task, waiting, bad, user, crashes, takeovers, busy>>
TimeOut(d, r) == /\ up[d] /\ pc[d].at = "idle" /\ row[r].st = "running" /\ Seen(d, r)
                 /\ row' = [row EXCEPT ![r].st = "stopping"]
                 /\ UNCHANGED <<up, beat, pc, mine, proc, task, waiting, bad, user, crashes, takeovers, busy>>
\* With no pid it is `kill(-null)`, which is `kill(0)`: the daemon's own process group.
Kill(d, r) == /\ up[d] /\ pc[d].at = "idle" /\ row[r].st = "stopping" /\ Seen(d, r)
              /\ IF row[r].pid \/ FixScan THEN Die(r) /\ UNCHANGED bad
                 ELSE bad' = bad \cup {"stopped itself"} /\ UNCHANGED <<proc, waiting>>
              /\ UNCHANGED <<up, beat, pc, mine, row, task, user, crashes, takeovers, busy>>
CloseTask(r) == LET t == row[r].tid IN
  task' = IF task[t] = [st |-> "prog", own |-> r] THEN [task EXCEPT ![t].st = "blocked"] ELSE task
End(d) == /\ up[d] /\ pc[d].at = "ending"
          /\ LET r == pc[d].run IN
             IF FixFinish
             THEN /\ pc' = [pc EXCEPT ![d] = Idle] /\ mine' = [mine EXCEPT ![d] = @ \ {r}]
                  /\ IF Active(r) /\ row[r].pid = pc[d].pid THEN row' = [row EXCEPT ![r].st = "ended"] /\ CloseTask(r) ELSE UNCHANGED <<row, task>>
             ELSE /\ row' = [row EXCEPT ![r].st = "ended"] /\ pc' = [pc EXCEPT ![d].at = "closing"] /\ UNCHANGED <<task, mine>>
          /\ UNCHANGED <<up, beat, proc, waiting, bad, user, crashes, takeovers, busy>>
Close(d) == /\ up[d] /\ pc[d].at = "closing"
            /\ CloseTask(pc[d].run) /\ mine' = [mine EXCEPT ![d] = @ \ {pc[d].run}] /\ pc' = [pc EXCEPT ![d] = Idle]
            /\ UNCHANGED <<up, beat, row, proc, waiting, bad, user, crashes, takeovers, busy>>

---- \* What the agent in the run does, through fdeck
AgentDone(r) == LET t == row[r].tid IN
  /\ proc[r] = "live" /\ task[t].own = r /\ task[t].st # "done"
  /\ task' = [task EXCEPT ![t] = [st |-> "done", own |-> r]] /\ waiting' = [waiting EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<up, beat, pc, mine, row, proc, bad, user, crashes, takeovers, busy>>
AgentAsk(r) == LET t == row[r].tid IN
  /\ proc[r] = "live" /\ task[t] = [st |-> "prog", own |-> r]
  /\ \E st \in {"needs", "blocked"} : task' = [task EXCEPT ![t].st = st]
  /\ waiting' = [waiting EXCEPT ![t] = TRUE]
  /\ UNCHANGED <<up, beat, pc, mine, row, proc, bad, user, crashes, takeovers, busy>>
AgentNote(r) == LET t == row[r].tid IN        \* a note takes a task that is free
  /\ proc[r] = "live" /\ task[t].st = "todo"
  /\ task' = [task EXCEPT ![t] = [st |-> "prog", own |-> r]]
  /\ UNCHANGED <<up, beat, pc, mine, row, proc, waiting, bad, user, crashes, takeovers, busy>>
AgentExit(r) == /\ proc[r] = "live" /\ Die(r)
                /\ UNCHANGED <<up, beat, pc, mine, row, task, bad, user, crashes, takeovers, busy>>

---- \* What the user does
Acts(t) == user < MaxUser /\ user' = user + 1 /\ waiting' = [waiting EXCEPT ![t] = FALSE]
           /\ UNCHANGED <<up, beat, pc, mine, row, proc, bad, crashes, takeovers, busy>>
Answer(t) == task[t].st \in {"needs", "blocked"} /\ Acts(t) /\ task' = [task EXCEPT ![t].st = "todo"]
Reopen(t) == task[t].st # "todo" /\ Acts(t) /\ task' = [task EXCEPT ![t] = [st |-> "todo", own |-> None]]
Take(t) == task[t].st \in {"todo", "needs", "blocked"} /\ Acts(t)
           /\ \E who \in {Hand, Session} : task' = [task EXCEPT ![t] = [st |-> "prog", own |-> who]]
StopRun(r) == /\ row[r].st = "running" /\ user < MaxUser /\ user' = user + 1
              /\ row' = [row EXCEPT ![r].st = "stopping"]
              /\ UNCHANGED <<up, beat, pc, mine, proc, task, waiting, bad, crashes, takeovers, busy>>

Work(d) == \/ Look(d) \/ Claim(d) \/ PlaceFails(d) \/ Launch(d) \/ SavePid(d) \/ End(d) \/ Close(d)
           \/ \E r \in Runs : Gone(d, r) \/ Kill(d, r)
Next == \/ \E d \in Daemons : Open(d) \/ Takeover(d) \/ Leave(d) \/ Crash(d) \/ Work(d) \/ \E r \in Runs : TimeOut(d, r)
        \/ \E r \in Runs : AgentDone(r) \/ AgentAsk(r) \/ AgentNote(r) \/ AgentExit(r) \/ StopRun(r)
        \/ \E t \in Tasks : Answer(t) \/ Reopen(t) \/ Take(t)
Spec == Init /\ [][Next]_vars
Fair == /\ WF_vars(\E d \in Daemons : Open(d))
        /\ \A d \in Daemons : WF_vars(Leave(d)) /\ WF_vars(Work(d)) /\ \A r \in Runs : SF_vars(Gone(d, r)) /\ SF_vars(Kill(d, r))
FairSpec == Spec /\ Fair

---- \* What has to hold
\* Two agents never work in the roadmap's worktree at once.
OneAtATime == Cardinality({r \in Runs : proc[r] = "live"}) <= 1
\* A run that is going can be seen and stopped: it has an active row, or its daemon is about to keep its pid.
NoOrphan == \A r \in Runs : proc[r] = "live" => Active(r) \/ \E d \in Daemons : (pc[d].at = "launched" /\ pc[d].run = r)
WaitsForTheUser == "went on without the user" \notin bad
LeavesTheUsersTask == "took the user's task" \notin bad
NeverStopsItself == "stopped itself" \notin bad
\* Stop ends the run, and no run that died stays as if it was going.
StopWorks == \A r \in Runs : (row[r].st = "stopping") ~> (row[r].st = "ended" /\ proc[r] # "live")
NothingStuck == \A r \in Runs : (Active(r) /\ proc[r] = "dead") ~> (row[r].st = "ended")
OneDaemon == \A d, e \in Daemons : (d # e /\ up[d] /\ up[e]) ~> (~up[d] \/ ~up[e])
=============================================================================
