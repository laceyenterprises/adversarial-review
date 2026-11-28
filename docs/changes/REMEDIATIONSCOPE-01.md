# REMEDIATIONSCOPE-01 — Remediation file scope

## Summary

Remediation prompts direct workers to edit only the original PR diff, exact
paths cited by findings, and repository-paired companions. The guarded
follow-up and Hammer publishers validate changed paths before pushing.
The companion command `bin/remediation-scope-check.mjs` exposes the same
validation to the native Agent OS PR-update publisher.

## Interface changes

A `remediation-scope-exceeded` refusal records the paths in `followUps[]`.
Remediation replies can use the same optional field to report deferred work.

Ended-round recovery treats a missing review body in older job records as
an empty review. The original diff and repository-paired path rules still apply.

## Verification

Synthetic publisher tests cover in-scope publication, refusal with an unchanged
remote head, finding-named additions, change fragments, generated indexes and
retained candidates. The Hammer CLI fixture verifies refusal before either
publication transport can run. Run the touched Node test files under netguard
with `node --test`, and verify the contracts with `npm run typecheck:contracts`.

[SEV3 report](../postmortems/SEV3-REMEDIATIONSCOPE-01-remediation-expanded-pr-diffs-2026-11-28.md)
