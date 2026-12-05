# Watcher environment scans

## Summary

Watcher config loads now enumerate native environment names without a lookup
for each name. App alias discovery sorts only matching names and sees additions,
updates, and removals on subsequent loads. Remediation, diagnostics, and
procedure rendering use the same key enumeration helper.

Both watcher startup scripts use the exported
`AGENT_OS_CFG_FEATURE_FLAGS_ALLOW_MISSING_ALERT_TO` value to decide whether
startup may proceed without an alert destination. The scripts retain the
config export.

## Interface changes

None.

## Verification

- `npm run lint` reported zero errors.
- `npm test -- <focused test files>` passed 562 tests across nine files,
  including the watcher claim loop and synthetic cases for cache key parity,
  app aliases, broker readiness, and repository-owner route environments.
