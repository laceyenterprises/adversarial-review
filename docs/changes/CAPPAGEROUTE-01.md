# Queue repair-cap pages pending routing

## Summary

The repair helper can reserve a page without a recipient in its environment.
The existing alert outbox keeps the closure-wait deduplication key and the
watcher resolves routing when it drains the page. A transport failure uses the
outbox retry budget while the repair-cap latch stays reserved.

## Interface changes

- An enqueue pending routing returns `status: queued` and
  `reason: alert-routing-unconfigured`.
- The helper writes `repair-cap notification queued (alert-routing-unconfigured)`
  or `repair-cap notification failed (<code>)` to stderr. A failed enqueue
  preserves the JSON warning that existing callers read.

## Verification

- `npm test -- test/alert-delivery.test.mjs test/alert-delivery-timeout.test.mjs test/repairdispatchread-01.test.mjs test/inplacerepair-01.test.mjs test/ama-closer-dispatch-priority.test.mjs` passed all 631 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable transcript deliveries.
