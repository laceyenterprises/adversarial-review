# Interactive PR opener tenure

## Summary

A stable opener with a canonical interactive identity for the PR is untenured.
The tenure reader returns that result without looking for a dispatched launch.
Missing launch evidence for a dispatched opener or a mismatched interactive ID
still defers closure.

## Interface changes

None.

## Verification

- `node --test test/ten-06.test.mjs` reproduced
  `tenure-build-launch-unavailable` for the synthetic interactive opener on
  main. With the fix, it verifies the no-lookup path, missing launch refusals
  and the existing result when no stable opener can be confirmed.
- `node --test test/watcher-daemon-clean-merge.test.mjs` verifies that the
  background daemon merges a clean interactive PR when its other gates pass.
