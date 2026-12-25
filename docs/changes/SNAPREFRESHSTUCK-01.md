## Summary

Closure requests one fresh watcher pass when a durable snapshot-refresh
window expires on a refresh or recovery-wait result without same-head daemon
execution. Failed wake writes can retry within the same window. A settled
non-refresh outcome clears the current head's retry window, so a later episode
gets a fresh window. A second expiry pages once per head through closure-wait.
Same-head daemon declines retain three-cycle accounting and closer-revision
re-arm even when the durable deadline has elapsed.
An exhausted wake cap retains its own page receipt at the bounded wait.

## Interface changes

Closure reports `snapshot-refresh-deadline-exhausted` after the retry window.

## Verification

Offline closure-refresh-loop and watcher-daemon-clean-merge fixtures cover the
original window, same-head recurrence, wake write retry, deduplicated
escalation, and wake-cap paging.
