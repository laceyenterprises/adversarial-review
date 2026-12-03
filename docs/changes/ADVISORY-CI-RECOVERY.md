# Keep advisory closure after an attested CI fixture repair

## Summary

Failed CI still adds a blocking item to the remediation work order. The
original advisory verdict remains available for closeout when CI failed on
the exact reviewed head and a native follow-up proves an exact fixture-only
repair. Pending CI goes to the existing
observer and green CI goes to ordinary closer validation. Explicit operator
review and changes outside the proved repair scope keep their existing
admission paths. A proven ordinary final-round push retains hammer handoff
when the advisory proof fails.

## Interface changes

The follow-up record has optional source and publication evidence for this
handoff. The completed record preserves the CI work order and its executed
revision. Public commands and reply fields are unchanged.

## Verification

Offline reconciliation fixtures cover a trailer-attested repair with pending
and green CI, an exact ordered rebase, a final-round runtime edit, foreign
failed and published heads, source and reply blockers, and an explicit
operator review receipt.

- `npm test -- test/advisory-ci-recovery.test.mjs` exercises the handoff and review claim.
- `npm run lint` reported zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced the expected byte-stable transcript.
