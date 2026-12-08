# CAPREHEAD dispatch reservations

Owner: `src/ama/cap-rehead.mjs`. Store:
`data/follow-up-jobs/cap-rehead/<sha256([lowercase repo, PR])>.json`.
The adjacent `.lock` uses an exclusive OS advisory lock for the whole
read/check/reserve/dispatch/update transaction. Process death releases the lock.

Schema version 1 contains `repo`, `prNumber` and append-only `attempts`.
`repo` must be a string matching the caller's repository case-insensitively,
consistent with the lowercase path key. Stored spelling is preserved; casing
changes cannot reset head reservations or lifetime charges.
Each attempt has `headSha`, `workerClass`, `recordedAt` and `status`:
`reserved` precedes the external dispatch, `dispatched` adds `launchRequestId`,
and `unacknowledged` retains a failed/refused/unknown command outcome, preserving
its launch ID when a refused receipt supplies one. A terminal refusal also sets
`refused: true` (optional; absent on older records).
Atomic writes fsync the file and attempt a directory fsync before dispatch. Malformed records
fail closed. There is no automatic deletion, expiry, reset or head refund.

Every attempt counts toward the configured PR lifetime cap, including failed
calls. A prior head remains attempted forever. Previous acknowledged launches
must have terminal launch/retry evidence before another head can dispatch.
An attempt for the current head with no launch ID and no `refused` mark is
unresolved, not owned: each later pass re-invokes `hq dispatch` with that head's
identical idempotency key and saved attempt (no second attempt or charge). A
receipt with a launch ID records it; a terminal refusal is spent; a timeout or
other failure stays `unacknowledged`. The call waits as long as the closer's
`hq dispatch` (`resolveAmaDispatchTimeoutMs`). Unresolved attempts for earlier
heads hold no custody; their head charge and the lifetime cap remain.
No receipt is evidence of a merge or review approval. `hq` receives a stable
PR/head idempotency key. Normal review and closer eligibility own the new head.

## Change notes

CAPREHEAD-02 retains schema version 1 and every existing reservation charge.
Exhausted-cycle dispatch and page suppression change as described below.

The daemon selects branch maintenance with its canonical runtime root.
It reads commit history through `src/ama/history-reader.mjs` and uses
`isHammerCommit` to classify closer activity.
The dispatch prompt binds mode and exact repository/PR/branch/head coordinates;
workers need no helper checkout.
Known exhausted cycles and hammer histories (including an already
divergent primary/final merge base) are squashed onto current main as
one builder commit and pushed with an explicit old-head force-with-lease.
Non-exhausted builder-only histories retain merge-main and a fast-forward push.
Neither variant changes this store or refunds an attempt. A squash carries no
closer provenance; the actual new builder head is classified before receiving
its one exhausted-head verdict with review/remediation budgets preserved.
Unknown cycle evidence refuses dispatch with `cycle-unknown`.

Rescue closeout: each new attempt optionally retains `updateMode` (`squash` or
`merge-main`), resolved with canonical daemon provenance before reservation. Old
records without it remain valid. The corresponding `<key>-<head>.prompt.md`
binds repository, PR, branch and old head with the selected mode. Existing
reserved/dispatched/unacknowledged states and permanent charges are unchanged.
A dispatch or positively live closer/builder/CAPREHEAD custody suppresses the
budget escalation for that pass. Notification delivery rechecks live custody;
terminal/unknown evidence and terminal skip reasons retain ordinary escalation.
