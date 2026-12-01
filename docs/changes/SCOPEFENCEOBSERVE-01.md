# SCOPEFENCEOBSERVE-01 — Observe out-of-diff remediation paths

## Summary

The scope fence defaults to observe. The guarded worker and Hammer publishers
record paths outside the original PR diff with the published head, so the
next reviewer can judge whether each path belongs in the remediation.
Remediation instructions ask workers to record the reason for each additional
path in `followUps[]`. Workflow and CI gate edits remain operator-only.

## Interface changes

`roles.adversarial.remediation_scope_enforced` defaults to `false`. Enabling
it retains the existing `remediation-scope-exceeded` refusal and `followUps`.
The native scope companion prints `remediation-scope-observed` JSON and exits
0 in observe mode. An enforced scope refusal still exits 3 with the refusal
JSON. The successful worker and Hammer publication receipts include
`scopeObservation` when there are out-of-diff paths.

Touched documentation now cites public PRs or describes the prior behavior
directly. Existing section links still resolve through compatibility anchors,
and the regression fixtures use synthetic repository and launch data.

## Verification

- `npm test --` with the nine affected test files passed all 526 tests.
  Fixtures covered observe and enforce publication, companion admissions,
  CLI status and JSON, re-review at the published head, and the updated prompt
  and configuration. Diff selection classifies the shared config change as
  full-suite work, so validation used explicit file selection.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` completed with three byte-stable
  transcript deliveries.
