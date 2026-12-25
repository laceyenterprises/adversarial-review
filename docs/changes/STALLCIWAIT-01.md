# Bounded CI waits own PR progress

## Summary

The TTM tracker recognizes a same-head bounded closure CI wait until the
closure observer's bound expires. Expiry starts the ordinary ownerless grace
period if no other lane owns the PR. Snapshot refresh and opener scope denial
still reach the existing stall page path.

## Interface changes

TTM can report `closure-wait` ownership. This ownership applies to the
ownerless clock. The tracker reads the existing closure wait database.

## Verification

`npm test -- test/ttm-owner.test.mjs` passed, including active and expired CI
waits, a previous-head CI wait, and a scope-denied snapshot refresh.
