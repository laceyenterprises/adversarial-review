# Park closer work on missing companions

## Summary

- Record a missing companion PR as a world stop. The watcher holds the open PR
  until the companion merges or the matching superproject base pointer moves.
  The release returns the PR to ordinary single-flight closer admission.
- The ended read-abort path previously refunded unregistered terminal
  deferrals and skipped the owned-retry receipt. It now records each ended
  launch once, backs off from five to sixty minutes by default, and surfaces
  once at the configured attempt threshold.

## Interface changes

`hammer-terminal-audit` accepts companion metadata already available to the
closer. Watcher closure results expose `waiting-on-companion` with that
repository, branch and PR number when known.

## Verification

`node --test` passed across 13 affected test files, including the stop-origin,
closer custody and watcher claim suites. The new fixtures cover companion
identity, parking across head changes, both release events and unknown-stop
retry pacing. `npm run lint` passed with zero errors and
`npm run typecheck:contracts` passed.
