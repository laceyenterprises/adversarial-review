# Make held public reviews actionable

## Summary

A completed review held by the public-hygiene scanner projects a pending
adversarial gate for the reviewed head. The private receipt explains what
prevents delivery and retains the original review for inspection.

## Interface changes

The gate reason is `public-hygiene-hold`. The private receipt records
`safe-rendering-unproven` when a text hit remains, or
`clean-scan-unconfirmed` when scanner evidence is inconclusive. The
[publication custody procedure](../STATE-MACHINES-AND-SMOKE.md#public-review-publication-custody)
describes the preservation proof needed for explicit redelivery and the
existing same-binding admission checks. Same-head holds stay parked.

## Verification

The offline fixtures exercise generation, final text refusal, exact-head
settlement, and the pending gate. A separate synthetic scanner outage fixture
reuses the retained generation after scanner recovery, refuses the moved
head, and delivers the complete scanned rendering on the original head.
It checks the findings, verdict, reviewer attribution, capture, attestation,
and private hold receipt.

`npm test -- test/reviewer-generated-review-delivery.test.mjs test/public-hygiene.test.mjs test/adversarial-gate-status.test.mjs`
passed all 151 tests offline. `npm run lint` reported zero errors.
`npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh`
passed.
