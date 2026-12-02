# Retry GitHub CLI connection failures during findings collection

## Summary

GitHub CLI DNS and connection diagnostics use the existing transient retry
policy across every `execGhWithRetry` and direct `isTransientGhError` caller,
including merge, comment and adapter paths. Diagnostics prefer stderr and fall
back to the error message only when stderr is empty, so quoted connection
diagnostics in command arguments cannot override permanent stderr failures.
Collection re-reads publication evidence for unfinished launches with
stored DNS and connection errors. This legacy recovery uses a dedicated
predicate, independent of the general transient retry classifier; generic
timeouts, GraphQL server errors and rate limits do not trigger it.
Failed reads preserve custody, the previous diagnostic
and both attempt counts. Overdue reads surface through the existing held-batch
alert. A successful read clears the stale error, and a definitive failure records
its own error. Recovery can settle an existing PR without another dispatch.
If the branch read succeeds and a publisher is still needed, ordinary
collection can submit it on a later pass.

## Interface changes

No signatures or persisted shapes change. Shared GitHub CLI retry behavior
expands to DNS and connection diagnostics as described above; existing
lifecycle states and smoke promises remain unchanged.

## Verification

- `npm test -- test/findings-batch.test.mjs test/findings-batch-grades.test.mjs test/findings-batch-regressions.test.mjs test/gh-cli-auth-outage-remint.test.mjs test/metered-gh-cli.test.mjs` passed all 349 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable transcript deliveries.
- Final comment-only remediation: the same five targeted test files passed all
  363 tests, including permanent HTTP 422 failures with connection diagnostics
  in `--body`, empty-stderr message fallback, and legacy recovery exclusions for
  unrelated transient diagnostics.
