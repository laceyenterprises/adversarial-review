# Keep advisory CI-cost reads off the daemon merge path

## Summary

In advisory mode (the default; `AMA_CI_COST_MODE` unset or not `blocking`) the
daemon clean-merge attempt no longer calls `fetchCiCost`. Advisory evidence
cannot change the merge decision, and the read cost several sequential GitHub
calls and, for workflow changes, a blocking engine spawn, which pushed the
attempt toward its 40 s operation budget.

## Interface changes

None. The shared predicate treats missing evidence in advisory mode as
`{ ok: true, advisory: 'ci-cost-read-failed' }`; nothing records that field, so
no audit key changes. Blocking mode is unchanged: the same two reads (before
the lease and under it), refusal reasons and hard stop on a failed cost check.

The in-lease read is kept deliberately. Labels, check runs and statuses are
mutable on a fixed head, so the pre-lease evidence cannot stand in for it.

## Verification

`test/watcher-daemon-clean-merge.test.mjs` covers advisory mode (no read, merge
unchanged), and blocking mode (unauthorized change, failed cost check and
unreadable read refuse; an authorized change merges).
