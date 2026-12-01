# Record the applied re-drive cap in custody evidence

## Summary

Custody re-drive reservations persist the applied cap. When the total attempt
budget is spent and the watcher surfaces an operator decision, the source
receipt and exact-attempt decision record the same cap and surfacing time.
The final remediation preserves existing decisions byte for byte and skips
source backfills for them. New surfacing evidence is bound to its reservation,
and stale reservation evidence is not reused for a new decision.

## Interface changes

`source.json` adds the optional integer `redrive.surfaceAfterAttempts` and,
on cap surfacing, `redrive.surfacedByCap`, `redrive.surfacedAt` and the available
`redrive.surfacedReservationId`.
New cap-driven `decision.json` records include the same fields under
`redrive`. Missing fields leave cap attribution unknown. Earlier receipts
remain readable without migration. Decision questions and evidence are write-once,
including when automatic recovery is later enabled. Refreshed notices retain
the original recovery reason, and overdue release decisions omit cap attribution.

The initial observation and the hold-locked recheck use the same
`custody-redrive-pending` transition guard with their respective custody evidence.

## Verification

- `node --test test/deferred-source-custody.test.mjs test/inconclusiveretry-01b.test.mjs test/closerrereviewrace-01.test.mjs test/hamciauth-01.test.mjs` passed all 118 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- Final remediation: `npm test -- test/deferred-source-custody.test.mjs test/inconclusiveretry-01b.test.mjs test/closerrereviewrace-01.test.mjs test/hamciauth-01.test.mjs` passed all 151 tests after rebasing onto fresh trunk.
- Final remediation: lint passed with zero errors; contract typechecking,
  the offline research-finding demo, `node scripts/validate-data-model-catalog.mjs`
  (106 entries) and `git diff --check` passed.
