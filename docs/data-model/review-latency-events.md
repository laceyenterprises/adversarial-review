# Review latency events

**Source of truth:** `migrations/20260911_review_latency_events.sql`, `src/review-state.mjs`, `src/review-latency-event-writer.mjs`, and `src/review-latency-report.mjs`

## Ownership

- Store: `data/reviews.db`
- Table: `review_latency_events`
- Schema: `migrations/20260911_review_latency_events.sql` plus the idempotent
  schema-convergence path in `src/review-state.mjs`
- Writer API: `recordReviewLatencyEvent` in
  `src/review-latency-event-writer.mjs`; `src/review-state.mjs` re-exports it
  for existing callers, and `src/review-mode-latency.mjs` wraps it for the
  RPL-08 `review_mode_selected` event
- Readers: `src/review-latency-report.mjs` and `src/review-latency-cli.mjs`

`review_latency_events` is the durable explicit-event ledger for the review
latency report. It supplements events inferred from `reviewed_prs`,
`reviewer_passes`, and follow-up job files with operator- or runtime-recorded
timestamps for latency boundaries that do not otherwise have a canonical row.

Rows identify either a GitHub PR subject (`repo`, `pr_number`) or a generic
domain subject (`domain_id`, `subject_external_id`, `revision_ref`). The
`event_type` describes the boundary being recorded, while `stage` records the
owning subsystem for display and diagnosis. `recordReviewLatencyEvent` derives
the stage from the event type when callers do not pass one explicitly.
The latency report preserves those generic subject identifiers when building
timelines, so unrelated non-PR subjects cannot be paired across domains.
Diagnostic cache and fallback events use the `diagnostics` stage; they are
shown in report summaries but do not define latency-stage boundaries.

## Event contract

Valid event types are the fixed set accepted by `recordReviewLatencyEvent` and
reported by `collectReviewLatencyReport`:

- `pr_observed`
- `queue_eligible`
- `row_claimed`
- `reviewer_started`
- `reviewer_first_output`
- `reviewer_post_attempt`
- `reviewer_post_success`
- `reviewer_post_failure`
- `reviewer_reaped`
- `reviewer_reattached`
- `settlement_completed`
- `follow_up_created`
- `clean_verdict`
- `rereview_wake`
- `hammer_wake`
- `merge_completed`
- `deploy_observed`
- `smoke_result`
- `cache_hit`
- `cache_miss`
- `cache_stale`
- `cache_coalesced`
- `cache_invalidated`
- `fallback_route`
- `review_mode_selected`
- `exhausted_head_verdict_suppressed`

`exhausted_head_verdict_suppressed` records an operator hold blocking an automatic
verdict. The watcher deduplicates it by PR and head SHA at the `admission` stage.

The `cache_*` and `fallback_route` event types are diagnostic events emitted by
watcher hot-path instrumentation. They are durable so latency reports can show
whether cache and reviewer-fallback behavior is actually being observed, but
they are not latency-boundary events for critical-path duration calculations.

`review_mode_selected` is the RPL-08 record of which review path a reviewer
pass took. It is written by `src/review-mode-latency.mjs` with
`source: 'reviewer'`, `source_ref` set to the reviewer model, and
`reason` set to the mode — one of `slim`, `full`, or `forced-full`. `full` and
`forced-full` are distinct on purpose: `full` means the low-risk predicate in
`src/slim-review-eligibility.mjs` refused the PR, while `forced-full` means an
operator overrode the predicate with the `operator-approved: full-review` label
or the `ADVERSARIAL_REVIEW_FORCE_FULL_REVIEW` environment variable. The payload
carries `mode`, `slim`, `forcedBy`, `lowRiskClasses`, `refusalCodes`, and diff
`stats`, which `collectReviewLatencyReport` folds into the `reviewModes`
summary. Like the other diagnostic types it is not a latency-boundary event.

The payload also carries `singleReview` (SINGLEREVIEW-01): either `null` or
`{ applied, basis, stats }`, the super-small decision for this pass. This key
is recovery state, not only diagnostics. `readSingleReviewDecision` in
`src/review-mode-latency.mjs` reads it back by the same idempotency key
(`review-mode:<repo>#<pr>:<headSha>:<attempt>`). The reviewer-pass reaper uses it
when it re-queues the follow-up for a posted review whose reviewer died. An
`applied: true` value gives that job the single-review round budget
(`currentRound = maxRounds`). A missing row, missing key or read error means
normal rounds. No row is written when slim classification throws; single
review is then never applied, so the reaper's normal-rounds default matches.

`reviewer_reaped` records a bounded capacity release after the owning process
can no longer finish. `reviewer_reattached` records durable process adoption or
successful restart reconciliation. Both use stable idempotency keys so repeated
watcher sweeps preserve one audit event per recovery transition.

Known `hammer_wake` writers are `source: 'follow-up-remediation'` for the
settled clean-review handoff and `source: 'event-driven-hammer-wake'` for the
AMA merge-eligibility or native CI-repair watcher wake reservation in
`src/hammer-wake.mjs`. CI-repair events carry
`reason: exhausted-final-hammer-ci-repair` and remain visible in event telemetry,
but do not end the `clean_verdict_to_hammer_wake` latency segment. That segment
uses the first non-repair wake, so a stale pre-remediation verdict cannot pair
with a red-CI repair wake.

`at` is the event time used for latency calculations. `recorded_at` is the
database insert time and is diagnostic only. `source` and `source_ref` identify
where the event came from, `reason` stores a short human-readable explanation,
and `payload_json` stores structured details. The schema enforces
`json_valid(payload_json)` so readers can parse the payload without treating bad
JSON as a report-time data-quality problem.

## Idempotency and indexes

Callers that can provide a stable event identity should set
`idempotency_key`. Watcher hot-path cache diagnostics must use minute-bucketed
idempotency keys of the form `watcher-cache:<cache>:<event>:<YYYY-MM-DDTHH:mm>`
so per-subject poll loops cannot grow durable rows without bound.
`review_mode_selected` keys on `review-mode:<repo>#<pr>:<head>:<attempt>` so a
restarted or reattached reviewer writes one row per attempt while a genuine
re-review on a new head still records its own mode. The partial unique index
`review_latency_events_idempotency_unique` deduplicates by
`(event_type, idempotency_key)` while still allowing events without an
idempotency key.

`idx_review_latency_events_subject_at` supports per-PR timeline reads ordered by
event time. `idx_review_latency_events_at` supports the latency report's primary
time-window scan. `idx_review_latency_events_type_at` supports type/window scans
used by route-state diagnostics and event-type filtering.

## Change notes

### MLR-01: merge-lane flow projection

`collectReviewLatencyReport` additionally returns `mergeLaneFlow.merged` and `greenToMergedSeconds` using its existing 24-hour fold. For each merged PR receipt it pairs the latest preceding clean-verdict event; samples with no green receipt in the available fold are omitted. These are clean-verdict-to-merge observations, not a new CI eligibility decision. The close-pipeline exporter publishes a trailing-window histogram; no new table, event writer or closure authority is introduced.
