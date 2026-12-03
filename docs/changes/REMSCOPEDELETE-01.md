# Remediation path reporting

## Summary

Guarded worker, recovery, and Hammer publication report ordinary repairs outside
reviewed scope for the next exact-head review. An old scope policy file has no
effect. The protected CI and hook path rules still apply.

## Interface changes

The native PR-update companion still accepts the same commit identities and
prints the observation as JSON. The Agent OS publisher's native handoff is
owned by the companion ticket. Existing publication observation records and
reviewer context remain readable.

## Verification

- `npm test -- test/remlabel-publication.test.mjs test/hammer-api-publish-cli.test.mjs test/deferred-source-custody.test.mjs test/workflow-push-drift-recovery.test.mjs` exercises ordinary repair publication, the exact-head reviewer prompt, unavailable advisory evidence, and protected-path refusals.
- `npm run lint` reported zero errors. ShellCheck on both rendered Hammer scripts reported no new diagnostics.
