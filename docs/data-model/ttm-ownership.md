# TTM ownership observations (HOLDOWNER-01)

**Owner:** watcher TTM tracker
**Store:** `data/reviews.db`
**Schema surface:** `src/ttm-owner.mjs`

The tracker observes ownership; these records never authorize admission, dispatch,
retry, hold release, or merge. Existing routing and merge authority are unchanged.

`ttm_owner_state` has one row per `(repo, pr_number)`: `head_sha`,
`review_suppressed` (0/1), `review_reason`, `observed_at`, and nullable
`ownerless_since`. Reviewer gates record decisions they already made. An ordinary
poll preserves a previous suppression until a gate admits review or the tracker
observes a new head. The timeline's current revision takes precedence over a cached
`head_sha`; the cached head is a fallback only when the timeline has none.
Evidence reads ignore cached suppression and reasons from another head. The
tracker itself persists the current `head_sha` and `observed_at` on each poll,
clearing suppression and its reason on head changes even without a reviewer-gate
observation. New heads reset the ownerless clock. The tracker sets
`ownerless_since` on its first unowned observation, preserves it while unowned,
and clears it when ownership returns or the PR becomes terminal. Restarting the
watcher retains the clock. No backdated PR age or TTM budget starts it.

Resolution selects one owner in this precedence: operator hold label, live closer
or remediator, active repair epoch, bounded machine-checkable hold, actionable
review lane, active closure CI wait. Completed
review alone is not a promise to act next. The closer reader uses existing lease
and dispatch exports, including launches keyed to an earlier head and terminal
launch observations. Hold readers use the existing hammer-stop exports; input
change holds need a finite future deadline. A transient retry time and a recorded
quota-reset time are machine-checkable deadlines. Unbounded, released or expired
holds do not own the PR. The shared hammer-hold reader reports `deadlineSource`
only when the stored record contains a deadline, retry/wait time or a stable
observation/companion-merge timestamp. A normalization default based on the
current read cannot establish or renew ownership of an unanchored legacy hold.
Reasons name the declined lanes and hold gap.

Closure CI ownership uses the current head's `bounded-wait` row in the closure
wait store. The `wait-for-CI` action must name actor `ci`, be within the
closure observer's load-aware bound, and have a qualifying observation from
within one watcher interval plus two minutes. A different same-head wait
supersedes the evidence immediately. When no other lane owns the PR, the next
tracker observation starts the ordinary ownerless grace period. This evidence
only applies to the ownerless clock and is read only when other lanes decline.

After more than seven minutes without an owner (one ordinary five-minute watcher
cadence plus two minutes), the existing TTM flag store records STUCK `ownerless`.
Its event key includes the PR head. A merge-eligible terminal head uses a
60-minute `terminal_but_unmerged` threshold with a qualifying owner, and the
existing unowned threshold (10 minutes by default) with closure CI wait ownership
or without readable ownership. Flag
details record the owner, reason and threshold.

`ttm_stuck_pages` is keyed by `(repo, pr_number, head_sha)` and stores `paged_at`.
All STUCK kinds share one page per head through `alert-delivery.mjs`, with every
active reason in the payload. Alert text falls back to the flag kind when a
legacy STUCK flag has no `stallReason`. A receipt is saved only after alert
enqueue succeeds; errors retry next poll. The alert outbox also uses a
deterministic PR/head identity, so losing the tracker receipt after enqueue cannot duplicate the page. Ownership
return or flag resolution does not erase a page receipt. New heads are evaluated
anew. These are observation/delivery records, not blocking gates.

The health collector reads these observations without writing or paging. Offline
regressions are in `test/ttm-owner.test.mjs`, `test/ttm-tracker.test.mjs`,
`test/review-pipeline-health-ttm.test.mjs`, `test/review-pipeline-health.test.mjs`,
`test/watcher-claim-loop.test.mjs`, and the HOLDOWNER-01 alert-delivery fixture.
