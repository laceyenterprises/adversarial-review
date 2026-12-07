# Daemon clean-merge base reads without an abort signal

## Summary

The shared asynchronous `meteredExecFile` wrapper passes only `AbortSignal`
instances to child processes. The daemon can now read the live PR base at the
merge boundary when its caller supplies `signal: null`.

## Interface changes

None.

## Verification

`npm test -- test/legacy-pr-identity.test.mjs test/ama-daemon-merge.test.mjs`
passed all 140 tests. Both new tests reproduced the failure before the fix.
The existing cancellation test confirmed that an aborted read still rejects.

After the submodule floats, confirm the watcher no longer logs the null-signal
error and eligible clean PRs reach daemon merge.
