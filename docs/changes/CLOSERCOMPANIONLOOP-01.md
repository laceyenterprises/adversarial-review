# Park closer work on missing companions

## Summary

- Record a missing companion PR as a world stop. The watcher holds the open PR
  until the companion merges or the matching superproject base pointer moves
  from the watcher's first verified read. The release returns the PR to
  ordinary single-flight closer admission with the original launch charged.
- The ended read-abort path previously refunded unregistered terminal
  deferrals and skipped the owned-retry receipt. It now records each ended
  launch once, backs off from five to sixty minutes by default, and surfaces
  once at the configured attempt threshold. A retry-record write failure holds
  admission and pages once for the head.

## Interface changes

`hammer-terminal-audit` accepts companion metadata already available to the
closer and records the stop even when that JSON is malformed. The read-only
`pr-blockers` report and rescue classifier show `waiting-on-companion` for
held closer admission and retain the dependency as context for other actions.

## Verification

Affected offline suites cover stop-origin classification, closer custody,
watcher claims, companion identity, parking across head changes, both release
events, read-only reporting and unknown-stop retry pacing.
