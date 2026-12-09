# DAEMONSIGNAL-02: no null AbortSignal reaches a child process

## Summary

Safety-refusal auto-repair failed with `The "options.signal" property must be an
instance of AbortSignal. Received null` (`ama.automated_recovery.exhausted`,
`repair-dispatch-failed`). `recoverAmaAutomation` defaulted `signal = null` and
forwarded it to `dispatchSafetyStopRepair`, whose `execFileImpl(hq|gh, …, { signal })`
calls reject `null`. All 26 `signal = null` defaults in `src/` are now `signal`
(undefined, which Node ignores), and `posted-review-row.mjs` no longer coerces a
missing signal to `null`.

## Interface changes

None. A missing signal is `undefined` instead of `null`; every consumer already
used `signal?.`. The #2291 guard in `src/metered-gh.mjs` stays as defence in depth
for external callers that still hand in a non-AbortSignal.

## Verification

- `node --test test/safety-stop-repair.test.mjs test/ama-daemon-merge.test.mjs`: pass.
  The new no-signal repair test fails on the base commit with the incident's TypeError.
- `test/ama-daemon-merge.test.mjs` scans `src/` for `signal = null` and `signal: null`
  inside `execFile*`/`spawn`/`fetch` calls.
