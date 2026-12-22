# KB remediation dispatch attribution

## Summary

KB follow-up remediation fills missing HQ dispatch attribution with the watcher
session and `pr-merge-orchestration` project already used by KB merge-agent
dispatch. Explicit attribution takes precedence.

## Interface changes

None.

## Verification

`npm test -- test/follow-up-remediation.test.mjs` with the KB cases selected
reproduced the missing `HQ_PARENT_SESSION` error before the fix. All five KB
cases passed after the fix, including dispatch as `iq` with the source agent.
