# Historical source preservation after final repair

## Summary

Contextual reversal reviews authorize only their reviewed head. A later push
requires a fresh preservation evaluation, even when the protected file's bytes
are unchanged. Historical lane citations can survive that push only when their
attestation, owner, ancestry and finding evidence are re-verified at the new head.
If authority remains missing, the new head is eligible for its own contextual
request without resetting the PR-wide review-attempt and retry counters.

## Interface changes

None. This documents and tests the existing source-preservation contract.

## Verification

Run `npm test -- test/primary-gate-review.test.mjs test/lanereversal-01.test.mjs`
offline. Both files pass and pin the rule with these cases:

- `a disjoint repair retains a freshly verified historical lane citation at both gates`
  in `test/lanereversal-01.test.mjs`.
- `a disjoint repair expires a contextual reversal review when the original lane proof is missing`
  in `test/primary-gate-review.test.mjs`, including a fresh per-head request after
  the earlier request was consumed.

The primary-gate suite separately verifies approved contextual authorization for
a plain Hammer revert and for a rejected lane citation.
