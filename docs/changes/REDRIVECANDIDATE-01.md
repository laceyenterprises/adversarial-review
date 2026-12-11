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
- `assertHammerSourceValidation` takes the PR target as a third argument.
- `priorValidationFailureContext` takes `{ candidateSaved }`.
- `AUTO_REDRIVE_REASONS`, the retry budget and validation are unchanged.

## Verification

`node --test test/redrivecandidate-01.test.mjs`: persist, same-head start,
moved head, corrupt bundle, dirty worktree, discard, prompt text.
