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
and `unacknowledged` retains a failed, refused or unknown command outcome. The
receipt is read on both zero and non-zero exits, and any launch ID is retained.
A terminal failure receipt or recognized CLI refusal sets `refused: true`.
Optional `dispatchKeyVersion` is `2` for the bounded series using the
dot-separated key. Optional `retryCount` counts replays started after the
initial submission in that series.
Optional `nextRetryAt` is the earliest replay time, in UTC ISO 8601 format.
Atomic writes fsync the file and attempt a directory fsync before dispatch. Malformed records
fail closed. Reservations have no automatic deletion, expiry or head refund.

Every attempt counts toward the configured PR lifetime cap, including failed
calls. A prior head remains attempted forever. Previous acknowledged launches
must have terminal launch/retry evidence before another head can dispatch.
An attempt for the current head with no launch ID and no `refused` mark is
unresolved. At most three replays use the same idempotency key and saved worker
class without charging a second head attempt. The delays after inconclusive
results are one, two and four minutes. The ledger charges replays before
invocation and schedules for the dispatch timeout plus backoff if interrupted
before recording a result. Unresolved current-head entries without `dispatchKeyVersion` retain any saved
backoff. At their next submission they persist version `2` and start the bounded
series at `retryCount: 0` on the existing reservation. Deferred and exhausted
replays skip dispatch preflight and leave the prompt and ledger untouched.
Each call uses the closer's `hq dispatch` timeout (`resolveAmaDispatchTimeoutMs`).
Unresolved attempts for earlier heads hold no custody. Their head charge and
the lifetime cap remain.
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
