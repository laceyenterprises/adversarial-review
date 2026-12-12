# Architecture census — adversarial-review closure stack (2026-12-08)

Status: report-only. No code, config or ledger changed. Sections 1 (vocabulary),
2 (executors) and 3 (three proposed passes) are complete.

## 0. Scope, method and caveats

Question: the closure stack grows a new reason string and a new executor for
every failure (this week: cap-rehead #2290/#2296/#2297, closer publication
#2276/#2285/#2289, and a clean APPROVED green PR, agent-os#12262, that looped
`closure-recovery` → `closure-decision-mismatch` after `lifetime-exhausted`
until it was merged by hand). This document counts what exists and what fires.

**Source tree**: `origin/main` at `aea55c009`. **Files covered**: every
`src/ama/*.mjs` (142 files), `src/ama-closure-orchestration.mjs` (3,789 lines),
plus the pure selector `src/pr-next-action.mjs` and its consumers, because the
selector is where the next-action reasons are produced and `src/ama/*` only
consumes them.

**Log window.** `~/Library/Logs/adversarial-watcher.log` (current, rotated
2026-12-06T11:11Z) plus `…log.20261206T111156Z.gz`, read-only, concatenated
(1,223,809 lines). Most watcher lines carry no timestamp, so the window is a
line offset: it starts at the first line stamped at or after
`2026-12-01T17:52Z` (line 314,193) and ends at the last stamped line,
`2026-12-08T17:51Z` — 909,617 lines, 7.0 days. Timestamps come from
`"observedAt"` fields in structured events.

**What "fires" means.** Counts are *log lines* in the window, not occurrences,
using three readers, each stated where it is used:

- `strict`: the literal appears as `reason=X`, `route=X`, `class=X`,
  `"reason":"X"`, `"reasons":[…"X"…]` or `waitClass":"X`;
- structured events counted with `jq` (`hammer_wake`, `ama.closure_blocker`,
  `ama.cap_rehead.*`);
- distinct PRs / PR-heads, where stated.

The tables in 1.3, 1.4 and Appendix A are **lexical**: every quoted kebab-case
literal on a line that mentions `reason`, `waitClass`, `fingerprint`,
`stopKey`, `predicate`, `row:` or `route`, in the files above (606 literals).
That over-includes a few non-reason strings (row ids, action names) and
under-includes reasons assembled from templates (`closure-${reason}`,
`cap-rehead-${reason}`); templates are listed by hand in 1.2.
"Consumers" are other `src/`/`bin/` lines that quote the same literal; a
consumer written as `startsWith`/regex/prefix would be missed.

Reproduce a count: `grep -c '"reason":"retry-exhausted"' <window>`; wake
tables: `grep '"event":"hammer_wake"' <window> | jq -r '[.outcome,.reason]|@tsv' | sort | uniq -c`.

Headline numbers (all in the window):

| measure | value |
|---|---:|
| distinct reason/route literals in the covered code | 606 |
| of which fired at least once (strict reader) | 88 |
| `hammer_wake` events | 10,664 |
| …skipped for `retry-exhausted` or `lifetime-exhausted` | 4,421 (55 + 20 PR-heads) |
| `closure-decision-mismatch` outcome lines | 4,564 across 69 PRs |
| …of those PRs, also had an exhausted-budget wake | 44 PRs, 4,214 lines from the overlap count |
| `ama.cap_rehead.skipped` | 3,360 |
| `ama.cap_rehead.dispatched` | **0** (also 0 in all four rotated logs, which end 2026-11-13, 11-24, 11-30 and 12-06) |
| `ama.closure_blocker` events | 9,968 across 812 PRs |

## 1. The closure decision vocabulary

### 1.1 One fact, many names: budget exhaustion

The hammer retry cap is a single ledger fact
(`evaluateHammerRetryCap`, `src/ama/hammer-retry-cap.mjs:373`). It is
re-named at every layer that reads it. Reason strings that mean "the closer's
budget is spent" and who fires or reads them:

| string | produced at | read at (path:line) | 7d (strict lines) |
|---|---|---|---:|
| `retry-exhausted` | selector `src/pr-next-action.mjs:563`; `src/ama/cap-rehead.mjs:235` (as the dispatch reason) | `ama/cap-rehead.mjs:54`, `ama/closure-budget-escalation.mjs:112`, `ama/review-cycle-cap-route.mjs:89`, `ama-closure-orchestration.mjs:2473`, `merge-agent-rescue-classifier.mjs:43`, `repair-epochs.mjs:149`, `finalization/shadow-pattern.mjs:19,31` | 4,275 |
| `lifetime-exhausted` | selector `src/pr-next-action.mjs:563` | `ama/closure-budget-escalation.mjs:112`, `ama/closure-wait.mjs:141,164,172,206` (as `closure-lifetime-exhausted`), `ama/review-cycle-cap-route.mjs:89`, `ama-closure-orchestration.mjs:2473`, `merge-agent-rescue-classifier.mjs:43`, `repair-epochs.mjs:149` | 1,532 |
| `closure-retry-exhausted` / `closure-lifetime-exhausted` | `ama-closure-orchestration.mjs:2477` (`closure-${decision.reason}`); `ama/closure-budget-escalation.mjs:113`; `repair-epochs.mjs:450-451` | `merge-agent-rescue-classifier.mjs:42`, `repair-epochs.mjs:148`, `ama/closure-wait.mjs` (wait class) | 1,445 / 738 |
| `hammer-retry-cap-exhausted` | `ama/hammer-retry-cap.mjs:57` | `ama/closure-next-action.mjs:261`, `ama/cap-rehead.mjs:54`, `ama/review-cycle-cap-route.mjs:69`, `ama/hammer-outcome.mjs:14` | 3 |
| `hammer-lifetime-cap-exhausted` | — | `ama/closure-next-action.mjs:261,264` | 0 |
| `hammer-lifetime-ceiling-reached`, `hammer-target-redrive-cap-exhausted` | `ama/hammer-retry-cap.mjs` | `ama/review-cycle-cap-route.mjs:69` | 0 / 0 |
| `hammer-retry-cap`, `hammer-lifetime-cap` (page events) | `ama/operator-notice-route.mjs:15` | `pr-next-action-consumer.mjs:30-31` (mapped back to `retry-exhausted`/`lifetime-exhausted`) | n/a |
| `closure-budget-refunded` | `ama/closure-budget-escalation.mjs:103` | none (result reason only) | 39 |
| `closer-self-error-budget-exhausted`, `dispatch-retry-exhausted` | closer/dispatch paths | `merge-agent-rescue-classifier.mjs:43`, `repair-epochs.mjs:149` | 0 / 0 |

Thirteen strings, one ledger field. The selector emits two of them; the rest are
re-spellings made by executors or by projection tables that map one spelling
back to another (`pr-next-action-consumer.mjs:30-31`, `review-cycle-cap-route.mjs:69,89`,
`operator-notice-route.mjs:15`).

The cap itself is evaluated at **six** call sites outside its own module (plus five writers inside it),
with different `(jobKey, headSha, lifetimeDispatchCeiling)` arguments:

| call site | `jobKey` | `headSha` | ceiling |
|---|---|---|---|
| `ama-closure-orchestration.mjs:2089` (owner snapshot) | `reviewState.headSha` | `currentPrHeadSha` | `cfg.hammerLifetimeDispatchCeiling` |
| `ama/dispatch-closer.mjs:5420` (approval) | `reviewState.headSha` | `prMetadata.headSha` | cfg |
| `ama/dispatch-closer.mjs:5440` (re-resolve) | `reviewState.headSha` | `prMetadata.headSha` | cfg |
| `ama/dispatch-closer.mjs:7702` (admission) | `reviewedSha` | `targetRemediationSha` | normalised cfg |
| `pollonce-phases.mjs:1708` (review admission) | `subject.headSha` | `subject.headSha` | `authority.hammerLifetimeDispatchCeiling` |
| `repair-epochs.mjs:449` (repair cause) | `ledger.jobKey` | `ledger.targetRemediationSha` | **default** (not cfg) |
| `ama/hammer-retry-cap.mjs:541,859,1079,1342,1376` (ledger writers, internal) | per caller | per caller | per caller |

The snapshot (`pr-next-action.mjs:555-563`) uses the first, the admission gate
(`dispatch-closer.mjs:7702`) uses the fourth and then *re-writes the snapshot*
(`:7709`, `reviseClosureNextAction`). Two different answers to "is the budget
spent" inside one pass are exactly what `hammerDispatchMismatch`
(`ama/closure-next-action.mjs:48-80`) exists to detect, and the log shows it
firing (section 2.3).

### 1.2 Named reasons from the ticket, with fire counts

| name | where it lives | producer → consumers | 7d |
|---|---|---|---:|
| R07-stop row | `pr-next-action.mjs:543,562,568` | selector → `ama/closure-budget-escalation.mjs:111`, `ama/dispatch-closer.mjs:7590`, `ama/review-cycle-cap-route.mjs:85-90` | `retry-exhausted` + `lifetime-exhausted` + `automated-stop` (133) + `hammer-final-no-merge` (21) |
| retry-no-merge (R08-retry) | `pr-next-action.mjs:616,627,740` | → `pr-next-action-consumer.mjs:42` | 1,078 |
| closure-decision-mismatch | `ama/closure-next-action.mjs:75`; `ama-closure-orchestration.mjs:3310` (no detail attached) | → `ama-closure-orchestration.mjs:857`, `ama/closure-refresh-loop.mjs:20`, `ama/orphan-watchdog.mjs:287`, `ama-closure-orchestration.mjs:721` | 4,564 |
| closure-decision-mismatch-escalated | `ama/closure-refresh-loop.mjs:40` | → watcher result handling, wait class `closure-decision-mismatch` (`closure-refresh-loop.mjs:39`) | 87 (blockers: 770 `…-no-progress`) |
| closure-budget-refunded | `ama/closure-budget-escalation.mjs:103,121` | result only | 39 (12 PRs in blockers) |
| cap-rehead | `ama/cap-rehead.mjs:43` (`maybeDispatchCapRehead`), called at `ama-closure-orchestration.mjs:2445` | consumed by `ama/closure-budget-escalation.mjs:109`, `ama/review-cycle-cap-route.mjs:85` (`capRehead?.dispatched \|\| custody`), `ama/operator-notice-route.mjs:52` (`capReheadInFlight`) | skipped 3,360 (`blocking-findings` 1,737, `live-owner` 1,220, `checks-red` 402, `dispatch-refused` 1); **dispatched 0** |
| operator-redrive | `ama/closer-no-delivery.mjs:221` (ledger reset reason) | none | 4 |
| no-progress lane resets | `src/watcher-no-progress-lane.mjs` (outside the covered files; it reacts to decision flips) | `handler decision changed` 1,896 lines (1,365 restarted the series); decision-reset cap `(5)` spent: 531 lines; `demoted to the slow lane` 126 | see column |
| wake duplicates | `src/hammer-wake.mjs` | `wake-already-recorded` 2,111; `wake-expiry-cap-reached` 511 | see column |

Route strings seen in `next-action deadline expired … route=` (window):
`closure-retry-exhausted` 913, `needs-closer` 502, `closure-lifetime-exhausted` 471,
`ama-closer-dispatch-backgrounded` 232, `daemon-failed-closed` 134,
`conflict-primary-builder-remediation` 133, `ama-coexistence-operation-timeout` 111,
`successor-enrolled` 92, `in-flight` 87, `pending-required-checks` 83,
`closure-decision-mismatch-escalated` 81, `remediation-job-missing` 71.
Expired-deadline reasons: `retry-exhausted` 914, `safety-refusal` 719,
`lifetime-exhausted` 472, `ownership-unreadable` 318, `automated-stop` 133.

Closure blockers by reason (`ama.closure_blocker`, 9,968 events): the top
producers of a *repeat* are `merge-disabled-for-repository` 1,785,
`ama-closer-dispatch-backgrounded` 1,481, `needs-closer` 1,259,
`closure-decision-mismatch-no-progress` 770 (38 PRs), `closure-retry-exhausted` 519
(35 PRs), `active-remediation-job` 499, `hammer-running` 365,
`pending-required-checks` 343, `closure-lifetime-exhausted` 264 (6 PRs),
`snapshot-refresh-no-progress` 106.

### 1.3 Next-action table reasons (`src/pr-next-action.mjs`, the pure selector)

| reason | producer (path:line) | consumers elsewhere in `src/`+`bin/` (path:line) | 7d fires |
|---|---|---|---:|
| `retry-exhausted` | `pr-next-action.mjs:563`, `ama-closure-orchestration.mjs:2473` (+3) | `ama/cap-rehead.mjs:235`, `ama/closure-budget-escalation.mjs:98`, `dependency-bot-autoadjudication.mjs:391` (+4) | 4275 |
| `live-owner` | `pr-next-action.mjs:407`, `pr-next-action.mjs:411` (+3) | `ama/cap-rehead.mjs:66`, `ama/cap-rehead.mjs:102`, `ama/cap-rehead.mjs:124` (+13) | 2200 |
| `clean-exact-head` | `pr-next-action.mjs:696`, `pr-next-action.mjs:748` | `pr-next-action-consumer.mjs:44` | 2190 |
| `merge-disabled-for-repository` | `pr-next-action.mjs:390` | `merge-disabled-repositories.mjs:2` | 2042 |
| `lifetime-exhausted` | `pr-next-action.mjs:563`, `ama-closure-orchestration.mjs:2473` (+2) | `ama/closure-budget-escalation.mjs:98`, `merge-agent-rescue-classifier.mjs:43`, `pr-next-action-consumer.mjs:31` (+1) | 1532 |
| `retry-no-merge` | `pr-next-action.mjs:616`, `pr-next-action.mjs:627` (+1) | `pr-next-action-consumer.mjs:42` | 1078 |
| `safety-refusal` | `pr-next-action.mjs:501`, `ama/automated-recovery.mjs:32` (+1) | `pr-blockers.mjs:63` | 1057 |
| `checks-pending` | `pr-next-action.mjs:584`, `pr-next-action.mjs:673` | `ci-recovery.mjs:283`, `finalization/queue-check-reader.mjs:69`, `follow-up-merge-agent.mjs:177` (+2) | 842 |
| `ci-red-final` | `pr-next-action.mjs:647` | `ci-infrastructure.mjs:138`, `pr-next-action-consumer.mjs:23`, `pr-next-action-consumer.mjs:24` | 392 |
| `repair-in-place-owned` | `pr-next-action.mjs:433`, `ama-closure-orchestration.mjs:2211` (+2) | — | 204 |
| `conflict-rebase` | `pr-next-action.mjs:551`, `pr-next-action.mjs:579` (+1) | `closer-authored-stale.mjs:155`, `finalization/executor.mjs:224`, `finalization/queue-merge.mjs:176` (+6) | 183 |
| `review-findings` | `pr-next-action.mjs:733` | `pr-next-action-consumer.mjs:26`, `pr-next-action-consumer.mjs:50` | 165 |
| `review-findings-final` | `pr-next-action.mjs:729`, `pr-next-action.mjs:735` | `pr-next-action-consumer.mjs:26`, `pr-next-action-consumer.mjs:34` | 161 |
| `daemon-failed-closed` | `pr-next-action.mjs:689`, `ama-closure-orchestration.mjs:2921` (+1) | `ama/dispatch-closer.mjs:340` | 139 |
| `automated-stop` | `pr-next-action.mjs:543`, `ama/hammer-stop-hold.mjs:859` | — | 133 |
| `ci-infrastructure` | `pr-next-action.mjs:554`, `ama/hammer-ci-stop.mjs:14` | `ama/automated-recovery.mjs:200`, `ama/hammer-stop-origin.mjs:163`, `ci-infrastructure.mjs:137` (+6) | 125 |
| `suppressed-final-push` | `pr-next-action.mjs:678` | `comment-only-final-round.mjs:445` | 54 |
| `ci-red-clean-verdict` | `pr-next-action.mjs:662` | — | 42 |
| `mergeability-unknown` | `pr-next-action.mjs:673`, `ama-closure-orchestration.mjs:2502` (+1) | `ama/cap-rehead.mjs:80`, `ama/cap-rehead.mjs:162`, `ama/closer-inconclusive-retry.mjs:53` (+3) | 33 |
| `final-fix-all` | `pr-next-action.mjs:188`, `ama-closure-orchestration.mjs:1365` (+2) | `adapters/comms/github-pr-comments/pr-comments.mjs:621`, `comment-only-final-round-completion.mjs:103`, `comment-only-final-round-completion.mjs:224` (+24) | 23 |
| `hammer-final-no-merge` | `pr-next-action.mjs:568`, `ama/review-cycle-cap-route.mjs:90` | `hammer-owner-route.mjs:185` | 21 |
| `ci-red` | `pr-next-action.mjs:659`, `ama/hammer-stop-hold.mjs:84` | `ama/hammer-outcome.mjs:12` | 5 |
| `review-ceiling` | `pr-next-action.mjs:705`, `ama-closure-orchestration.mjs:3490` | `pr-next-action-consumer.mjs:25` | 3 |
| `budget-superseded-by-zero-finding-review` | `pr-next-action.mjs:535` | — | 0 |
| `ci-infrastructure-evidence-pending` | `pr-next-action.mjs:554` | `follow-up-remediation.mjs:1316` | 0 |
| `ci-runnerless` | `pr-next-action.mjs:643` | — | 0 |
| `closure-recovery` | `pr-next-action.mjs:440`, `pr-next-action.mjs:476` (+9) | `ama/automated-recovery.mjs:23`, `ama/automated-recovery.mjs:143`, `ama/automated-recovery.mjs:252` (+16) | 0 |
| `conflict-primary-unproven` | `pr-next-action.mjs:188` | `ama/hammer-stop-hold.mjs:90`, `follow-up-review-claim.mjs:56` | 0 |
| `daemon-merge` | `pr-next-action.mjs:508`, `pr-next-action.mjs:508` (+4) | `ama-closure-orchestration.mjs:721`, `ama-closure-orchestration.mjs:722`, `ama-closure-orchestration.mjs:758` (+40) | 0 |
| `empty-diff-close` | `pr-next-action.mjs:476` | `pr-next-action-consumer.mjs:52` | 0 |
| `hold-label` | `pr-next-action.mjs:385` | `ama/orphan-watchdog.mjs:480`, `pr-next-action-consumer.mjs:76` | 0 |
| `lease-expired` | `pr-next-action.mjs:792` | `adapters/reviewer-runtime/agent-os-hq/index.mjs:481`, `pr-blockers.mjs:55`, `pr-next-action-consumer.mjs:32` (+1) | 0 |
| `merge-execution-disabled` | `pr-next-action.mjs:394` | — | 0 |
| `merge-receipt-unconfirmed` | `pr-next-action.mjs:509`, `pr-next-action.mjs:792` | — | 0 |
| `merge-retry-budget-exhausted` | `pr-next-action.mjs:615`, `pr-next-action.mjs:739` (+2) | `ama/daemon-merge.mjs:108`, `ama/hammer-outcome.mjs:14`, `ama/hammer-stop-origin.mjs:195` | 0 |
| `operator-approval-applied` | `pr-next-action.mjs:557`, `ama/hammer-retry-cap.mjs:445` (+1) | `ama/hammer-stop-hold.mjs:278`, `ama/hammer-stop-hold.mjs:792`, `ama/hammer-stop-hold.mjs:799` | 0 |
| `operator-hold` | `pr-next-action.mjs:385`, `pr-next-action.mjs:388` (+4) | `ama-closure-orchestration.mjs:904`, `ama-closure-orchestration.mjs:2229`, `ama-closure-orchestration.mjs:3733` (+27) | 0 |
| `required-checks-resume` | `pr-next-action.mjs:589` | — | 0 |
| `snapshot-malformed` | `pr-next-action.mjs:823` | — | 0 |
| `snapshot-refresh` | `pr-next-action.mjs:745`, `ama/closure-refresh-loop.mjs:45` (+3) | `ama/closure-wait.mjs:86`, `ama/closure-wait.mjs:102`, `ama/closure-wait.mjs:105` (+1) | 0 |
| `superseded-by-clean-exact-head-review` | `pr-next-action.mjs:61` | — | 0 |

### 1.4 Closure / dispatch / wait reasons that fired in the window (outside the selector)

| reason | producer(s) | consumers | 7d fires |
|---|---|---|---:|
| `closure-decision-mismatch` | `ama-closure-orchestration.mjs:857`, `ama-closure-orchestration.mjs:871` (+4) | `ama/closure-budget-escalation.mjs:102`, `ama/closure-recovery.mjs:4` | 4564 |
| `manifest-absent` | `ama/closer-worktree-reaper.mjs:484` | — | 1748 |
| `primary-available` | `ama/harness-fallback.mjs:299` | `remediation-worker-class-fallback.mjs:370`, `remediation-worker-class-fallback.mjs:510`, `review-worker-class-fallback.mjs:572` | 1136 |
| `in-flight` | `ama/pending-owner.mjs:18` | `ama-closure-orchestration.mjs:1215`, `ama-closure-orchestration.mjs:1558`, `ama-closure-orchestration.mjs:2017` (+7) | 1124 |
| `ci-blocked` | `ama/dispatch-closer.mjs:5682` | `bin/hammer-review-handoff.mjs:65`, `ama-closure-orchestration.mjs:1391`, `ama-closure-orchestration.mjs:1569` (+23) | 1115 |
| `pending-required-checks` | `ama-closure-orchestration.mjs:2502` | `ama-closure-orchestration.mjs:3057`, `ama/daemon-decline.mjs:8`, `pr-next-action-consumer.mjs:54` | 1022 |
| `closure-lifetime-exhausted` | `ama/closure-wait.mjs:141`, `ama/closure-wait.mjs:164` (+2) | `merge-agent-rescue-classifier.mjs:42`, `repair-epochs.mjs:148`, `repair-epochs.mjs:450` | 738 |
| `wake-expiry-cap-reached` | `ama-closure-orchestration.mjs:2439` | `hammer-wake.mjs:276` | 511 |
| `active-remediation-job` | `ama/dispatch-closer.mjs:7608`, `ama/dispatch-closer.mjs:8376` (+1) | `ama-closure-orchestration.mjs:2715`, `ama-closure-orchestration.mjs:3056` | 505 |
| `ama-coexistence-operation-timeout` | `ama-closure-orchestration.mjs:3579` | `ama/orphan-watchdog.mjs:276`, `watcher.mjs:1856` | 374 |
| `hammer-running` | `ama-closure-orchestration.mjs:3604` | — | 365 |
| `ownership-unreadable` | `ama/closure-next-action.mjs:53` | `ama/closure-recovery.mjs:5`, `pr-next-action-shadow.mjs:95`, `pr-next-action.mjs:442` (+1) | 330 |
| `terminal-custody-confirmed` | `ama/dispatch-closer.mjs:8151` | — | 280 |
| `worker-identity-unresolved` | `ama-closure-orchestration.mjs:2875`, `ama/daemon-decline.mjs:31` (+1) | `ama-closure-orchestration.mjs:2927`, `daemon-clean-merge.mjs:77`, `daemon-clean-merge.mjs:607` (+10) | 248 |
| `closer-repeat-no-delivery-skipped` | `ama/closer-no-delivery.mjs:12` | — | 224 |
| `closer-inconclusive-retry-backoff` | `ama/closer-inconclusive-retry.mjs:28` | — | 183 |
| `remediation-job-missing` | `ama-closure-orchestration.mjs:3609`, `ama/operator-notice-route.mjs:42` | `ama-closure-orchestration.mjs:2715`, `ama-closure-orchestration.mjs:3056`, `operator-decision-notice.mjs:44` (+6) | 155 |
| `hammer-stop-transient-backoff` | `ama/hammer-stop-hold.mjs:115` | — | 153 |
| `handed-to-review` | `ama-closure-orchestration.mjs:2308`, `ama-closure-orchestration.mjs:2713` (+1) | `bin/hammer-review-handoff.mjs:44`, `bin/hammer-review-handoff.mjs:54`, `ama-closure-orchestration.mjs:2303` (+17) | 127 |
| `exact-head-review` | `ama-closure-orchestration.mjs:910`, `ama-closure-orchestration.mjs:3705` | `pr-next-action-consumer.mjs:49`, `pr-next-action.mjs:712`, `pr-next-action.mjs:722` | 118 |
| `not-eligible` | `ama-closure-orchestration.mjs:2752`, `ama-closure-orchestration.mjs:2902` (+7) | `ama-retain-loop-cap.mjs:2`, `ama-retain-loop-cap.mjs:8`, `ama-retain-loop-cap.mjs:18` (+11) | 101 |
| `closure-decision-mismatch-escalated` | `ama/closure-refresh-loop.mjs:40` | — | 87 |
| `dispatch-refusal-slow-retry-wait` | `ama/prelaunch-refusal-retry.mjs:28` | — | 68 |
| `owner-operation-in-flight` | `ama-closure-orchestration.mjs:2829`, `ama-closure-orchestration.mjs:2894` (+3) | `bin/legacy-lane-write.mjs:73`, `dependency-bot-autoadjudication.mjs:196`, `finalization/queue-owner.mjs:110` (+1) | 67 |
| `needs-rebase-repair` | `ama/hammer-terminal-audit.mjs:101`, `ama/hammer-terminal-audit.mjs:123` (+1) | `ama/hammer-outcome.mjs:13`, `ama/hammer-stop-origin.mjs:210`, `ama/hammer-terminal-audit.mjs:200` | 56 |
| `closure-budget-refunded` | `ama/closure-budget-escalation.mjs:103` | — | 39 |
| `dispatch-failed` | `ama/dispatch-closer.mjs:6100`, `ama/dispatch-closer.mjs:8808` (+2) | `adapters/agent-runtime/os-dispatch/index.mjs:421`, `adapters/agent-runtime/os-dispatch/index.mjs:422`, `adapters/agent-runtime/os-dispatch/index.mjs:432` (+10) | 32 |
| `lease-contended` | `ama/daemon-decline.mjs:42`, `ama/daemon-merge.mjs:789` (+1) | `ama/daemon-decline.mjs:7`, `dependency-bot-autoadjudication.mjs:167`, `finalization/executor.mjs:524` (+2) | 21 |
| `background-pr-state-changed` | `ama-closure-orchestration.mjs:3293`, `ama-closure-orchestration.mjs:3389` | `ama-closure-orchestration.mjs:3280` | 20 |
| `live-head-branch-unknown` | `ama/dispatch-closer.mjs:8508`, `ama/dispatch-closer.mjs:8528` | — | 16 |
| `ama-closer-launch-in-progress` | `ama/dispatch-closer.mjs:8065`, `ama/dispatch-closer.mjs:8080` | `ama-hammer-background-dispatch.mjs:26`, `ama/dispatch-closer.mjs:4914`, `posted-review-row.mjs:836` | 15 |
| `procedure-step-failed` | `ama/hammer-terminal-audit.mjs:72` | `ama/hammer-stop-origin.mjs:263` | 14 |
| `dispatch-head-context-changed` | `ama/dispatch-closer.mjs:8493`, `ama/dispatch-closer.mjs:8497` | — | 13 |
| `merge-pending` | `ama/closure-lag.mjs:213` | — | 9 |
| `stacked-base-read-failed` | `ama-closure-orchestration.mjs:2899`, `ama/merge-lease.mjs:51` (+4) | `ama/daemon-merge.mjs:1128`, `ama/hammer-stop-origin.mjs:46`, `ama/orphan-watchdog.mjs:278` (+5) | 9 |
| `validation-failed` | `ama/hammer-stop-hold.mjs:84`, `ama/hammer-terminal-audit.mjs:155` (+1) | `bin/hammer-validate.mjs:190`, `bin/hammer-validate.mjs:196`, `bin/hammer-validate.mjs:737` (+7) | 9 |
| `canonical-validation-deferred` | `ama/dispatch-closer.mjs:5795`, `ama/dispatch-closer.mjs:5828` (+1) | `bin/hammer-validate.mjs:44`, `ama/hammer-stop-origin.mjs:31` | 8 |
| `duplicate-family-unresolved` | `ama-closure-orchestration.mjs:886` | `daemon-merge-park-log.mjs:62`, `duplicate-family-gate.mjs:3`, `pr-blockers.mjs:91` (+1) | 8 |
| `merge-capture-read-unavailable` | `ama/dispatch-closer.mjs:4174` | `ama/dispatch-closer.mjs:4094` | 8 |
| `hammer-exited-without-close` | `ama/hammer-retry-cap.mjs:787` | `ama/hammer-outcome-truth.mjs:8`, `ama/hammer-outcome-truth.mjs:25` | 7 |
| `kb-source-read-deferred` | `ama/cap-rehead.mjs:172`, `ama/dispatch-closer.mjs:7863` (+1) | `follow-up-merge-agent.mjs:2597`, `kb-repository.mjs:88`, `remediation-kb-route.mjs:25` (+2) | 6 |
| `gate-read-failed` | `ama/daemon-decline.mjs:38`, `ama/daemon-merge.mjs:706` (+5) | `ama/daemon-decline.mjs:8`, `ama/daemon-merge.mjs:679`, `ama/daemon-merge.mjs:713` (+2) | 4 |
| `live-base-unresolved` | `ama/daemon-decline.mjs:18` | `daemon-clean-merge.mjs:556`, `docs-fast-path.mjs:9` | 4 |
| `no-merge-backoff` | `ama/daemon-merge.mjs:767`, `ama/merge-lease.mjs:116` (+2) | — | 4 |
| `operator-redrive` | `ama/closer-no-delivery.mjs:221` | — | 4 |
| `source-publication-refused` | `ama/hammer-source-publication.mjs:21` | `bin/hammer-api-publish.mjs:80`, `bin/hammer-owned-publication.mjs:239`, `ama/hammer-api-publish.mjs:42` (+1) | 4 |
| `hammer-closer-in-flight` | `ama/dispatch-closer.mjs:585`, `ama/dispatch-closer.mjs:4915` (+2) | — | 3 |
| `hammer-retry-cap-exhausted` | `ama/cap-rehead.mjs:54`, `ama/closure-next-action.mjs:261` (+1) | `ama/dead-hammer-rearm.mjs:12`, `ama/hammer-outcome.mjs:14`, `ama/review-cycle-cap-route.mjs:69` | 3 |
| `native-merge-custody` | `ama/merge-lease.mjs:1207` | `ama/merge-lease.mjs:1220` | 3 |
| `already-refunded` | `ama/dispatch-closer.mjs:506`, `ama/dispatch-closer.mjs:5848` (+9) | `ama/dispatch-closer.mjs:7389`, `ama/hammer-retry-cap.mjs:229`, `ama/hammer-retry-cap.mjs:257` (+2) | 2 |
| `closure-recovery-ownership-unresolved` | `ama/closure-recovery.mjs:26` | — | 2 |
| `exact-head-review-queued` | `ama-closure-orchestration.mjs:1572`, `ama-closure-orchestration.mjs:3704` | — | 2 |
| `lease-held` | `ama/dispatch-closer.mjs:7488`, `ama/dispatch-closer.mjs:8131` (+1) | `ama/dispatch-closer.mjs:4914` | 2 |
| `pid-absent` | `ama/dispatch-submitter.mjs:67`, `ama/dispatch-submitter.mjs:114` | — | 2 |
| `superseded-head-moved` | `ama/closer-supersede.mjs:74` | `ama-closure-orchestration.mjs:1780`, `ama/closer-head-pin.mjs:10`, `ama/closer-head-pin.mjs:17` (+5) | 2 |
| `target-already-merged` | `ama/dispatch-closer.mjs:8399`, `ama/dispatch-closer.mjs:8427` | `ama/dispatch-closer.mjs:8398` | 2 |
| `ci-not-green` | `ama/automated-recovery.mjs:198`, `ama/daemon-decline.mjs:40` (+9) | `ama/eligibility.mjs:403`, `ama/hammer-outcome.mjs:12`, `ama/hammer-stop-hold.mjs:28` (+12) | 1 |
| `closer-self-error-refund-unavailable` | `ama/dispatch-closer.mjs:5850` | — | 1 |
| `dead-submitter-no-launch-proven` | `ama/pre-receipt-intent.mjs:393` | `ama/pre-receipt-intent.mjs:327` | 1 |
| `github-gate-timeout` | `ama/hammer-stop-hold.mjs:83` | `ama/hammer-stop-origin.mjs:182` | 1 |
| `head-changed` | `ama/closer-head-pin.mjs:101`, `ama/hammer-source-publication.mjs:22` (+1) | `bin/hammer-owned-publication.mjs:70`, `bin/hammer-owned-publication.mjs:236`, `bin/hammer-owned-publication.mjs:246` (+16) | 1 |
| `history-read-failed` | `ama/hammer-stop-hold.mjs:271`, `ama/hammer-stop-hold.mjs:449` (+5) | `ama/daemon-decline.mjs:3`, `ama/hammer-stop-hold.mjs:119`, `ama/hammer-stop-origin.mjs:41` (+4) | 1 |
| `pr-not-mergeable` | `ama/daemon-merge.mjs:122`, `ama/dispatch-closer.mjs:4813` (+4) | `ama-closure-orchestration.mjs:685`, `ama-closure-orchestration.mjs:1424`, `ama/merge-eligibility.mjs:64` (+11) | 1 |
| `stale-head` | `ama/daemon-merge.mjs:929`, `ama/merge-eligibility.mjs:285` | `ama/daemon-merge.mjs:112`, `ama/daemon-merge.mjs:925`, `ama/merge-eligibility.mjs:66` (+3) | 1 |
| `stale-review-head` | `ama/eligibility.mjs:954`, `ama/merge-eligibility.mjs:272` | `bin/ama-rebase-authority.mjs:79`, `adapters/reviewer-runtime/cli-direct/classification.mjs:245`, `adversarial-gate-status.mjs:521` (+45) | 1 |

## 2. The executors: who decides "what happens next to this PR"

There is one *nominal* decision owner, the pure selector `nextAction`
(`src/pr-next-action.mjs:808`, rows chosen by `selectRow` at `:367`). It does
no I/O. Everything that acts on its answer is a separate executor, and each
executor can rewrite the snapshot and re-select. Counting only code that
**chooses or changes the next action** (not code that merely reports it):

| # | executor | entry (path:line) | what it decides |
|---|---|---|---|
| E1 | selector | `src/pr-next-action.mjs:808` | row/action/actor/reason/deadline from a frozen snapshot |
| E2 | closure pass | `src/ama-closure-orchestration.mjs:826` (`maybeDispatchAmaClosureForInner`) | runs the dispatch, then seven post-processors in sequence (E4, E7, E8, E9, plus below) |
| E3 | hammer admission | `src/ama/dispatch-closer.mjs:7683-7730` | re-reads the cap, **rewrites the snapshot** (`:7709`), refuses with `hammer-retry-cap-exhausted` (`suppressHammerRetryCapExhaustion`, `:802`) |
| E4 | background-launch gate | `src/ama-closure-orchestration.mjs:3302-3312` | re-reads the live PR, re-derives the decision, refuses with `closure-decision-mismatch` |
| E5 | hammer wake | `src/hammer-wake.mjs` (`requestEligibleHammerWake`, called at `ama-closure-orchestration.mjs:2429`) | requests or skips a closer wake from the decision; dedupe and expiry-cap rules (`:276`, `:433`) |
| E6 | cap-rehead | `src/ama/cap-rehead.mjs:43` (called at `ama-closure-orchestration.mjs:2445`) | dispatches a branch-maintenance builder when a wake was skipped for `retry-exhausted` |
| E7 | budget escalation | `src/ama/closure-budget-escalation.mjs:104` (`escalateClosureBudget`) | refunds fault charges (`refundInconclusiveExhaustion`, `:27`) or pages `closure-<reason>` |
| E8 | closure-recovery deadline | `src/ama/closure-recovery.mjs:128` | enforces the R04 ownership deadline |
| E9 | mismatch + refresh counters | `src/ama/closure-refresh-loop.mjs` (`observeClosureDecisionMismatch`, `observeClosureRefreshLoop`) | two SQLite counters per PR (`decision_mismatch_cycle`, `refresh_cycle`); escalate to an operator page |
| E10 | daemon clean-merge | `src/daemon-clean-merge.mjs:351`, called at `ama-closure-orchestration.mjs:2776` | merges a clean exact-head PR; its live gate is folded back into the snapshot (`observeDaemonGate`/`observeDaemonResult`, `closure-next-action.mjs:180,208`) |
| E11 | no-progress lane | `src/watcher-no-progress-lane.mjs` (`:1002`) | demotes a PR's polling cadence when the handler decision flips; resets its series on a flip, parks at a reset cap of 5 |
| E12 | repair epochs | `src/repair-epochs.mjs:448` (`repairCause`) | names the repair cause from a third cap read (default lifetime ceiling) |
| E13 | operator rescue | `src/merge-agent-rescue-classifier.mjs:42` | decides whether an exhausted-budget PR is "repairable" |

Report-only readers (do not select): `src/next-action-deadline.mjs:22` (the
`next-action deadline expired … route=` log line), consumed by
`posted-review-row.mjs:87` and `review-pipeline-health.mjs:63`;
`ama/review-cycle-cap-route.mjs:84` (projection to `hammer-cap-exhausted`);
`ama/operator-notice-route.mjs`.

### 2.1 What each does when another disagrees

| when… | …the executor does |
|---|---|
| E3 reads a spent cap but E1 selected a hammer dispatch | E3 returns `hammer-retry-cap-exhausted`; `observeClosureResult` (`closure-next-action.mjs:259-267`) writes `hammerCap.retryExhausted` into the snapshot; the next selection is `R07-stop`. Selected ≠ fresh. |
| E4 re-derives a decision that is not a hammer dispatch and not R04 | returns `closure-decision-mismatch` with `retryAfterMs: 30_000` (`:3310`). **No `decisionMismatch` detail is attached on this branch**, so the log cannot say what the decision was. |
| E2 sees `closure-decision-mismatch` | re-resolves exactly once (`:857-873`); if the new decision is daemon-merge or hammer dispatch it dispatches again, otherwise it takes the new decision's reason and waits 30s. |
| E9 counts the second mismatch on the same head | returns `closure-decision-mismatch-escalated`, `needsOperator`, `skipMergeAgent: true`, and pages once per PR/head. The count saturates at 2 and is never reset on progress, so every later pass returns the escalated reason again. `skipMergeAgent: true` also withholds the legacy merge-agent fallback. |
| E1 selects `R07-stop` `retry-exhausted`/`lifetime-exhausted` | If `isRepairableNoMerge(recordedStop)` holds, E2 returns `closure-<reason>` without dispatching (`ama-closure-orchestration.mjs:2473-2479`); E5 records `skipped`; E6 may take custody; E7 then pages once. Other budget stops can reach the background queue and hit the launch-gate mismatch. |
| E6 finds a live/unacknowledged owner | returns `live-owner`; when `custody === true`, E2 (`:2458`, and `:3636` for the watcher outcome), E7 (`closure-budget-escalation.mjs:109`) and the final-outcome projection (`review-cycle-cap-route.mjs:85`) all **stand down**, so the page is suppressed while the cap-rehead owner exists. When `custody` is false/unknown they continue. |
| E1 selects `R07-stop` but a clean exact-head review exists | the selector's `stopped()` (`pr-next-action.mjs:518-540`) re-selects with `daemonAfterSupersededStop` and returns daemon-merge only if the review is clean, same head, mergeable and either zero-finding or **newer than the stop timestamp**; otherwise it appends `supersession-not-fired:<why>` and keeps the stop. |
| E10 declines (`daemon-failed-closed`, `merge-retry-budget-exhausted`) | recorded in `progress.daemonExecution`; selector reroutes to `R15-daemon-failed-closed` (hammer) or `R08-retry`; the refresh counter (E9) counts `snapshot-refresh` repeats and pages at 3 (`snapshot-refresh-no-progress`, 106 blockers). |
| a decision flips between ticks | E11 resets its series (`handler decision changed`, 1,896 lines) and, at the cap of 5, holds the PR on the slow lane (531 lines) — so flip-flopping itself throttles the retries that would resolve it. |

### 2.2 Cap-rehead has never dispatched

`ama.cap_rehead.dispatched` appears **0** times in every retained watcher log
(four rotated files ending 2026-11-13, 11-24, 11-30 and 12-06, plus the
current file); `ama.cap_rehead.skipped` appears 3,360 times in the window and
about 9,500 more in the rotated logs. The window's reasons: `blocking-findings`
1,737, `live-owner` 1,220, `checks-red` 402, `dispatch-refused` 1. The
deployed ledger directory (`data/follow-up-jobs/cap-rehead/`) holds exactly two
attempt files, one of which is agent-os#12262 with status `unacknowledged`.
The executor exists, is wired into the closure pass and three projections, and
has had three fixes this week (#2290, #2296, #2297), but it has not launched
one builder.

### 2.3 Worked example: agent-os#12262 and `closure-decision-mismatch`

Reconstructed from the watcher log (`hammer_wake`, `ama.cap_rehead.*`,
`ama.closure_blocker` and the closer-settle lines for `laceyenterprises/agent-os#12262`):

| time (UTC) | event | evidence |
|---|---|---|
| 12-07 22:37 → 23:57 | four heads: `2d037850` → `5fe6f80b` (hammer `review-findings-final`) → `88ab588f` (hammer `conflict-rebase`) → `214efb9c` (hammer `conflict-rebase`) | `hammer_wake` outcomes `requested` |
| 12-08 00:08 → 07:15 | four `retry-no-merge` hammer requests on `214efb9c` | `hammer_wake` `requested`/`retry-no-merge` |
| 00:17 → 07:10 | **187** `skipped / retry-exhausted` wakes on `214efb9c`, every one carrying `supersession-not-fired:reselected:R10-conflict:conflict-rebase`: the review was clean but the PR was conflicting, so the supersession re-selected a hammer row the spent budget cannot run | `hammer_wake.nextAction.evidenceRefs` |
| same span | cap-rehead evaluated 187 times: `live-owner` 186 (custody false 71, unknown 115), `dispatch-refused` 1; it never dispatched | `ama.cap_rehead.skipped` |
| same span | 111 `next-action deadline expired … reason=retry-exhausted` (route `closure-retry-exhausted`); 66 `closure-decision-mismatch-no-progress … cycles=2` blockers on `214efb9c`; 61 `closure-retry-exhausted` blockers | `ama.closure_blocker` |
| 07:15 | hammer produces `4356c3b5` | `requested / retry-no-merge`, 07:15:12 |
| 07:44 → 15:26 (last line in the log) | **159** `skipped / lifetime-exhausted` wakes on `4356c3b5`, all `supersession-not-fired:stop-time-unknown`; 41 `closure-lifetime-exhausted` and 45 `closure-decision-mismatch-no-progress` blockers | `hammer_wake`, `ama.closure_blocker` |
| whole span | 173 `closure-decision-mismatch` outcomes; 181 background hammer launches started; 243 `adversarial gate … success (review-settled)`; **0** `clean-exact-head` wakes | log lines |

Two different failures sit under one reason string:

1. **`214efb9c` — a clean review on a conflicting PR.** The only useful action
   was a rebase. The selector's supersession correctly refused to merge a
   conflicting head and re-selected `R10-conflict` → hammer, but the hammer's
   per-PR budget was spent, so the row could never run. That is the
   `closure-recovery` (`R07-stop`) ↔ `hammer` disagreement.
2. **`4356c3b5` — `stop-time-unknown`.** The hammer-authored head was reviewed
   as `settled-advisory-review` (advisory findings, so `zeroFindings` is false
   and `cleanBudgetOnly` at `pr-next-action.mjs:526` is false). The supersession
   then needs the cap's `recordedAt` to compare against the review's `postedAt`,
   and `recordedAt` is `null` when lifetime-charge accounting is incomplete and
   no durable alert exists (`ama/hammer-retry-cap.mjs:468-471`). No timestamp, no
   supersession, forever.

How the mismatch string is produced (code read; the payload is not logged):
the selector's `R07-stop` decision is `action: 'hammer', actor: 'closure-recovery',
queue.intent: 'reconcile'`. The background hammer launch gate accepts exactly two
decision shapes: `hasHammerDispatchIntent` (actor `hammer`, intent `dispatch`) and
`hasClosureRecoveryIntent`, which is pinned to `row === 'R04-ownership'`
(`closure-next-action.mjs:27-45`, `ama-closure-orchestration.mjs:3306-3312`). An
`R07-stop` decision is neither, so it falls through to
`reason: 'closure-decision-mismatch'` at `:3310`. `ama/closure-recovery.mjs:2-8`
records that the same fall-through was already fixed once, for R04.
The log supports it: 181 background launches started, 173 settled as
`closure-decision-mismatch`. The unproven link is whether `R07-stop` is what the
launch gate re-derived each time, because no `decisionMismatch` detail reaches
the log; the brief for pass 3 starts by logging it.

Fleet-wide the pattern is not specific to #12262: 44 of the 69 PRs with a
`closure-decision-mismatch` outcome also had `retry-exhausted`/`lifetime-exhausted`
wakes. The overlap count recorded 4,214 mismatch lines. Its original denominator was 4,570, six above the 4,564 outcome lines in the census. The original overlap query is unavailable, so the counts support no reported percentage. Of the 4,421 exhausted-budget wakes,
the supersession reasons were `review-not-daemon-eligible` 2,784 (44 PR-heads),
`stop-time-unknown` 1,089 (25), `review-head-mismatch` 243 (4), `R10-conflict`
254 (4), `review-not-newer` 51 (3). `budget-superseded-by-zero-finding-review`,
the success ref, appeared in **0** wake lines.

## 3. Three proposed passes

Ranking is deleted non-test lines × events removed per seven days, as the
census brief asks. Non-test LOC means `src/`, `bin/` and `templates/`; tests,
docs and JSON declarations are listed separately because they must move with
the code but are not counted. Deleted lines are exact ranges at `aea55c009`.
**Added lines are drafted, not compiled**: nothing in this document was applied
to the tree, so every net figure is deletions minus the additions described in
the pass, and each brief begins by re-measuring with `git diff --numstat`.

The incident is two failures (section 2.3) plus a third that is only a symptom:
a spent budget parks the PR, but (a) the parked decision is re-offered to a
launch gate that cannot accept it (pass 3), (b) a clean head is held back by a
timestamp the cap ledger often cannot supply (pass 2), and (c) a dedicated
executor exists for the conflicting-head case that has never launched (pass 1).
Pass 1 is first by the stated metric; passes 2 and 3 are the ones that end the
#12262 loop.

| rank | pass | deleted non-test LOC | net LOC | events removed / 7d | LOC × events |
|---:|---|---:|---:|---:|---:|
| 1 | cap-rehead deleted | 363 | −363 | 3,360 | 1,219,680 |
| 2 | budget stop never time-compares | 36 | −30 | 1,140 | 41,040 |
| 3 | exhausted PR parks once | 7 | −3 | 4,214 | 29,498 |

The metric ranks pass 3 last because it deletes the least, although it removes the
most events and is the one that stops the mismatch loop; the ordering paragraph at
the end of this section says what to dispatch first.

### Pass 1 — Delete cap-rehead (the executor that has never launched)

**Surviving owner:** the selector's `R07-stop` row with `escalateClosureBudget`
(`ama/closure-budget-escalation.mjs:104`) as the single page, unchanged.
Capped-and-conflicting PRs go to that page instead of a builder that never ran.

**Exact deletion list** (non-test, 363 lines):

| path | lines | LOC |
|---|---|---:|
| `src/ama/cap-rehead.mjs` | whole file | 257 |
| `src/ama/cap-rehead-update.mjs` | whole file | 23 |
| `bin/cap-rehead-update-mode.mjs` | whole file | 11 |
| `templates/cap-rehead-prompt.md` | whole file | 44 |
| `src/ama-closure-orchestration.mjs` | `:5` (import), `:1086` (impl param), `:2444-2462` (call + `cap-rehead-*` result), `:3636` (`ama-pending`) | 22 |
| `src/ama/closure-budget-escalation.mjs` | `:107-109` (custody stand-down) | 3 |
| `src/ama/review-cycle-cap-route.mjs` | `:85` | 1 |
| `src/ama/operator-notice-route.mjs` | `:1`, `:52` (`capReheadInFlight`) | 2 |

Edits that delete no line: `ama-closure-orchestration.mjs:178` (drop the
`cap_rehead:` telemetry field), `:2473-2475` (reword the comment).
Added: 0. **Net: −363.**

Also change, uncounted: delete `test/cap-rehead.test.mjs`,
`test/cap-rehead-update.test.mjs`; drop the cap-rehead cases in
`test/closure-recovery-exec.test.mjs` and `test/kb-closure.test.mjs`; delete
`docs/data-model/cap-rehead.md` and `docs/data-model/catalog.d/CAPREHEADOWN-03.json`;
remove the `capReheadRecovery` entries (`state-machines.json:43`,
`post-merge-verify.json:35`) and the matching section of
`docs/STATE-MACHINES-AND-SMOKE.md` (stale state/smoke docs block review).
**Leave** the `cap_rehead_enabled` / `cap_rehead_lifetime_cap` config keys
(`src/config-class.mjs:120-121`, `src/domain-policy.mjs:122-123,162-163`) as
inert: config has three strict-schema loaders and removing the key from one
would reject existing config files; retire it in a sister agent-os change.

**Events removed (7d):** 3,360 `ama.cap_rehead.skipped` evaluations, each of which
ran `prepareLegacyActor`, a launch-ledger read and a flock/probe. On #12262:
187 evaluations, 186 `live-owner`. It also removes three places that stand down
or relabel the page when cap-rehead reports `custody`.

**Guarantees kept:** cap-rehead grants no merge authority (its own header,
`cap-rehead.mjs:3`), so exact-head review, required CI, and daemon/hammer merge
authority are untouched. Capability removed: an automatic branch update for a
capped clean PR. It launched 0 builders in every retained log, and the deployed
ledger directory holds two attempt files total.

**Verify first:** `git log -S'ama.cap_rehead.dispatched' --oneline` and the
four rotated logs to re-confirm zero dispatches; `npm test -- --base origin/main`
after deleting the tests above; `watcher.mjs`/`reviewer.mjs` line ratchets are
not touched.

### Pass 2 — A budget stop never time-compares a clean exact-head review

**Surviving owner:** the selector's `stopped()` supersession
(`pr-next-action.mjs:518-540`), reduced to "same head, clean review, daemon row
reselected". A spent budget is a count of attempts, not a judgement about the
head (`pr-next-action.mjs:515-517`): once the review covers the exact head, no
timestamp can make it stale.

**Exact deletion list** (non-test, 36 lines):

| path | what | LOC |
|---|---|---:|
| `src/ama/hammer-retry-cap.mjs:321-341` | `lifetimeChargeTime` | 21 |
| `src/ama/hammer-retry-cap.mjs:462-471` | `capTimes` / `recordedAt` computation (and the field in the return) | ~10 |
| `src/pr-next-action.mjs:564` | `timeMs(cap.recordedAt)` argument | 1 |
| `src/pr-next-action-consumer.mjs:168` | `recordedAt: input.hammerCapRecordedAt ?? null` | 1 |
| `src/ama-closure-orchestration.mjs:2118` | `hammerCapRecordedAt` | 1 |
| `src/ama/dispatch-closer.mjs:5446`, `:7710` | `hammerCapRecordedAt` / `recordedAt` | 2 |

`recordedAt` has exactly one reader (`pr-next-action.mjs:564`), so the whole
chain goes. **Added** (~6): in `stopped()` (`:526-531`, an edit that removes no
line because the time checks stay for ordinary stops), `cleanBudgetOnly` becomes
`budgetOnly && review.clean && !review.currentHeadVerdictAbsent`; and, because
the daemon refuses any non-blocking finding in strict mode
(`ama/daemon-merge.mjs:190`, `requiresNonBlockingRemediation`), pass the budget
stop to that predicate so it is waived only when the cause is a spent budget.
**Net: ≈ −30.**

**Events removed (7d):** 1,140 exhausted-budget wakes (`stop-time-unknown` 1,089
across 25 PR-heads, `review-not-newer` 51 across 3), including all 159 wakes on
#12262's `4356c3b5`, and the `closure-lifetime-exhausted` blockers that follow.

**Guarantees kept:** the review must be of the exact head and clean; the selector
still re-runs every row above the daemon (`daemonAfterSupersededStop`), so
holds, safety refusal, live owners, CI rows and conflicts still win;
`runDaemonCleanMergeAttempt` still re-proves required CI, mergeability, exact-head
attestation and merge authority. **This pass is policy-bearing:** it lets an
APPROVED head with advisory findings merge when the hammer budget is spent. The
authority is operator directive `dir-review-cycle-end-action@1` (at end of round
budget the merge agent completes work and merges by default). A reviewer who
does not accept that reading should decline Pass 2 as a whole. The timestamp chain and the paired selector and daemon changes depend on each other.

**Verify first:** run the change through the real `runDaemonCleanMergeAttempt`,
stubbing only the final merge call; a stubbed daemon stays green while the real
one returns `non-blocking-findings-present`. Replay `4356c3b5`'s review state
(`settled-advisory-review`) through the selector and confirm
`supersession-not-fired:stop-time-unknown` becomes `clean-exact-head`.
`214efb9c` (clean review, conflicting PR) must still end at a page, not a merge.

### Pass 3 — A budget-exhausted PR parks once and never reaches the background hammer gate

**Surviving owner:** the selector's `R07-stop` decision, executed by the
existing early return at `ama-closure-orchestration.mjs:2473-2479`
(`closure-<reason>`), and paged once by `escalateClosureBudget`. The background
hammer queue stops being asked to launch a decision it can only reject.

**Change.** Today that early return requires `isRepairableNoMerge(recordedStop)`.
A budget stop whose audit is not "repairable" falls through to
`backgroundQueue.submit` (`:3224`), the launch gate accepts only
`hasHammerDispatchIntent` or the R04-pinned `hasClosureRecoveryIntent`
(`:3307-3308`), and returns `closure-decision-mismatch` every 30 s. An `alreadySuppressed`
condition alone cannot cover the first pass. The launch gate rejects R07 before
reaching the closer's `suppressHammerRetryCapExhaustion` call.
[PR #2312](https://github.com/laceyenterprises/adversarial-review/pull/2312)
parks an unsuppressed R07 directly and lets `escalateClosureBudget` page once.
`test/budgetpark-01-replay.test.mjs` exercises the first pass and repeats.

**Exact deletion list** (non-test, 7 lines):
`src/ama/closure-next-action.mjs:261-267`, the `hammer-retry-cap-exhausted` /
`hammer-lifetime-cap-exhausted` write-back in `observeClosureResult`.
`hammer-lifetime-cap-exhausted` has no producer in the pinned tree (both
occurrences are in that branch). `hammer-retry-cap-exhausted` appeared in three
lines in the window. The retry-cap write-back is only redundant after the owner
snapshot and admission evaluate identical cap inputs. Sections 1.1 and 2.1
record their disagreements at the census revision. The seven-line estimate
assumes both branches are redundant.
**Added:** one condition (edit, 0 net) plus attaching `decisionMismatch` detail
to the branch at `:3310`, which today logs no payload (+4). **Net: −3.** The
value of this pass is events, not lines.

**Events removed (7d):** the 44 PRs that had both an exhausted-budget wake and a
mismatch: 4,214 `closure-decision-mismatch` lines, the matching background
launches (#12262: 181), 688 of the 770 `closure-decision-mismatch-no-progress` blockers
(29 of 38 PRs), and their `no-progress lane` flip resets (the
decision no longer flips between `closure-recovery` and a launch refusal).

**Guarantees kept:** the selector still owns the decision, merge predicates
still apply, and `escalateClosureBudget` pages once per head on the R07 park.

**Open link, close it first.** The log carries no `decisionMismatch` payload, so
"the launch gate re-derived `R07-stop`" is code-read plus count correlation
(181 launches, 173 mismatches). The first commit adds the payload to the log
and replays #12262's `214efb9c` shape through `maybeDispatchAmaClosureFor`
(real closer, incident round, per the repo's replay rule). The first-pass replay
must also verify whether the call to `suppressHammerRetryCapExhaustion` is
reachable after the launch gate re-derives R07. If the payload names another
row, stop and report the observed decision.

### Ordering and what is not measured

Pass 1 can land alone. Passes 2 and 3 are independent and together end both
#12262 failures. Dispatch pass 3 before pass 2: it removes the most events and
needs no policy decision, while pass 2 changes which heads may merge. After all three the exhaustion vocabulary is still thirteen strings
(section 1.1); collapsing the re-spellings (`pr-next-action-consumer.mjs:30-31`,
`review-cycle-cap-route.mjs:69,89`, `repair-epochs.mjs:148-151,448-452`,
`merge-agent-rescue-classifier.mjs:42-43`, `finalization/shadow-pattern.mjs`) was
considered and left out: it removes lines but no measured events.

Not measured: per-pass test-suite change; wake-skip (`hammer-wake.mjs`) and the
no-progress lane are downstream of these decisions and were not proposed for
deletion because their state is shared with live watcher scheduling. The
timeline for #12262 ends at the last watcher log line (2026-12-08T15:26Z);
the manual merge is not recorded in the watcher log.

## Appendix A — literals that did not fire in the window

500 lexical literals (producer only; consumers listed when another `src/` file names the string).

| literal | producer | consumers |
|---|---|---|
| `absolute-timeout` | `ama/hammer-preexisting-failures.mjs:167` (+1) | `bin/hammer-validate.mjs:611`, `ama/bounded-command.mjs:158` (+2) |
| `acquisition-not-owned` | `ama/hammer-controller.mjs:259` (+1) | — |
| `acquisition-unreadable` | `ama/hammer-controller.mjs:252` | — |
| `active-closer-merge-lease` | `ama/hammer-publication-ownership.mjs:165` | `hammer-head-ownership.mjs:5` |
| `active-closer-published-head` | `ama/hammer-publication-ownership.mjs:158` | `hammer-head-ownership.mjs:5`, `pollonce-phases.mjs:3915` |
| `actor-admission` | `ama-closure-orchestration.mjs:3492` | — |
| `additive-fix` | `ama/hammer-edit-plan.mjs:115` | — |
| `adversarial-merge-authority` | `ama/safety-stop-repair.mjs:95` | `ama/audit.mjs:236`, `ama/cap-rehead.mjs:187` (+6) |
| `aged-branch-holder-block-retrying` | `ama/dispatch-closer.mjs:6331` | — |
| `alert-debounced` | `ama/dispatch-closer.mjs:2684` | — |
| `alert-delivery-failed` | `ama/dispatch-closer.mjs:2751` (+1) | `alert-delivery.mjs:433`, `ama/dispatch-closer.mjs:4989` |
| `alert-routing-unconfigured` | `ama/closure-wait.mjs:198` (+1) | `alert-delivery.mjs:523`, `alert-delivery.mjs:1291` (+2) |
| `alert-transport-unavailable` | `ama/dispatch-closer.mjs:2695` (+1) | — |
| `all-fallbacks-grounded` | `ama/dispatch-closer.mjs:7895` (+3) | `ama/harness-fallback.mjs:187` |
| `already-rearmed` | `ama/closure-wait.mjs:68` | `ama/hammer-retry-cap.mjs:1375` |
| `already-recorded` | `ama/closer-inconclusive-retry.mjs:185` (+1) | `review-carry-forward.mjs:347` |
| `already-released` | `ama/hammer-controller.mjs:266` | `bin/hammer-validate.mjs:112` |
| `ama-closer` | `ama/dispatch-closer.mjs:8817` | `ama/coexistence.mjs:76`, `ama/dispatch-closer.mjs:1361` (+4) |
| `ama-closer-dispatch` | `ama/pending-owner.mjs:17` | — |
| `ama-coexistence-aborted` | `ama-closure-orchestration.mjs:479` | — |
| `ama-daemon-background-active` | `ama-closure-orchestration.mjs:3342` | — |
| `ama-disabled` | `ama-closure-orchestration.mjs:1202` (+2) | `ama-closure-orchestration.mjs:3462` |
| `ama-dispatch-failed` | `ama-closure-orchestration.mjs:3427` | — |
| `ama-hammer-background-active` | `ama-closure-orchestration.mjs:2860` | — |
| `ama-head-unavailable` | `ama/dispatch-closer.mjs:5223` | — |
| `ama-pending` | `ama-closure-orchestration.mjs:3713` | `ama-closure-orchestration.mjs:2992`, `ama-closure-orchestration.mjs:3500` (+34) |
| `ama-reviewed-head-unavailable` | `ama/dispatch-closer.mjs:5223` | — |
| `ambiguous-ci-mapping` | `ama/hammer-validation-coverage.mjs:73` | — |
| `ambiguous-slot-launch-identity` | `ama/dispatch-closer.mjs:3246` | — |
| `ambiguous-slot-worker-runs` | `ama/dispatch-closer.mjs:3270` | — |
| `attempt-mutation-lock-busy` | `ama/merge-lease.mjs:1933` | — |
| `attestation-failure-audit-unavailable` | `ama/daemon-merge.mjs:1101` | — |
| `attestation-record-failed` | `ama/daemon-merge.mjs:725` (+2) | — |
| `attestation-record-retry-exhausted` | `ama/daemon-merge.mjs:1096` (+1) | `ama/daemon-merge.mjs:732` |
| `audit-comment-unavailable` | `ama/hammer-pending-attestation.mjs:22` | `ama/hammer-stop-origin.mjs:230` |
| `audit-init-failed` | `ama/daemon-merge.mjs:867` (+1) | `ama/daemon-decline.mjs:7`, `dependency-bot-autoadjudication.mjs:168` |
| `audit-inputs-missing` | `ama-closure-orchestration.mjs:756` | — |
| `audit-write-failed` | `ama-closure-orchestration.mjs:794` | `closer-authored-stale.mjs:206` |
| `autonomous-merge-execution-disabled` | `ama-closure-orchestration.mjs:741` (+1) | `daemon-clean-merge.mjs:467`, `finalization/queue-routing.mjs:70` |
| `background-pr-draft` | `ama-closure-orchestration.mjs:3295` (+1) | — |
| `background-pr-mergeable-unknown` | `ama/automated-recovery.mjs:78` | — |
| `background-pr-state-unavailable` | `ama-closure-orchestration.mjs:3210` (+1) | — |
| `base-branch-missing` | `ama/dispatch-closer.mjs:6688` | — |
| `base-node-mismatch` | `ama/hammer-validation-baseline.mjs:130` | — |
| `baseline-comparison` | `ama/hammer-validation-baseline.mjs:134` | — |
| `blocking-findings-present` | `ama/eligibility.mjs:999` (+1) | `bin/dismiss-withdrawn-reviews.mjs:21`, `ama/daemon-merge.mjs:189` (+9) |
| `blocking-findings-unknown` | `ama/eligibility.mjs:997` (+1) | `bin/ama-check.mjs:115`, `bin/ama-check.mjs:323` (+11) |
| `bounded-wait` | `ama/closure-wait.mjs:51` (+1) | — |
| `branch-holder` | `ama/dispatch-closer.mjs:7521` | `ama/dispatch-closer.mjs:2093`, `ama/dispatch-closer.mjs:2097` (+3) |
| `branch-protection-missing-gate` | `ama/daemon-merge.mjs:657` (+3) | `ama/merge-eligibility.mjs:65`, `pr-next-action.mjs:485` (+1) |
| `branch-provenance-does-not-prove-pr-opener` | `ama/daemon-decline.mjs:64` | `daemon-worker-identity.mjs:407` |
| `budget-exhausted` | `ama-closure-orchestration.mjs:2095` | `reviewer-burst-lease.mjs:550` |
| `builder-token-merge-refused` | `ama/daemon-merge.mjs:1016` (+2) | `ama/hammer-stop-origin.mjs:124`, `ama/merge-action-receipt.mjs:13` (+4) |
| `builder-unavailable` | `ama/cap-rehead.mjs:176` | `ama/cap-rehead.mjs:135` |
| `caller-uid-unobservable` | `ama/closer-worktree-reaper.mjs:573` | — |
| `caller-user-unobservable` | `ama/closer-worktree-reaper.mjs:585` | — |
| `cancel-unavailable` | `ama/closer-terminal-cancel.mjs:114` (+2) | — |
| `census-expired` | `ama/hammer-scratch-sweep.mjs:414` (+2) | — |
| `cfg-load-failed` | `ama-closure-orchestration.mjs:1188` | `ama-closure-orchestration.mjs:3462` |
| `charge-unproven` | `ama/hammer-retry-cap.mjs:1181` | — |
| `charging-terminal-class` | `ama/hammer-retry-cap.mjs:1120` | — |
| `checkout-not-clean-at-head` | `ama/local-validation-unknown.mjs:101` | — |
| `checks-executed-again` | `ama/automated-recovery.mjs:217` (+2) | `follow-up-jobs.mjs:3985`, `remediation-ci-infrastructure.mjs:52` |
| `child-check-timeout` | `ama/hammer-validation-baseline.mjs:162` | `bin/hammer-validate.mjs:560`, `ama/bounded-command.mjs:158` (+3) |
| `ci-blocked-hammer-final-no-merge` | `ama/review-cycle-cap-route.mjs:28` | — |
| `ci-budget-deferred` | `ama/hammer-validation-coverage.mjs:94` (+2) | `ama/hammer-validation-coverage.mjs:184` |
| `ci-cost-check-failed` | `ama/ci-cost.mjs:32` | `ama/daemon-decline.mjs:4`, `ama/merge-eligibility.mjs:57` |
| `ci-cost-read-failed` | `ama/ci-cost.mjs:31` | `ama/daemon-decline.mjs:3`, `ama/merge-eligibility.mjs:56` (+1) |
| `ci-cost-unauthorized` | `ama/ci-cost.mjs:33` | `ama/daemon-decline.mjs:4`, `ama/merge-eligibility.mjs:58` |
| `ci-covered` | `ama/hammer-validation-baseline.mjs:68` | `bin/hammer-validate.mjs:123`, `bin/hammer-validate.mjs:127` |
| `ci-infrastructure-recovered` | `ama/dispatch-closer.mjs:1710` | `ama/automated-recovery.mjs:207`, `ama/dispatch-closer.mjs:1682` (+2) |
| `ci-job-ambiguous` | `ama/hammer-validation-coverage.mjs:82` | — |
| `ci-job-head-mismatch` | `ama/hammer-validation-coverage.mjs:84` | — |
| `ci-job-identity-unverified` | `ama/hammer-validation-coverage.mjs:90` | — |
| `ci-job-incomplete` | `ama/hammer-validation-coverage.mjs:85` | — |
| `ci-job-missing` | `ama/hammer-validation-coverage.mjs:81` | — |
| `ci-pending` | `ama-closure-orchestration.mjs:2501` | `ama/stopped-remediation-publication.mjs:141`, `argus-dependency-evidence.mjs:504` (+4) |
| `ci-settled` | `ama/hammer-terminal-audit.mjs:70` | — |
| `ci-step-ambiguous` | `ama/hammer-validation-coverage.mjs:99` | — |
| `ci-step-job-mismatch` | `ama/hammer-validation-coverage.mjs:97` | — |
| `ci-step-missing` | `ama/hammer-validation-coverage.mjs:99` | — |
| `ci-step-not-successful` | `ama/hammer-validation-coverage.mjs:100` | — |
| `ci-step-read-failed` | `ama/hammer-validation-coverage.mjs:93` | — |
| `ci-wait-not-needed` | `ama/hammer-terminal-audit.mjs:70` | — |
| `claude-account-evidence-unknown` | `ama/harness-fallback.mjs:279` | `afh-reviewer-fallback.mjs:630`, `afh-reviewer-fallback.mjs:752` (+6) |
| `closer-authored-stale-probe` | `ama-closure-orchestration.mjs:1751` | — |
| `closer-authored-stale-transient-retry` | `ama/hammer-retry-cap.mjs:885` | — |
| `closer-commit-trailer` | `ama-closure-orchestration.mjs:1498` (+1) | `hammer-head-ownership.mjs:5`, `head-closer-commit-suppression.mjs:364` (+3) |
| `closer-hard-stop` | `ama-closure-orchestration.mjs:892` | — |
| `closer-head-ci-not-green` | `ama-closure-orchestration.mjs:2501` | — |
| `closer-head-mergeability-unknown` | `ama-closure-orchestration.mjs:2501` | — |
| `closer-head-moved-supersede-failed` | `ama-closure-orchestration.mjs:1796` | — |
| `closer-head-reviewed` | `ama-closure-orchestration.mjs:1737` | `closer-authored-stale.mjs:131` |
| `closer-lease` | `ama-closure-orchestration.mjs:2347` | `launch-reference.mjs:8`, `pr-next-action-consumer.mjs:198` (+1) |
| `closer-lease-held-by-other-process` | `ama/dispatch-closer.mjs:4915` (+3) | `ama/dispatch-closer.mjs:5944` |
| `closer-orphan-reclaim-refused` | `ama/dispatch-closer.mjs:3449` | — |
| `closer-proof-failed` | `ama-closure-orchestration.mjs:1532` | — |
| `closer-publication-in-progress` | `ama/hammer-publication-ownership.mjs:149` | `pollonce-phases.mjs:3448`, `pollonce-phases.mjs:3914` (+1) |
| `closer-publication-unconfirmed` | `ama/hammer-publication-ownership.mjs:157` | `head-closer-commit-suppression.mjs:619`, `head-closer-commit-suppression.mjs:624` (+3) |
| `closer-receipt-exists` | `ama/pre-receipt-intent.mjs:282` | — |
| `closer-reclaim-refused` | `ama/dispatch-closer.mjs:3464` | — |
| `closer-revision-changed` | `ama/closure-wait.mjs:69` (+1) | — |
| `closer-self-error` | `ama/hammer-retry-cap.mjs:1162` | — |
| `closer-ticket-no-launch-proven` | `ama/pre-receipt-intent.mjs:326` | — |
| `closer-worker-evidence` | `ama/dispatch-closer.mjs:582` | — |
| `closure-budget-inconclusive-only` | `ama/closure-budget-escalation.mjs:123` | — |
| `closure-gate-read-unavailable` | `ama/closure-resume.mjs:15` | `ama/hammer-stop-origin.mjs:19`, `ama/predicate-inputs.mjs:22` |
| `closure-owner-changed` | `ama/zero-output-refusal.mjs:22` | — |
| `closure-pending` | `ama-closure-orchestration.mjs:954` (+2) | — |
| `companion-float-pending` | `ama/companion-stop-wait.mjs:7` | — |
| `companion-merged` | `ama/hold-record.mjs:113` | `ama/companion-stop-wait.mjs:221`, `ama/companion-stop-wait.mjs:271` (+2) |
| `companion-submodule-float-pending` | `ama/companion-stop-wait.mjs:7` | — |
| `companion-submodule-pr-unmerged` | `ama/companion-stop-wait.mjs:7` | — |
| `confirmed-merged-closeout` | `ama/dispatch-closer.mjs:1779` (+1) | — |
| `conflict-markers-pending` | `ama/hammer-stop-hold.mjs:85` | `ama/hammer-stop-origin.mjs:116` |
| `conflict-repair-exhausted` | `ama/hammer-stop-hold.mjs:85` | `ama/hammer-stop-origin.mjs:165`, `ama/hammer-terminal-audit.mjs:36` |
| `controller-drained` | `ama/hammer-controller.mjs:284` | — |
| `controller-error` | `ama/hammer-controller.mjs:611` | `ama/hammer-controller.mjs:586`, `ama/hammer-outcome.mjs:19` |
| `corrupt-holder-git-metadata` | `ama/dispatch-closer.mjs:3142` | — |
| `cross-uid-unobservable` | `ama/closer-worktree-reaper.mjs:576` | `follow-up-workspace-reaper.mjs:206` |
| `current-head-ham-terminal-remediation-needs-operator` | `ama/dispatch-closer.mjs:5812` (+1) | — |
| `current-head-hammer-already-ran-needs-operator` | `ama/dispatch-closer.mjs:6684` | — |
| `current-head-hammer-terminal-remediation-merged` | `ama/dispatch-closer.mjs:6961` (+1) | — |
| `custody-resolved` | `ama/closure-recovery.mjs:73` | — |
| `cwd-in-worker-dir` | `ama/closer-worktree-reaper.mjs:611` | — |
| `cwd-process-check-failed` | `ama/dispatch-closer.mjs:3125` | — |
| `daemon-lane-busy` | `ama-closure-orchestration.mjs:2896` (+1) | — |
| `daemon-merge-lease-released` | `ama/merge-lease.mjs:147` | — |
| `daemon-merged` | `ama-closure-orchestration.mjs:975` (+3) | `ama/daemon-merge.mjs:1197`, `lane-liveness-evidence.mjs:142` (+1) |
| `dead-holder-pid` | `ama/merge-lease.mjs:1809` | `ama/merge-lease.mjs:1158` |
| `dead-waiter-pid` | `ama/merge-lease.mjs:514` | — |
| `debounced-same-fallback-condition` | `ama/dispatch-closer.mjs:2680` | — |
| `deferred-by-drain` | `ama-closure-orchestration.mjs:3210` (+3) | `ama/dispatch-closer.mjs:2954`, `posted-review-row.mjs:910` (+2) |
| `destination-already-terminal` | `ama/closer-lease.mjs:612` | — |
| `dispatch-branch-holder-block-exhausted` | `ama/closure-next-action.mjs:274` (+2) | `ama/dispatch-closer.mjs:2068`, `ama/dispatch-closer.mjs:2095` (+3) |
| `dispatch-deferred-transient` | `ama/dispatch-closer.mjs:7862` (+1) | `ama/dispatch-closer.mjs:2100`, `ama/dispatch-closer.mjs:2955` (+1) |
| `dispatch-files-unavailable` | `ama/dispatch-closer.mjs:3238` (+1) | `dispatch-files-client.mjs:5`, `merge-agent-original-worker-teardown.mjs:51` (+1) |
| `dispatch-head-context-unavailable` | `ama/dispatch-closer.mjs:5363` | — |
| `dispatch-interrupted` | `ama/dispatch-closer.mjs:8354` (+1) | `ama/dispatch-closer.mjs:8353`, `ama/dispatch-record-read.mjs:66` |
| `dispatch-quota-resume-pending` | `ama/dispatch-closer.mjs:5965` | — |
| `dispatch-receipt-unverified` | `ama/dispatch-closer.mjs:8760` (+1) | — |
| `dispatch-record-changed` | `ama/dispatch-closer.mjs:6111` | — |
| `dispatch-response-ambiguous` | `ama/dispatch-closer.mjs:9117` | — |
| `dispatch-retry-chain-unreadable` | `ama/closure-next-action.mjs:270` (+2) | `ama/closure-recovery.mjs:33`, `ama/dispatch-closer.mjs:4914` (+2) |
| `dispatch-retry-exhausted` | `ama/closure-next-action.mjs:274` (+2) | `ama/cap-rehead.mjs:126`, `ama/dispatch-closer.mjs:3035` (+4) |
| `dispatch-retry-live` | `ama/dispatch-closer.mjs:4910` (+6) | — |
| `dispatch-status-unknown` | `ama/dispatch-closer.mjs:5840` (+1) | — |
| `dispatch-zero-output-refused` | `ama/zero-output-refusal.mjs:41` | `ama/zero-output-refusal.mjs:18` |
| `dispatched-lease-bound` | `ama/dispatch-closer.mjs:1842` (+1) | — |
| `drain-wait-ended` | `ama/dispatch-closer.mjs:2971` | — |
| `edit-kind-invalid` | `ama/hammer-edit-plan.mjs:111` | `ama/hammer-edit-plan.mjs:81`, `ama/hammer-edit-plan.mjs:94` (+5) |
| `exact-head-ci-success` | `ama/hammer-validation-baseline.mjs:68` | `bin/hammer-validate.mjs:128` |
| `execution-not-proven-no-work` | `ama/dead-hammer-rearm.mjs:160` | `ama/hammer-retry-cap.mjs:219` |
| `exhausted-final-hammer` | `ama-closure-orchestration.mjs:3104` (+7) | — |
| `existing-dispatch-unknown` | `ama/closure-next-action.mjs:270` (+4) | `ama/closure-recovery.mjs:33` |
| `expired-waiter` | `ama/merge-lease.mjs:514` | — |
| `failed-closed` | `ama-closure-orchestration.mjs:2937` | `ama/daemon-merge.mjs:132`, `ama/daemon-merge.mjs:146` (+2) |
| `failed-without-merge` | `ama/daemon-merge.mjs:706` (+4) | `bin/hammer-review-handoff.mjs:87`, `ama-closure-orchestration.mjs:771` (+59) |
| `fast-merge-state-unsupported` | `ama/eligibility.mjs:1095` | — |
| `fault-charges-refunded` | `ama/closure-budget-escalation.mjs:90` | — |
| `final-fix-all-builder-owner` | `ama/dispatch-closer.mjs:8093` | — |
| `final-fix-all-head-changed` | `ama/final-fix-all-job.mjs:99` | — |
| `final-remediation-integration-changed` | `ama-closure-orchestration.mjs:1904` | `ama/cap-rehead.mjs:164` |
| `final-round` | `ama-closure-orchestration.mjs:957` (+6) | `hammer-owner-route.mjs:92` |
| `finding-kind-not-authorizing` | `ama/hammer-edit-plan.mjs:113` | `ama/hammer-stop-origin.mjs:90` |
| `findings-unknown` | `ama/daemon-merge.mjs:605` | `ama/daemon-merge.mjs:185`, `ama/daemon-merge.mjs:188` (+2) |
| `findings-unresolved` | `ama/hammer-outcome.mjs:11` | `ama/hammer-stop-origin.mjs:179` |
| `fleet-quota-status-unavailable` | `ama/harness-fallback.mjs:222` (+1) | `afh-reviewer-fallback.mjs:247`, `afh-reviewer-fallback.mjs:492` (+8) |
| `fleet-quota-status-unreadable` | `ama/harness-fallback.mjs:231` (+2) | `afh-reviewer-fallback.mjs:503` |
| `gate-not-eligible` | `ama/daemon-decline.mjs:38` (+3) | `ama/daemon-merge.mjs:113`, `ama/daemon-merge.mjs:1256` |
| `gate-read-network-error` | `ama/merge-lease.mjs:181` | — |
| `gate-revision-change` | `ama/hammer-stop-hold.mjs:256` (+2) | `ama/closer-hold-records.mjs:130`, `ama/hammer-stop-hold.mjs:262` (+6) |
| `git-fallback` | `ama/hammer-api-publish.mjs:20` (+2) | `bin/hammer-api-publish.mjs:25`, `bin/hammer-api-publish.mjs:63` |
| `github-actions` | `ama/hammer-validation-coverage.mjs:90` | — |
| `github-gate-not-green` | `ama/hammer-stop-hold.mjs:83` | `ama/hammer-outcome.mjs:12`, `ama/hammer-stop-hold.mjs:120` (+3) |
| `gitlink-contains-commit` | `ama/hold-record.mjs:114` | `ama/companion-stop-wait.mjs:273`, `ama/hammer-stop-hold.mjs:273` (+1) |
| `half-registered` | `ama/closer-worktree-reaper.mjs:828` | — |
| `ham-remediation-requires-terminal-validation` | `ama/rebase-authority.mjs:126` | — |
| `hamclose-closure-wait` | `ama/closure-wait.mjs:195` | — |
| `hammer-app-attestation-chain` | `ama-closure-orchestration.mjs:1540` | `ama/hammer-head-validation.mjs:388`, `ama/hammer-head-validation.mjs:429` (+1) |
| `hammer-app-attestation-missing` | `ama/hammer-retry-cap.mjs:1241` | `closer-authored-stale.mjs:64`, `closer-authored-stale.mjs:79` (+1) |
| `hammer-audit-comment` | `ama/hammer-pending-attestation.mjs:22` | `ama/hammer-pending-attestation.mjs:34` |
| `hammer-cap-exhausted` | `ama/review-cycle-cap-route.mjs:89` (+1) | — |
| `hammer-closer-evidence-wait-exhausted` | `ama/dispatch-closer.mjs:585` | — |
| `hammer-closer-liveness-unknown` | `ama/dispatch-closer.mjs:582` | — |
| `hammer-command-error` | `ama/hammer-stop-origin.mjs:284` | `bin/hammer-helper-step.mjs:134`, `ama/hammer-controller.mjs:314` (+2) |
| `hammer-deferral-budget-exhausted` | `ama/dispatch-closer.mjs:6669` | `ama/dispatch-closer.mjs:5939` |
| `hammer-deferral-ledger-unavailable` | `ama/dispatch-closer.mjs:5901` | — |
| `hammer-disabled` | `ama/dispatch-closer.mjs:7695` | — |
| `hammer-finding-withdrawn` | `ama/finding-dispute.mjs:113` | — |
| `hammer-lifetime-cap-exhausted` | `ama/closure-next-action.mjs:261` (+1) | — |
| `hammer-lifetime-ceiling-reached` | `ama/hammer-retry-cap.mjs:79` | `ama/review-cycle-cap-route.mjs:70` |
| `hammer-merge-ready-backoff` | `ama/dispatch-closer.mjs:6669` | — |
| `hammer-merge-ready-checks-pending` | `ama/dispatch-closer.mjs:6675` | — |
| `hammer-merge-ready-deferred` | `ama/dispatch-closer.mjs:6684` | — |
| `hammer-merge-ready-mergeability-unknown` | `ama/dispatch-closer.mjs:6679` | — |
| `hammer-no-merge` | `ama/review-cycle-cap-route.mjs:90` (+1) | `hammer-owner-route.mjs:66`, `hammer-owner-route.mjs:185` |
| `hammer-pushed-or-head-unknown` | `ama/dead-hammer-rearm.mjs:144` | — |
| `hammer-responsibility` | `ama/hammer-stop-hold.mjs:752` | `ama/hammer-stop-hold.mjs:751` |
| `hammer-resume` | `ama/hammer-resume.mjs:38` | `ama/hammer-resume.mjs:25`, `ama/hammer-stop-hold.mjs:336` (+1) |
| `hammer-stop` | `ama/hammer-stop-hold.mjs:282` | `ama/closer-hold-records.mjs:20`, `ama/closer-hold-records.mjs:30` (+6) |
| `hammer-stop-awaiting-companion` | `ama-closure-orchestration.mjs:938` (+1) | `ama-closure-orchestration.mjs:2021`, `ama/dispatch-closer.mjs:5311` |
| `hammer-stop-awaiting-input-change` | `ama/hammer-stop-hold.mjs:114` | — |
| `hammer-target-redrive-cap-exhausted` | `ama/hammer-retry-cap.mjs:81` | `ama/review-cycle-cap-route.mjs:71` |
| `hammer-validated-head` | `ama-closure-orchestration.mjs:1498` (+4) | `hammer-head-ownership.mjs:5`, `head-closer-commit-suppression.mjs:682` (+2) |
| `harness-fallback-resolver-error` | `ama/harness-fallback.mjs:384` (+1) | — |
| `holder-exception` | `ama/daemon-merge.mjs:812` | — |
| `holder-pr-merged` | `ama/merge-lease.mjs:1564` | — |
| `holder-pr-open` | `ama/merge-lease.mjs:1900` | — |
| `holder-release` | `ama/merge-lease.mjs:1580` | `bin/merge-lease.mjs:759` |
| `host-overload` | `ama/closure-wait.mjs:133` | `ama/closure-wait.mjs:134`, `ama/closure-wait.mjs:135` (+2) |
| `host-restart-refund-unavailable` | `ama/dispatch-closer.mjs:7345` | — |
| `hq-dispatch` | `ama/dispatch-closer.mjs:2775` (+1) | `follow-up-merge-agent.mjs:383`, `follow-up-merge-agent.mjs:2635` (+1) |
| `hq-worker-tear-down` | `ama/dispatch-closer.mjs:3445` | `ama/dispatch-closer.mjs:3456`, `ama/dispatch-closer.mjs:3472` (+4) |
| `identity-changed` | `ama/merge-lease.mjs:1813` (+2) | — |
| `identity-mismatch` | `ama/hammer-retry-cap.mjs:1140` | — |
| `identity-missing` | `ama/closer-inconclusive-retry.mjs:178` | — |
| `identity-read-transient` | `ama/daemon-decline.mjs:33` (+1) | `ama/daemon-decline.mjs:12`, `daemon-worker-identity.mjs:66` (+3) |
| `in-place-repair` | `ama/hammer-edit-plan.mjs:86` (+1) | — |
| `inconclusive-only` | `ama/closure-budget-escalation.mjs:90` | — |
| `intent-identity-mismatch` | `ama/pre-receipt-intent.mjs:165` | — |
| `intent-lock-held` | `ama/pre-receipt-intent.mjs:158` | — |
| `intent-or-lease-changed` | `ama/pre-receipt-intent.mjs:182` (+2) | — |
| `interrupted-before-submission` | `ama/dispatch-closer.mjs:9236` | `ama/pre-receipt-intent.mjs:327` |
| `invalid-ci-mapping` | `ama/hammer-validation-coverage.mjs:63` (+1) | — |
| `invalid-hq-root` | `ama/dispatch-closer.mjs:3346` | — |
| `invalid-now` | `ama/closure-budget-escalation.mjs:32` (+2) | — |
| `invalid-pr-number` | `ama/dispatch-closer.mjs:4786` (+1) | — |
| `invalid-worker-id` | `ama/closer-worktree-reaper.mjs:335` (+1) | — |
| `invalid-worker-id-or-root` | `ama/dispatch-closer.mjs:3208` | — |
| `labels-unavailable` | `ama/merge-eligibility.mjs:288` | `ama/daemon-decline.mjs:3`, `ama/merge-eligibility.mjs:68` (+2) |
| `lane-busy` | `ama/dispatch-closer.mjs:5519` (+4) | `bin/legacy-lane-write.mjs:73`, `ama/closer-lease.mjs:66` (+3) |
| `lane-transfer-required` | `ama/dispatch-closer.mjs:8106` | `finalization/queue-routing.mjs:74` |
| `last-phase` | `ama/hammer-outcome.mjs:79` (+1) | — |
| `launch-environment-read-unavailable` | `ama/hammer-controller.mjs:72` | `ama/hammer-stop-origin.mjs:20` |
| `launch-environment-read-unavailable-at-closure` | `ama/hammer-controller.mjs:151` | `ama/hammer-stop-origin.mjs:22` |
| `launch-not-proven-ended` | `ama/gsr-closer-lease.mjs:115` | — |
| `launch-pending` | `ama/closer-terminal-cancel.mjs:115` (+1) | — |
| `launch-request-unreadable` | `ama/dispatch-closer.mjs:6029` | — |
| `launch-unreadable` | `ama/hammer-controller.mjs:273` | `ama/hammer-controller.mjs:485` |
| `lease-acquire-error` | `ama/daemon-merge.mjs:778` | `ama/daemon-decline.mjs:7`, `dependency-bot-autoadjudication.mjs:166` |
| `lease-already-exists-at-to-head` | `ama/closer-lease.mjs:622` (+1) | — |
| `lease-changed-during-recovery` | `ama/closure-recovery.mjs:88` | `ama/closure-recovery.mjs:67`, `ama/closure-recovery.mjs:89` |
| `lease-cleanup-failed` | `ama/hammer-controller.mjs:565` (+2) | — |
| `lease-identity-mismatch` | `ama/pre-receipt-intent.mjs:173` | — |
| `lease-mutation-in-progress` | `ama/closer-lease.mjs:578` | — |
| `lease-mutation-raced` | `ama/pre-receipt-intent.mjs:311` (+2) | — |
| `lease-not-held` | `ama/merge-eligibility.mjs:286` | `ama/merge-eligibility.mjs:67`, `ama/merge-eligibility.mjs:139` (+5) |
| `lease-not-owned` | `ama/hammer-controller.mjs:270` | — |
| `lease-ownership-unresolved` | `ama/pre-receipt-intent.mjs:353` | — |
| `lease-unreadable` | `ama/dispatch-closer.mjs:4796` (+1) | — |
| `ledger-corrupt` | `ama/closer-no-delivery.mjs:117` (+2) | — |
| `ledger-lookup-unreadable` | `ama/pre-receipt-intent.mjs:123` | — |
| `ledger-read-failed` | `ama/orphan-watchdog.mjs:195` (+2) | `ama/orphan-watchdog.mjs:186`, `builder-provenance-routing.mjs:15` (+8) |
| `ledger-repaired` | `ama/closer-no-delivery.mjs:213` | — |
| `ledger-unavailable` | `ama/closure-budget-escalation.mjs:39` | — |
| `legacy-no-launch-proven` | `ama/pre-receipt-intent.mjs:326` | — |
| `legacy-outcome-unknown` | `ama/orphan-watchdog.mjs:487` | — |
| `legacy-writer-preflight-refused` | `ama/dispatch-closer.mjs:5805` | `ama/hammer-stop-origin.mjs:65` |
| `legacy-writer-timeout` | `ama/dispatch-closer.mjs:5805` | `ama/hammer-stop-origin.mjs:64`, `finalization/legacy-lane-write.mjs:43` (+2) |
| `live-closer-progress-unverified` | `ama/closure-recovery.mjs:220` | — |
| `live-custody` | `ama/closure-recovery.mjs:73` | — |
| `live-head-branch-missing` | `ama/dispatch-closer.mjs:6317` (+2) | — |
| `live-head-fork-unresolved` | `ama/dispatch-closer.mjs:6276` (+2) | — |
| `live-head-moved-before-merge` | `ama/closer-review-proof.mjs:81` (+1) | `ama/hammer-stop-origin.mjs:125` |
| `live-pr-closed` | `ama/dispatch-closer.mjs:8438` (+1) | — |
| `live-process-in-holder-cwd` | `ama/dispatch-closer.mjs:3122` | — |
| `live-run-in-flight` | `ama/dispatch-closer.mjs:3402` (+2) | — |
| `live-within-deadline` | `ama/merge-lease.mjs:1797` | — |
| `local-failure-observed` | `ama/local-validation-unknown.mjs:75` | — |
| `local-only` | `ama/hammer-validation-coverage.mjs:64` (+2) | `ama/hammer-validation-coverage.mjs:48`, `ama/hammer-validation-coverage.mjs:57` (+1) |
| `lookup-skipped-foreign-lease` | `ama/pre-receipt-intent.mjs:239` | — |
| `manifest-base-mismatch` | `ama/hammer-validation-coverage.mjs:143` | — |
| `manifest-head-mismatch` | `ama/hammer-validation-coverage.mjs:141` | — |
| `manifest-malformed` | `ama/closer-worktree-reaper.mjs:484` | — |
| `manifest-read-failed` | `ama/hammer-validation-coverage.mjs:146` | `ama/hammer-validation-coverage.mjs:118`, `ama/hammer-validation-coverage.mjs:124` |
| `manifest-unavailable` | `ama/closer-worktree-reaper.mjs:476` | — |
| `max-gate-attempts` | `ama/merge-lease.mjs:974` | `bin/merge-lease.mjs:500` |
| `merge-capture-read-scope-denied` | `ama/dispatch-closer.mjs:4174` | `ama/dispatch-closer.mjs:4094` |
| `merge-closeout-raced` | `ama/pre-receipt-intent.mjs:192` | — |
| `merge-lease-base-unavailable` | `ama/merge-lease.mjs:1181` | — |
| `merge-lease-cap` | `ama/merge-lease-cap-recovery.mjs:16` (+1) | — |
| `merge-lease-mutation-busy` | `ama/merge-lease.mjs:1224` | — |
| `merge-lease-state-unavailable` | `ama/merge-lease.mjs:1199` | — |
| `merge-lease-timeout` | `ama/dispatch-closer.mjs:5876` | `bin/merge-lease.mjs:420`, `ama/closer-lease.mjs:66` (+2) |
| `merge-queue-pending` | `ama/hammer-terminal-audit.mjs:106` (+1) | `ama/hammer-stop-origin.mjs:134` |
| `merge-writer-audit-unreadable` | `ama/daemon-merge.mjs:446` (+2) | `ama/hammer-stop-origin.mjs:66` |
| `merge-writer-head-superseded` | `ama/dispatch-closer.mjs:5199` | — |
| `merge-writer-intent` | `ama/hammer-writer-hold.mjs:84` (+1) | — |
| `merge-writer-reconciled` | `ama/hammer-writer-hold.mjs:49` | — |
| `mergeability-recomputing` | `ama/merge-lease.mjs:164` | — |
| `merged-await-stale-reaper` | `ama/closer-terminal-cancel.mjs:184` (+2) | — |
| `merged-signal-present` | `ama/dispatch-closer.mjs:6250` (+1) | `ama/dispatch-closer.mjs:6256` |
| `missing-build-completion-producer-evidence` | `ama/dispatch-closer.mjs:4145` (+1) | `session-ledger-read-adapter.mjs:217` |
| `missing-build-completion-signal` | `ama/dispatch-closer.mjs:4098` (+2) | `daemon-worker-identity.mjs:56`, `daemon-worker-identity.mjs:230` (+1) |
| `missing-launch-request-id` | `ama/dispatch-closer.mjs:3238` (+2) | `ama/orphan-watchdog.mjs:175`, `daemon-worker-identity.mjs:127` (+9) |
| `missing-launch-request-row` | `ama/closer-lease.mjs:250` (+2) | — |
| `missing-pr-number` | `ama/dispatch-closer.mjs:4092` | `session-ledger-read-adapter.mjs:223` |
| `missing-repo` | `ama/dispatch-closer.mjs:4092` | `session-ledger-read-adapter.mjs:222`, `session-ledger-read-adapter.mjs:234` (+1) |
| `missing-signal-kind` | `ama/dispatch-closer.mjs:4092` | `session-ledger-read-adapter.mjs:224` |
| `missing-worker-run-row` | `ama/dispatch-closer.mjs:4224` (+1) | `merge-agent-original-worker-teardown.mjs:228` |
| `multiple-worker-runs` | `ama/dispatch-closer.mjs:3234` | — |
| `mutation-lock-busy` | `ama/hammer-controller.mjs:580` (+7) | `bin/merge-lease.mjs:760` |
| `next-action-contract-violation` | `ama-closure-orchestration.mjs:3496` | `ama-closure-orchestration.mjs:3497` |
| `no-acquisition-receipt` | `ama/hammer-controller.mjs:252` | `bin/hammer-validate.mjs:112` |
| `no-charged-attempt` | `ama/dispatch-closer.mjs:6068` (+1) | `ama/hammer-retry-cap.mjs:225`, `ama/hammer-retry-cap.mjs:254` (+1) |
| `no-ci-mapping` | `ama/hammer-validation-coverage.mjs:65` (+1) | — |
| `no-cwd-in-worker-dir` | `ama/closer-worktree-reaper.mjs:612` (+1) | — |
| `no-dispatch` | `ama/dispatch-closer.mjs:1657` (+9) | `ama/dispatch-closer.mjs:3299`, `ama/dispatch-closer.mjs:6275` (+4) |
| `no-fallback-configured` | `ama/harness-fallback.mjs:208` | `remediation-worker-class-fallback.mjs:379`, `remediation-worker-class-fallback.mjs:647` (+2) |
| `no-head` | `ama/closer-no-delivery.mjs:114` | `bin/rereview-wake.mjs:113`, `ama/hammer-retry-cap.mjs:855` (+2) |
| `no-hq-root` | `ama/dispatch-closer.mjs:3504` | — |
| `no-launch` | `ama/dead-hammer-rearm.mjs:141` (+1) | `bin/settle-legacy-closer-intent.mjs:65`, `ama/abandoned-closer-lease.mjs:24` (+5) |
| `no-launch-request-id` | `ama/closer-worktree-reaper.mjs:496` | — |
| `no-lease-at-from-head` | `ama/closer-lease.mjs:571` (+1) | — |
| `no-ledger` | `ama/dispatch-closer.mjs:6069` (+2) | `ama/hammer-retry-cap.mjs:221`, `ama/hammer-retry-cap.mjs:250` (+4) |
| `no-live-closer` | `ama/closer-terminal-cancel.mjs:167` (+1) | — |
| `no-merge` | `ama/dispatch-closer.mjs:5882` | `ama/closure-recovery.mjs:78`, `ama/dispatch-closer.mjs:1069` (+8) |
| `no-open-charge` | `ama/closure-budget-escalation.mjs:42` | — |
| `no-prior-attempt` | `ama/closer-no-delivery.mjs:147` | — |
| `no-progress-timeout` | `ama/hammer-preexisting-failures.mjs:173` (+1) | `ama/bounded-command.mjs:158`, `ama/bounded-command.mjs:253` (+1) |
| `no-receipt` | `ama/orphan-watchdog.mjs:557` | — |
| `no-redrive` | `ama/closer-no-delivery.mjs:206` | — |
| `no-scope-admissions` | `ama/hammer-pushed-attestation.mjs:19` | — |
| `no-unrefunded-charge` | `ama/hammer-retry-cap.mjs:1147` | — |
| `no-worker-dir` | `ama/closer-worktree-reaper.mjs:564` | — |
| `no-worker-identity` | `ama/closer-worktree-reaper.mjs:475` | — |
| `non-blocking-findings-present` | `ama/dispatch-closer.mjs:1439` (+2) | `ama/daemon-merge.mjs:190`, `ama/dispatch-closer.mjs:4576` (+6) |
| `non-blocking-findings-unknown` | `ama/dispatch-closer.mjs:1439` (+2) | `bin/hammer-edit-plan.mjs:97`, `ama/eligibility.mjs:1133` (+4) |
| `non-closer-head` | `ama/hammer-retry-cap.mjs:1287` | — |
| `non-gate` | `ama/daemon-decline.mjs:29` | `ama-closure-orchestration.mjs:2828`, `ama-closure-orchestration.mjs:2876` (+3) |
| `non-hammer-launch-not-adopted` | `ama/dispatch-closer.mjs:1657` (+2) | — |
| `non-retryable-gate-failure` | `ama/merge-lease.mjs:161` (+2) | — |
| `non-terminal` | `ama/hammer-scratch-sweep.mjs:390` | `ama/hammer-scratch-sweep.mjs:318`, `ama/hammer-scratch-sweep.mjs:436` (+1) |
| `not-a-hammer` | `ama/dead-hammer-rearm.mjs:142` | — |
| `not-found` | `ama-closure-orchestration.mjs:431` | `ama/closer-lease.mjs:255`, `ama/closer-terminal-cancel.mjs:214` (+32) |
| `not-hammer-worker-class` | `ama/dispatch-closer.mjs:3336` | — |
| `not-infrastructure` | `ama/dispatch-closer.mjs:7393` | — |
| `not-ok` | `ama/hammer-controller.mjs:347` | — |
| `not-stale` | `ama-closure-orchestration.mjs:1514` | `closer-authored-stale.mjs:59`, `closer-authored-stale.mjs:131` (+1) |
| `not-terminal` | `ama/closer-terminal-cancel.mjs:201` | — |
| `not-written` | `ama-closure-orchestration.mjs:2285` | — |
| `obsolete-closer-pr-closed` | `ama/closer-terminal-cancel.mjs:221` | — |
| `operation-aborted` | `ama/daemon-merge.mjs:812` | — |
| `operator-approval-no-longer-current` | `ama-closure-orchestration.mjs:3016` (+2) | `daemon-clean-merge.mjs:571`, `daemon-clean-merge.mjs:601` (+1) |
| `operator-escalated` | `ama/zero-output-refusal.mjs:41` | `ama/dispatch-closer.mjs:1074`, `ama/dispatch-closer.mjs:2799` (+2) |
| `operator-label-classification-pending` | `ama/dispatch-closer.mjs:7630` | `ama-closure-orchestration.mjs:3209`, `ama/orphan-watchdog.mjs:277` |
| `operator-review-changes-requested` | `ama/closer-review-proof.mjs:72` | `ama/daemon-merge.mjs:1129`, `ama/daemon-merge.mjs:1134` (+2) |
| `operator-skip-label` | `ama/operator-hold-refund.mjs:7` | `adversarial-gate-status.mjs:788`, `posted-review-row.mjs:699` (+3) |
| `orphaned-pending-lease-deleted` | `ama/closer-terminal-cancel.mjs:210` | — |
| `outcome-unknown` | `ama/orphan-watchdog.mjs:494` (+1) | — |
| `outside-worker-dir` | `ama/closer-worktree-reaper.mjs:339` | — |
| `overlapping-files` | `ama/merge-lease.mjs:737` | — |
| `overload-deferred` | `ama/dispatch-closer.mjs:5878` (+1) | `ama/hammer-stop-origin.mjs:13`, `overload-deferral.mjs:5` |
| `overload-exhausted` | `ama/dispatch-closer.mjs:5925` | — |
| `overload-release-pending` | `ama/dispatch-closer.mjs:5934` | — |
| `ownerless-hammer-recovery` | `ama-closure-orchestration.mjs:2820` | — |
| `ownerless-live-pr-held-or-terminal` | `ama/dispatch-closer.mjs:5337` | — |
| `ownership-read-deferred` | `ama/closure-next-action.mjs:71` | `ownership-read.mjs:39` |
| `park-audit-unreadable` | `ama/dispatch-closer.mjs:5524` | — |
| `pending-mergeability` | `ama-closure-orchestration.mjs:2502` | `ama/daemon-decline.mjs:8`, `pr-next-action-consumer.mjs:55` |
| `permanent-merge-rejection` | `ama/daemon-merge.mjs:1146` | `ama/daemon-merge.mjs:114`, `ama/hammer-stop-origin.mjs:228` (+4) |
| `phase-inputs-replacement` | `ama/hammer-retry-cap.mjs:1193` | — |
| `pid-present` | `ama/dispatch-submitter.mjs:68` (+2) | — |
| `pid-reused` | `ama/dispatch-submitter.mjs:105` (+1) | — |
| `post-rebase-verdict-not-settled-success` | `ama/rebase-authority.mjs:136` (+1) | — |
| `pr-base-moved` | `ama/daemon-decline.mjs:18` | `daemon-clean-merge.mjs:556` |
| `pr-closed-externally` | `ama/closer-terminal-cancel.mjs:210` | `ama/closer-lease.mjs:81`, `ama/closer-lease.mjs:96` (+5) |
| `pr-is-draft` | `ama-closure-orchestration.mjs:3395` (+3) | `ama/daemon-merge.mjs:669`, `ama/merge-lease-admission.mjs:11` (+1) |
| `pr-mergeability-unknown` | `ama/daemon-merge.mjs:323` (+6) | `ama-closure-orchestration.mjs:683`, `ama-closure-orchestration.mjs:1423` (+10) |
| `pr-not-open` | `ama/eligibility.mjs:898` | `bin/quota-rearm.mjs:97`, `bin/quota-rearm.mjs:252` (+11) |
| `pr-snapshot` | `ama/predicate-inputs.mjs:53` (+1) | — |
| `pr-state-unreadable` | `ama/pre-receipt-intent.mjs:300` | — |
| `pr-terminal` | `ama-closure-orchestration.mjs:3548` (+7) | `ama/dispatch-closer.mjs:2342`, `ama/dispatch-closer.mjs:4812` (+10) |
| `predicate-build-failed` | `ama/hammer-stop-origin.mjs:236` | — |
| `predicate-failed` | `ama/hammer-stop-origin.mjs:142` | — |
| `predicate-input-malformed` | `ama/hammer-stop-origin.mjs:202` (+1) | — |
| `predicate-input-refresh-failed` | `ama/hammer-stop-origin.mjs:203` (+2) | — |
| `predicate-input-request-invalid` | `ama/hammer-stop-origin.mjs:264` (+1) | — |
| `predicate-not-eligible` | `ama/companion-stop-wait.mjs:26` (+4) | — |
| `predicate-verdict-unavailable` | `ama/hammer-stop-origin.mjs:42` | — |
| `primary-not-grounded` | `ama/harness-fallback.mjs:299` | `afh-reviewer-fallback.mjs:929`, `remediation-worker-class-fallback.mjs:510` (+1) |
| `primary-provider-untracked` | `ama/harness-fallback.mjs:215` | `remediation-worker-class-fallback.mjs:382`, `remediation-worker-class-fallback.mjs:383` (+2) |
| `probe-nonjson` | `ama/closer-worktree-reaper.mjs:522` | — |
| `probe-unreadable` | `ama/closer-worktree-reaper.mjs:498` (+1) | — |
| `process-drain-unconfirmed` | `ama/hammer-controller.mjs:248` | — |
| `process-probe-unreadable` | `ama/hammer-controller.mjs:509` | `ama/hammer-controller.mjs:510` |
| `process-scan-unreadable` | `ama/dispatch-submitter.mjs:91` | — |
| `protection-branch-not-found` | `ama/predicate-inputs.mjs:103` | `ama/hammer-stop-origin.mjs:204` |
| `protective-predecessor-for-merged-dependent` | `ama/dispatch-closer.mjs:379` | — |
| `protective-predecessor-malformed-trailer` | `ama-closure-orchestration.mjs:398` | `ama/daemon-merge.mjs:515`, `ama/hammer-stop-hold.mjs:161` (+5) |
| `protective-predecessor-not-found` | `ama-closure-orchestration.mjs:431` | `ama-closure-orchestration.mjs:267`, `ama/protective-predecessor.mjs:5` (+4) |
| `protective-predecessor-open` | `ama-closure-orchestration.mjs:462` | `ama/daemon-merge.mjs:581`, `ama/hammer-stop-origin.mjs:200` (+6) |
| `protective-predecessor-state-unreadable` | `ama-closure-orchestration.mjs:426` (+2) | `ama-closure-orchestration.mjs:254`, `ama-closure-orchestration.mjs:268` (+11) |
| `queue-grant` | `ama/merge-lease.mjs:1424` | — |
| `queue-v2` | `ama-closure-orchestration.mjs:882` (+1) | `bin/hammer-validate.mjs:650`, `ama/dispatch-closer.mjs:4838` (+17) |
| `read-failed` | `ama/hammer-outcome.mjs:23` (+1) | `remediation-scope-observation.mjs:84`, `remediation-scope-observation.mjs:126` (+7) |
| `real-attempts-spent-budget` | `ama/closure-budget-escalation.mjs:81` | — |
| `rearm-failed` | `ama/dead-hammer-rearm.mjs:175` | — |
| `reason-not-recorded` | `ama/companion-stop-wait.mjs:26` (+2) | — |
| `rebase-attempt-cap-exceeded` | `ama/rebase-authority.mjs:103` | `ama/hammer-stop-origin.mjs:208` |
| `rebase-conflict` | `ama/hammer-stop-hold.mjs:85` (+1) | `ama/hammer-outcome.mjs:13`, `ama/hammer-stop-origin.mjs:209` (+4) |
| `rebased-content-not-review-equivalent` | `ama/rebase-authority.mjs:160` | — |
| `receipt-identity-ambiguous` | `ama/dispatch-closer.mjs:8759` | `ama/pre-receipt-intent.mjs:357` |
| `recorded-launch-live` | `ama/dispatch-closer.mjs:3228` | — |
| `recorded-launch-terminal` | `ama/dispatch-closer.mjs:3476` | `ama/dispatch-closer.mjs:3229` |
| `redrive-already-applied` | `ama/closer-no-delivery.mjs:216` | — |
| `refund-failed` | `ama/closure-budget-escalation.mjs:86` (+2) | — |
| `refund-incomplete` | `ama/closure-budget-escalation.mjs:90` (+1) | — |
| `refusing-to-rekey-terminal-lease` | `ama/closer-lease.mjs:592` | — |
| `remediation-pending` | `ama/eligibility.mjs:994` | `ama/eligibility.mjs:1121`, `ama/eligibility.mjs:1157` (+1) |
| `remediation-publication-completed` | `ama-closure-orchestration.mjs:2713` (+1) | — |
| `remediation-state-unknown` | `ama/eligibility.mjs:992` | `ama/eligibility.mjs:1122`, `ama/eligibility.mjs:1158` (+1) |
| `removal-limit` | `ama/hammer-scratch-sweep.mjs:378` | — |
| `remove-failed` | `ama/dispatch-closer.mjs:3643` | — |
| `repair-attempt-exhausted` | `ama/automated-recovery.mjs:164` | — |
| `repair-decision-held` | `ama-closure-orchestration.mjs:2211` (+2) | `repair-epochs.mjs:94`, `repair-epochs.mjs:429` (+1) |
| `repair-dispatch-refused` | `ama/automated-recovery.mjs:183` | — |
| `repair-epoch-cap` | `ama/closure-wait.mjs:194` | `bin/repair-in-place.mjs:259`, `bin/repair-in-place.mjs:262` (+2) |
| `repeated-no-delivery-same-head-and-class` | `ama/closer-no-delivery.mjs:160` | — |
| `repeated-no-merge-release` | `ama/merge-lease.mjs:188` | `ama/merge-lease.mjs:1461` |
| `repository-merge-disabled` | `ama/daemon-merge.mjs:482` | — |
| `required-checks-pending` | `ama/dispatch-closer.mjs:7577` (+2) | `ama/closer-lease.mjs:66`, `ama/hammer-stop-origin.mjs:126` |
| `rereview-exact-head` | `ama/orphan-review-request.mjs:52` | `ama/closure-next-action.mjs:220`, `closer-authored-stale.mjs:27` (+4) |
| `resolve-conflict` | `ama/merge-lease-cap-recovery.mjs:13` | — |
| `retry-at` | `ama/hold-record.mjs:24` (+1) | `ama/hammer-stop-hold.mjs:279`, `ama/hammer-stop-hold.mjs:659` (+3) |
| `retry-predicate-not-eligible` | `ama/hammer-stop-origin.mjs:214` | — |
| `retry-record-unreadable` | `ama/closer-inconclusive-retry.mjs:180` (+2) | — |
| `retry-record-unwritable` | `ama/dispatch-closer.mjs:478` (+1) | — |
| `retry-within-key-bound` | `ama/closer-no-delivery.mjs:157` | — |
| `retryable-abort` | `ama/merge-lease.mjs:1663` | `bin/merge-lease.mjs:700`, `bin/merge-lease.mjs:716` |
| `review-blocked` | `ama/hammer-outcome.mjs:11` (+1) | — |
| `review-blockers` | `ama/stopped-remediation-publication.mjs:288` | `comment-only-final-round-completion.mjs:338` |
| `review-changed-since-validation` | `ama/reviewer-authority.mjs:165` | `ama/daemon-merge.mjs:1128`, `ama/daemon-merge.mjs:1134` (+3) |
| `review-currency-unproven` | `ama/eligibility.mjs:934` | `adversarial-gate-status.mjs:772`, `ama/hammer-stop-hold.mjs:165` (+1) |
| `review-cycle-cap` | `ama/dispatch-closer.mjs:5678` | `ama/review-cycle-cap-route.mjs:35`, `pollonce-phases.mjs:1767` (+1) |
| `review-cycle-cap-hammer-final-no-merge` | `ama/review-cycle-cap-route.mjs:26` | — |
| `review-evidence-invalid` | `ama/hammer-edit-plan.mjs:44` (+2) | `ama/hammer-stop-origin.mjs:216`, `ama/hammer-stop-origin.mjs:296` |
| `risk-class-not-permitted` | `ama/eligibility.mjs:1048` (+1) | `ama/eligibility.mjs:1118`, `watcher-no-progress-lane.mjs:208` |
| `run-as-user-unobservable` | `ama/closer-worktree-reaper.mjs:590` | `follow-up-workspace-reaper.mjs:207` |
| `salvage-failed` | `ama/dispatch-closer.mjs:3607` | — |
| `same-head` | `ama/closer-lease.mjs:561` | — |
| `same-head-terminal-ham-merged` | `ama/dispatch-closer.mjs:6950` | `ama/dispatch-closer.mjs:6956` |
| `scan-budget` | `ama/hammer-scratch-sweep.mjs:377` (+3) | — |
| `scan-read-timeout` | `ama/dispatch-closer.mjs:2323` (+2) | `ownership-read.mjs:19`, `ownership-read.mjs:23` |
| `scan-snapshot-timeout` | `ama/closure-recovery.mjs:73` (+1) | `ama/closure-recovery.mjs:74` |
| `self-owned-missing-worktree` | `ama/dispatch-closer.mjs:3523` | — |
| `series-changed` | `ama/hammer-retry-cap.mjs:799` | `ama/hammer-retry-cap.mjs:765`, `ama/hammer-retry-cap.mjs:858` |
| `session-missing` | `ama/dispatch-closer.mjs:5616` | `dispatch-files-client.mjs:119`, `dispatch-files-client.mjs:177` |
| `session-unavailable` | `ama/dispatch-closer.mjs:5609` | `dispatch-files-client.mjs:179`, `dispatch-files-client.mjs:182` |
| `shell-exited` | `ama/hammer-controller.mjs:273` (+2) | `bin/hammer-validate.mjs:110`, `bin/hammer-validate.mjs:113` (+2) |
| `skip-operator-skip` | `ama/operator-hold-refund.mjs:7` | `merge-agent-dispatch-decision.mjs:332`, `merge-agent-dispatch-decision.mjs:339` (+3) |
| `slot-launch-identity-unavailable` | `ama/dispatch-closer.mjs:3253` | — |
| `slot-terminal-worker-run` | `ama/dispatch-closer.mjs:3280` | — |
| `slot-worker-run-identity-mismatch` | `ama/dispatch-closer.mjs:3276` | — |
| `slot-worker-run-not-terminal` | `ama/dispatch-closer.mjs:3280` | — |
| `spawn-failure` | `ama/dispatch-closer.mjs:5609` | `dispatch-files-client.mjs:109`, `dispatch-files-client.mjs:126` |
| `stacked-base` | `ama/closer-hold-records.mjs:31` | `ama/closer-hold-records.mjs:22`, `ama/closer-hold-records.mjs:107` (+4) |
| `stacked-base-cleared` | `ama/stacked-base.mjs:177` | `ama/closer-hold-records.mjs:104`, `ama/stacked-base.mjs:94` |
| `stacked-base-merged` | `ama-closure-orchestration.mjs:2899` (+4) | `ama/daemon-merge.mjs:1128`, `ama/hammer-stop-origin.mjs:128` (+1) |
| `stale-credential-rejected` | `ama/dispatch-closer.mjs:5807` | `bin/legacy-lane-write.mjs:68`, `bin/metered-gh.mjs:110` (+1) |
| `stale-dispatched-lease-terminalized` | `ama/dispatch-closer.mjs:6142` (+1) | — |
| `state-unreadable` | `ama-closure-orchestration.mjs:431` | `ama-closure-orchestration.mjs:446`, `ama/protective-predecessor.mjs:112` (+2) |
| `status-absent` | `ama/closer-worktree-reaper.mjs:546` | — |
| `stop-reason-unregistered` | `ama/hammer-stop-origin.mjs:276` | — |
| `submission-interrupted` | `ama/dispatch-closer.mjs:8937` | — |
| `submitter-identity-invalid` | `ama/dispatch-submitter.mjs:113` | — |
| `submitter-within-deadline` | `ama/pre-receipt-intent.mjs:151` | — |
| `system-budget-exhausted-closure` | `ama-closure-orchestration.mjs:1382` (+1) | `hamclose-review-admission.mjs:29`, `repair-epochs.mjs:150` (+1) |
| `system-review-ceiling-closure` | `ama-closure-orchestration.mjs:1382` (+1) | `hamclose-review-admission.mjs:91`, `hamclose-review-admission.mjs:96` (+6) |
| `targeted-validation-failed` | `ama/hammer-stop-hold.mjs:84` | `ama/hammer-stop-origin.mjs:196` |
| `tenure-evidence-unavailable` | `ama-closure-orchestration.mjs:1143` (+1) | `daemon-clean-merge.mjs:454` |
| `tenure-independent-review-required` | `ama-closure-orchestration.mjs:1137` | `bin/ama-check.mjs:681`, `daemon-clean-merge.mjs:451` (+1) |
| `terminal-closer-alias-released` | `ama/receipted-closer-alias.mjs:98` | — |
| `terminal-merge-reconciliation` | `ama/dispatch-closer.mjs:1866` | — |
| `terminal-predecessor-retention-independent` | `ama/dispatch-closer.mjs:8239` | — |
| `terminal-review-evidence-unavailable` | `ama/closer-review-proof.mjs:11` (+5) | `bin/ama-check.mjs:622`, `ama/daemon-merge.mjs:1129` (+5) |
| `terminal-review-issuer-unverifiable` | `ama/closer-review-proof.mjs:12` | `ama/daemon-merge.mjs:1129`, `ama/hammer-stop-origin.mjs:158` (+1) |
| `terminal-stop` | `ama/hammer-outcome.mjs:78` (+3) | `bin/hammer-progress.mjs:13`, `ama/hammer-progress.mjs:9` (+1) |
| `unclassified-merge-failure` | `ama/daemon-merge.mjs:1154` | `ama/daemon-merge.mjs:115`, `ama/hammer-stop-origin.mjs:135` (+1) |
| `unexecuted-hammer` | `ama/dispatch-closer.mjs:6073` | — |
| `unknown-reason-not-deferrable` | `ama/local-validation-unknown.mjs:77` | — |
| `unreachable-teardown-state` | `ama/dispatch-closer.mjs:1152` | — |
| `unrecognized-worker-id-shape` | `ama/dispatch-closer.mjs:3775` | `merge-agent-original-worker-teardown.mjs:108`, `merge-agent-original-worker-teardown.mjs:113` |
| `unresolvable-rebase-conflict` | `ama/rebase-authority.mjs:114` | — |
| `unresolved-holder-branch` | `ama/dispatch-closer.mjs:3146` | — |
| `verdict-not-eligible` | `ama/merge-eligibility.mjs:273` | `ama-closure-orchestration.mjs:1880`, `ama/hammer-stop-hold.mjs:160` (+7) |
| `verdict-not-settled-success` | `ama/eligibility.mjs:986` (+1) | `bin/ama-check.mjs:324`, `adversarial-gate-status.mjs:332` (+11) |
| `waiting-on-main` | `ama/hammer-terminal-audit.mjs:191` | `ama/hammer-controller.mjs:573`, `ama/hammer-stop-hold.mjs:80` (+1) |
| `watcher-identity-unverified` | `ama/dispatch-submitter.mjs:99` | — |
| `watcher-liveness-unknown` | `ama/dispatch-submitter.mjs:62` | — |
| `worker-liveness-unavailable` | `ama/dispatch-closer.mjs:3286` (+1) | — |
| `worker-lost-to-host-restart` | `ama/hammer-retry-cap.mjs:266` | — |
| `worker-observation-inconclusive` | `ama/daemon-decline.mjs:35` | `ama/daemon-decline.mjs:56`, `dispatch-read-client.mjs:482` (+4) |
| `worker-observation-scope-denied` | `ama/dispatch-closer.mjs:4093` | `dispatch-read-client.mjs:477`, `dispatch-read-client.mjs:492` (+5) |
| `worker-observation-unavailable` | `ama/dispatch-closer.mjs:4089` (+1) | `daemon-worker-identity.mjs:20`, `daemon-worker-identity.mjs:67` (+13) |
| `worker-run-lookup-failed` | `ama/dispatch-closer.mjs:3263` (+1) | `merge-agent-original-worker-teardown.mjs:48`, `merge-agent-original-worker-teardown.mjs:162` (+7) |
| `worker-run-lookup-threw` | `ama/dispatch-closer.mjs:3260` | `merge-agent-original-worker-teardown.mjs:49`, `merge-agent-original-worker-teardown.mjs:201` |
| `workspace-observation-unavailable` | `ama/closer-worktree-reaper.mjs:480` | — |
| `worktree-absent` | `ama/dispatch-closer.mjs:3350` | — |
