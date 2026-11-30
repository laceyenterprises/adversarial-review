# Bound custody re-drives and surface the operator decision

## Summary

Repeat canonical-validation deferrals keep their custody charge. Confirmed
infrastructure failures refund the charge while every reservation advances
the backoff and total attempt cap. At the existing `surfaceAfterAttempts`
limit, the watcher writes the exact-attempt operator decision. Older unsettled
receipts reconcile on the next pass using their persisted count.

## Interface changes

`source.json` adds optional `redrive.totalAttempts`. The retry cap and backoff
use the existing closer inconclusive retry policy. After a nonzero shell exit,
the controller reports the outcome from `close-result.json` when available and
uses `controller-shell-ended` when the receipt has no usable outcome.

## Verification

- The scoped `npm test --` run passed for `test/deferred-source-custody.test.mjs`,
  `test/inconclusiveretry-01b.test.mjs`, `test/hammer-controller.test.mjs`,
  `test/closer-next-action.test.mjs` and `test/pr-next-action.test.mjs`, with
  one environment-dependent skip.
- `npm run lint` passed with zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
