# SCOPEMERGECOMMIT-01: additive-only scope ignores content merged in from the base branch

## Summary

The additive-only scope guard (`src/additive-only-scope.mjs`) scanned every PR
commit's file list. GitHub lists a merge commit's files against its first
parent, so merging `main` into an additive-only PR reported every file `main`
brought in as the PR's own and raised a false high-severity scope violation.
agent-os#13060 was blocked this way by two review docs that were identical to
the merge base.

Merge commits (two or more `parents`) now keep only the files that are also in
the PR's net diff against its merge base: `compare/<base ref>...<head sha>`.
That diff uses the live base ref, not `pr.base.sha`. Files merged in unchanged
from the base drop out. Conflict resolutions, files that differ from both
parents, and content from a non-base parent are in the net diff and still count.
A merge commit entry also counts when its `previous_filename` is in the net
diff, so a rename inside a merge stays visible. The base branch name is passed
verbatim, keeping its case.

The OSS-readiness baseline exception reads the final PR state from the net
diff's non-removed files. A post-merge action removed inside a merge commit, or
one merged in from the base, no longer licenses a baseline change. Without
usable net evidence, the final state comes from the unscoped commit lists.

## Interface changes

- `fetchAdditiveOnlyScopeSnapshot` returns `mergeBaseFiles` (`{ files, truncated }`
  or `null`). It retries the metadata and commit list once when their heads
  disagree. For a PR with a merge commit and matching heads, it compares the
  live base ref against the confirmed head SHA. The compare retries once
  after a transient failure, with a timeout on each attempt.
- `evaluateAdditiveOnlyScope` accepts `mergeBaseFiles`. If that input is
  missing, unreadable or truncated at 300 files, the guard uses the merge
  commit's full file list, which is the old behavior. A truncated merge-commit
  file list is still an inconclusive violation.
- The override label, its non-author and current-head rules, and the allowlist
  are unchanged.

## Verification

`node --test --test-reporter=tap --test-concurrency=1 test/additive-only-scope*.test.mjs test/watcher-additive-only-scope.test.mjs`:
the eight new merge-commit tests pass. The seven older `fetchAdditiveOnlyScopeSnapshot`
tests fail identically on the unmodified base code in a worker environment
(`github-owner-token-unavailable` for the `example/` fixture owner). Two of the
new tests and the new snapshot test fail on the base code, as expected.
