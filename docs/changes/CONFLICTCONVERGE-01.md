# CONFLICTCONVERGE-01

## Summary

A closer pass that has both findings to fix and a base conflict now converges
on one reviewable, mergeable head, instead of publishing remediation and ending
at `exact-head-review-required` on a head that cannot merge. A conflict replay
whose validation was inconclusive is no longer discarded because its battery
left files in the checkout.

## Why a deferred replay was dropped

Nothing in the controller or in publication treats a replay differently from a
remediation head: both go through `ham_close_validate` and the same
UNKNOWN-defers-to-CI rule (`unknownDefersToCi`, `hasUnknownValidationCheckoutEvidence`),
and `ham_close_validation_stop` plus the launcher's second round already publish a
deferred, failure-free head whose drain the controller confirmed (#2208, #2299).
Reproduced synthetically, an `absolute-timeout` with a clean checkout publishes.

The one deferral gate a large replay hits and a small remediation delta does not
is the clean-checkout fence of HAMCIAUTH-01. A slow local-only check that is
killed at the absolute deadline leaves build output in the worktree. The
validator then records `cleanCheckout: false`, `publishable: false`, exits
75/143, and the publication fence (`git status --porcelain`) also refuses a
dirty tree. The next pass starts from the old head and the replay is lost.

That fence protects against validating or publishing uncommitted remediation
work. A replay carries none: it is a rebase of committed history, the validator
only starts on a checkout that is clean at the replay head, and a replay is
published only with its exact recorded source and rebase proof. The debris is
the battery's own. No safety property requires dropping it.

## Interface changes

- `bin/hammer-close-controller.sh` reads `mergeable` with the live head at the
  start of each pass. After it publishes a remediation commit (publication
  confirmed, local checkout synchronized to the pushed head) and GitHub read the
  PR as `CONFLICTING`, it runs the existing bounded conflict repair on the
  pushed head, then loops back to validate and publish the exact replay and hand
  off one review for it. The repair shares the two-attempt `final-gate-rebases`
  budget. Exhaustion or hand-written conflicts stop with `needs-rebase-repair`
  on the published head, as at the final gate. A replay head is never repaired
  again by this path. `MERGEABLE`, `UNKNOWN` and failed-bookkeeping publications
  keep the previous publish-then-review behavior.
- `bin/hammer-validate.mjs` (`restoreReplayCheckout`): when a deferred receipt
  has `localFailureObserved: false`, `cleanCheckout: false`, a conflict binding
  for this exact head, and the controller (or the receipt) confirms the battery
  drained, the checkout is restored to that head (`git reset --hard`,
  `git clean -fd`) and the receipt records `cleanCheckout: true`. An observed
  local failure, an unconfirmed drain and every non-replay head are unchanged.

Provenance is unchanged: the remediation is committed and published before the
replay; the replay is published exactly, with no extra commits; publishing is
not merging. Merging still needs conclusive local validation under the lease,
an exact-head review, green required checks and `MERGEABLE`. No knob, config
key, gate, label or pass cap is added, and no deadline changes.

Not covered: a stop after the remediation is published but before a replay is
(for example `needs-rebase-repair`, a head change, or a replay validation
failure) leaves that remediation head without the review handoff this path
skips; the existing continuation or the next pass owns it.

## Verification

Synthetic tests in `test/hamcontrollerscript-01.test.mjs` (both repro cases
failed on the previous main before the change):

- conflicting PR with a local remediation: remediation pushed, replay pushed,
  one review handoff for the replay head;
- `MERGEABLE` and `UNKNOWN` PRs with a remediation are unchanged;
- exhausted conflict budget and a semantic conflict stop with
  `needs-rebase-repair`, replay unpublished;
- replay with an observed local failure, and a PR head that moved, do not publish;
- real controller and validator, replay battery outliving the absolute deadline:
  published with a clean checkout and with battery artifacts; an observed
  failure with artifacts, and an ordinary head with artifacts, stay unpublished
  and are not restored.
