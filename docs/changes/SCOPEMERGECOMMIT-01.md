# SCOPEMERGECOMMIT-01: additive-only scope ignores content merged in from the base branch

## Summary

The additive-only scope guard (`src/additive-only-scope.mjs`) scanned every PR
commit's file list. GitHub lists a merge commit's files against its first
parent, so merging `main` into an additive-only PR reported every file `main`
brought in as the PR's own and raised a false high-severity scope violation.
agent-os#13060 was blocked this way by two review docs that were identical to
the merge base.

For each two-parent merge, the guard excludes paths only when a complete
comparison from the verified base-side parent proves that the merge inherited
them unchanged. Historical comparisons use the merge-base SHA from the live
base-to-head comparison. A merge-only edit still counts if a later commit
restores the path to its base version. Both names of a rename participate in
path matching, and the base branch ref keeps its case.

The OSS-readiness baseline exception reads the final PR state from the net
diff's non-removed files. A post-merge action removed inside a merge commit, or
one merged in from the base, no longer licenses a baseline change. Without
usable net evidence, the final state comes from the unscoped commit lists.

## Interface changes

- `fetchAdditiveOnlyScopeSnapshot` returns the final `mergeBaseFiles`,
  per-merge `baseDiffsByMerge`, and `snapshotComplete`. It retries a mismatched
  metadata and commit-list pair once with bounded reads. If that retry fails or
  still disagrees, the initial list remains available for violation detection.
- `evaluateAdditiveOnlyScope` scans full merge file lists when per-merge
  evidence is unavailable, ambiguous or truncated. A truncated merge file list
  or unverified additive-only snapshot is inconclusive and cannot backfill
  the label. A scope expansion requires a verified current head.

## Verification

`node --test --test-reporter=tap --test-concurrency=1 test/additive-only-scope*.test.mjs test/watcher-additive-only-scope.test.mjs`:
the eight new merge-commit tests pass. The seven older `fetchAdditiveOnlyScopeSnapshot`
tests fail identically on the unmodified base code in a worker environment
(`github-owner-token-unavailable` for the `example/` fixture owner). Two of the
new tests and the new snapshot test fail on the base code, as expected.

Hammer regression cases cover a merge-only edit restored by a later merge,
a stale list that would otherwise backfill the label, and a timed-out retry
that preserves the violations in the original list.
