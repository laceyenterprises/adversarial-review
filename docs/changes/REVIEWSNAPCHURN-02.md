# Reviewer snapshots default to host scratch

## Summary

Hosts with a qualifying `worker-tmp` pointer put reviewer workspace churn on
their scratch filesystem.

## Interface changes

The workspace uses `.adversarial-review-workspace` when the scratch root is
owned by the reviewer UID, has group and other writes disabled, and is on a
different filesystem device from `HQ_ROOT`. The explicit workspace setting
takes precedence, and other hosts follow the existing defaults. The workspace
fences and cache lease rules continue to apply. GitHub evidence links recognize
both the canonical and pointer paths.

## Verification

`npm test -- test/reviewer-workspace.test.mjs` passed all 58 tests. The new
fixtures cover scratch selection and fallbacks, both checkout fences, an
archive build, and both spellings of outbound citations.
`npm run lint` reported zero errors, `npm run typecheck:contracts` passed,
and `bash demo/research-finding-walkthrough.sh` produced the byte-stable transcript.
