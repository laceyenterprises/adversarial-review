# Protected paths in guarded remediation publication

## Summary

Hammer and the guarded remediation CLI automatically restore protected paths
outside the original PR diff, then publish the remaining repairs under the
same remote-head lease. Reduction applies to fast-forward candidates. A rewritten candidate with a
protected edit retains its refusal, keeping the newer base and its ancestry
intact. The generated Git commit collapses the candidate range into one
unsigned commit, copies the tip message, and adds an
`Excluded-Protected-Paths` trailer. Signed-commit requirements still apply.
The guarded CLI runs applicable local publication fixtures against the
reduced tree. The published SHA passes through the existing review and CI
gates.

## Interface changes

Successful reduced publications include `excludedProtectedPaths` in the
publication record and report those paths in `followUps[]` and the outcome
comment. An empty reduction retains the protected-path refusal. A reduced
candidate that would erase the PR diff retains the PR-diff refusal.

## Verification

Offline coverage in `test/hammer-api-publish-cli.test.mjs` and
`test/remlabel-publication.test.mjs` exercises both Hammer transports,
protected-file restoration in a local Git repository, empty reductions, the
PR-diff guard and author follow-up reporting.
