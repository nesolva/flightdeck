# Models

What is hard to see by reading the code, or to catch with a test: what happens when another process, the user or a crash
comes between two steps. Each folder is a TLA+ model of one piece, with its rules as switches, and TLC goes through every
order the steps can come in. They do not run in CI: run them when you change the rules they describe.

```sh
curl -LO https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
cd docs/models/autopilot
java -cp ../../../tla2tools.jar tlc2.TLC -workers auto -config After.cfg Autopilot.tla
```

A `Before…` configuration is the code before the review and has to fail; a `Without…` one takes a single rule out and has
to fail too, which is what shows that the rule is needed; an `After…` one is the code of now and has to pass.

## [autopilot](autopilot/Autopilot.tla): a roadmap on autopilot, and the daemon's lock

`src/daemon/autopilot.mjs`, `src/index/plans.mjs`, `src/daemon/daemon.mjs`. What has to hold: one agent at a time in a
roadmap's worktree; a run that is going can be seen and stopped; a run that left its task open waits for the user; a task
the user began is theirs; the daemon never stops itself; Stop ends the run; two daemons do not stay.

| Before | What happened | Steps |
|---|---|---|
| `BeforeOrphan`, `BeforeTwo` | the daemon dies after starting a run and before keeping its pid: the next one takes the run for gone, and another agent starts beside it | 9, 14 |
| `BeforeTwoDaemons` | two daemons look, then both claim: two agents in one worktree | 9 |
| `BeforeUser` | a crash between ending a run and holding its task: the task runs again without the user | 13 |
| `BeforeHand` | a task the user began by hand is taken from them | 5 |
| `BeforeItself` | the pid could not be kept and the run is stopped: `kill(-null)` is `kill(0)`, the daemon's own group | 8 |
| `BeforeLock` | the computer sleeps, another daemon comes in, and the first one writes its heartbeat over it for good | loop |

| Rule | Switch | Test |
|---|---|---|
| A daemon whose heartbeat is another's leaves | `FixLock` | `daemon.test.mjs`, "whose place was taken" |
| The claim looks again at whether the roadmap may go on | `FixClaim` | `autopilot.test.mjs`, "begun at the last moment" |
| The start and its pid are one transaction, only while nobody ended or stopped the run | `FixLaunch` | "stopped while its worktree is being made" |
| A run with no pid is looked for by its session id | `FixScan` | "whose pid was not kept" |
| A run ends, as it was seen, in the transaction that holds its task | `FixFinish` | "in one write" |
| A task in progress with no session is the user's | `FixHand` | "began by hand" |

`After` (one daemon at a time, 2 crashes, 3 things the user does, 178,192 states), `AfterTwoDaemons` (252,642),
`AfterLock`, `AfterLiveCrash` and `AfterLiveTwoDaemons` pass.

**Known limit.** `KnownLimit` fails: two daemons overlap after a sleep, the second looks for a run just before the first
starts it, and the first is killed in the instant between the start and the commit. The run then goes on unseen. It takes
the three at once, and nothing but a process that outlives both would close it.

**Bounds.** 2 daemons, 2 tasks, 3 runs. Time is not modelled: a limit may come at any moment. Not here: `parallel`, which is
a count and not a rule of one roadmap; an agent that writes on a task another took since, which `fdeck` allows; the real
`claude`, whose children may outlive it.

## [page-save](page-save/PageSave.tla): a page being arranged

`src/ui/pages.js`, `src/ui/app.js`. What has to hold: a block the user added is on screen from then on, and every one is
kept once the saves arrive. `BeforeView` is the error CI found: the board is read again with nothing new, and the next block
is added to the old one. `After` passes (3 blocks, 3 reads, 1,844 states); without either of the other two rules it fails.
Two writers of one page at once are not here: the last save wins.

## [account](account/Account.tla): signing in and out

`src/account/account.mjs`. The daemon and a command, each with a sign-in of its own over one `account.json`, and answers on
their way while the user cancels or signs out. What has to hold: who signed out stays out; a sign-in that was cancelled keeps
nothing; no session is left open that this computer does not have, but those the server could not be told about.

| Rule | Switch | Test |
|---|---|---|
| A write is only over the session it is about, in one transaction | `FixCompare` | `account.test.mjs`, "it stays signed out" |
| A sign-in nobody waits for keeps nothing | `FixCancel` | "the session is given back" |
| A session that is not kept is given back | `FixGiveBack` | "the session is given back" |

`After` passes (3 sessions, 1 request the server does not hear, 160,824 states). **Known limit:** a process killed between
the server's answer and the write leaves a session that nobody has. It shows among the account's computers, where it can be
ended.
