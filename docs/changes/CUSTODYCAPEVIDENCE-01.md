# Record the applied re-drive cap in custody evidence

## Summary

Custody re-drive reservations persist the applied cap. When the total attempt
budget is spent and the watcher surfaces an operator decision, the source
receipt and exact-attempt decision record the same cap and surfacing time.

## Interface changes

`source.json` adds the optional integer `redrive.surfaceAfterAttempts` and,
on cap surfacing, `redrive.surfacedByCap` and `redrive.surfacedAt`.
Cap-driven `decision.json` records include the same three fields under
`redrive`. Missing fields leave cap attribution unknown. Earlier receipts
remain readable without migration.

## Verification

- `node --test test/deferred-source-custody.test.mjs test/inconclusiveretry-01b.test.mjs test/closerrereviewrace-01.test.mjs test/hamciauth-01.test.mjs` passed all 118 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
