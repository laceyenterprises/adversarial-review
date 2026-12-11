# BOOTCRASHREFUND-01: a no-work verdict refunds the closer charge whenever it arrives

## Summary

Two closers for one PR died at boot and the session ledger exported
`no_work` / `boot_killed_before_work` verdicts for both, 9 and 16 minutes after
the launches. The per-PR closer ledger never refunded either charge, so the PR
stayed at `hammer-retry-cap-exhausted` after the harness was repaired.

Both existing refund paths read the verdict of the launch on the PR's current
dispatch record, and only on the tick that observes that launch terminal:

- Proven by reading the code: the dispatch record is keyed by head, so a retry on
  the same head overwrites it. The first launch's charge is then named by no
  record and no pass reads its verdict.
- Proven by reading the code: a verdict absent at the tick that sees the launch
  fail leaves the charge in place and, once the cap reads exhausted, the
  exhaustion branch returns without consulting any verdict.
- Proven by reading the code: the repeat-no-delivery ledger keeps two
  `launch:adapter_boot_crash` attempts for the head after such a failure, which
  refuses a new closer on its own even once the cap is refunded.
- Inferred, not replayed against live data: the exact tick order of the incident.

## Interface changes

- `refundLateNoWorkVerdicts` (`src/ama/dead-hammer-rearm.mjs`): refunds every
  charge whose valid no-work verdict has arrived, through
  `refundUnexecutedHammerDispatch`. It adds no refund rule: the receipt, series,
  jobKey and per-budget guards are the existing ones.
- `maybeDispatchAmaCloser` calls it only when the cap reads exhausted, then
  re-reads the ledger and re-evaluates the cap.
- The repeat-no-delivery gate treats a launch with a `noWorkRefunds` receipt as
  not a delivery attempt, using its existing exclusion path.

No knob, config key, check, label or budget is added.

## Verification

`node --test test/bootcrashrefund-01.test.mjs` passes 7 of 7. Against the base
source the file fails to import the new export; with only the no-delivery
exclusion removed, the end-to-end pass test fails.
Related files `test/ama-dead-hammer-rearm.test.mjs`,
`test/hostrestartroundvoid-01.test.mjs`, `test/hamrefund-01.test.mjs`,
`test/closerreuse-01-replay.test.mjs` and `test/ama-hammer-retry-cap.test.mjs`
pass together (313 tests, 0 failures). ESLint reports nothing for the two
changed source files.
