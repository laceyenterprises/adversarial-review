# Review Pipeline Health

`src/review-pipeline-health.mjs` reads the live `data/reviews.db` ledger plus
`data/follow-up-jobs/` and `data/cascade-state/`, then emits both Prometheus
metrics and Sentinel-shaped findings. The collector opens `reviews.db`
read-only, never runs schema convergence from the metrics path, and treats
missing review-state tables or columns as an empty snapshot instead of mutating
the watcher-owned database.

HQ-host state uses the shared `src/hq-root.mjs` resolver: `HQ_ROOT`, then
`AGENT_OS_HQ_ROOT`, then `~/agent-os-hq`. Programmatic callers can supply
`env` for this lookup or override `hqRoot` explicitly, so the collector and
the pipeline daemons observe the same state directory.

When terminal reconciliation is enabled, the collector may open `reviews.db`
writable only after verifying that the current process UID matches the database
file owner, so an operator shell cannot create wrong-owned SQLite WAL sidecars.
The live `gh pr view` terminal-state probe uses bounded transient retries for
timeouts, TLS/network drops, and HTTP 5xx-style failures; non-transient failures
are still reported immediately in the reconciliation summary.

Operator-held accounting uses only the merge-enforced labels `no-merge-hold`,
`do-not-merge`, and `merge-agent-skip`. Open PRs with those labels are omitted
from queue depth, open-row failure/stall classifiers, conflict findings, TTM
pressure and imported dirty-backlog counts. `no-merge`, `no-auto-merge`, and
`hold` do not suppress accounting or orphan watchdog admission. Pipeline-owned
labels such as `merge-agent-stuck` remain visible.

Hold filtering is explicit on counting reads. Terminal reconciliation still
probes held pending and posted PRs, and lifecycle outcome totals retain every
row. The shared PR map retains held rows so their merge-park records remain
subject to normal freshness cleanup rather than being deleted as absent PRs;
held parks and stale closer leases do not raise stall findings. If a legacy
ledger lacks `labels_json`, counting reads keep their unfiltered population and
`held` is unknown (`null`), rather than silently reporting an empty queue.

`expiredNextActions` (CLOSURERECOVERYEXEC-01) is a snapshot-only section. It
reads the shared next action that the watcher's no-progress lane ledger
(`data/watcher-no-progress-lane/*.json`) stores for each PR head. It reports
every owner whose deadline has passed, except the `refresh` class, which is
only a re-read cadence. Each item carries its age (`ageMs` past `deadlineAt`),
action/actor/reason/row and a `closureRecovery` flag. Totals are
`expiredCount`, `closureRecoveryExpired` and `oldestAgeMs`; at most 50 items
are listed, oldest first. Closed or merged PRs are omitted. The section adds no
finding, metric or page, because the selected executor and closure-wait own
escalation.
Only the selected 50 entries can open read-only custody diagnostic databases
to populate optional `recoveryCustody` evidence; counts cover all expired entries.

Run locally:

```sh
npm run pipeline-health -- --prometheus
npm run pipeline-health -- --sentinel
```

The Grafana dashboard lives at
`observability/grafana/review-pipeline-health.json`.

## Repository renames (REPORENAME-01)

The watcher records GitHub's numeric repository ID and node ID from its normal
organization listing. The same ID with a new `full_name`, for example
`example-org/alpha` → `example-org/beta`, triggers migration before review
intake. PR `base.repo` payloads (including redirected API responses) can also
detect the change; discovery then retries at a migration boundary. Similar
names never trigger migration. A new ID reusing an old name is distinct and
produces a warning.

Deploy the rename-aware watcher, reviewer and follow-up writers together
through normal deployment before an operator-approved rename. An active owner
defers migration until settlement. A durable pending marker fences cycles
during interrupted migration; startup/next-poll recovery replays it safely.
Do not delete the marker or manually merge colliding state. Inspect the
reported collision or changed file if automatic recovery refuses.

The watcher emits one structured line on a successful ordinary rename:

```text
[repository-rename] {"oldName":"example-org/alpha","newName":"example-org/beta","repositoryId":"123","rows":{"reviewed_prs":1,"reviewer_passes":1},"databases":{},"files":4,"at":"2026-10-30T12:00:00.000Z"}
```

Counts include all installed repo-bearing tables, including zero counts; this
example abbreviates them. `repository_rename_audit` in `data/reviews.db` is the
durable receipt. Console delivery can be lost if the process crashes just
after commit; replay preserves the single durable receipt.

After deployment and the separately approved rename, SRE verifies read-only:

1. The stable ID points at the new name, the durable audit has one row for
   this rename, and the watcher log has one corresponding audit line.
2. An existing open PR has the same review row/pass IDs, attempt count and
   review head under the new name. Subsequent polls request no new review for
   that unchanged head. Its remediation round/job ID, closer lease ID and merge
   ownership still match.
3. No pending recovery marker remains. The next naturally opened new PR gets
   its ordinary first review.

Retain these observations as the live receipt; offline fixture tests do not
prove deployment. HQ Control Plane attestation key continuity is handled by
REPORENAME-02. This change preserves local attestation lookup keys and signed
payloads; it grants no replacement merge authority. The complete
[state audit and recovery contract](data-model/repository-identities.md)
lists the database, file and cache participants.

## Metrics

- `review_pipeline_reviewer_attempts_total`: reviewer first-pass/rereview
  attempts by `status`, `failure_class`, and `pass_kind`. The Prometheus
  output declares this as a gauge because it is a windowed snapshot, not a
  cumulative counter.
- `review_pipeline_failed_attempts_distinct_prs`: distinct PR count contributing
  failed reviewer attempts by `failure_class` within the configured
  unknown-rate alert window. This drives the dashboard sub-panel that shows
  whether an unknown spike is one flapping PR or a cross-PR incident.
- `review_pipeline_reviewer_degradation_active`: active reviewer degradation
  count by `failure_class` and `state`. `provider-overloaded` appears as
  `transient-backoff` for HTTP 529/backend capacity signals, while
  `quota-exhausted` appears as `quota-hold` until the stored provider reset
  time or fallback window clears.
- `review_pipeline_outage_active`: 1 when the outage controller is preserving
  reviewer attempt budget for currently classified transient infrastructure
  failures.
- `review_pipeline_outage_attempts_not_charged`: count of current reviewer
  failures whose attempt budget was preserved by the outage controller.
- `review_pipeline_token_refresh_pending_refusals` (label `window`): Claude reviewer
  passes started in the trailing window (default 1h) that were refused as
  `token-refresh-pending`, meaning the broker token was waiting on a rotation
  (TOKDZ-01). Refusals are held, not charged, so this gauge is how they stay
  visible. Behind the token-refresh proxy a healthy keychain bridge produces
  none. The JSON snapshot's `tokenRefreshPending.hourly` carries per-hour
  buckets for the last 24h.
- `review_pipeline_token_refresh_pending_refusal_share` (label `window`): those refusals
  as a share of all Claude reviewer picks in the same window.
- `review_pipeline_hcp_preflight_aborted_passes`: current open reviews parked
  before reviewer dispatch because the HCP healthz preflight failed.
- `review_pipeline_hcp_preflight_aborted_reviewer_minutes_lost`: estimated
  reviewer minutes tied to those open HCP preflight-aborted passes.
- `review_pipeline_health_collector_up`: 1 when the collector can open
  `reviews.db` read-only, 0 when the review-state ledger is missing or
  unreadable. Page on the specific unreadable-ledger Sentinel finding for the
  exists-but-unopenable case; keep any `collector_up == 0` page scoped to the
  missing-ledger case or downgrade it to avoid double-paging the same incident.
- `review_pipeline_first_pass_queue_depth`: routed, non-draft open pending PRs whose durable
  watcher dispatch state is first-pass (`rereview_requested_at` is empty and
  no review has been posted yet), excluding rows with a current
  CI-regression-stopped follow-up deferral. Historical `reviewer_passes`
  rows are evidence only; they do not relabel the watcher lane.
- `review_pipeline_pending_queue_depth`: combined routed, non-draft open first-pass plus
  re-review rows waiting in `reviewed_prs.review_status='pending'`, before
  active/requeued/CI-regression-stopped deferrals are split out. Dashboard
  panels or alerts that intentionally need the pre-split combined queue depth
  should migrate to this metric; `review_pipeline_first_pass_queue_depth` is
  first-pass only.
- `review_pipeline_first_pass_wait_seconds`: age in seconds of the oldest
  pending first-pass row.
- `review_pipeline_first_pass_oldest_pending_age_seconds`: age of the oldest
  pending first-pass/rereview row.
- `review_pipeline_rereview_capacity_share`: windowed share of live reviewer
  passes consumed by rereviews. It carries a `window` label derived from
  `reviewerDeathRateWindowMs`; abandoned passes and stale null-ended reviewer
  rows do not count as capacity.
- `review_pipeline_effective_reviewer_concurrency`: maximum overlapping live
  reviewer passes observed inside the reviewer health window. It carries the
  same `window` label and excludes the zombie/abandoned rows reported by
  `review_pipeline_zombie_reviewer_passes`.
- `review_pipeline_queued_rereviews`: open pending rows that are waiting for a
  re-review rather than a first-pass review.
- `review_pipeline_queued_rereview_oldest_age_seconds`: age in seconds of the
  oldest queued re-review row.
- `review_pipeline_ci_blocked_rereviews`: open re-reviews parked at
  `review_status='ci-blocked'` because external CI failed and no remediation
  job is left to requeue. The watcher routes each one to the hammer as owner
  (CIBLOCKHAM-01) and backoff-gates same-head CI rechecks for parked rows so
  the finding remains observable without turning into a GitHub polling loop.
- `review_pipeline_first_pass_ci_orphans`: open first-pass PR heads with a
  failed GitHub checks bucket, no posted review verdict, and no known live
  branch worker. The probe is capped by
  `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_FIRST_PASS_CI_ORPHAN_MAX_PROBED_PRS`
  (default 25) and
  `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_FIRST_PASS_CI_ORPHAN_DEADLINE_MS`
  (nominal default 120s). That deadline and
  `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_FIRST_PASS_CI_ORPHAN_WORKER_STATUS_TIMEOUT_MS`
  (nominal default 30s) remain unscaled in the resolved configuration. Each
  orphan scan sizes a fixed deadline from current host load, and each branch
  worker probe sizes its status-read budget at invocation, including when the
  caller reuses the configuration across health ticks.
- `review_pipeline_first_pass_ci_orphans_collected`: 1 when every eligible
  first-pass CI orphan candidate was probed successfully, 0 when GitHub checks,
  worker-liveness probing, or the configured probe budget left the snapshot
  blind. A blind snapshot is not equivalent to zero orphans.
- `review_pipeline_operational_blocker_rounds`: current stopped remediation
  rounds grouped by operational-blocker category.
- `review_pipeline_operational_blocker_oldest_age_seconds`: age in seconds of
  the oldest unresolved stopped remediation round for each blocker category.
- `review_pipeline_remediation_backlog_jobs`: follow-up job counts by queue
  state.
- `review_pipeline_remediation_oldest_pending_age_seconds`: age of the oldest
  pending remediation job.
- `review_pipeline_remediation_throughput_jobs`: terminal remediation jobs in
  the configured throughput window.
- `review_pipeline_merge_outcomes_total`: `reviewed_prs.pr_state` counts.
  The Prometheus output declares this as a gauge because rows can move between
  states.
- `review_pipeline_duplicate_families_held`: active duplicate families that
  still contain at least one open, unsuppressed, non-ignored member. It has no
  family or PR labels; those bounded details live under
  `snapshot.duplicateFamilies.examples` in JSON.
- `review_pipeline_duplicate_family_oldest_held_age_seconds`: age of the oldest
  active duplicate-family hold, or zero when none are active. This metric also
  has no high-cardinality labels.
- `review_pipeline_operator_held_open_prs`: open PRs deliberately held by an
  operator and excluded from queue and stall counters.
- `review_pipeline_merge_stalled_jobs`: clean `review-settled` or
  `no-remediation-required` verdict jobs whose PR row remains open past the
  merge-stall tick threshold.
- `review_pipeline_conflicting_open_prs`: open non-draft PRs GitHub reports as
  `CONFLICTING` across the configured repository set.
- `review_pipeline_conflicting_open_prs_collected`: 1 when the GitHub open-PR
  listing for every configured repository in the conflicting-PR diagnostic was
  collected successfully, 0 when the listing snapshot is blind. A blind snapshot
  is not equivalent to zero conflicts.
- `review_pipeline_conflicting_open_prs_probe_coverage`: fraction of listed
  conflicting PRs whose local `git merge-tree` probe completed successfully.
  Host-checks-only collection reports `0` when conflicting PRs exist because no
  local probes were attempted.
- `review_pipeline_conflicting_open_pr_shared_path_groups`: local
  `git merge-tree --write-tree --name-only` conflict path groups shared by at
  least `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_MIN_SHARED_PATH_COUNT`
  PRs (default 5), so repeated generated-file or prompt-stamp collisions are
  visible without ticketing on ordinary isolated conflicts.
- `review_pipeline_stale_ama_closer_leases`: AMA closer leases in
  `pending`/`dispatched` with no terminal outcome past the age threshold.
- `review_pipeline_zombie_reviewer_passes`: `reviewer_passes` rows still
  `running` past their effective health threshold. Each row reports its
  `thresholdMs` and `thresholdReason` (`legacy`, `idle`, `ceiling`, or `override`). The watcher poll timeout sweep
  separately fails parseably aged running rows after
  `reviewer.running_pass_timeout_seconds` for legacy passes, or the heartbeat-aware
  idle/ceiling/dead-process rules for streamed passes, with
  `failureClass='reviewer-timeout'` and a specific `failureReason`
  and releases a still-matching `reviewed_prs.reviewing` claim through the
  transient `pending-upstream` timeout path. Matching prefers pass metadata
  `reviewerSessionUuid`; legacy pass rows missing that field can match by same
  head plus a pass start at or after the durable claim start.
- `review_pipeline_reviewer_burst_active`: `1` while an operator burst reviewer
  capacity lease (RPL-07) is active, `0` otherwise. The `state` label carries
  the live lease state (`inactive`, `active`, `expired`, `revoked`). This is
  derived from the durable lease record at `data/reviewer-burst-lease.json`, so
  it is correct even when the health collector runs in a different process from
  the watcher that holds the capacity.
- `review_pipeline_reviewer_burst_slots`: additional first-pass reviewer slots
  the active lease grants on top of the AGY-first steady state. `0` in steady
  state, and `0` again the moment the lease decays — there is no knob that stays
  elevated after a burst.
- `review_pipeline_reviewer_burst_reviews_granted`: non-primary reviews the
  active lease has bought so far. Compare against the lease's `maxBurstReviews`
  in the finding details; this is the always-enforceable limb of the budget
  guard and it bounds the burst even when cost telemetry is missing.
- `review_pipeline_reviewer_burst_ttl_remaining_seconds`: seconds until the
  active lease decays back to steady-state capacity, `0` when no lease is
  active. See `docs/data-model/reviewer-burst-lease.md`.
- `review_pipeline_reviewer_slots`: current open `reviewed_prs` rows in
  reviewer-capacity states, grouped by `state`. The state vocabulary is:
  `active` for `reviewing` rows with a session UUID, pgid, and unexpired lease;
  `settling` for newly launched `reviewing` rows still inside the 60s launch
  guard; `recovered` for rows whose current evidence is active and whose latest
  recovery event is a current `reviewer_reattached`; `stale` for `reviewing`
  rows whose pgid or lease evidence is missing or expired; `retryable` for
  pending/pending-upstream rows, infra-class `failed` rows still below the
  auto-recovery cap, and under-cap `failed-orphan` rows still owned by the
  failed-orphan auto-reclaim path; `reaped` for rows with a current
  `reviewer_reaped` event, which takes precedence over `retryable`; and
  `impossible` for rows that
  cannot be retried automatically, including missing session identity,
  non-infra terminal failures, and infra failures at the cap. This metric is
  derived from `reviewed_prs` plus the latest reviewer recovery event; it is the
  slot-level complement to `review_pipeline_zombie_reviewer_passes` (stale pass
  ledger rows) and `review_pipeline_first_pass_queue_depth` (pending first-pass
  backlog), not a replacement for either.
- `review_pipeline_round_budget_anomalies`: follow-up jobs whose remediation
  rounds exceed the risk-class budget, or final-pass jobs stuck
  `awaiting-rereview` after the budget is exhausted.
- `review_pipeline_ttm_minutes`: median (`quantile="0.5"`) and p90
  (`quantile="0.9"`) open-to-merge duration over the 12h SEV1 measurement
  window.
- `review_pipeline_ttm_open_budget_breaches`: open PRs beyond the
  rounds-aware TTM budget (`base + review_rounds * per_round`).
- `review_pipeline_ttm_stuck_open_prs`: count of current open PRs that are
  not progressing.
- `review_pipeline_ttm_budget_minutes` and
  `review_pipeline_ttm_queue_pressure_multiplier`: derived budget components.
  When the budget model is blind, these and
  `review_pipeline_ttm_open_budget_breaches` emit `NaN` so dashboards show a
  data gap rather than a false-clean zero.
- `review_pipeline_ttm_terminal_clean_rereview_blocked_open`: current open PRs
  whose clean terminal re-review is blocked from closeout.
- `review_pipeline_ttm_terminal_unmerged_stalls_12h`: terminal-but-unmerged
  stall events observed in the last 12h.
- `review_pipeline_ttm_terminal_unmerged_duration_minutes_12h`: max and total
  terminal-but-unmerged stall duration over the last 12h.
- `review_pipeline_launchd_service_up`: required local pipeline LaunchAgents
  loaded state. Host launchd checks are opt-in for the scheduled local
  diagnostic with `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_HOST_CHECKS=1`.
- `review_pipeline_dispatch_spawn_failures`: recent dispatch daemon stderr
  lines matching closer/hammer spawn failure signals such as entitlement-auth,
  403 rate-limit, or exit 65.
- `review_pipeline_hammer_dispatch_stalled`: conflicted PR backlog exists while
  the dispatch daemon log has no recent hammer spawn.
- `review_pipeline_hammer_dispatch_stall_blind`: 1 when the hammer-dispatch
  stall detector cannot decide because its required dispatch log evidence is
  missing; a blind snapshot is a data gap, not a healthy zero.
- `review_pipeline_hammer_runs_total`: terminal hammer passes recorded in the review ledger.
- `review_pipeline_hammer_merges_total`: those passes that merged the PR.
- `review_pipeline_hammer_input_tokens_per_merge`: recorded input tokens from terminal logical hammer closer passes started in the last 30 days, divided by their confirmed merges; NaN when no merge is recorded. A fallback harness retains its logical `metadata_json.workerClass` attribution.
- `review_pipeline_dag_autowalk_healthy`: owner-scoped OJO completed-progress
  health (1 healthy, 0 unhealthy, NaN inconclusive).
- `review_pipeline_argus_jobs`: Argus security review jobs by `bucket`
  (`pending`, `in_progress`, `completed`, `failed`); an uncapped directory count.
- `review_pipeline_argus_oldest_unanswered_job_age_seconds`: age, from enqueue,
  of the oldest pending or in-progress Argus job, labelled `liveness`
  (`verified-by-retirement` while the drain's backlog retirement is fresh,
  else `unverified`); 0 when nothing is waiting.
- `review_pipeline_argus_claim_to_verdict_seconds`: the Argus drain's
  claim-to-verdict latency over the trailing 24h, by `quantile` (`0.5`, `0.9`,
  `max`); NaN when no job closed in the window.
- `review_pipeline_argus_verdicts_24h`: Argus jobs closed in the trailing 24h by
  `verdict` (`approve`, `block`, `needs_verification`, `superseded`, `other`,
  and `failed` for the failed bucket).
- `review_pipeline_argus_drain_running`: Argus reviews running in the watcher's
  drain at its last tick.
- `review_pipeline_sentinel_finding_active`: 1 when a finding code is currently
  firing, 0 after it clears.

### Scrape-Only Metrics

- `review_pipeline_afh_fallback_edge_share`: windowed share of reviewer
  selections carried by each AFH reviewer fallback edge, labelled with
  `edge`, `from`, `to`, `reason`, and `window`.
- `review_pipeline_afh_fallback_supermajority_active`: 1 when one AFH reviewer
  fallback edge carries at least the configured supermajority of reviewer
  selections in the window.

## Reviewer Lane Controls

- `watcher.review_lane_first_pass_burst_limit` (default `2`, canonical env
  `AGENT_OS_WATCHER_REVIEW_LANE_FIRST_PASS_BURST_LIMIT`) bounds first-pass
  priority. After that many successful first-pass dispatches, a pending
  rereview gets the next lane slot. Skipped admissions such as
  `head-dispatch-lease-held`, `already-reviewed-head`, or
  `memory-admission-deferred` do not spend or reset the burst budget.
- `watcher.review_lane_min_share` (default `0.25`) gives each non-priority lane
  a ceiling-rounded floor share of the configured reviewer pool size after
  credential capping while both first-pass and rereview work are pending. Values
  are clamped to `0..0.5`; `0` disables the cross-lane floor and leaves only the
  burst-limit ordering. This submodule's Node watcher loader recognizes the
  key, but operators must not set it in YAML or via canonical env until the
  superproject Python and shell config-loader mirrors also carry it.
- `watcher.review_lane_first_pass_urgent_age_ms` (default `300000`) raises the
  first-pass floor to at least half the pool while rereviews are queued and the
  oldest pending first-pass row has waited past the threshold. The watcher uses
  the durable pass-kind state from `reviewed_prs` (`rereview_requested_at` and
  `posted_at`) plus the pending-since timestamp (`reviewed_at` or
  `last_attempted_at` for first-pass rows), matching the `oldestFirstPass` age
  signal reported by pipeline health rather than the per-tick enqueue time.
  This submodule's Node watcher loader recognizes the key, but operators must
  not set it in YAML or via canonical env until the superproject Python and
  shell config-loader mirrors also carry it.
- Keychain-mode Claude reviewer runtime probes use the same unprivileged
  `launchctl asuser <uid> /usr/bin/true` primitive as reviewer spawn.
  Broker-mode Claude reviewer launches bypass launchctl, so the AFH runtime
  probe reports `claude-broker-transport-no-launchctl`.

## Sentinel Findings

All findings below are ticket/digest diagnostics. The only adversarial-review
page is `adversarial_review.reviewer_stalled`: published reviews have stopped
past the freshness window while at least one open PR awaits first-pass review.
Draft PRs are excluded from the count and oldest wait. The watcher counts a
PR again on the tick that observes it is ready for review, if it still awaits
first pass.
Its action headline is `Reviews stalled — restore reviewer dispatch`.

The reviewer-silence collector shares `REVIEWER_MODELS` and timestamp
normalization from `src/reviewer-pass-posted-review-sql.mjs` with reviewer
routing and review-state readers, so adding a routable model or changing the
stored timestamp contract cannot silently leave this finding behind.

Every configured class is materialized in `models` even with zero posted reviews
in the lookback window, so a class cannot disappear from the surface by being
idle. Two fields separate reporting from alerting, and they are deliberately
decoupled:

- `idleForWindow` — pure reporting. `true` when the class posted nothing inside
  the activity lookback. It never on its own raises the silence finding.
- `silent` — the alerting field. Requires started-pass demand **and** elapsed
  evidence past `thresholdMs`. For a class that never posted in the window the
  evidence is `oldestStartedAgeMs`, the age of the oldest qualifying started
  pass; because `thresholdMs` is at least the 24h floor and `reviewer.timeout_ms`
  is minutes, an in-flight pass can never satisfy it.

`startedPasses` counts qualifying starts (those after the last genuine post, or
all starts in the window when the class never posted). `oldestStartedAgeMs` is
`null` when there is no qualifying start. Both appear in the finding evidence as
`idle_for_window_by_model` and `oldest_started_age_ms_by_model`, so an operator
can distinguish "never posted in window" from a null/corrupt timestamp column.

| Code | Default threshold | Tier | Clears when |
|---|---:|---|---|
| `review:review_state_ledger_unreadable` | `reviews.db` exists but cannot be opened read-only | ticket | the collector can open `reviews.db` read-only again |
| `review:reviewer_death_rate_high` | failed reviewer attempts are >50% of completed+failed attempts over 1h, with at least 3 completed+failed attempts; `running` and `cancelled` are excluded from the denominator | ticket | the settled-attempt window falls below threshold or the minimum-attempt guard |
| `review:reviewer_burst_lease_active` | an operator burst reviewer-capacity lease (RPL-07) is active, so the pipeline is spending above its AGY-first steady state. Reported for the life of the lease; it is a state annunciator, not an alarm about a defect | ticket | the lease decays on its own (TTL, review cap, or budget) or an operator runs `adversarial-review burst revoke` |
| `review:reviewer_model_silent` | a configured reviewer class has started-pass demand but no genuine first-pass/rereview comment past the larger of the 24h floor and that class's recent 95th-percentile post cadence. Two cases qualify: a class with a previous genuine comment inside the activity lookback that has not posted since, with at least one pass started after that comment; or a class with **no** posted review inside the lookback whose **oldest** qualifying started pass is itself older than that threshold. The elapsed gate applies to both, so a healthy in-flight pass can never trip this finding | ticket | the model posts another review inside its cadence-derived silence threshold, or no started-pass demand older than the threshold remains |
| `review:unknown_failure_rate_high` | unknown-classified failures are >30% of failures over 15m, with at least 5 failures and at least 2 distinct PRs contributing unknown failures | ticket | the failure window falls back to threshold or below, the sample floor is no longer met, or unknown failures collapse to fewer than 2 PRs |
| `review:token_refresh_pending_refusals_high` | at least 3 Claude reviewer `token-refresh-pending` refusals over 1h that are also at least 20% of Claude reviewer picks in that window. Refusals are held rather than charged, so the lane goes quiet instead of failing; a sustained count means the keychain bridge is rotating late or the token-refresh proxy is disabled (`ADVERSARIAL_REVIEW_CLAUDE_TOKEN_REFRESH_PROXY`). Never force a broker refresh to clear it: that revokes every live token holder | ticket | the refusal count or share falls below threshold for the trailing window |
| `review:reviewer_degradation_active` | at least one PR is currently held by `provider-overloaded` transient backoff or `quota-exhausted` quota hold | ticket | no active provider-overload backoff or quota hold remains |
| `review:afh_fallback_edge_supermajority` | one AFH reviewer fallback edge carries >=80% of reviewer selections over 1h with at least 5 selections and 2 distinct PRs, including the edge and grounding reason | ticket | the dominant edge falls below threshold, the sample floor is no longer met, the distinct-PR floor is no longer met, or AFH returns to the primary reviewer |
| `review:review_lane_share_supermajority` | one reviewer lane carries >=75% of reviewer starts over the capacity window with at least 5 starts, observed concurrency above 1, and at least 2 distinct queued PRs in the opposite lane whose oldest row has reached the queue-starvation age threshold | ticket | the dominant lane falls below threshold, the sample floor is no longer met, observed concurrency is single-slot, or the opposite lane no longer has aged distinct queued work |
| `review:terminal_review_failure_active` | at least one open PR has terminal reviewer failure evidence in `reviewed_prs` | ticket | the failed review row is retriggered, remediated, or the PR leaves the open population |
| `review:queue_starvation` | oldest pending row in the watcher first-pass lane is >10m old, excluding rows with a current CI-regression-stopped follow-up deferral; `details.starvationCause` is `reviewer-runtime-failure`, `capacity-allocated-elsewhere`, or `no-capacity` | ticket | no pending first-pass row exceeds the age threshold |
| `review:first_pass_ci_orphan` | open first-pass PR head has failed GitHub checks, no review verdict, and no known live worker on that branch; first-pass review is not CI-gated, so this is additive to queue starvation rather than a replacement | ticket | checks pass, a worker owns the branch, a review verdict posts, or the PR leaves the open population |
| `review:first_pass_ci_orphan_probe_blind` | `review_pipeline_first_pass_ci_orphans_collected == 0` because GitHub checks, worker-liveness probing, or the configured first-pass CI orphan probe budget prevented a complete snapshot | ticket | every eligible first-pass CI orphan candidate is probed successfully |
| `review:rereview_ci_blocked` | one or more open re-reviews are parked at `review_status='ci-blocked'` because external CI failed and no remediation job is left to requeue; the hammer owns the head (CIBLOCKHAM-01) and same-head CI probes are backoff-gated | ticket | the PR head moves, CI turns green, remediation is requeued, or the PR leaves the open population |
| `review:rereview_deferred` | pending re-review row remains intentionally deferred behind an active, requeued, or CI-regression-stopped follow-up job for longer than the queue-starvation threshold (default 10m); CI-regression stopped deferrals are matched from persisted `remediationPlan.stop.ciRegression=true` metadata and last only while the stopped-job archive is retained (normally 24h) | ticket | the active/requeued follow-up job finishes and re-arms review, the stopped CI-regression job ages out of the 24h stopped-job archive, the row leaves pending, or the deferral falls below threshold |
| `review:rereview_queue_wait` | oldest pending re-review row without an active, requeued, or current CI-regression-stopped follow-up deferral is older than the queue-starvation threshold (default 10m) | ticket | no pending re-review row without one of those current follow-up deferrals exceeds the age threshold |
| `review:operational_blocker_human_intervention` | one or more stopped remediation rounds include an operational blocker whose text positively asks for human/manual/operator intervention | ticket | no stopped operational blocker requires human intervention |
| `review:remediation_zero_throughput` | oldest claimable pending remediation job is older than the queue-starvation threshold (default 10m) while `follow-up-jobs/in-progress` is empty; pending jobs whose `remediationPlan.retryAfter` is still in the future are excluded as intentionally delayed quota/retry holds | ticket | a remediation job enters progress, the claimable pending queue drains, the oldest claimable pending job falls below threshold, or a retry-delayed job reaches its `retryAfter` and becomes claimable |
| `review:pr_lifecycle_mirror_unverified` | SEN-02 `blind`: the `reviewed_prs` lifecycle mirror has not reconciled against GitHub inside the staleness window (default 15m), or specific open PRs could not be resolved. Both the queue-starvation and terminal-but-unmerged findings select their population from `pr_state='open'` and then threshold on elapsed age, so an unverified row yields an alert that can never self-clear. Never a health verdict, and never suppresses either finding. | ticket | a sweep resolves every open PR against GitHub inside the staleness window |
| `review:malformed_pr_title` | one or more open PRs are recorded `review_status='malformed'` | ticket | malformed rows are recreated, explicitly recovered, or no longer open; known bot-authored prefixless PRs are routed to Argus with `review_status='argus-security-queued'` (ASR-04) and do not trigger this alert; neither do legacy `unroutable-bot-author` rows |
| `review:remediation_backlog` | `follow-up-jobs/pending` has >5 jobs | ticket | pending job count returns to threshold or below |
| `review:merge_stalled` | a `stopped:review-settled` or `stopped:no-remediation-required` job remains open for >3 watcher ticks | ticket | the PR is merged/closed or the settled job is no longer past threshold |
| `review:conflicting_open_prs` | GitHub reports open non-draft PRs as `CONFLICTING`, and at least one local `git merge-tree --write-tree --name-only` conflict path group is shared by the configured minimum PR count (default 5) | ticket | no conflict path group meets the shared-path threshold |
| `review:conflicting_open_prs_unreadable` | SEN-02 `blind`: the GitHub open-PR listing or one or more per-PR merge-tree probes for conflicting-PR diagnostics could not be collected, so the snapshot cannot distinguish "zero conflicts" from "not fully measured". Never a health verdict. | ticket | the GitHub listing and every per-PR probe are collected again |
| `review:conflicting_pr_unowned` | an open conflicting PR has no current-head remediation or merge ownership marker past the unowned-conflict age threshold (default 30m) | ticket | the PR gets a current-head ownership marker, leaves the conflicting/open population, or falls below the age threshold |
| `review:duplicate_family_held_too_long` | one finding per active duplicate family older than 24h, capped at 10 oldest families per snapshot; evidence and `details.evidenceFingerprint` are stable on family ID for Sentinel dedupe | ticket | the family is adjudicated/closed, abandoned, becomes inactive, all remaining members are suppressed or ignored, or its age falls below the configured threshold |
| `review:ttm_budget_breach` | **SLOW** (trend, not alarm): open PR age exceeds a budget DERIVED from the measured merge distribution -- the configured percentile (default p90) of each review-round bucket, weighted-least-squares fitted to `base + review_rounds * per_round` and scaled by measured queue pressure (Little's Law, capped at 3x). Nothing here is a literal; change the distribution and the budget moves. | ticket | the PR merges/closes or falls back under the derived budget |
| `review:pr_progress_stalled` | **STUCK** (page-worthy). A re-review has waited for CI for over 60 minutes or has no reviewer pass after the reviewer progress grace period, a reviewer lease expired, or an open PR has been ownerless for over seven minutes. The re-review progress clock starts when the watcher observes the CI hold end, or at the request if no hold was observed. | ticket | the CI hold ends, a reviewer pass starts, the stale lease settles, or ownership returns |
| `review:rereview_lane_unfair_share` | one open PR consumes a sustained unfair share of recent re-review starts while queued re-review work exists | ticket | re-review starts are no longer monopolized by one PR, or queued re-review work clears |
| `review:ttm_budget_model_unreadable` | SEN-02 `blind`: the merged-PR distribution the TTM budget is derived from could not be read, so no budget exists to compare against. The SLOW finding is withheld this tick; the STUCK findings still evaluate. Never a health verdict. | ticket | `reviews.db` `reviewed_prs`/`reviewer_passes` are queryable again |
| `review:terminal_but_unmerged` | the current head has a merge-eligible completed review or a durable closer certificate and remains open past the applicable threshold (10 minutes by default when unowned or ownership is unreadable, at least 60 minutes with an owner) | ticket | the PR merges/closes, the head loses eligibility, or the current age falls within the applicable threshold |
| `review:daemon_merge_parked` | the AMA daemon clean-merge declined the same PR for the same reason for 3+ consecutive ticks (e.g. `worker-identity-unresolved`, `lease-not-held`; `verdict-not-eligible` routes to the capped hammer). A revoked `operator-approved` label holds one tick without recording a park. | ticket | the PR merges/closes, the daemon's decline reason changes, or the park is not refreshed for two pipeline-health ticks |
| `review:ama_closer_lease_stale` | AMA closer lease is `pending`/`dispatched`, `terminalOutcome=null`, and older than 30m | ticket | the lease reaches terminal state or falls below the age threshold |
| `review:findings_backlog_overdue` | The oldest captured open non-blocking finding exceeds `ADVERSARIAL_FINDINGS_BACKLOG_MAX_AGE_MS` (default 48h). `nonBlockingBacklog` exposes open and unbatched counts, oldest age, applied/dropped per UTC day, unresolved batch error counts and the `progress` drain counts (open, unbatched, batched, stranded, retrying, exhausted, releasedBatches). | ticket | oldest open age returns below the bound or the backlog drains |
| `review:reviewer_pass_zombie` | Legacy running pass exceeds 1.5 times `reviewer.running_pass_timeout_seconds` (default 90m). Heartbeat-aware passes exceed 1.5 times the reaper's idle threshold (default 930s + 50% = 23m15s since progress) or scaled ceiling plus 10m slack (default capped ceiling: 3h10m + 50% = 4h45m since start). The health override caps every effective threshold. Each row records its threshold and reason. A live process group may stay quiet through posting, throttling, or OAuth fallback; inspect liveness before triage. | ticket | no running reviewer pass exceeds its age threshold; the watcher timeout sweep should settle safely reapable rows as `failed` / `reviewer-timeout` |
| `review:reviewer_pass_config_degraded` | Reviewer timeout configuration could not be loaded; health collection continues with safe defaults and reports the load error. | ticket | the reviewer timeout configuration loads successfully |
| `review:stuck_retry_loop` | one or more open PRs remain `review_status='failed'` after infra auto-recovery exhausted its attempt cap (`infra_auto_recover_attempts` at/over the cap, default 3); when the dominant `failure_class` is `diff-too-large`, the failure is deterministic because GitHub refused to serve the PR diff | ticket | no open PR remains failed at/over the infra auto-recovery cap (the review reposts/succeeds, the oversized PR is split or otherwise reviewable by file list, or the PR merges/closes) |
| `review:round_budget_anomaly` | remediation round count exceeds the risk-class budget, or a final-pass job remains `awaiting-rereview` after budget exhaustion | ticket | no follow-up job violates the risk-class round budget |
| `review:config_signature_drift` | a long-lived daemon's last successfully loaded config signature differs from disk beyond the configured drift threshold, including failed reloads after the shared config cache has been reset; also fires when a loaded daemon's config-status file is missing, any status read is malformed or denied, or the status stops updating for longer than the greater of six minutes and three expected daemon ticks | ticket | the daemon reloads the changed config successfully, the disk config is restored to the loaded signature, or the status file is readable, fresh, and reports the daemon back in sync |
| `review:follow_up_consume_interval_slow` | more than five minutes have elapsed since the last consume pass (or daemon start before its first pass), including repeated skipped ticks, or two consume passes in one process are more than five minutes apart; `config-status.json` records `tickDurationMs`, `consumeIntervalMs`, `consumeSkippedReason`, `daemonStartedAt`, and `lastConsumeAt`. Restart gaps do not produce this finding | ticket | a consume pass runs and the daemon remains current |
| `review:daemon_liveness` | required local pipeline LaunchAgent is not loaded | ticket | adversarial watcher, adversarial follow-up, and dispatch daemon labels are loaded |
| `review:daemon_probe_failure` | required local pipeline LaunchAgent loaded state cannot be determined | ticket | launchctl probes can determine loaded state for adversarial watcher, adversarial follow-up, and dispatch daemon labels |
| `review:dispatch_spawn_failures` | dispatch daemon stderr has recent closer/hammer spawn-failure signals over 1h | ticket | no matching recent dispatch daemon stderr lines remain |
| `review:hammer_dispatch_stall_blind` | SEN-02 `blind`: the dispatch daemon log required by the hammer-dispatch stall detector is missing, so the snapshot cannot classify the conflicted backlog as healthy or stalled. Never a health verdict. | ticket | the dispatch daemon log surface is restored or the configured HQ root is corrected |
| `review:hammer_dispatch_stalled_with_conflicts` | conflicted/dirty PRs are present in auto-merge state and no hammer dispatch has been observed in the dispatch daemon log within 2h | ticket | a hammer dispatch is observed in the dispatch daemon log, the conflicted backlog clears, or the log is outside host-check collection |
| `review:dag_autowalk_unhealthy` | OJO latest run failed (including exit 124), scheduler is stale/suppressed, or completed progress is stale | ticket | fresh successful completed progress under the canonical owner |
| `review:dag_autowalk_inconclusive` | OJO is inaccessible, evidence is invalid, or queued/running/warning state does not prove a completed sweep | ticket | canonical evidence establishes healthy or unhealthy progress |
| `review:argus_security_job_stale` | the oldest pending or in-progress Argus security job has waited more than 2h without a verdict (a live head once the drain's backlog retirement is fresh) | ticket | that job reaches a verdict or is retired, and no other job is older than the bound |
| `review:argus_security_drain_not_running` | Argus jobs are waiting and the watcher drain is disabled, erroring, or has not written `data/argus-security-drain-status.json` for three pipeline ticks | ticket | the drain is enabled and writing fresh status, or the queue is empty |

The follow-up daemon gives both reapers a 15-second scan budget through
`ADVERSARIAL_FOLLOW_UP_REAPER_BUDGET_MS`. The closer worktree reaper runs every
five ticks by default (`ADVERSARIAL_FOLLOW_UP_CLOSER_REAP_EVERY_TICKS`), with
its cursor preserved between runs. Its Git worktree removal and worker
teardown are single operations that cannot safely be interrupted halfway
through; the cadence keeps those operations off most consume intervals.

CI-orphan health collection memoizes workspace observations by repository and
branch for one snapshot, including unavailable or incomplete evidence. Scoped
paging uses at most the remaining snapshot deadline (and the ordinary
observation timeout); exhausted or incomplete reads retain probe-blind
diagnostics rather than asserting worker absence. Missing branch refs skip
workspace and dispatch-status reads. A later health snapshot reads afresh.

Each closer reaper pass shares one present-workspace inventory between cursor
discovery and probe-history pruning. An incomplete inventory cannot prove a
worker absent or authorize discovery from partial rows. Each later pass
refreshes the inventory before advancing its saved cursor.

## Argus security lane

The watcher drains `data/argus-security-jobs/` (ARGUSDRAIN-01). Each tick it
claims up to `ADVERSARIAL_ARGUS_DRAIN_MAX_CONCURRENT` (default 2) jobs,
oldest first, and reviews each in a background child process; it never waits
on a review. Before its first claim, and every 30 minutes, it retires jobs
whose PR is merged or closed, or whose head moved, as `superseded`, from a live
GitHub listing. It writes `data/argus-security-drain-status.json` every tick.

- `ADVERSARIAL_ARGUS_DRAIN=off` disables the drain (the status record then says
  `enabled: false`).
- `ADVERSARIAL_ARGUS_DRAIN_MAX_ATTEMPTS` (default 3) failed reviews before a job
  goes to `failed`.
- `ADVERSARIAL_ARGUS_REVIEWER_MODELS` (default `claude,gemini,codex`) orders
  the reviewer models. `reviewer.gemini.mode`, the builder's own model and the
  fleet quota probe then filter and reorder them.
- `GH_ARGUS_REVIEWER_TOKEN` posts findings as the Argus identity; otherwise
  they post under the reviewing model's reviewer bot with an Argus header.
- `ADVERSARIAL_ARGUS_RUBRIC_PYTHONPATH` / `ADVERSARIAL_ARGUS_RUBRIC_PYTHON`
  locate the agent-os ASR-05 rubric; by default it is found beside the deployed
  submodule (`modules/argus/lib/python`).
- A rubric crash, or a `package.json` / `package-lock.json` read that fails
  (a 5xx, timeout or network error, as opposed to a file absent at the ref),
  is a failed review attempt: the job is retried with backoff rather than
  decided by the model without the rubric's authoritative findings, and it
  counts toward `ADVERSARIAL_ARGUS_DRAIN_MAX_ATTEMPTS`.

## Configuration

### Stuck retry-loop failure classes

The stuck retry-loop finding includes `details.dominantFailureClass`,
`details.byFailureClass`, and per-PR `failureClass` evidence. Operators should
branch on that class before retriggering reviews:

- `diff-too-large` means the reviewer could not fetch the PR diff because it
  exceeded GitHub's diff API cap. This is not reviewer auth, quota, or
  infrastructure degradation, and retriggering the same reviewer lane will fail
  the same way. Split the PR, make the changed file list reviewable, close the
  PR, or otherwise resolve the oversized diff condition. The finding clears once
  the affected open PRs no longer remain failed at/over the auto-recovery cap.
- `infra-runtime-missing-library` means reviewer processes died in dyld
  (`Library not loaded`): the host's Homebrew node lost a dylib, usually because
  an upgrade moved `/opt/homebrew/opt/<dep>` under a long-running daemon. It is
  a host fault, not a reviewer or PR problem. Run `hq doctor dylib-drift`,
  restart the daemons it names, then retrigger the affected reviews.
- Other dominant failure classes keep the generic exhausted-auto-recovery
  contract: investigate the reviewer lane for the dominant auth, quota, command,
  timeout, or upstream failure before retriggering the affected reviews.

All thresholds are configurable through environment variables:

- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_DEATH_RATE_WINDOW_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_DEATH_RATE_THRESHOLD`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_DEATH_RATE_MIN_ATTEMPTS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_SILENCE_THRESHOLD_MS`
  (default `86400000`; this is a floor under each model's recent posted-review
  cadence, not a flat alarm threshold)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_ACTIVITY_LOOKBACK_MS`
  (default `604800000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_MODEL_SILENCE_CLASSES`
  (default `claude,codex,gemini`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_LANE_SHARE_SUPERMAJORITY_THRESHOLD`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_LANE_SHARE_SUPERMAJORITY_MIN_PASSES`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_LANE_SHARE_SUPERMAJORITY_DISTINCT_PR_FLOOR`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_AFH_FALLBACK_SUPERMAJORITY_THRESHOLD`
  (default `0.80`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_AFH_FALLBACK_SUPERMAJORITY_MIN_SELECTIONS`
  (default `5`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_AFH_FALLBACK_SUPERMAJORITY_DISTINCT_PR_FLOOR`
  (default `2`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_AFH_FALLBACK_SUPERMAJORITY_WINDOW_MS`
  (default `3600000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_TOKEN_REFRESH_PENDING_WINDOW_MS`
  (default `3600000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_TOKEN_REFRESH_PENDING_THRESHOLD`
  (default `3` refusals per window)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_TOKEN_REFRESH_PENDING_SHARE_THRESHOLD`
  (default `0.2` of Claude reviewer picks)
- `REVIEW_UNKNOWN_RATE_THRESHOLD`
- `REVIEW_UNKNOWN_RATE_WINDOW_MINUTES`
- `REVIEW_UNKNOWN_RATE_SAMPLE_FLOOR`
- `REVIEW_UNKNOWN_RATE_DISTINCT_PR_FLOOR`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_QUEUE_STARVATION_MAX_AGE_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_QUEUE_STARVATION_ADMISSION_WINDOW_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REVIEWER_POOL_MAX_CONCURRENT`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_LIFECYCLE_RECONCILE_STALE_AFTER_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFIG_SIGNATURE_DRIFT_ALARM_MS`
  (default `600000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFIG_SIGNATURE_STATUS_STALE_MS`
  (default `360000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REMEDIATION_BACKLOG_THRESHOLD`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_MERGE_STALLED_MAX_TICKS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_DAEMON_MERGE_PARK_MIN_OBSERVATIONS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_TICK_INTERVAL_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_REMEDIATION_THROUGHPUT_WINDOW_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_HOST_CHECKS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_AMA_CLOSER_LEASE_MAX_AGE_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_RUNNING_REVIEWER_PASS_MAX_AGE_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_DAG_AUTOWALK_MAX_LOG_AGE_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_DISPATCH_SPAWN_FAILURE_WINDOW_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_HAMMER_DISPATCH_STALL_MAX_AGE_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_ARGUS_OLDEST_JOB_MAX_AGE_MS`
  (default `7200000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_CHECKS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_REPO`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_REPO_ROOT`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_MIN_SHARED_PATH_COUNT`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_FIRST_PASS_CI_ORPHAN_WORKER_STATUS_TIMEOUT_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_LAUNCHD_TIMEOUT_MS`
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_REPOS`
  (comma-separated repo slugs; when set, this fully replaces the default
  conflicting-PR repo set)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_CONFLICTING_PR_UNOWNED_MAX_AGE_MS`
  (default `1800000`)
- `ADVERSARIAL_REVIEW_PIPELINE_HEALTH_DUPLICATE_FAMILY_HELD_MAX_AGE_MS`
  (default `86400000`)

The queue-starvation finding uses `details.starvationCause` to choose operator
advice. `reviewer-runtime-failure` means a reviewer already ran and failed, so
inspect that failure before retriggering. `capacity-allocated-elsewhere` means
the admission window saw no first-pass starts, at least one re-review start, and
reviewer concurrency saturated within that same window; inspect lane reservation
and detached-pass accounting before adding host concurrency. `no-capacity` means
no saturated alternate-lane capacity was observed; check watcher liveness,
credential availability, and reviewer degradation first. The admission window is
controlled by the queue-starvation admission-window env var listed above, and
the pool ceiling defaults to the watcher
`watcher.first_pass_reviewer_pool_max_concurrent_reviewers` CFG resolver unless
the health-specific reviewer-pool env override listed above is set.

Later ARP tracks can extend this collector by adding hq remediation and merge
dispatch ledgers to the same snapshot. The current version intentionally ships
against `reviews.db` and the existing follow-up queues so the next silent stall
is visible before those later signals arrive.

## ALR-07 canonical scheduler and collector evidence

Host checks read `hq ojo --owners <owner> job dag-autowalk` with at most three
3-second attempts and 100/250ms backoff (9.35 seconds of subprocess/backoff
budget), retaining the 1 MiB output cap. SQLite busy/locked errors, temporary
spawn/resource failures and subprocess timeouts retry before reporting
`ojo-unavailable`. Permanent failures, malformed JSON and invalid owner/job
evidence do not retry. The owner is selected by
ADVERSARIAL_REVIEW_PIPELINE_HEALTH_OWNER_USER, then the runtime user.
The retired dag-autowalk LaunchAgent and its log mtimes are never probed.
`dagAutowalk.status` is `healthy`, `unhealthy`, or `inconclusive`;
`healthy` is respectively true, false, or null. The Prometheus health metric
uses NaN for inconclusive. Scheduler `staleness.state=fresh` does not erase a
failed latest run or establish DAG advancement. Queued/active singleton work
remains inconclusive until completed progress is established; stale progress
still reports nonprogress. This vocabulary follows ALR-02's locked acceptance:
running, singleflight skip and reset last-green alone are not recovery proof.

GitHub reads (conflict listing, terminal reconciliation and CI-orphan checks)
use the bounded collector bridge, which calls `github-adapter token --role
merge-agent --repo <owner>/<repo>`. The binary comes from `GHA_ADAPTER_BIN`,
`AGENT_OS_GITHUB_ADAPTER_BIN`, or trusted auto-discovery. The adapter checks
the configured App and installation owner. The bridge supplies the resolved
credential only to the metered read. The watcher checks the merge-agent role
across configured organizations at boot and pages for failed identities.
`HQ_PYTHON3` can select Python >=3.11 (default python3.13 on macOS,
python3 elsewhere). Missing adapter, identity, broker or interpreter reports a
blind collector rather than an empty conflict set. Listings at the 100-row cap
are inconclusive; errors expose bounded reason codes rather than raw stderr.
Each `gh` list/state/checks read retries transient TLS/network/HTTP 5xx failures,
subprocess timeouts and temporary spawn/resource failures for at most three
5-second attempts with 100/250ms backoff. The existing 20-second outer bridge
deadline also covers auth resolution and cancels the active child without
retrying cancellation. Auth, permission and malformed-data failures remain
immediately inconclusive. Checks exit codes 1 and 8 are accepted only with JSON
list data; they represent failed/pending checks, not failed collection. The
Node fallback requires an explicit `--repo` value and never guesses a repository
from an omitted argument or uses ambient auth.
The bridge supplies the listing operation absent from older native adapter CLIs
without duplicating credential resolution rules or requiring a superproject edit.

Findings retain ticket-tier disposition and a stable `incident_key` independent
of timestamps, subjects and the aggregate finding set. Both autowalk health
states use the same owner/job key. Queue starvation is still emitted; the
review-freshness detector retains the sole page criterion (actual posted reviews
stop while first-pass work waits). ALR-04 owns downstream episode latching and
page policy; consumers must not derive a new episode from finding-set changes.

Conflict listing requests only the PR fields consumed by the collector. Commit
connections are excluded: the 100-PR listing otherwise expands nested commit
authors beyond GitHub's 500,000-node GraphQL limit, even for an empty repository.
The 100-row truncation and unknown-mergeability checks still fail closed.
For unowned-conflict age, the collector uses the last supplied commit date when
available and otherwise falls back to the PR's `updatedAt` in `ageAnchorTimestamp` (with `ageAnchorSource` recording `committedDate` or `updatedAt` in alert evidence).
Production listings use that fallback, so comments, labels, and other PR activity
can delay the unowned-age alert. Missing or invalid timestamps suppress only
that PR's age-based finding; they do not mark a successful listing unreadable
or suppress shared conflict-path diagnostics.

## Lane-liveness evidence

`laneLiveness` is a version-1 read projection, not another observer. Its
`observedAt` and `lanes.{hammer,daemon,remediation,review}` objects are also
available through the existing CLI's `--lane-liveness` mode. That mode skips all
GitHub/provider/host probes and terminal reconciliation; the normal health JSON
includes the same projection. Consumers never open private review tables.

Each lane reports `available`, `waiting[]` (repository/PR and demand time),
`lastRealEvent` (nullable), `lastRuns[]` (newest first, at most five),
`scanTruncated`, `held: null` and `labelsUnknown: true`. Unreadable inputs,
malformed records, excess demand, or insufficient bounded history set
`available: false` with a fixed safe error code. Exceptions, credentials,
worker output and arbitrary metadata are never exported.

Hammer work requires a succeeded AMA attempt plus a `merged: true`,
`closer-hammer` merge-action receipt with the same repository/PR/head. Daemon
work requires a succeeded `daemon-merge` audit. Remediation work requires a
completed follow-up job's `completion.workerPushedHeadSha` distinct from its
input revision; a resulting or local-only head is insufficient. Review work is
`reviewer_post_success`, never a start, wake, exit or failed post. Historical
successes remain visible after a PR closes. The first observed PR/job time anchors never-active lanes; retry/start bookkeeping cannot reset it. Waiting merge demand uses open
matching-head leases/prompts and daemon parks; explicit hammer handoffs are
excluded from daemon demand. Remediation demand is claimable pending or
in-progress work on open PRs; review demand is pending/reviewing open work.
Undated local hold labels cannot suppress waiting demand.

AMA audits use the canonical `parseAmaAuditDocument` reader, accepting the
leading document with NOOWNER-01 appended hammer records; appended records do
not themselves establish merge work. Prompt demand accepts both legacy
`<repo>-pr-<number>-<head>.md` names and the closer producer's
`<repo>-pr-<number>-<head>-hammer-scratch-<id>.md` names, without reading content.

Scans inspect at most 20,000 directory entries, 2,000 newest documents per
history directory, 2 MiB per document and 2,000 open PRs. Historical SQL reads
select only the latest success and last five outcomes; no new table or event
writer is introduced. Demand truncation is unavailable, including overflow of
either pending or in-progress remediation jobs even with successful completed
history. History truncation is visible and cannot prove absence when no real
event is found.

Sentinel adds the pack-step lane through the existing public DAG/launch status
API, scales the 30-minute window once, and owns finding/dedupe/promotion. D8
starts at warn: seven days with zero false dead-lane findings, checked against
AMA audits, are required before a separate reviewed page-code promotion.
Existing merge gates and offline smoke promises remain unchanged.


HOLDOWNER-01 resolves one owner per open tracked PR: operator hold, live closer or
remediator, active repair epoch, bounded machine-checkable hold, actionable
review lane, then an active same-head bounded closure CI wait. A settled
review alone is not an owner. All STUCK flags now reach the watcher alert path,
once per PR head; ownerless reasons name the declined lanes. Health collection
remains read-only. See [ownership observations](data-model/ttm-ownership.md) for
clock reset, hold deadline and durable delivery semantics.

The PR progress-stalled health finding (see the STUCK table above) retains its ticket tier.
Immediate notification does not depend on that tier: the watcher calls
`pageTtmStuckFlags` for every STUCK kind, including `ownerless`, and emits
`adversarial_review.pr_progress_stalled`. The alert delivery path presents that
event as SEV1 and deduplicates delivery per PR/head through the durable outbox.
The alert ID includes the repository and PR number so Sentinel coalesces
different heads of the same PR under one key while keeping distinct PRs apart.
The pending-review scan and the tracker share two live PR reads per watcher
tick. Each read has a load-scaled ten-second base deadline.

The terminal stall clock uses the completed pass for the current revision.
It starts at the latest of pass completion, same-head posting when recorded,
and the head's recorded wait start. A terminal-remediation certificate uses
the first matching validation attempt in the per-head AMA audit after any
completed review on that head. The same current-head eligibility rule drives the terminal-clean re-review backlog count.
The flag records the selected owner, ownership reason and applied threshold.
Unreadable ownership uses the unowned threshold (10 minutes by default). A live
owner, including a bounded machine-checkable hold, uses the greater of 60
minutes and the configured unowned threshold. Closure CI wait ownership applies
only to the ownerless clock. A different same-head wait supersedes it, and
missing CI observations expire it after one watcher interval plus two minutes.
Operator-held PRs remain excluded from this rule.


## Bounded OS observation export (DOG-15)

`src/review-observations.mjs` is the review-store owner's read-only export for
public OS clients. The CLI adapter accepts OS-supplied roots, exact repository
lists and selectors on stdin; apps call the authorized OS API, never this CLI
or database directly. It imports the existing read-only opener without a daemon
singleton, reconciliation, schema migration, provider call or GitHub request.

`passes` pages retain producer timestamps, statuses and failure metadata;
`reviews` pages join the highest completed pass ID and nullable closeout fields,
matching repository names without case sensitivity across the three tables.
A later failed/running pass cannot replace a completed review. Missing optional
columns produce NULL values; missing pass identity columns suppress the join.
Both are listed in `missing_fields`. A confirmed absent store is
`review_store`, distinct from an unreadable dependency. Pages are limited to
100, offsets to 10000, with exact repository filtering before pagination.
Both `passes` and `reviews` accept `since`, filtering `started_at` and
`reviewed_at` respectively with an inclusive timestamp cutoff. Only `passes`
accepts `ended_since`. A `since` cutoff requires its timestamp column; an absent
column fails as `review time schema unavailable`. Malformed or unsupported
selectors fail as `invalid review selector` before the store is opened.
A complete page conveys neither global absence nor mutation authority.

The export changes no durable state machine, merge eligibility, terminal-PR
rules or HCP-outage hold. Deploy the coordinated OS endpoint and consumer after
both PRs converge; the one-shot adapter loads the deployed owner code each read.
No daemon bounce or host activation was performed as validation. Offline
producer coverage: `node --test test/review-observations.test.mjs`.

### Rename hardening and deliberate parks

Identity conflicts quarantine only the affected repository and emit a deduplicated
SEV2 notice. Inspect the conflicting stable IDs and their retained state; do not
remove a current-name row to make a recreated repository inherit old PRs.
Other repositories continue at the normal discovery cadence. Chained renames
vacate destinations first; interrupted migrations retain their recovery fence.

REPORENAME-02 is a separate required owner-side dependency. Until its HQ
`pr_opened`/worker-identity records resolve the new stable repository identity,
an open renamed PR may intentionally park as `worker-identity-unresolved`.
Expect that park during acceptance; do not waive attestation or identity gates.
An ordinary rename's service-local continuity does not prove HQ cutover.
