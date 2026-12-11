# Re-driven hammer starts from the previous run's candidate

## Summary

A hammer stopped by `validation-failed` at publication left its repairs as a
local commit in a worker slot that is torn down. The closer re-drives
`validation-failed` on purpose, but the next hammer restarted from the live PR
head, redid every repair, made the same edit and failed the same validation.

`assertHammerSourceValidation` now saves the candidate (a git bundle of the
commits above the PR head) under the AR state dir, keyed by repo, PR and head
SHA. Hammer bootstrap fast-forwards a re-driven hammer's worktree onto it when
the worktree is clean and at that head, and the prompt appended for the
re-drive says the repairs are applied and only the reported validation failure
remains. Any other case logs one `HAM candidate: not applied (<reason>)` line
and starts fresh.

## Interface changes

- New `bin/hammer-candidate.mjs apply|discard` and
  `src/ama/hammer-candidate-handoff.mjs`.
- `assertHammerSourceValidation` takes the PR target as an optional third
  argument and uses `HAM_REPO` and `HAM_PR_NUMBER` for omitted fields. Candidate
  operations require a repository and a positive PR number.
- Candidate apply validates the head before touching stored bundles, ignores
  interrupted saves when detecting head movement, and keeps the bundle after
  worktree errors. Candidate failures include a bounded Git diagnostic.
- `priorValidationFailureContext` takes `{ candidateSaved }`.
- `AUTO_REDRIVE_REASONS`, the retry budget and validation are unchanged.

## Verification

`npm test -- test/redrivecandidate-01.test.mjs` covers persistence, same-head
start, target and head validation, moved heads, interrupted saves, Git
diagnostics, worktree failures, discard, and prompt text.
