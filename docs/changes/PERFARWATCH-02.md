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

- Focused: `npm test -- test/watcher-poll-caches.test.mjs` 8/8 pass; disabling the
  commit cache or the TTM skip fails it. The 40 test files that reference the
  changed modules: 1516/1516 pass. `test/watcher-claim-loop.test.mjs`: 217/217.
- `npm run lint`: 0 errors. `npm run typecheck:contracts`: pass.
  `bash demo/research-finding-walkthrough.sh`: exit 0.
- Diff-selected `npm test -- --base origin/main` outran the 20 minute limit
  after 1178 passes; its one failure (`SMV canonical sandbox smoke`) passes on
  its own on both the base and this tree (load-flaky).
