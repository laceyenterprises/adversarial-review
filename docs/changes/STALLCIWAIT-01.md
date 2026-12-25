# Bounded CI waits own PR progress

## Summary

The TTM tracker recognizes a same-head bounded closure CI wait while the last
observation is fresh and the closure observer's bound is open. Another
same-head wait supersedes CI ownership, and missing observations expire it
after one watcher interval plus two minutes. The ordinary ownerless grace
period starts on the next tracker observation if no other lane owns the PR.

## Interface changes

TTM can report `closure-wait` ownership. This ownership applies to the
ownerless clock. The tracker reads the existing closure wait database.

## Verification

The TTM owner fixtures cover renewal, freshness and budget expiry, previous-head
waits, legacy rows, and same-head snapshot refresh and tenure evidence failures.
The watcher claim and reviewer timeout fixtures exercise the closure-wait
module through their fixture loaders.
