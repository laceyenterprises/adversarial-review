# Diagnose missing pull request CI

## Summary

The [original head](https://github.com/laceyenterprises/adversarial-review/commit/6a6c3d01edc24b0a71c1400e24b4e7caadd78380)
of [PR 2148](https://github.com/laceyenterprises/adversarial-review/pull/2148)
showed no required PR jobs. The exact-head Test workflow listing contained
only [run 46935530494](https://github.com/laceyenterprises/adversarial-review/actions/runs/46935530494),
a successful `workflow_dispatch` with four sharded jobs. The commit check-runs
endpoint also showed those four sharded jobs. The
[unchanged-tree synchronization](https://github.com/laceyenterprises/adversarial-review/compare/6a6c3d01edc24b0a71c1400e24b4e7caadd78380...efbaca3e86c65d1447cd90c6537a2f3dafdf8452)
produced [pull request run 47036425125](https://github.com/laceyenterprises/adversarial-review/actions/runs/47036425125)
and the two unsharded PR checks. The initial delivery cause remains unconfirmed.

## Interface changes

The watcher distinguishes an unobserved PR run, an active or unsuccessful PR
run and a successful PR run whose checks have yet to report. It uses a bounded
read of the Test workflow for Adversarial Review PRs targeting `main`, only
when both expected jobs are absent. A successful manual run is context for
the operator. Gated admission still needs the actual PR checks. The diagnostic
identifies a first review even when an explicit request applies the CI
preflight. See the [follow-up runbook](../follow-up-runbook.md#missing-pull-request-ci).

## Verification

Offline fixtures exercise both review stages, a manual-only run, absent and
queued PR runs, failed and successful runs without PR checks, unreadable
evidence, and PR checks that are queued, failing or green. They also cover
head mismatches, unrelated base branches and concurrent observation dedupe.
Final comment-only remediation adds coverage for unverified rollup heads,
active in-place re-runs, latest completed run selection, and ambiguous PR
associations ahead of older matched runs. The CI preflight also preserves
optional access to the subject's base branch.

`npm run lint` reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
