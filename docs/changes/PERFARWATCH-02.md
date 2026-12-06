# PERFARWATCH-02 — Cut repeated per-PR reads and unchanged writes in the watcher poll

## Summary

Closer-commit identity (per full SHA), the vocabulary-fatigue commit scan (per
head) and the `hq repo list` checkout inventory (60 s) are no longer re-read on
every poll; unchanged TTM lane observations and identical pause-root status
records are no longer rewritten. Measured on a synthetic 12-PR fixture: child
processes per poll 125.4 -> 89.3 (-29%), CPU per poll 259 -> 197 ms (-24%). The
-75% / -50% goal was not met; see
[the postmortem](../postmortems/SEV3-watcher-poll-repeated-per-pr-reads-2026-12-05.md).

## Interface changes

None for operators. `fetchVerifiedCommitFromLocalGit`,
`fetchHeadCloserVerifiedCommit`, `getHeadCloserCommitSuppression` and
`getHeadCloserCommitSuppressionWithBoundedRetry` accept an optional
`commitCache` (from `createImmutableCommitCache()`);
`computeVocabularyFatigueFindingForPR` accepts an optional `headSha`. Callers
that pass neither behave exactly as before.

## Verification

- `npm test -- test/watcher-poll-caches.test.mjs test/head-closer-local-git-daemon-robust.test.mjs test/ttm-owner.test.mjs test/watcher-vocabulary-fatigue.test.mjs test/ticket-pipeline-pause.test.mjs test/adapters/operator-linear-triage.test.mjs`
- `npm run lint`, `npm run typecheck:contracts`, diff-selected `npm test -- --base origin/main`
  (results in the PR body).
