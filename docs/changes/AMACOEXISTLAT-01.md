# Remove repeated watcher closure reads

## Summary

CI-cost scans keep the merge-base file inventory and live cost checks while
skipping per-file patch reconstruction. The daemon reads live PR state for
its post-merge receipt without rerunning the CI-cost scan.

The watcher reuses a moved closer head's authoritative review lookup during
the pass. A review on that head supersedes the dispatch ownership lookup.
The same exact-head, strict review, required-check and merge-lease predicates
govern the existing closure transitions.

## Interface changes

The `ama.coexistence_timing` debug event includes substeps for daemon rollup,
worker identity, CI cost and lease acquisition, and for hammer publication
custody, tenure, local Git and GitHub ownership reads.

## Verification

The offline fixtures count the blob reads and Git diffs removed from CI-cost
scans and verify that live PR and CI checks still run. The watcher fixtures
verify one authoritative review read on the moved head and retain the
daemon's fresh pre-lease, in-lease and post-merge state reads.

`npm run lint` reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
