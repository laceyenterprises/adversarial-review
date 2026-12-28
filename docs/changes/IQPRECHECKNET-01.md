# Hammer edit pre-check GitHub route

## Summary

Retry the exact review read through the closer's metered `gh api` route when
the direct connection is refused and the launch provides an HTTPS proxy
for a restricted worker. Full-network workers keep the existing Octokit path.

## Interface changes

The pre-check reports the existing `closure-gate-read-unavailable`
infrastructure reason when a connect refusal prevents it from reading the
review.

## Verification

`npm test -- test/hamscope-01.test.mjs` passed all 18 tests in one worker,
including the restricted route, full-network direct read, and refusal cases.

The canonical controller process-census test in the same PR gives its inner
check three seconds for both Python processes to start on busy runners. The
fixture still sleeps for six seconds, so it continues to exercise the timeout.
