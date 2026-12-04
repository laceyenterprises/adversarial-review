# Data Model - HAM Primary Change Refusals

This store is retired. Existing records are historical audit data. The current workflow uses the exact-head review intent and ordinary closer retry. See the [change note](../changes/PRIMARYCHANGE-SIMPLIFY-01.md).


**Owner:** AMA legacy primary-change refusal diagnostics
**Store:** `data/ham-primary-change-refusals.db`
**Runtime surface:** retired. The record shapes below describe historical data.

## Runtime status

REMORPHAN-01 removed the production closer observation writer. Normal watcher
and closer ticks no longer increment this store or page at the refusal threshold.
Existing rows remain historical diagnostics; automatic ownerless recovery and
paging now use [the orphan watchdog](orphan-watchdog.md). The historical rows remain readable for diagnostics.

## Legacy helper schema and lifecycle

An explicit helper invocation creates SQLite table `refusals` on first use. Its
composite primary key is `(repo, pr, head)`; `repo` and `head` are text, `pr` is an integer.
`count` and `paged` are integers defaulting to zero. Each explicit refusal helper
invocation increments `count` in an immediate transaction with a 5,000 ms busy
timeout. At `count >= 3`, the transaction reserves the page with `paged=1`
while `paged<2`, emits `ama_primary_change_refusal_exhausted` and sends a SEV1
page. `paged=2` records confirmed durable enqueue and prevents later sends.
The guard survives process restarts and is scoped to one PR head.

An interrupted `paged=1` reservation retries on the next helper invocation.
A successful enqueue changes the guard to two; a failed enqueue releases it
to zero before rethrowing, so the next observation retries without resetting
the count. It does not claim transport delivery.
The deployed closer and daemon leave this store as historical evidence.
Current recovery follows the bounded closer retry and exact-head review.
[AMA runbook](../RUNBOOK-ama-closure.md#independent-review-of-hammer-changes)

## Retention and migration

There is no automatic expiry or deletion. AMA owns these rows until an operator
archives closed-PR diagnostics; do not delete an open head's page guard to reset
its counter. A new head gets a new row. Schema convergence is idempotent
`CREATE TABLE IF NOT EXISTS`; no existing columns are rewritten.
