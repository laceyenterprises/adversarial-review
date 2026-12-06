# WATCHERLANESWEEP-01: generation reset skips neutral lanes

## Summary

`resetNoProgressLanesForGeneration` no longer rewrites a lane that has nothing
to reset. At startup after a build or config change it used to rewrite every
per-PR lane file (read, mkdir, temp write, rename), which on a directory of
several thousand mostly-neutral lanes stalled polling for minutes.

A lane is neutral when it is `active`, has zero counters, null fingerprints and
`firstNoProgressAt`, no stalled event, operator reason or selected action, is
self-resolving and is not hammer-routed. Neutral lanes are **skipped**, not
removed. Removal is not equivalent to having no lane file: it would drop the
operator-decision alert debounce that `clearNoProgressLane` clears, and the
`lastRunAt` anchor that ownership recovery reads for a matching head. A skipped
lane keeps its old `watcherGeneration`, which nothing reads for behaviour; the
next `recordNoProgressLaneRun` stamps the current one. Because
`fingerprint` is null, the next walk is never the same series, so the count
starts fresh with no carried-over stall.

Lanes that carry state are reset exactly as before, including generation history
and the retained operator-alert debounce.

## Interface changes

None. No new configuration, sweeper, gate or check.

## Verification

- `npm test -- test/watcher-poll-starvation.test.mjs`: 121 pass, 0 fail.
- The mixed-directory and fresh-series tests fail with the skip disabled.
