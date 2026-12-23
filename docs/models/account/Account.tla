------------------------------ MODULE Account ------------------------------
\* Signing in and out on one computer: src/account/account.mjs. The daemon ("app") and a command ("cli") each have a sign-in
\* of their own; `account.json` is one for both. An answer of the server may be on its way while the user cancels, signs out
\* or signs in from the other. The model of what has to hold is in docs/models/README.md.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Tokens,        \* the sessions the server can give
  MaxLost,       \* how many times the server may not hear a request to end a session
  FixCompare,    \* a write is only over the session it is about
  FixCancel,     \* a sign-in that was cancelled does not write
  FixGiveBack    \* a session that is not kept is given back

Procs == {"app", "cli"}
None == 0

VARIABLES
  file,      \* the session in account.json, or None
  live,      \* the sessions the server takes
  given,     \* those it ever gave
  signin,    \* of each process: "idle", "browser", "asked", "granted", "checked"
  wanted,    \* whether its user still waits for it
  token,     \* the session its sign-in was given
  refresh,   \* the session an answer about the account is on its way for, or None
  revoking,  \* sessions the server is being asked to end
  unheard,   \* those it did not hear about
  out        \* sessions the user signed out of on this computer

vars == <<file, live, given, signin, wanted, token, refresh, revoking, unheard, out>>

Init ==
  /\ file = None /\ live = {} /\ given = {} /\ revoking = {} /\ unheard = {} /\ out = {}
  /\ signin = [p \in Procs |-> "idle"] /\ wanted = [p \in Procs |-> FALSE]
  /\ token = [p \in Procs |-> None] /\ refresh = [p \in Procs |-> None]

Begin(p) ==
  /\ signin[p] = "idle" /\ file = None
  /\ signin' = [signin EXCEPT ![p] = "browser"] /\ wanted' = [wanted EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<file, live, given, token, refresh, revoking, unheard, out>>

\* The browser came back, and the code is on its way to the server.
Exchange(p) ==
  /\ signin[p] = "browser" /\ wanted[p]
  /\ signin' = [signin EXCEPT ![p] = "asked"]
  /\ UNCHANGED <<file, live, given, wanted, token, refresh, revoking, unheard, out>>

Grant(p) ==
  /\ signin[p] = "asked"
  /\ \E t \in Tokens \ given :
       /\ live' = live \cup {t} /\ given' = given \cup {t}
       /\ token' = [token EXCEPT ![p] = t]
  /\ signin' = [signin EXCEPT ![p] = "granted"]
  /\ UNCHANGED <<file, wanted, refresh, revoking, unheard, out>>

\* What the account says, asked with the new session before it is kept.
Check(p) ==
  /\ signin[p] = "granted"
  /\ signin' = [signin EXCEPT ![p] = "checked"]
  /\ UNCHANGED <<file, live, given, wanted, token, refresh, revoking, unheard, out>>

\* One step: nothing runs between the look at `pending` and the write.
Keep(p) ==
  /\ signin[p] = "checked"
  /\ LET may == (FixCancel => wanted[p]) /\ (FixCompare => file = None)
     IN IF may
        THEN file' = token[p] /\ UNCHANGED revoking
        ELSE /\ UNCHANGED file
             /\ revoking' = IF FixGiveBack THEN revoking \cup {token[p]} ELSE revoking
  /\ signin' = [signin EXCEPT ![p] = "idle"] /\ wanted' = [wanted EXCEPT ![p] = FALSE]
  /\ token' = [token EXCEPT ![p] = None]
  /\ UNCHANGED <<live, given, refresh, unheard, out>>

\* Also what a new sign-in, a limit of time or a stop does.
Cancel(p) ==
  /\ wanted[p]
  /\ wanted' = [wanted EXCEPT ![p] = FALSE]
  /\ signin' = [signin EXCEPT ![p] = IF signin[p] = "browser" THEN "idle" ELSE signin[p]]
  /\ UNCHANGED <<file, live, given, token, refresh, revoking, unheard, out>>

Logout ==
  /\ file # None
  /\ out' = out \cup {file} /\ revoking' = revoking \cup {file} /\ file' = None
  /\ UNCHANGED <<live, given, signin, wanted, token, refresh, unheard>>

Revoked(t) ==
  /\ t \in revoking
  /\ revoking' = revoking \ {t}
  /\ \/ live' = live \ {t} /\ UNCHANGED unheard
     \/ Cardinality(unheard) < MaxLost /\ unheard' = unheard \cup {t} /\ UNCHANGED live
  /\ UNCHANGED <<file, given, signin, wanted, token, refresh, out>>

Ask(p) ==
  /\ refresh[p] = None /\ file # None
  /\ refresh' = [refresh EXCEPT ![p] = file]
  /\ UNCHANGED <<file, live, given, signin, wanted, token, revoking, unheard, out>>

Answer(p) ==
  /\ refresh[p] # None
  /\ LET mine == FixCompare => file = refresh[p]
     IN \/ /\ mine /\ file' = refresh[p]                               \* what it says now
        \/ /\ refresh[p] \notin live /\ mine /\ file' = None            \* "that session is over"
        \/ /\ UNCHANGED file                                           \* no answer, or not about this one
  /\ refresh' = [refresh EXCEPT ![p] = None]
  /\ UNCHANGED <<live, given, signin, wanted, token, revoking, unheard, out>>

\* The user ends it from another computer.
EndedThere ==
  /\ file # None /\ file \in live
  /\ live' = live \ {file}
  /\ UNCHANGED <<file, given, signin, wanted, token, refresh, revoking, unheard, out>>

Next ==
  \/ \E p \in Procs : Begin(p) \/ Exchange(p) \/ Grant(p) \/ Check(p) \/ Keep(p) \/ Cancel(p) \/ Ask(p) \/ Answer(p)
  \/ Logout \/ EndedThere \/ \E t \in Tokens : Revoked(t)

Spec == Init /\ [][Next]_vars

\* Who signed out is not signed in again by an answer that was on its way.
StaysOut == file \notin out
\* No session is left open that this computer does not have, but those the server did not hear about.
NoneLost == \A t \in live : t = file \/ t \in revoking \/ t \in unheard \/ \E p \in Procs : token[p] = t
\* Cancelling is cancelling: only a sign-in somebody waits for is kept.
OnlyWanted == [][\A p \in Procs : (signin[p] = "checked" /\ ~wanted[p] /\ signin'[p] = "idle") => file' = file]_vars
\* A session ends here only because the user, or the server, ended it.
NotTaken == [][(file # None /\ file' # file) => (file' = None /\ (file \in out' \/ file \notin live))]_vars
=============================================================================
