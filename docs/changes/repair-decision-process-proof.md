# Confirm execution for decision-held repairs

## Summary

Decision-held repairs report a live worker only with complete, session-matched
ledger evidence and a current PID probe. Unknown or absent reads preserve the
reservation and any verified publication. If a reservation is at least ten
minutes old and execution is still unconfirmed, the watcher raises one
`repair-decision-held` alert for that reservation.

## Interface changes

The nullable `ownerLive` field and the existing custody fences remain in use.
A negative publisher lookup can be reused for up to two minutes for the same
head, owner launch, custody state and retry family. Dispatch and process
observations continue on the normal reconciliation cadence.

## Verification

- `npm test -- test/inplacerepair-01.test.mjs` passed all 88 tests. Isolated
  fixtures covered stale and mismatched running rows, custody on unknown and
  absent reads, alert deduplication, and publisher cache expiry and scope.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` reached the terminal state with
  three byte-stable transcript deliveries.

A transient dispatch read leaves a cached missing-publication observation in
place. A permission-denied PID probe leaves worker liveness unknown. The
worker observation does not contain host and kernel process-birth identity,
so a successful local PID probe cannot rule out PID reuse.
