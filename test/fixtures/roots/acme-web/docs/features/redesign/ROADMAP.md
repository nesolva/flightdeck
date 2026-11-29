# Storefront redesign — roadmap

Plan: committed

## Goal
A faster storefront.

## Phases and tasks
<!-- Status: todo | in progress | merged.
| [T-99](tasks/T-99.md) A template row inside a comment | x | — | todo | | |
-->
### Phase 1: layout
| Task | Repo | Depends on | Status | PR | Model | Note |
|---|---|---|---|---|---|---|
| [W-01](tasks/W-01.md) Grid | acme-web | — | merged | acme/acme-web#4 | sonnet | write `<!--` in templates |
| [W-02](tasks/W-02.md) Header \| footer | acme-web | W-01 | **merged** (squash) | https://git.example.com/acme/acme-web/pull/5 | sonnet | |

### Phase 2: speed
| Task | Repo | Status | PR | Note |
|---|---|---|---|---|
| W-03 Image sizes | acme-web | waiting on design | | |
| Gate: measure again | — | todo | | |

```md
| Task | Status |
|---|---|
| [T-98](x.md) A row inside a code block | todo |
```

## Parallel track: assets
| Task | Repo | Depends on | Status | PR | Note |
|---|---|---|---|---|---|
| assets [A-01](tasks/A-01.md) Icon set | acme-web | — | dropped (see log) | | |

## Open questions
- Which breakpoint wins on tablets? Owner: design,
  by the end of the phase.
- ~~Do we keep the old logo?~~
- None for assets.
