## Summary

An overdue repair owner lookup blocked by the watcher's local dispatch read
switch keeps the PR held and points the operator to the loaded watcher plist.

## Interface changes

The repair epoch records `ownerLookupError: dispatch-read-disabled` for that
lookup failure. The page, next-action evidence and TTM use the
`enable-dispatch-reads` action.

The page directs operators to the watcher's per-user LaunchAgent and gives
the startup log marker for session bootstrap failures when only worker
observations are enabled. The first page records the action at escalation.
Next-action and TTM report the current action as observations change.

## Verification

On main, `node --test test/repairownerscope-02.test.mjs` reproduced the
incorrect `grant-owner-dispatch-read` action for a disabled lookup.
After the fix, all five tests passed. Repository lint reported zero errors,
the contract typecheck passed, and the offline demo delivered a byte-stable
transcript.
