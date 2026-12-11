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

- `refundLateNoWorkVerdicts` probes up to four eligible charges at a time.
  The retry ledger records each probe before the read and gives unresolved
  charges a five-minute cooldown. Proven `work_started` ends late reads for
  that charge. Valid no-work evidence uses `refundUnexecutedHammerDispatch`.
- `maybeDispatchAmaCloser` looks at charges that hold an exhausted budget and
  re-evaluates the cap after a refund. A prior-series refund can release the
  lifetime stop while the current series and target keep their own counts.
- Repeat-no-delivery excludes launches with refund receipts using one ledger
  read. A remaining hold can trigger a sweep of its counted launches, including
  after a pending re-drive has already reset the gate once.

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

Remediation verification ran 11 `bootcrashrefund-01` cases and 75 related
retry, recovery and no-delivery cases through `npm test -- <test files>`
with case filters for the larger files. All 86 passed. `npm run lint` reported
zero errors. `npm run typecheck:contracts`, `node scripts/validate-data-model-catalog.mjs`
and `bash demo/research-finding-walkthrough.sh` passed.
