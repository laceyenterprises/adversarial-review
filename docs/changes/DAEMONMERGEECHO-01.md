# DAEMONMERGEECHO-01

## Summary

Daemon and closer merge attempts classify subprocess output separately from
Node's command echo. A silent interruption sends the attempt through the
existing bounded merge loop, which checks live PR state before another click.
Historical daemon refusals based only on a command echo allow re-evaluation.

## Interface changes

Merge failure diagnostics include the exit code and signal and keep the ends
of stdout and stderr. A message-only transport error supplies diagnostics when
stderr is empty. Known command echoes are stripped using the original arguments
so a multiline commit body stays out of the diagnostic.

When a follow-up read confirms the exact head merged after a silent
interruption, the daemon records the closure. The read alone cannot identify
who executed the merge, so it does not issue an automation merge-action receipt.

## Verification

Ten focused cases in `test/ama-daemon-merge.test.mjs` and
`test/ama-hammer-retry-cap.test.mjs` passed with the fix. Restoring the old
implementation reproduced the silent timeout failure in both callers.
`execGhWithRetry` preserved `killed: true`, `signal: SIGTERM`, a null exit
code, and empty stderr from the timed-out fixture process.
