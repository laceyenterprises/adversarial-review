# Suppress exhausted-head reviews during operator holds

## Summary

The watcher parks automatic verdict reviews for exhausted PRs carrying an
operator hold. New builder heads leave no pending verdict request, and existing
requests wait without spending an attempt. Releasing the hold restores the
automatic verdict if it is still owed. An explicit `force-rereview` request can
still run once on its requested head while the hold is active.

## Interface changes

The `exhausted_head_verdict_suppressed` audit event records the skipped verdict
once per PR head. A held posted row stays posted and a held pending request
stays pending. Release can use the existing posted-to-pending request and
pending-to-reviewing claim. A hold observed after claim restores the pre-claim
row under the session guard. Review settlement uses its existing transitions.

## Verification

`npm run lint`, `npm run typecheck:contracts`, and
`bash demo/research-finding-walkthrough.sh` passed. The pre-fix watcher
claim-loop tests reproduced the hold failure. The six focused offline cases
passed after the fix, including both unheld custody cases.
