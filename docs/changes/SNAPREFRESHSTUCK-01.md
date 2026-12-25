## Summary

Closure now requests one fresh watcher pass when a durable snapshot-refresh
window expires. A second expiry pages through the existing closure-wait path.
An exhausted wake cap retains its own page receipt at the bounded wait.

## Interface changes

Closure reports `snapshot-refresh-deadline-exhausted` after the retry window.

## Verification

Offline closure-refresh-loop and watcher-daemon-clean-merge fixtures cover the
original window, the one retry, deduplicated escalation, and wake-cap paging.
