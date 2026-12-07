# KBREREVIEWCI-01: KB re-reviews do not wait for CI settlement

## Summary

A declared knowledge-base repository has no CI and no branch protection by
design. The closer and cap-rehead paths already read such a head as having its
checks satisfied (`kbNoRequiredChecks`), but the re-review admission guard
did not. An empty rollup normalized to `unknown`, so every pass returned
`ci-settlement-unknown`, the queue slot was refunded and the re-review never
ran.

`guardRereviewCiBeforeReviewer` now applies the same helper, with the same
arguments, after the head-moved check and before the settlement fallthrough.
When the rollup is a known empty list, no required context is missing, the CI
head equals the claimed reviewer head and the helper proves no protection and
no head checks, the guard returns `{ proceed: true, reason: 'kb-no-required-checks' }`.

## Interface changes

None. The guard gains an injectable `kbNoRequiredChecksImpl` parameter
(default: the shared helper) for tests. Non-KB repositories, KB repositories
with any check, the failed-CI, requeue and infrastructure paths, first-pass
review and review policy are unchanged.

## Verification

`node --test test/reviewer-ci-admission.test.mjs`: 76 pass, 0 fail, including
the new cases for a KB repo with no checks, required protection, head checks and
failing checks, a non-KB repo with no checks, and a moved head.
