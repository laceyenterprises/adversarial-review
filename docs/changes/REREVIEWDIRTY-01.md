# Rebase conflicting re-review heads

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

## Verification

- `test/reviewer-ci-admission.test.mjs` passed the conflict, CI wait and
  no-check KB cases.
- `npm test -- test/review-state.test.mjs` passed all 58 cases, including the
  exact-head rescue projection.
- The focused `test/watcher-claim-loop.test.mjs` cases passed both rebase
  handoffs and the existing re-review, claim and final-round closure scenarios.
- `npm run lint`, `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
