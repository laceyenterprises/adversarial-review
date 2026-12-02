# Retry GitHub CLI connection failures during findings collection

## Summary

GitHub CLI DNS and connection diagnostics use the existing transient retry
policy. Collection re-reads publication evidence for unfinished launches with
stored transient errors. Failed reads preserve custody, the previous diagnostic
and both attempt counts. Overdue reads surface through the existing held-batch
alert. A successful read clears the stale error, and a definitive failure records
its own error. Recovery can settle an existing PR without another dispatch.
If the branch read succeeds and a publisher is still needed, ordinary
collection can submit it on a later pass.

## Interface changes

None.

## Verification

- `npm test -- test/findings-batch.test.mjs test/findings-batch-grades.test.mjs test/findings-batch-regressions.test.mjs test/gh-cli-auth-outage-remint.test.mjs test/metered-gh-cli.test.mjs` passed all 349 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable transcript deliveries.
