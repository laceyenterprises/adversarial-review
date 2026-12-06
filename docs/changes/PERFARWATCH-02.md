# PERFARWATCH-02 — Cut repeated per-PR reads and unchanged writes in the watcher poll

## Summary

The watcher reuses local Git commit content by full SHA, vocabulary-fatigue
advisories by verified head and base, and `hq repo list` results for 60 seconds.
GitHub linked identity, signature verification and attestation comments stay
live. The watcher skips unchanged TTM lane writes and skips pause-root status
writes only when the live file contains a matching record less than 60 seconds
old. A replaced, corrupt or missing status file is rewritten.

The initial patch measured 125.4 to 89.3 child processes per poll (-29%) and
259 to 197 ms of CPU per poll (-24%) on a synthetic 12-PR fixture. This
measurement predates the review fixes. See
[the postmortem](../postmortems/SEV3-watcher-poll-repeated-per-pr-reads-2026-12-05.md).

## Interface changes

None for operators. `fetchVerifiedCommitFromLocalGit`,
`fetchHeadCloserVerifiedCommit`, `getHeadCloserCommitSuppression` and
`getHeadCloserCommitSuppressionWithBoundedRetry` accept an optional
`commitCache` (from `createImmutableCommitCache()`);
`computeVocabularyFatigueFindingForPR` accepts optional `headSha` and `baseSha`.
The commit subjects and revisions come from one GraphQL response. A revision
mismatch drops the advisory, and reuse requires a confirmed head and base pair.

The state projection confirms the existing transition guards. The watcher can
restore a queued automatic review to the delivered verdict when the current
closer evidence supports the existing suppression rule. When the remote linked
identity or required verification is revoked and there is no other qualifying
evidence, it leaves the queued review eligible for dispatch.

## Verification

- Focused: `npm test -- test/watcher-poll-caches.test.mjs` 8/8 pass; disabling the
  commit cache or the TTM skip fails it. The 40 test files that reference the
  changed modules: 1516/1516 pass. `test/watcher-claim-loop.test.mjs`: 217/217.
- `npm run lint`: 0 errors. `npm run typecheck:contracts`: pass.
  `bash demo/research-finding-walkthrough.sh`: exit 0.
- Diff-selected `npm test -- --base origin/main` outran the 20 minute limit
  after 1178 passes; its one failure (`SMV canonical sandbox smoke`) passes on
  its own on both the base and this tree (load-flaky).
