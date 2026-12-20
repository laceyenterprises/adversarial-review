## Summary

An overdue repair owner lookup blocked by the watcher's local dispatch read
switch keeps the PR held and points the operator to the loaded watcher plist.

## Interface changes

The repair epoch records `ownerLookupError: dispatch-read-disabled` for that
lookup failure. The page, next-action evidence and TTM use the
`enable-dispatch-reads` action.

## Verification

On main, `node --test test/repairownerscope-02.test.mjs` reproduced the
incorrect `grant-owner-dispatch-read` action for a disabled lookup.
After the fix, all five tests passed. Repository lint reported zero errors,
the contract typecheck passed, and the offline demo delivered a byte-stable
transcript.
