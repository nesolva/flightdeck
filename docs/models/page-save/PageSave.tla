------------------------------ MODULE PageSave ------------------------------
(* A page of the app being arranged (src/ui/pages.js: save, keepChanges; src/ui/app.js: view, refresh). The user adds     *)
(* blocks while boards are read again and saves are on their way. A page is the set of its blocks: a save sends it whole. *)
EXTENDS Naturals, Sequences

CONSTANTS Blocks, MaxReads,
  LiveView,  \* what is on screen changes the board of now, not the one it was drawn with
  Keep,      \* a board asked for before a save was answered does not bring the page back as it was
  Queue      \* one save at a time, in the order they were made

None == [n |-> 0, page |-> {}, saved |-> FALSE]
VARIABLES server, board, drawn, change, sending, answers, read, reads, added
vars == <<server, board, drawn, change, sending, answers, read, reads, added>>

\* `drawn`: the page of the board that what is on screen was drawn with; `stale`: that board is not the one of now.
Init == /\ server = {} /\ board = {} /\ drawn = [stale |-> FALSE, page |-> {}] /\ change = None
        /\ sending = <<>> /\ answers = {} /\ read = [at |-> "none", seen |-> 0, page |-> {}] /\ reads = 0 /\ added = {}

Count(S) == CHOOSE n \in 0..10 : \E f \in [1..n -> S] : (\A b \in S : \E i \in 1..n : f[i] = b) /\ (\A i, j \in 1..n : f[i] = f[j] => i = j)
Add(b) == LET on == IF LiveView \/ ~drawn.stale THEN board ELSE drawn.page
              page == on \cup {b}
              n == Count(added) + 1
          IN /\ b \notin added /\ added' = added \cup {b}
             /\ board' = IF LiveView \/ ~drawn.stale THEN page ELSE board     \* else it goes to the old one
             /\ drawn' = [stale |-> FALSE, page |-> {}]                       \* drawn again, with the board of now
             /\ change' = [n |-> n, page |-> page, saved |-> FALSE]
             /\ sending' = Append(sending, [n |-> n, page |-> page])
             /\ UNCHANGED <<server, answers, read, reads>>

Arrives == \E i \in 1..Len(sending) :
  /\ Queue => (i = 1 /\ answers = {})
  /\ server' = sending[i].page /\ answers' = answers \cup {sending[i].n}
  /\ sending' = SubSeq(sending, 1, i - 1) \o SubSeq(sending, i + 1, Len(sending))
  /\ UNCHANGED <<board, drawn, change, read, reads, added>>
Answered == \E n \in answers :
  /\ answers' = answers \ {n} /\ change' = IF change.n = n THEN [change EXCEPT !.saved = TRUE] ELSE change
  /\ UNCHANGED <<server, board, drawn, sending, read, reads, added>>

Ask == /\ read.at = "none" /\ reads < MaxReads /\ reads' = reads + 1
       /\ read' = [at |-> "asked", seen |-> IF change.saved THEN change.n ELSE 0, page |-> {}]
       /\ UNCHANGED <<server, board, drawn, change, sending, answers, added>>
Told == /\ read.at = "asked" /\ read' = [read EXCEPT !.at = "told", !.page = server]
        /\ UNCHANGED <<server, board, drawn, change, sending, answers, reads, added>>
Comes == /\ read.at = "told"
         /\ LET left == IF change.n = read.seen THEN None ELSE change
                page == IF Keep /\ left.n # 0 THEN left.page ELSE read.page
            IN /\ change' = left /\ board' = page
               \* Nothing new to show: what is on screen stays, drawn with the board that goes.
               /\ drawn' = IF page = board THEN [stale |-> TRUE, page |-> IF drawn.stale THEN drawn.page ELSE board] ELSE [stale |-> FALSE, page |-> {}]
         /\ read' = [at |-> "none", seen |-> 0, page |-> {}]
         /\ UNCHANGED <<server, sending, answers, reads, added>>

Next == (\E b \in Blocks : Add(b)) \/ Arrives \/ Answered \/ Ask \/ Told \/ Comes
Spec == Init /\ [][Next]_vars

\* What the user added is on screen from then on, and is what is kept once every save has arrived.
OnScreen == added \subseteq board
Kept == (sending = <<>>) => server = added
=============================================================================
