# Alert sink readiness reflects current delivery, not historical residue

## Summary

The alert sink's `ready` flag was `pending = inflight = quarantine =
dead-letter = 0`, computed separately in `setHealthDelivered` and
`readAlertSinkHealth`. Quarantine and dead-letter entries are permanent
history, so after one of either the sink read not ready forever, even while
every new alert was delivered. The watcher heartbeat then logged "alert
delivery sink degraded" and never "recovered", and the SDK cutover gate
ARC-28 reported `alert-sink-not-ready` on every run.

Both paths now call one helper, `classifyAlertSinkReadiness`. The sink is
ready when all of these hold:

- pending and inflight are empty;
- a successful delivery has been recorded (`lastDeliveredAt`);
- no quarantine or dead-letter entry is at or after that delivery.

Residue is ordered by the time the sink records for it: a dead-letter
document's own `deadLetteredAt`; a quarantined file's name stamp (the
existing `<ISO with - separators>-<original name>` convention); otherwise the
file mtime. An entry whose time cannot be read blocks readiness rather than
being assumed old. A residue entry stamped at the same instant as the
delivery cannot be ordered and also stays not ready.

Residue is never deleted, moved or rewritten, and stays visible:
`quarantineCount`, `deadLetterCount` and `quarantineEventCounts` are
unchanged. `readAlertSinkHealth` also reports `newestResidueAt`. If a residue
timestamp is unavailable, it returns a null timestamp and identifies the problem
in `healthCheckError`. A directory listing failure still allows a successful
delivery to record `lastDeliveredAt`.

## Interface changes

- `readAlertSinkHealth()` adds `newestResidueAt` (ISO string or `null`).
- A sink that has never recorded a delivery now reads not ready even when
  empty. ARC-28 already required a delivery (`alert-delivery-unproven`), so
  only the heartbeat's view of a brand-new sink changes: it reads degraded
  until the first successful delivery.
- No delivery, retry, quarantine or dead-letter behavior, page text, config
  key, or other ARC-28 reason changed. The heartbeat and ARC-28 code are
  untouched; they follow `ready`.

## Verification

- On `origin/main`, a synthetic sink with a dead-letter and a quarantine
  entry dated before a later successful delivery, and empty pending and
  inflight, returned `ready: false` from `readAlertSinkHealth`, and
  `setHealthDelivered` (through a real drain) wrote `ready: false`. After the
  change both return `ready: true` with counts unchanged.
- `test/alert-sink-readiness.test.mjs` (synthetic fixtures only) covers old
  residue plus a later delivery, newer dead-letter and quarantine residue,
  mtime ordering, a same-instant tie, pending and inflight entries, no
  delivery ever, the delivery write path in both directions, the heartbeat
  logging "recovered" exactly once, and ARC-28 passing on old residue while
  still failing on newer residue. Run against the unfixed source, 8 of its
  11 original cases fail; the 3 that pass are the cases whose answer was
  already not ready.
- Two existing `test/alert-delivery.test.mjs` cases encoded the old rule. One
  asserted an empty sink with no delivery was ready; its fixture now records a
  delivery. The other (quarantine and delivery in one drain under one clock
  instant) is unchanged and passes through the tie rule.
- The affected files passed: `test/alert-delivery.test.mjs`,
  `test/alert-delivery-timeout.test.mjs`, `test/watcher-heartbeat.test.mjs`,
  `test/sdk-cutover.test.mjs` and `test/alert-sink-readiness.test.mjs`.
