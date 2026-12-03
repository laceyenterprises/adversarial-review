# LIVEPACKREVIEW-01

## Summary

The exact-head reviewer receives observed build pack and DAG ticket states. A
live pack edit is blocking under this rule only when it changes a running or
pending ticket's acceptance criteria, scope or dependencies. Changelog entries,
contract corrections supported by merged code, and edits to finished tickets use
normal review and merge eligibility.

## Interface changes

Removed the operator waiver label, synthetic cross-edit findings, gate-stamp
exemption, live-pack merge preflight and operator-edit proof. The generated-path
helper now leaves build pack findings in ordinary remediation. Stored compact
review findings and deferral evidence remain readable for historical accounting.
The closure runbook records a one-time explicit-review migration for PRs held
on the retired label, preserving stopped jobs and remediation budgets. The wait
inventory records the pre-model pack-read and shared ticket-read budgets.
Unavailable ticket reads now log fixed, redacted reason codes while preserving
unknown prompt facts and the existing review rule.

## Verification

The live-pack fixtures exercise the normal prompt assembly, ticket state
projection, unknown observations, and the merge eligibility and review events
for simulated clean and blocking reviewer output. They require no network or
Agent OS host.
Final advisory remediation adds stopped-hold migration coverage, remediation
prompt and file-list error coverage, isolated exact-head context fixtures and
ticket-read diagnostic tests. The run-view fixture projects field names and
representative states from a successful read-only `hq dag run show --json`
observation on 2026-12-03; identifiers are redacted and tests remain offline.
Deleted suite timing entries are removed; the live-pack suite hint is refreshed
from its measured 931 ms run.

`npm run lint` completed with zero errors (147 warnings).
`npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh` and
`git diff --check` passed. Targeted `npm test -- <files>` runs passed 370 tests
across live-pack-cross-edit, operator-label-review-wake, livepackhandoff-01,
remlabel-operator-findings, reviewer-ci-admission, explicit-review-intent and
watcher-claim-loop. The PR's managed validation receipt records the result for
the committed head.
