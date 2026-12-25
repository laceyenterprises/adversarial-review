## Summary

Closure requests one fresh watcher pass when a durable snapshot-refresh
window expires on a refresh or recovery-wait result without same-head daemon
execution. A second expiry pages through the existing closure-wait path.
Same-head daemon declines retain three-cycle accounting and closer-revision
re-arm even when the durable deadline has elapsed.
An exhausted wake cap retains its own page receipt at the bounded wait.

## Interface changes

Closure reports `snapshot-refresh-deadline-exhausted` after the retry window.

## Verification

Offline closure-refresh-loop and watcher-daemon-clean-merge fixtures cover the
original window, the one retry, deduplicated escalation, and wake-cap paging.
