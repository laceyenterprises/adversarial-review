# KB HQ remediation workspaces

## Summary

Reconciliation accepts the recorded workspace for an HQ `iq` remediation
worker when its parent is a direct worker directory under `$HQ_ROOT/workers`.
Workspace and artifact containment still resolve symlinks before checking paths.

## Interface changes

None. HQ dispatch already persists the worker workspace and its parent.

## Verification

`npm test -- test/follow-up-remediation.test.mjs` passed all 430 tests, including
KB reply reconciliation, out-of-root and symlink rejection, and non-KB reconciliation.
