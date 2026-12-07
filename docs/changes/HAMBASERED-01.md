# Closer validation does not fail on test files already red on the base

## Summary

When the closer's selected Node test files fail on a clean committed head, the
validator now replays only those files on the PR's merge base with the target
branch in a private clone. A matched base failure or a confirmed hang can
clear the head failure. A hang requires the full no-progress window and
confirmed process drain within the shared deadline. Incomplete head failure
attribution, replay setup faults, changed dependency inputs and failures
absent on the base keep validation red.

When replay stops at a confirmed hang, later files still need cache evidence
valid for the current run. An unreplayed file whose cached result was rejected
keeps validation red.

## Root cause evidence

`test/hammertrim-contract.test.mjs`, `test/follow-up-remediation.test.mjs` and
`test/hamconflictsync-01.test.mjs` each pass when run singly on the current
tree, under the validator's own Node and scratch environment. They are slow:
about 300 s, 210-340 s and 330 s of wall time. Both the runner and the tests'
fixed per-subprocess limits (the load-aware fixture pins an idle host) are
sensitive to host contention, so on a busy closer host the same files overrun
or time out while idle GitHub runners stay green. One bisect run of a single
`hammertrim-contract` case also stalled past 360 s once and passed in 4 s on
rerun. No deterministic code, ambient git config or missing binary was found,
so no test was changed; the base-aware rule is the fix that does not depend on
the host being idle.

## Interface changes

- `src/ama/hammer-preexisting-failures.mjs` (new): `classifyPreexistingFailures`.
- `bin/hammer-validate.mjs`: records `Failed test file:` lines, calls the
  classifier for the selected-tests runner, and writes `preexistingFailures`
  and `baseSha` into the validation receipt. The selected-tests runner now uses
  the reusable controller channel, as the mirror and range-pin runs already do.
- Trusted run directories can cache results in
  `validation-base-results-<base-sha>.json`. Schema version 2 records the idle
  window for confirmed hangs. Standalone runs without a run directory replay
  without caching.

## Verification

- `node test/run-tests.mjs test/hambasered-01.test.mjs` covers matching and
  new failures, incomplete attribution, deadline-clipped replay, cache
  isolation and ownership, stale cache results after an early replay stop,
  and dependency and setup faults.
