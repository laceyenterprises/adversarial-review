# Skip repeated watcher work for repositories with merges disabled

## Summary

The watcher keeps the merge-disabled audit and R02 operator hold while
skipping posted-review candidate reads and closure evaluation for listed
repositories. The existing review and merge transitions are preserved.

## Interface changes

None.

## Verification

The offline posted-review, closure and claim-loop suites cover the early
operator hold and the ordinary merge-enabled path.
