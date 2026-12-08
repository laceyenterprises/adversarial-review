# RESCUEHOSTID-01: one-shot closer dispatch resolves host identity

## Summary

A re-drive of a PR at `closure-retry-exhausted` runs the AMA closer in a fresh
one-shot process. The closer's host-identity lookup is synchronous, and the
synchronous transport only reuses an app-contract session that an earlier async
read registered. A fresh process has none, so the SDK threw
`dispatch lookup requires an existing session_token`. That generic error was
classified as the transient `unavailable`, so the closer deferred every time
with `host-identity-unavailable` and never launched.

- `readHostIdentitySync` now classifies the missing-session error as its own
  non-transient reason, `session-missing`, instead of `unavailable`.
- New `readHostIdentity` (async, `src/dispatch-files-client.mjs`) runs the sync
  lookup first. Only on `session-missing` does it register a session once
  through the existing observation-session preparation, then repeats the sync
  lookup with that session. The one-shot lookup enables observations in its
  own environment when the switch is unset, and respects explicit disablement.
  A process with an existing session or cached identity skips registration.
- The closer awaits `readHostIdentity`. If registration fails or the caller
  deadline is spent, it keeps the retryable defer, with the distinct reason
  `host-identity-session-unavailable`. A `session-missing` result that survives
  registration is refused as before, and is logged once.

## Interface changes

- Added export `readHostIdentity`. No new configuration, environment variable,
  gate, check, label or override.
- New identity reasons `session-missing` (non-transient) and
  `session-unavailable` (retryable defer).
- The first read, registration and retry share the original absolute deadline.
- Unchanged: closure budgets, `closure-retry-exhausted` semantics, merge gates,
  the merge lease, review policy and the watcher path.

## Verification

Synthetic transports only, offline: `test/host-identity-cache.test.mjs`
covers the production observation gate with a synthetic SDK, existing-session
reuse and cancellation of a waiter sharing registration. A helper fixture
checks that the first read, registration and retry share a single deadline.
A closer fixture checks retryable deferral and dispatch suppression when
session registration fails.
