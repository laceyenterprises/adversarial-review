# DAEMONSIGNAL-02: no null AbortSignal reaches a child process

## Summary

Safety-refusal auto-repair failed with `The "options.signal" property must be an
instance of AbortSignal. Received null` (`ama.automated_recovery.exhausted`,
`repair-dispatch-failed`). `recoverAmaAutomation` defaulted `signal = null` and
forwarded it to `dispatchSafetyStopRepair`, whose `execFileImpl(hq|gh, …, { signal })`
calls reject `null`. The affected `AbortSignal` inputs now default to
`undefined`, which Node accepts. `posted-review-row.mjs` passes its optional
signal through without substituting `null`.

## Interface changes

An omitted cancellation input is `undefined`. Reviewer runtime results use
`signal: null` when there is no POSIX termination signal, including after JSON
serialization. The #2291 guard in `src/metered-gh.mjs` continues to handle
non-AbortSignal values from external callers.

## Verification

- `node --test test/safety-stop-repair.test.mjs test/ama-daemon-merge.test.mjs`: pass.
  The new no-signal repair test fails on the base commit with the incident's TypeError.
- `test/ama-daemon-merge.test.mjs` checks for `null`, `|| null` and `?? null`
  signal values in inline or locally declared options passed to
  `execFile*`, `spawn` or `fetch`. It also checks JSON serialization for both
  reviewer runtime results when no termination signal was supplied and
  verifies that a posted-review step without a deadline receives `undefined`.
