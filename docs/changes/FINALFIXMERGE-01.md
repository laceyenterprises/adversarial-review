# FINALFIXMERGE-01

A completed final fix-all handoff supplies its publisher to shared next-action selection and locked closer admission. If both the publisher and head match the repair reservation, the existing hammer route can proceed. The rescue projection exposes the same handoff so the closure sweep can retry it after its deadline.

## Summary

Final remediation exposes the rescue projection through the repair CLI, preserves
repair operator holds before publication custody yields, and checks the recorded
publication head before attaching its launch ID. Locked closer fixtures cover
late publication mismatch and operator holds as well as matching admission.
The primary-change test now names the produced-attestation behavior it covers.

## Interface changes

Repair CLI reservation and early budget/no-open-row replies include `finalFixAll`
with `headSha`, `launchRequestId` and `deadlineAt`, or `null` without proof.
The no-open-row fast path emits `null` without probing the repair ledger.
Persistent store shapes and lifecycle states are unchanged.

## Verification

Passed focused offline runs of `test/inplacerepair-01.test.mjs`,
`test/pr-next-action.test.mjs`, `test/comment-only-final-round-closer.test.mjs`,
`test/watcher-claim-loop.test.mjs`, `test/closer-next-action.test.mjs` and
`test/lanereversal-01.test.mjs` through `node test/run-tests.mjs`.
The broader three-file run exceeded its initial 300-second wrapper deadline;
its 900-second bounded rerun passed all 412 tests.
`npm run lint` passed with zero errors; `npm run typecheck:contracts`,
`node scripts/validate-data-model-catalog.mjs`,
`bash demo/research-finding-walkthrough.sh` and `git diff --check` passed.
Full-suite validation belongs to PR-head CI.

The repair claim fixtures assert a null `finalFixAll` without publication
proof. The state-machine source fingerprint covers the revised lock-held
custody guard, which retains the existing states and transition edges.
