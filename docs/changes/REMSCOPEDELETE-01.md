# Remediation path reporting

## Summary

Guarded worker, recovery, and Hammer publication report ordinary repairs outside
reviewed scope for the next exact-head review. An old scope policy file has no
effect. The protected CI and hook path rules still apply.

## Interface changes

The native PR-update companion still accepts the same commit identities and
prints the observation as JSON. Exit 3 reports a permanent protected-path
refusal on stdout with `code: "remediation-protected-paths"`, `protectedPaths`
and a transitional `followUps` alias.
Exit 1 reports an unreadable path inventory. The Agent OS publisher's native
handoff is owned by the companion ticket. Deploy its exit-3 handling before
updating the companion on a native publisher. Existing publication observation
records and reviewer context remain readable.

Before deploying, drain or settle in-flight follow-up jobs whose publication
failure sidecars carry `remediation-scope-exceeded` with the old consumer.
Reconciliation logs matching legacy sidecars with the affected job and head.
Matching `remediation-scope-unproven` sidecars can still use the bounded
transient retry after worker exit if the live PR remains open at the expected
head.

On a protected-path refusal, the worker may rebuild the commit without the
refused path edits and retry the guarded publisher once. The reviewer still
sees readable history when an observation cannot be read and gets an explicit
warning about the incomplete comparison.

If the worker exits without a reply, a matching protected-path sidecar records
the refused paths in the failed job and its outcome comment.

## Verification

- `npm test -- test/remlabel-publication.test.mjs test/hammer-api-publish-cli.test.mjs test/deferred-source-custody.test.mjs test/workflow-push-drift-recovery.test.mjs` exercises ordinary repair publication, the exact-head reviewer prompt, unavailable advisory evidence, and protected-path refusals.
- `npm run lint` reported zero errors. ShellCheck on both rendered Hammer scripts reported no new diagnostics.
