## Summary

The daemon checks tenure before publishing a docs waiver. On a tenure refusal,
the watcher sets the exact-head gate pending and continues to review admission
in the same poll.

## Interface changes

The docs fast path passes `publishDocsWaiver` to the daemon. Injected
`runDaemonImpl` stubs that simulate an outcome after the tenure check must
await the callback before returning that outcome.

## Verification

`npm run lint` passed with zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.

The targeted suites `test/docs-fast-path-base-read.test.mjs`,
`test/docs-fast-path.test.mjs`, and `test/watcher-claim-loop.test.mjs` passed.
