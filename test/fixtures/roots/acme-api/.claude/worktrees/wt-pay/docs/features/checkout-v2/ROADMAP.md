# Checkout v2: roadmap

Plan: local · /srv/work/acme-api/docs/features/checkout-v2

## Goal
Shoppers pay in one step,
without leaving the cart.

A second paragraph that is not part of the goal.

## Phases and tasks
<!-- Release PR: release/checkout-v2-p1 → main, https://git.example.com/acme/acme-api/pull/30; last reviewed commit: abc1234 -->
### Phase 1: one-step payment
| Task | Repo | Depends on | Status | PR | Note |
|---|---|---|---|---|---|
| [T-01](tasks/T-01.md) Price the cart on the server | acme-api | — | merged | [#12](https://git.example.com/acme/acme-api/pull/12) | |
| [T-02](tasks/T-02.md) Pay endpoint | acme-api | T-01 | in progress | | retries `a|b` keys |
| [T-03](tasks/T-03.md) One-step form | acme-web | T-02 | todo | | |

## Open questions

## Log
- 2026-01-10: planned.
