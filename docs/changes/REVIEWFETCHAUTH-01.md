## Summary

The watcher and reviewer use the existing owner-routed GitHub App credential
when they fetch missing PR commits. The credential reaches Git through
HTTPS configuration scoped to the target repository and fetch process.
Fetches without an available App credential continue to use `origin`.

## Interface changes

None.

## Verification

- `npm test -- test/head-closer-local-git-daemon-robust.test.mjs test/reviewer-workspace.test.mjs` passed all 89 tests.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh` passed.
