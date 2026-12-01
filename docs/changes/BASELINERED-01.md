# Merge-base comparison for local validation failures

## Summary

The closer replays failed checks from a completed local mirror battery on a
clean checkout of the PR's merge base. When the same check returns a completed
non-zero result on both trees, the closer records `baseline-red`. If those
are the only failures and the rest of the battery has settled, the closer can
publish and continue to the required GitHub checks for the exact candidate
head. A base pass, timeout or unavailable comparison leaves the candidate
failure blocking. Existing UNKNOWN and custody rules still apply.

## Interface changes

The validation receipt records each `baseline-red` check, its candidate and
base results, and the merge-base SHA. The merge audit carries these results to
the closing comment for the exact merged head.

## Verification

- `node --test` on the affected validation, custody, CI gate and closing-comment
  files completed with 403 passing, one environment-dependent skip and no failures.
  Focused tests also passed for selective replay, publication to a pending
  exact-head CI gate and disclosure after a successor merge.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
