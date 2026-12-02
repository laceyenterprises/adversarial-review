## Summary

Retained scope-refusal tests use per-test configuration to select enforcement
when the publisher supports it. The public rebase tests trigger the replay
timeout after the fixture creates its locks and installs its TERM handler, or
after Git completes in the completed-replay case.

## Interface changes

None.

## Verification

`node --test test/remediateexec-01.test.mjs test/lac-2252-publication.test.mjs`
passed on the main-based branch with Node 26. The pull request records the
results for both Node versions on the branch and on the scratch merge with
PR #2141.
