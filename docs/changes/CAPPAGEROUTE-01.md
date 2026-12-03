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
- An unrouted helper handoff also returns `notificationQueued: "pending-routing"`
  in JSON. Run it as the draining watcher's principal or share an explicit
  `ADVERSARIAL_ALERT_DELIVERY_ROOT` with appropriate ownership and working
  watcher routing; otherwise the page can remain pending indefinitely.
- Repair-cap emitters must supply a non-empty string `dedupKey`; invalid keys
  fail with `alert-dedup-key-required` before enqueue.
- Closure waits emit the one-shot `ama.closure_alert_pending_routing` warning
  and return `alertDelivery: { status: "queued", reason: "alert-routing-unconfigured" }`.
  This transient return is separate from the closer audit's enqueue-failure shape.

## Deployment and rollback

Deploy the new watcher consumer and restart every watcher draining the affected
root before any updated CLI producer runs. Older watchers quarantine
`pending-routing` documents. Before rollback, restore routing and use the new
watcher to drain all pending-routing documents, including inflight work, and
verify delivery receipts. Check the shared root and sink health through the
existing deployment smoke; no live test page is required.

## Verification

- `npm test -- test/alert-delivery.test.mjs test/alert-delivery-timeout.test.mjs test/repairdispatchread-01.test.mjs test/inplacerepair-01.test.mjs test/ama-closer-dispatch-priority.test.mjs` passed all 631 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable transcript deliveries.
- Final comment-only remediation: the same five targeted files passed all
  632 tests, including invalid-key rejection, the helper JSON signal and
  one-shot closure warning/replay suppression.
- `npm test -- test/smv.test.mjs` passed all 11 declaration, drift and sandbox
  smoke tests. `node scripts/validate-data-model-catalog.mjs` validated all
  106 entries. Lint (zero errors), contract typecheck, the offline demo and
  `git diff --check` also passed again.
