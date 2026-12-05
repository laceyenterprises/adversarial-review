# Skip unnecessary watcher closure and git fetch work

## Summary

The watcher keeps the merge-disabled audit and R02 operator hold while
skipping posted-review candidate reads and closure evaluation for listed
repositories. The existing review and merge transitions are preserved.

A repository-not-found or authentication failure on a local closer-commit
fetch sends reads for that repository straight to the existing GitHub API
fallback for five minutes.

## Interface changes

None.

## Verification

The offline posted-review, closure and claim-loop suites cover the early
operator hold and the ordinary merge-enabled path. The local git and replayed
commit suites passed, covering repository isolation, cache expiry and the
pull-ref fallback.
