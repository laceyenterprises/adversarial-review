# Data Model — Explicit Re-review Intents

**Owner:** watcher review dispatch

**Store:** `data/reviews.db`, table `explicit_review_intents`

**Source:** `src/explicit-review-intent.mjs`, `src/review-state.mjs`

RETRIGGERDEDUP-01 adds this table during existing review-store initialization.
Accepted label events, CLI requests, rescue `rereview` decisions and remediation
rereview requests record a receipt in the same immediate transaction as the
review reset. Existing actor/provenance checks remain at request boundaries.

| Columns | Contract |
| --- | --- |
| `repo`, `pr_number`, `request_id` | Primary key. Replaying the request cannot reset or dispatch it again. |
| `head_sha`, `actor`, `requested_at` | Immutable request scope, requester and acceptance timestamp. |
| `expires_at` | Legacy column name: acceptance plus a load-scaled waiting-notice threshold (900-second nominal, configurable with `ADVERSARIAL_REVIEW_REREVIEW_MAX_WAIT_SECONDS`; zero uses the nominal fallback). It never expires pending intent, including existing rows. |
| `state` | `pending`, `consumed`, `refused`, `coalesced`, or `parked`. |
| `settled_at`, `reason` | Consumption/refusal time and refusal reason; coalesced receipts name the original request in `reason`. |
| `reviewer_session_uuid` | Consuming review claim, set only by the claim/head/session CAS. |
| `notified_at` | Successful waiting/refusal notice delivery; null retains notification debt across restart. Settlement clears an earlier waiting receipt so the terminal notice can be delivered. |
| `wait_json`, `notified_wait_json`, `notice_comment_id` | Nullable current wait, acknowledged wait and queued comment ID. Equivalent wait messages advance the acknowledged wait without a comment write. |
| `context_json` | Nullable review context. A hammer handoff records its exact head, previous reviewed head, and removed or rewritten lines. Existing rows read as null. |

A partial unique index permits one pending receipt per `(repo, pr, head)`.
Concurrent requests coalesce without changing the waiting threshold. A receipt
with actor `remediation-watch` and ID `remediation:<jobId>:<round>` comes from
follow-up completion. A pending priority request supersedes a worker receipt
at the same head, and the worker receipt and its aliases coalesce to it. The
original notice threshold is retained. A later worker completion coalesces to
an existing priority request and preserves the review row. Receipts remain for
request idempotency; there is no automatic retention sweeper.
A hammer handoff influences admission only while pending or coalesced onto
its current pending exact-head request. The legacy `primary-change-gate`
actor remains readable. A handoff receipt does not bypass the ordinary
same-head attempt ceiling.

The watcher observes waiting before credential and admission holds. An exact-head
pending priority receipt can bypass reviewed-head dedup. Worker completion
receipts follow ordinary deduplication and the existing review ceilings. When
closure takes a capped Comment-only cycle, the writer restores the delivered
review identity and marks the worker receipt `refused` in one transaction.
Cycle-cap hammer routing also refuses a worker receipt only while the routed
row snapshot still matches after asynchronous ownership reads. Terminal
closer-head, same-head budget and fleet-self-repair restorations settle the
receipt atomically with the row change, using distinct refusal reasons.
Failed row comparisons and priority receipts retain their pending intent.
The worker receipt never authorizes an operator override. The existing
head lease, durable reviewing claim and normal rereview ceilings still apply.
Consumption occurs immediately before runtime dispatch under a SQLite write
lock. Earlier capacity deferrals preserve the pending receipt and pending row.

Head movement, terminal PR or exhausted ceiling refuses the request and posts a visible reason.
Capacity, queue depth and credentials defer it indefinitely for that head. After the
waiting threshold the watcher posts an informational notice and edits it when the
rendered message changes. A deleted comment is recovered on the next visible change. Failed delivery retries across restart. Consumed/refused receipts cannot authorize another dispatch.
A positively unstarted launch returns its consumed receipt to pending under the
same session CAS and releases the claim without charging a review attempt. A failure
after process start retains the existing consumed/refused behavior. A typed
model refusal remains terminal if a replacement cannot start. The transferred
intent settles as refused under the replacement session CAS.
Without an explicit `--head-sha`, the retrigger CLI resolves the live GitHub head
before using an empty-response cache fallback. Lookup failures refuse the request
without minting an intent. Explicit head requests retain their existing binding.

Before dismissal, the watcher refreshes live PR head/state, reconciles moved/closed
requests even during admission holds, and defers on unreadable state. Discovery
snapshots cannot authorize dismissal against a newer head.
For an open queued or running exact-head intent, the watcher dismisses only configured
reviewer bots' strictly superseded Request changes using the SVD-02 filter. Current-head,
unknown-head and human reviews remain. Dismissal adds no review or merge authority;
exact-head zero-finding attestation, strict mode, leases and hammer gates are unchanged.
The watcher keeps a bounded process-local cache (512 PRs per database handle).
Live probes and failed dismissal retries run at most once per five minutes for
an unchanged request and discovery head. Successful dismissal checks run once
per request/head while cached; periodic live probes still settle moved/closed
requests during holds. A new request, changed discovery head, eviction or restart
permits a fresh check. This adds no persistent columns or lifecycle states.

After the normal float and separately authorized watcher restart, SRE verifies no new
deadline refusals, no superseded bot block on queued remediated heads, and about zero
capacity-related refusal comments over 24 hours. Worker validation uses temporary stores.

LABELREARM-01 also records waiver-observation requests here. `request_id` is
`operator-waiver-observation:` plus the JSON array of current head and sorted
`[label, eventId]` pairs. `actor` retains the corresponding actor logins. The
review row reason is `operator-waiver-observation: <labels>`. Only a latest
delivered current-head review with exclusively registered gated blockers and
live label applications after that review can create this intent. A transaction
rechecks the posted review snapshot before resetting it. Existing receipt
states, wait observation, claim consumption and retention apply without schema changes.

The waiver observer checks cached label presence before sharing the discovery
cycle's asynchronous operator observation. Present labels are reobserved each
cycle to detect new event IDs; accepted intent remains durably deduplicated.
Only newly accepted intent clears lane and alert state. Refused, spent and
already-pending requests preserve both. The observer never requeues an old
stopped job or changes its stop provenance or round budget. Labels applied
before the gated review require removal and reapplication. No store shape or
receipt lifecycle changes are introduced.

The `hammer-review-handoff` actor uses `primary-reversal:<head_sha>` for the
published head. The receipt carries Git comparison facts into the independent
review prompt, including when the review request coalesces on the same head.
The existing claim CAS and head freshness checks apply. A spent receipt cannot
queue a second pass. The posted exact-head verdict supplies review authority.

A `hammer-review-cycle-cap` receipt uses state `parked` and remains active while
`settled_at` is null. Its head identifies the refused publication for paging.
Its scope is the PR, including later heads. The `reason` stores the prior handoff
count, the applied cap and recorded reviewer tokens. An accepted operator
retrigger with a GitHub label event dated in the park’s UTC second or later
writes the release time to `settled_at` and carries exact-head review
context in its own pending receipt. Subsequent counts include
only hammer handoff receipts accepted on or after that time.
