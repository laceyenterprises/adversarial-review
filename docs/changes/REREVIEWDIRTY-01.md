# Rebase conflicting re-review heads

Conflict parking selects the remediator only for matching active work or a
completed publication eligible for another round. A still-conflicting parked
head passes to the hammer when that job can no longer advance it. The watcher
reuses the parked-head PR read for the hammer candidate.

## Summary

When GitHub confirms a conflict and the exact head has no external checks or
workflow runs, the watcher parks its re-review claim. The follow-up remediator
gets the next ordinary round when available. Exhausted heads enter the existing
hammer conflict route. The next review enters normal admission after a new
head is confirmed or the conflict clears.

## Interface changes

Admission can return `head-conflicting`. The watcher records it and the owner
on the existing `ci-blocked` row. The rescue gate probe exposes the selected
owner and rebase description under the existing rescue route reasons.

The owner can change while the row remains `ci-blocked`. The
`review-row.17` transition still parks a conflicting re-review head without CI.
The `review-row.18` transition still returns a parked row to `pending` after
confirmed head movement or conflict resolution, and its green-CI trigger
continues to apply to ordinary CI-blocked rows.

## Verification

- `test/reviewer-ci-admission.test.mjs` passed the conflict, CI wait and
  no-check KB cases.
- `npm test -- test/review-state.test.mjs` passed all 58 cases, including the
  exact-head rescue projection.
- The focused `test/watcher-claim-loop.test.mjs` cases passed both rebase
  handoffs and the existing re-review, claim and final-round closure scenarios.
- `npm run lint`, `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
