#!/usr/bin/env bash
# Resolve again in every phase: resumed shells may not inherit launch exports.
source "<<ROOT_DIR>>/bin/hammer-node-runtime.sh" || { return 1 2>/dev/null || exit 1; }
# GitHub credentials refresh inside metered-gh immediately before each call.
export HAM_ROOT_DIR='<<ROOT_DIR>>'
# HAMMERTRIM-01: rendered by bin/hammer-procedure.mjs with trusted dispatch values.
ham_gh() { "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/metered-gh.mjs exec-hammer "$@"; }
ham_pr() { "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/hammer-pr-read.mjs <<REPO>> <<PR_NUMBER>> "$@"; }

ham_merge_phase() {
local ham_wait_only=0
local ham_ci_retry_needs_validation=0
local ham_review_wait=0
if [ "${1:-}" = --wait-ci-review ]; then ham_review_wait=1; fi
if [[ "${1:-}" = --wait-ci || "$ham_review_wait" -eq 1 ]]; then
  ham_wait_only=1
  # Unchanged heads keep the existing path, including its final live check.
  if [ -z "${HAM_PUSHED_HEAD:-}" ] || [ "$HAM_PUSHED_HEAD" = "${HAM_PUSHED_FROM_HEAD:-}" ]; then
    HAM_PHASE_OUTCOME=ci-wait-not-needed
    return 0
  fi
fi
HAM_PHASE_OUTCOME=merge-error
HAM_CLOSING_KEYWORD_REWRITES='[]'
HAM_OWN_MERGE_EXECUTED=0
HAM_MERGE_ACCEPTED=0
HAM_MERGE_EXIT=1
HAM_POST_STATE=""
HAM_POST_HEAD=""
HAM_WRITER_JSON=null
if [ "$ham_review_wait" -eq 0 ] && { [ "${HAM_MERGE_LEASE_HELD:-0}" -ne 1 ] || [ -z "${HAM_MERGE_LEASE_ID:-}" ]; }; then
  HAM_PHASE_OUTCOME=merge-lease-not-held
  echo "AMG-04 hard-blocker: no hammer merge without holding the merge lease" >&2
  return 1
fi

HAM_REMOTE_CI_WAIT_SECONDS="${HAM_REMOTE_CI_WAIT_SECONDS:-900}"
HAM_REMOTE_CI_POLL_SECONDS="${HAM_REMOTE_CI_POLL_SECONDS:-30}"
HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT="${HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT:-3}"
HAM_MERGE_RETRY_CAP="${HAM_MERGE_RETRY_CAP:-4}"
HAM_MERGE_BACKOFF_BASE_SECONDS="${HAM_MERGE_BACKOFF_BASE_SECONDS:-2}"
HAM_MERGEABILITY_RETRY_CAP="${HAM_MERGEABILITY_RETRY_CAP:-3}"
HAM_MERGEABILITY_BACKOFF_BASE_SECONDS="${HAM_MERGEABILITY_BACKOFF_BASE_SECONDS:-15}"
HAM_MERGE_TMP_PREFIX="<<RUN_DIR>>/${HAM_MERGE_LEASE_ID:-no-lease}-$$"
if [ "$ham_review_wait" -eq 1 ]; then
  HAM_GATE_JSON=$(mktemp "${HAM_MERGE_TMP_PREFIX}.github-gate.XXXXXX") || return 1
else
HAM_MERGE_STDOUT=$(mktemp "${HAM_MERGE_TMP_PREFIX}.gh-pr-merge.stdout.XXXXXX") || { ham_release_merge_lease; return 1; }
HAM_MERGE_STDERR=$(mktemp "${HAM_MERGE_TMP_PREFIX}.gh-pr-merge.stderr.XXXXXX") || { ham_release_merge_lease; return 1; }
HAM_GATE_JSON=$(mktemp "${HAM_MERGE_TMP_PREFIX}.github-gate.XXXXXX") || { ham_release_merge_lease; return 1; }
HAM_POST_MERGE_JSON=$(mktemp "${HAM_MERGE_TMP_PREFIX}.post-merge.XXXXXX") || { ham_release_merge_lease; return 1; }
HAM_POST_MERGE_STDERR=$(mktemp "${HAM_MERGE_TMP_PREFIX}.post-merge.stderr.XXXXXX") || { ham_release_merge_lease; return 1; }
fi
HAM_PRE_MERGE_ELIGIBLE=0
HAM_REMEDIATED_FINDINGS="${HAM_AUDIT_REMEDIATED_TOTAL:-} addressed (${HAM_AUDIT_REMEDIATED_BLOCKING:-} blocking, ${HAM_AUDIT_REMEDIATED_NON_BLOCKING:-} non-blocking)"

ham_append_terminal_audit() {
  if [ -n "${HAM_REMOTE_CI_STARTED_AT:-}" ]; then
    HAM_REQUIRED_CHECKS_WAITED_SECONDS=$(( $(date +%s) - HAM_REMOTE_CI_STARTED_AT ))
  fi
  HAM_NO_MERGE_NOTE="Waited ${HAM_HEAD_WAITED_SECONDS:-0}s for the published head and ${HAM_REQUIRED_CHECKS_WAITED_SECONDS:-0}s for required checks on that exact head."
  ham_audit_outcome="$1"
  ham_audit_reason="$2"
  if [ "$ham_audit_outcome" = superseded ] \
    && { [ -z "${HAM_PUSHED_HEAD:-}" ] || [ "$HAM_PUSHED_HEAD" = "<<REVIEWED_SHA>>" ]; }; then
    ham_audit_outcome=failed-without-merge
  fi
  ham_phase_reason="$ham_audit_reason"
  if [ "$1" = "succeeded" ] && [ "${HAM_OWN_MERGE_EXECUTED:-0}" != "1" ]; then
    ham_phase_reason="already-merged-by-other"
  fi
  if [ "$ham_audit_outcome" != in_progress ]; then
    "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/hammer-progress.mjs --phase "$ham_phase_reason" || true
  fi
  # No terminal progress receipt here: a no-merge outcome may be deferred,
  # requeued or remediated in this run. The closer's final exit records it.
  # Record confirmed execution or a refusal before other bookkeeping can fail.
  # The CLI filters refusal reasons to known decisions, excluding read failures.
  ham_receipt_outcome=
  if [ "$ham_audit_outcome" = succeeded ]; then
    if [ "$HAM_OWN_MERGE_EXECUTED" -eq 1 ]; then ham_receipt_outcome=merged; fi
  elif [ "$ham_audit_outcome" = failed-without-merge ] && [ "${HAM_MERGE_EXIT:-1}" -ne 0 ] \
    && [ "${HAM_MERGE_ACCEPTED:-0}" -ne 1 ] && [ "$HAM_OWN_MERGE_EXECUTED" -ne 1 ]; then
    ham_receipt_outcome=refused
  fi
  if [ -n "$ham_receipt_outcome" ]; then
    /usr/bin/perl -e 'shift or exit 1; exec @ARGV; die $!' "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/hammer-helper-step.mjs" mutation merge-action-receipt 60 360 "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/merge-action-receipt.mjs" \
      "<<HQ_ROOT>>" "<<REPO>>" "<<PR_NUMBER>>" "$POST_REMEDIATION_SHA" "$ham_receipt_outcome" "$ham_audit_reason" "${HAM_MERGE_EXECUTED_AT:-}" "$HAM_GATE_JSON" "$HAM_POST_MERGE_JSON" \
      || echo "HAM warning: merge-action receipt unavailable; coverage remains pending" >&2
  fi
  if [ "$ham_audit_outcome" != succeeded ] && [ "$ham_audit_outcome" != in_progress ]; then
    HAM_PHASE_OUTCOME="$ham_audit_reason"
  fi
  ham_audit_attempt_json=$(mktemp "${HAM_MERGE_TMP_PREFIX}.terminal-audit-attempt.XXXXXX") || return 1
  local baseline_checks='[]'
  if [ -s "<<RUN_DIR>>/validation-baseline-red-$POST_REMEDIATION_SHA.json" ]; then
    baseline_checks=$(jq -ce --arg head "$POST_REMEDIATION_SHA" \
      'select(.head == $head) | .checks | arrays' \
      "<<RUN_DIR>>/validation-baseline-red-$POST_REMEDIATION_SHA.json") || baseline_checks='[]'
  fi
  jq -n \
    --arg waitNote "$HAM_NO_MERGE_NOTE" \
    --argjson headWaitedSeconds "${HAM_HEAD_WAITED_SECONDS:-0}" \
    --argjson requiredChecksWaitedSeconds "${HAM_REQUIRED_CHECKS_WAITED_SECONDS:-0}" \
    --arg outcome "$ham_audit_outcome" \
    --arg reason "$ham_audit_reason" \
    --arg reasonDetail "${3:-}" \
    --arg historyReadError "${HAM_HISTORY_READ_ERROR:-}" \
    --arg reviewedHead "<<REVIEWED_SHA>>" \
    --arg validatedHead "$POST_REMEDIATION_SHA" \
    --arg mergeMethod "<<MERGE_METHOD>>" \
    --arg rebasedOntoBase "${HAM_REBASED_ONTO_BASE_SHA:-}" \
    --arg localCiStatus "${HAM_LOCAL_CI_STATUS:-unknown}" \
    --argjson baselineChecks "$baseline_checks" \
    --arg remoteCiStatus "${HAM_REMOTE_CI_STATUS:-unknown}" \
    --arg remediatedFindings "$HAM_REMEDIATED_FINDINGS" \
    --arg failingTestsFixed "${HAM_FAILING_TESTS_FIXED:-}" \
    --arg mergeCommit "${HAM_MERGE_COMMIT:-}" \
    --arg mergedAt "${HAM_MERGED_AT:-}" \
    --argjson closingKeywordRewrites "${HAM_CLOSING_KEYWORD_REWRITES:-[]}" \
    --argjson mergeAttempts "${HAM_MERGE_ATTEMPTS:-0}" \
    --argjson mergeWriter "$HAM_WRITER_JSON" \
    --argjson rebaseAttempts "${HAM_REBASE_ATTEMPTS:-0}" \
    --argjson preMergeEligible "${HAM_PRE_MERGE_ELIGIBLE:-0}" \
    --argjson eligibilityTrace "$([ -s "${HAM_VERDICT_FILE:-}" ] && cat "$HAM_VERDICT_FILE" || printf '{}')" \
    --argjson githubGate "$([ -s "$HAM_GATE_JSON" ] && cat "$HAM_GATE_JSON" || printf '{}')" \
    '{
      waitNote: $waitNote,
      headWaitedSeconds: $headWaitedSeconds,
      requiredChecksWaitedSeconds: $requiredChecksWaitedSeconds,
      preMergeEligible: ($preMergeEligible == 1),
      attemptPhase: "hammer-gh-pr-merge",
      headMatchEvidence: "ham_terminal_remediation_validated",
      reviewedHead: $reviewedHead,
      validatedHead: $validatedHead,
      mergeMethod: $mergeMethod,
      rebasedOntoBase: $rebasedOntoBase,
      localCiStatus: $localCiStatus,
      remoteCiStatus: $remoteCiStatus,
      remediatedFindings: $remediatedFindings,
      failingTestsFixed: $failingTestsFixed,
      rebaseAttempts: $rebaseAttempts,
      mergeAttempts: $mergeAttempts,
      closingKeywordRewrites: $closingKeywordRewrites,
      mergeCommitSha: $mergeCommit,
      mergedAt: $mergedAt,
      reason: $reason,
      historyReadError: $historyReadError,
      resumeOwed: ($reason == "required-checks-pending"),
      resumeHead: (if $reason == "required-checks-pending" then $validatedHead else null end),
      eligibilityTrace: $eligibilityTrace,
      githubGate: $githubGate
    } + (if $baselineChecks | length > 0 then
        {localCiStatus: "baseline-red", baselineRedChecks: $baselineChecks} else {} end)
      + (if $mergeWriter != null then {mergeWriter: $mergeWriter} else {} end)
      + (if $reasonDetail != "" then {reasonDetail: $reasonDetail} else {} end)
      + (if $reason == "merge-writer-deferred" then
        {continuation: {kind: "park", owner: "closure-recovery", headSha: $validatedHead,
          operatorAction: "Reconcile the GitHub PR and inspect the legacy writer audit before retrying."}}
      else {} end)
      + (if $historyReadError | startswith("history read failed: history-read-failed:") then
      ($historyReadError | capture("^history read failed: [^ ]+ attempts=(?<count>[0-9]+) ")
        | {historyReadAttempts: (.count | tonumber)}) // {}
    else {} end)' > "$ham_audit_attempt_json"
  "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/ama-audit.mjs append \
    --hq-root <<HQ_ROOT>> \
    --root-dir <<ROOT_DIR>> --lease-head <<TARGET_REMEDIATION_SHA>> \
    --repo <<REPO>> \
    --pr <<PR_NUMBER>> \
    --head "$POST_REMEDIATION_SHA" \
    --outcome "$ham_audit_outcome" \
    --closure-authority ham-terminal-remediation \
    --reviewer <<REVIEWER>> --risk-class <<RISK_CLASS>> \
    --attempt-json "$ham_audit_attempt_json" \
    --now "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  ham_audit_append_exit=$?
  rm -f "$ham_audit_attempt_json"
  if [ "$ham_audit_append_exit" -eq 65 ]; then
    echo "audit append refused by sticky-succeeded guard; treating as no-op" >&2
    return 0
  fi
  return "$ham_audit_append_exit"
}

ham_audit_history_read_abort() {
  local classified reason
  if [[ ${HAM_HISTORY_READ_ERROR:-} =~ ^history\ read\ failed:\ (history-read-failed:(transient|permanent):[a-z0-9-]+)\  ]]; then
    classified="${BASH_REMATCH[1]}"
  fi
  reason="${classified:-history-read-failed}"
  case "$reason" in
    history-read-failed:transient:*) reason=history-read-failed ;;
  esac
  ham_append_terminal_audit failed-without-merge "$reason" "$classified" || true
  case "$classified" in
    history-read-failed:permanent:*) ;;
    *) ham_mark_merge_lease_retryable_abort history-read-failed ;;
  esac
}

# FINALCLOSE-01: context/provenance reads can fail before merge admission.
if [ "${1:-}" = --history-read-abort ]; then
  ham_audit_history_read_abort
  rm -f "$HAM_MERGE_STDOUT" "$HAM_MERGE_STDERR" "$HAM_GATE_JSON" "$HAM_POST_MERGE_JSON" "$HAM_POST_MERGE_STDERR"
  ham_release_merge_lease
  return 1
fi

# Wait-only mode establishes no merge authority. The full predicate remains
# mandatory on the subsequent normal invocation.
ham_verdict_allows_ci_wait() {
  jq -e --arg head "$POST_REMEDIATION_SHA" '
    .trace.headMatch.current == $head and
    (.eligible == true or .reasons == ["ci-not-green"])' "$HAM_VERDICT_FILE" >/dev/null 2>&1
}
if [ "$ham_wait_only" -eq 0 ]; then
# ama-check exits zero for both eligible and ineligible verdicts. Require its
# exact-head decision and the successful in-lease audit publish independently.
if [ -z "${HAM_VERDICT_FILE:-}" ] || [ "${HAM_VERDICT_READY_FILE:-}" != "$HAM_VERDICT_FILE" ] || [ ! -f "$HAM_VERDICT_FILE" ] || [ ! -O "$HAM_VERDICT_FILE" ]; then
  echo 'HAM hard-blocker: current run has no owned predicate verdict' >&2
  HAM_VERDICT_FILE=""
  ham_append_terminal_audit failed-without-merge predicate-verdict-unavailable || true
  ham_release_merge_lease
  return 20
fi
if [ "${HAM_PUBLISHED_AUDIT_HEAD:-}" != "${POST_REMEDIATION_SHA:-}" ] || [ -z "${POST_REMEDIATION_SHA:-}" ]; then
  echo "HAM hard-blocker: audit was not published for the validated head" >&2
  ham_append_terminal_audit failed-without-merge audit-not-published || true
  ham_release_merge_lease
  return 20
fi
if ! ham_verdict_allows_ci_wait; then
  echo "HAM hard-blocker: predicate is not eligible for the validated head" >&2
  ham_append_terminal_audit failed-without-merge predicate-not-eligible || true
  ham_release_merge_lease
  return 20
fi
# The terminal predicate has already resolved whether branch protection is
# required for this exact head. Carry that decision into the live GitHub gate;
# omitting it makes an unprotected repository wait forever despite green checks.
HAM_BRANCH_PROTECTION_REQUIRED=$(jq -r '.trace.branchProtection.required | if type == "boolean" then tostring else empty end' "$HAM_VERDICT_FILE")
if [ "$HAM_BRANCH_PROTECTION_REQUIRED" != true ] && [ "$HAM_BRANCH_PROTECTION_REQUIRED" != false ]; then
  echo "HAM hard-blocker: predicate did not resolve branch protection requirement" >&2
  ham_release_merge_lease
  return 20
fi

else
  # Protection is resolved by the caller's subsequent exact-head predicate.
  # A CI-only wait must not add a synthetic missing-protection refusal.
  HAM_BRANCH_PROTECTION_REQUIRED=false
fi

ham_emit_git_merge_signal() {
  [ -n "${HAM_MERGE_COMMIT:-}" ] || return 1
  HAM_SIGNAL_ATTEMPTS=0
  while [ "$HAM_SIGNAL_ATTEMPTS" -lt "$HAM_MERGE_RETRY_CAP" ]; do
    HAM_SIGNAL_ATTEMPTS=$((HAM_SIGNAL_ATTEMPTS + 1))
    if /usr/bin/perl -e 'alarm shift; exec @ARGV' 20 "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/record-merge-signal.mjs \
      "<<HQ_ROOT>>" "<<PR_NUMBER>>" "$HAM_MERGE_COMMIT" "<<MERGE_METHOD>>" >/dev/null 2>&1
    then
      return 0
    fi
    if [ "$HAM_SIGNAL_ATTEMPTS" -ge "$HAM_MERGE_RETRY_CAP" ]; then
      return 1
    fi
    HAM_SIGNAL_BACKOFF_MULTIPLIER=$((1 << (HAM_SIGNAL_ATTEMPTS - 1)))
    HAM_SIGNAL_JITTER=$(awk 'BEGIN{srand(); print int(rand()*3)}')
    HAM_SIGNAL_SLEEP=$((HAM_MERGE_BACKOFF_BASE_SECONDS * HAM_SIGNAL_BACKOFF_MULTIPLIER + HAM_SIGNAL_JITTER))
    echo "HAM merge signal transient failure; retrying ${HAM_SIGNAL_ATTEMPTS}/${HAM_MERGE_RETRY_CAP} after ${HAM_SIGNAL_SLEEP}s" >&2
    sleep "$HAM_SIGNAL_SLEEP"
  done
  return 1
}

ham_mark_ama_closer_lease_succeeded() {
  TARGET_REMEDIATION_SHA="<<TARGET_REMEDIATION_SHA>>" POST_REMEDIATION_SHA="$POST_REMEDIATION_SHA" "$HAM_NODE_BIN" --input-type=module <<'NODE'
import {
  AMA_CLOSER_LEASE_STATUS,
  readAmaCloserLease,
  updateAmaCloserLease,
} from '<<ROOT_DIR>>/src/ama/closer-lease.mjs';

const rootDir = '<<ROOT_DIR>>';
const identity = {
  repo: '<<REPO>>',
  prNumber: Number('<<PR_NUMBER>>'),
  headSha: process.env.POST_REMEDIATION_SHA || process.env.TARGET_REMEDIATION_SHA,
};
let existing = readAmaCloserLease(rootDir, identity);
if (existing && identity.headSha !== process.env.TARGET_REMEDIATION_SHA) {
  const sourceHead = process.env.TARGET_REMEDIATION_SHA;
  const supersedesSource = existing.rekeyedFromHeadSha === sourceHead
    || (Array.isArray(existing.supersededHeads) && existing.supersededHeads.includes(sourceHead));
  if (!supersedesSource) existing = null;
}
if (!existing && identity.headSha !== process.env.TARGET_REMEDIATION_SHA) {
  identity.headSha = process.env.TARGET_REMEDIATION_SHA;
  existing = readAmaCloserLease(rootDir, identity);
}
if (existing?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL) {
  if (existing.terminalOutcome === 'succeeded') process.exit(0);
  throw new Error(
    `AMA closer lease is already terminal with outcome ${existing.terminalOutcome}`,
  );
}
updateAmaCloserLease({
  rootDir,
  ...identity,
  status: AMA_CLOSER_LEASE_STATUS.TERMINAL,
  terminalOutcome: 'succeeded',
});
NODE
}

ham_fire_watcher_merge_wake() {
  if "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/watcher-wake.mjs" \
    --root-dir "<<ROOT_DIR>>" \
    --repo <<REPO>> \
    --pr <<PR_NUMBER>> \
    --head-sha "$POST_REMEDIATION_SHA" \
    --reason hammer-pr-eligible \
    > "<<RUN_DIR>>/watcher-wake.json"; then
    echo "HAM watcher wake fired for eligible head ${POST_REMEDIATION_SHA}" >&2
    return 0
  fi
  HAM_WATCHER_WAKE_EXIT=$?
  echo "HAM watcher wake hook failed (exit ${HAM_WATCHER_WAKE_EXIT}); continuing with held merge lease" >&2
  cat "<<RUN_DIR>>/watcher-wake.json" >&2 || true
  return 0
}

# Clamp every polling/backoff sleep to the already-scaled CI deadline. The
# adapter process also receives the remaining budget, including UNKNOWN reads.
ham_ci_sleep() {
  local seconds="$1" remaining
  if [ "${HAM_CI_WAIT_ACTIVE:-0}" -eq 1 ]; then
    remaining=$((HAM_REMOTE_CI_DEADLINE - $(date +%s)))
    [ "$remaining" -gt 0 ] || return 1
    if [ "$seconds" -gt "$remaining" ]; then seconds="$remaining"; fi
  fi
  sleep "$seconds"
}

# One cadence helper owns every check snapshot, including retry attempts and
# the final pre-merge refresh. Never add a second check-polling loop.
ham_wait_for_check_poll() {
  local deadline="${1:-0}" now next wait
  now=$(date +%s)
  next=$(( ${HAM_LAST_CHECK_POLL_AT:-0} + HAM_REMOTE_CI_POLL_SECONDS ))
  if [ "$deadline" -gt 0 ] && { [ "$next" -ge "$deadline" ] || [ "$now" -ge "$deadline" ]; }; then return 1; fi
  wait=$((next - now))
  if [ "$wait" -gt 0 ]; then ham_ci_sleep "$wait" || return 1; fi
  HAM_LAST_CHECK_POLL_AT=$(date +%s)
}

ham_refresh_github_gate_once() {
  local deadline="${1:-0}" gate_timeout=900
  ham_wait_for_check_poll "$deadline" || return 1
  if [ "${HAM_CI_WAIT_ACTIVE:-0}" -eq 1 ]; then
    gate_timeout=$((HAM_REMOTE_CI_DEADLINE - $(date +%s)))
    [ "$gate_timeout" -gt 0 ] || return 1
  fi
  if [ "$deadline" -gt 0 ]; then
    gate_timeout=$((deadline - $(date +%s)))
    [ "$gate_timeout" -gt 0 ] || return 1
  fi
  POST_REMEDIATION_SHA="$POST_REMEDIATION_SHA" \
  HAM_REQUIRES_UP_TO_DATE="${HAM_REQUIRES_UP_TO_DATE:-1}" \
  HAM_BRANCH_PROTECTION_REQUIRED="$HAM_BRANCH_PROTECTION_REQUIRED" \
  HAM_REVIEW_PROOF_REQUIRED="$((1 - ham_wait_only))" \
  HAM_CI_REVIEW_WAIT="$ham_review_wait" HAM_CI_PREVIOUS_HEAD="${HAM_PUSHED_FROM_HEAD:-}" \
  HAM_REVIEW_VERDICT_FILE="${HAM_VERDICT_FILE:-}" \
  /usr/bin/perl -e 'alarm shift; exec @ARGV' "$gate_timeout" "$HAM_NODE_BIN" --input-type=module <<'NODE' > "$HAM_GATE_JSON"
import { fetchHammerPr } from '<<ROOT_DIR>>/src/hammer-pr-read.mjs';
import { createHistoryReader } from '<<ROOT_DIR>>/src/ama/history-reader.mjs';
import { ciCostMode, fetchCiCost } from '<<ROOT_DIR>>/src/ama/ci-cost.mjs';
import { loadEffectiveMergeAuthorityConfig } from '<<ROOT_DIR>>/src/ama/effective-policy.mjs';
import { execGhWithRetry } from '<<ROOT_DIR>>/src/gh-cli.mjs';
import { evaluateMergeEligibility } from '<<ROOT_DIR>>/src/ama/merge-eligibility.mjs';
import { externalContributionBlockReason } from '<<ROOT_DIR>>/src/watcher-title-guardrails.mjs';
import { adversarialOwnCheckContexts, classifyCheckRollup, isAdversarialOwnStatusContext, latestCheckRollupItems } from '<<ROOT_DIR>>/src/checks-summary.mjs';
import { hasUnreservedMissingRequiredContexts } from '<<ROOT_DIR>>/src/ci-recovery.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { closerReviewProof } from '<<ROOT_DIR>>/src/ama/closer-review-proof.mjs';
import { tenureHeadNeedsReview } from '<<ROOT_DIR>>/src/pr-tenure.mjs';
import { resolveRequiredCheckContextsFromCfg } from '<<ROOT_DIR>>/src/ama/required-check-contexts.mjs';
import { isMergeDisabledForRepository } from '<<ROOT_DIR>>/src/merge-disabled-repositories.mjs';
import { finalizedUnknownDefersToCi, readUnknownValidationReceipt, unknownValidationCiGate } from '<<ROOT_DIR>>/src/ama/local-validation-unknown.mjs';

const repo = '<<REPO>>';
const prNumber = Number('<<PR_NUMBER>>');
const expectedHead = process.env.POST_REMEDIATION_SHA;
const reviewProofRequired = process.env.HAM_REVIEW_PROOF_REQUIRED === '1';
// Resolve the same effective policy as bin/ama-check.mjs, including its strict default.
const cfg = loadEffectiveMergeAuthorityConfig({ rootDir: '<<ROOT_DIR>>', repo, prNumber });
// MRQ-20: a declared required context that has not reported reads PENDING.
const requiredContexts = resolveRequiredCheckContextsFromCfg(cfg, { repository: repo });
const unreservedMissing = rollup => hasUnreservedMissingRequiredContexts({
  rootDir: '<<ROOT_DIR>>', repo, prNumber, headSha: expectedHead, rollup, requiredContexts,
});
const rollup = await fetchHammerPr(repo, prNumber, { withReviews: snapshot =>
  reviewProofRequired && snapshot.state === 'OPEN' && snapshot.headSha === expectedHead
    && (classifyCheckRollup(snapshot.checks || [], { requiredContexts }) === 'SUCCESS'
      || unreservedMissing(snapshot.checks)),
});
const checks = Array.isArray(rollup.checks)
  ? rollup.checks
  : Array.isArray(rollup.statusCheckRollup)
    ? rollup.statusCheckRollup
    : [];
if (process.env.HAM_CI_REVIEW_WAIT === '1') {
  const liveHead = rollup.headSha || rollup.headRefOid;
  const headMatches = liveHead === expectedHead;
  const open = rollup.state === 'OPEN';
  const sourceHead = process.env.HAM_CI_PREVIOUS_HEAD;
  const previousHead = !headMatches && Boolean(liveHead && liveHead === sourceHead);
  const excludeContexts = adversarialOwnCheckContexts();
  const conclusion = !requiredContexts.length ? null : !headMatches ? 'PENDING'
    : classifyCheckRollup(checks, { requiredContexts, excludeContexts });
  let conflictProgress;
  if (headMatches && /^[a-f0-9]{40}$/.test(sourceHead || '') && sourceHead !== expectedHead
      && open && conclusion === 'PENDING' && rollup.mergeable === 'CONFLICTING'
      && /^[a-f0-9]{40}$/.test(rollup.baseRefOid || '')) {
    // Only changes in the current external rollup or base restart the window.
    // Sort the observations so check pagination order cannot count as progress.
    const progress = latestCheckRollupItems(checks.filter(check => !isAdversarialOwnStatusContext(check, excludeContexts)))
      .map(check => JSON.stringify([check.__typename, check.context, check.name, check.status,
        check.state, check.conclusion, check.createdAt, check.startedAt, check.updatedAt, check.completedAt]))
      .sort();
    conflictProgress = createHash('sha256').update(JSON.stringify(
      [rollup.baseRefName, rollup.baseRefOid, [...requiredContexts].sort(), progress],
    )).digest('hex');
  }
  console.log(JSON.stringify({ headMatches, previousHead, open, conclusion, conflictProgress }));
} else {
// Keep diagnostics and the shell's red/pending decision on the same classifier
// used by evaluateMergeEligibility's required-checks gate (CIDEDUPE-01).
const checksConclusion = classifyCheckRollup(checks, { requiredContexts });
const badChecks = latestCheckRollupItems(checks)
  .filter((check) => classifyCheckRollup([check]) !== 'SUCCESS');
const headMatches = String(rollup.headSha || rollup.headRefOid || '') === expectedHead;
const mergeable = String(rollup.mergeable || '').toUpperCase() === 'MERGEABLE';
const notBehind = String(rollup.mergeStateStatus || '').toUpperCase() !== 'BEHIND';
const state = String(rollup.state || '').toUpperCase();
const open = state === 'OPEN';
const missing = open && headMatches && rollup.isDraft === false && rollup.title?.trim()
  && cfg?.autonomousMergeExecutionEnabled !== false && !isMergeDisabledForRepository(cfg, repo)
  && unreservedMissing(checks);
// MSM-02: checks, mergeability and head matching use the shared predicate.
// The shell holds the lease and ama-check established the verdict upstream.
// HAMLATEAUDIT-01 also rechecks that verdict's review evidence here: unchanged
// source and green CI cannot keep an older audit valid after changed findings.
// A BEHIND head only blocks when the base branch requires the PR to be up to
// date (required_status_checks.strict). When the shell resolved no strict rule
// (HAM_REQUIRES_UP_TO_DATE=0), pass requiresUpToDateBranch:false so a
// BEHIND-but-MERGEABLE validated head is eligible instead of forcing a
// churn-inducing rebase. Fail closed: any value other than '0' keeps the block.
const requiresUpToDateBranch = process.env.HAM_REQUIRES_UP_TO_DATE !== '0';
const ciCost = checksConclusion === 'SUCCESS' || (missing && ciCostMode() === 'blocking') ? await fetchCiCost({ repo, prNumber, headSha: expectedHead, rootDir: '<<ROOT_DIR>>',
  get: createHistoryReader(),
}) : null;
let terminalReviewProof = null;
let reviewValidatedAt = null;
let terminalHeadAuthority = null;
if (reviewProofRequired && (checksConclusion === 'SUCCESS' || missing) && open && headMatches) {
  const verdict = JSON.parse(readFileSync(process.env.HAM_REVIEW_VERDICT_FILE, 'utf8'));
  reviewValidatedAt = verdict.trace?.hamTerminalRemediation?.auditComment?.createdAt ?? null;
  if ((verdict.eligible === true || (verdict.reasons?.length === 1 && verdict.reasons[0] === 'ci-not-green'))
    && verdict.trace?.hamTerminalRemediation?.ok === true) {
    terminalHeadAuthority = verdict.trace?.headMatch?.terminalAuthority ?? null;
  }
  terminalReviewProof = await closerReviewProof({
    snapshot: rollup, repo, prNumber, rootDir: '<<ROOT_DIR>>', headSha: expectedHead, validatedAt: reviewValidatedAt,
    operatorLogins: cfg?.operatorLogins, get: createHistoryReader({ hammerToken: true }),
  });
}
// Pending/red checks cannot merge. Defer cost evaluation until
// green, when real exact-head evidence is fetched; never synthesize approval.
const eligibility = evaluateMergeEligibility({
  externalContributionBlock: await externalContributionBlockReason(repo, prNumber),
  terminalReviewProof,
  terminalHeadAuthority,
  ciCost,
  reviewedHead: '<<REVIEWED_SHA>>',
  strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
  verdict: terminalHeadAuthority ? 'ham_terminal_remediation_validated' : 'settled-success',
  leaseHeld: true,
  requiredChecks: checks,
  requiredCheckContexts: requiredContexts,
  branchProtectionRequired: process.env.HAM_BRANCH_PROTECTION_REQUIRED === 'true',
  mergeable: rollup.mergeable,
  mergeStateStatus: rollup.mergeStateStatus,
  requiresUpToDateBranch,
  prState: state,
  labels: rollup.labels,
  candidateHead: rollup.headSha || rollup.headRefOid || '',
  validatedHead: expectedHead,
});
if (tenureHeadNeedsReview('<<TENURE_REVIEW_ARG>>', '<<REVIEWED_SHA>>', expectedHead)) {
  eligibility.eligible = false;
  eligibility.reasons.push('tenure-independent-review-required');
}
// MRQ-20: an UNKNOWN local validation of this head defers to exact-head CI
// only with a valid CI-authoritative receipt and declared green contexts.
// Invalid receipts block independently of CI; valid receipts with pending/red
// contexts keep the existing ci-not-green wait/repair handling.
const unknownReceipt = readUnknownValidationReceipt('<<RUN_DIR>>', expectedHead);
const unknownDefersToCi = finalizedUnknownDefersToCi('<<RUN_DIR>>', expectedHead, unknownReceipt, requiredContexts);
const unknownValidation = !unknownReceipt ? null : unknownDefersToCi
  ? unknownValidationCiGate({ checks, requiredContexts })
  : { ok: false, reason: unknownReceipt.reason || 'local-validation-unknown-not-deferrable' };
if (unknownValidation && !unknownValidation.ok && (!unknownDefersToCi || checksConclusion === 'SUCCESS')) {
  eligibility.eligible = false;
  eligibility.reasons.push(unknownValidation.reason);
}
console.log(JSON.stringify({
  ok: eligibility.eligible,
  reasons: eligibility.reasons,
  terminalReviewProof,
  reviewValidatedAt,
  state,
  open,
  isDraft: rollup.isDraft ?? null,
  headMatches,
  expectedHead,
  liveHead: rollup.headSha || rollup.headRefOid || null,
  baseRefName: rollup.baseRefName || null,
  baseSha: rollup.baseRefOid || null,
  mergeable: rollup.mergeable || null,
  mergeStateStatus: rollup.mergeStateStatus || null,
  checksCount: checks.length,
  checksConclusion,
  requiredContexts,
  ...(missing && eligibility.reasons.every(reason => reason === 'ci-not-green' || reason === 'stale-review-head')
    ? { dispatchRollup: latestCheckRollupItems(checks).map(
      ({ __typename, name, context, status, conclusion, state }) => ({ __typename, name, context, status, conclusion, state })) }
    : {}),
  localValidationUnknown: unknownValidation,
  badChecks,
}, null, 2));
}
NODE
}

ham_refresh_github_gate() {
  local unknown_samples=0 unknown_sleep
  HAM_GATE_ATTEMPTS=0
  while [ "$HAM_GATE_ATTEMPTS" -lt "$HAM_MERGE_RETRY_CAP" ]; do
    HAM_GATE_ATTEMPTS=$((HAM_GATE_ATTEMPTS + 1))
    if ham_refresh_github_gate_once; then
      # HAMUNKNOWN-02: a successful read can still be GitHub recomputing
      # mergeability. Re-read the whole gate, retaining the shared check cadence
      # (three samples over about 60s by default). Head/state races stop here.
      if ! ham_required_gate_mergeability_unknown || ham_required_gate_red || ham_live_head_moved \
        || ! jq -e '.state == "OPEN"' "$HAM_GATE_JSON" >/dev/null; then
        return 0
      fi
      unknown_samples=$((unknown_samples + 1))
      if [ "$unknown_samples" -ge "${HAM_MERGEABILITY_RETRY_CAP:-3}" ]; then
        return 0
      fi
      unknown_sleep=$(( ${HAM_MERGEABILITY_BACKOFF_BASE_SECONDS:-15} * (1 << (unknown_samples - 1)) ))
      # ham_refresh_github_gate_once calls ham_wait_for_check_poll, which pads
      # backoffs below HAM_REMOTE_CI_POLL_SECONDS to the shared snapshot cadence
      # (30s by default), including when HAM_MERGEABILITY_BACKOFF_BASE_SECONDS is lower.
      echo "HAM mergeability UNKNOWN; re-reading GitHub gate ${unknown_samples}/${HAM_MERGEABILITY_RETRY_CAP:-3} after ${unknown_sleep}s" >&2
      ham_ci_sleep "$unknown_sleep" || return 1
      HAM_GATE_ATTEMPTS=0
      continue
    fi
    if [ "$HAM_GATE_ATTEMPTS" -ge "$HAM_MERGE_RETRY_CAP" ]; then
      return 1
    fi
    HAM_GATE_BACKOFF_MULTIPLIER=$((1 << (HAM_GATE_ATTEMPTS - 1)))
    HAM_GATE_JITTER=$(awk 'BEGIN{srand(); print int(rand()*3)}')
    HAM_GATE_SLEEP=$((HAM_MERGE_BACKOFF_BASE_SECONDS * HAM_GATE_BACKOFF_MULTIPLIER + HAM_GATE_JITTER))
    echo "HAM GitHub gate read transient failure; retrying ${HAM_GATE_ATTEMPTS}/${HAM_MERGE_RETRY_CAP} after ${HAM_GATE_SLEEP}s" >&2
    ham_ci_sleep "$HAM_GATE_SLEEP" || return 1
  done
  return 1
}

ham_required_gate_ok() {
  jq -e '.ok == true' "$HAM_GATE_JSON" >/dev/null
}

ham_required_gate_mergeability_unknown() {
  jq -e '.mergeable == "UNKNOWN" or any(.reasons[]?; . == "pr-mergeability-unknown")' "$HAM_GATE_JSON" >/dev/null
}

ham_defer_unknown_mergeability() {
  HAM_REMOTE_CI_STATUS=mergeability-unknown
  if ! jq -e '.checksConclusion == "SUCCESS"' "$HAM_GATE_JSON" >/dev/null; then
    HAM_REMOTE_CI_STATUS=mergeability-unknown-ci-timeout
  fi
  ham_append_terminal_audit deferred pr-mergeability-unknown || true
  ham_mark_merge_lease_retryable_abort pr-mergeability-unknown
  ham_release_merge_lease
}

ham_required_gate_red() {
  jq -e '.checksConclusion != null and .checksConclusion != "SUCCESS" and .checksConclusion != "PENDING"' "$HAM_GATE_JSON" >/dev/null
}

ham_required_gate_pending_only() {
  jq -e '.checksConclusion == "PENDING" and
    (.reasons | type == "array" and length > 0 and all(.[]; . == "ci-not-green"))' "$HAM_GATE_JSON" >/dev/null
}

ham_required_gate_conflict_only() {
  jq -e '.state == "OPEN" and .isDraft == false and .headMatches == true
    and .mergeable == "CONFLICTING"
    and ((.checksConclusion == "SUCCESS" and .reasons == ["pr-not-mergeable"])
      or (.checksConclusion == "PENDING" and (.reasons | sort) == ["ci-not-green", "pr-not-mergeable"]))' \
    "$HAM_GATE_JSON" >/dev/null
}

ham_yield_for_final_conflict() {
  ham_release_merge_lease --yield final-gate-conflict || return 1
  # Internal return to the close controller, without a terminal audit.
  printf -v HAM_PHASE_OUTCOME '%s' retry-final-gate-conflict
  return 20
}

ham_live_head_moved() {
  jq -e '.headMatches == false' "$HAM_GATE_JSON" >/dev/null
}

ham_already_merged_validated_head() {
  jq -e '.state == "MERGED" and .liveHead == .expectedHead' "$HAM_GATE_JSON" >/dev/null
}

ham_ci_timeout() {
  # Deadline checks may run before the next read. Preserve the last exact-head
  # UNKNOWN snapshot's retryable classification instead of terminalizing it.
  if ham_required_gate_mergeability_unknown && ! ham_live_head_moved \
    && jq -e '.state == "OPEN" and (.checksConclusion == "PENDING" or .checksConclusion == "SUCCESS") and
      (.reasons | all(.[]; . == "ci-not-green" or . == "pr-mergeability-unknown" or . == "pr-not-mergeable"))' "$HAM_GATE_JSON" >/dev/null; then
    ham_defer_unknown_mergeability
    return
  fi
  echo "HAM hard-blocker: timed out waiting for GitHub required gate to become green for validated head" >&2
  cat "$HAM_GATE_JSON" >&2
  HAM_REMOTE_CI_STATUS=remote-ci-timeout
  # A pending wait is retryable; a red gate remains a real refusal.
  if ham_required_gate_pending_only; then
    ham_mark_merge_lease_retryable_abort required-checks-pending
    if ham_append_terminal_audit deferred required-checks-pending; then
      echo "hammer-ci-pending-resume-owed head=$POST_REMEDIATION_SHA" >&2
    fi
  else
    ham_append_terminal_audit failed-without-merge github-gate-timeout || true
  fi
  ham_release_merge_lease
}

ham_merge_error_retryable() {
  sed -e '/^\[load-aware-timeout\]/d' -e '/^\[adversarial-config\] schema source=/d' "$1" | grep -Ei '^github-rate-limit: (primary|secondary|deferred)$|Something went wrong while executing your query|"type"[[:space:]]*:[[:space:]]*"INTERNAL"|HTTP[^[:space:]]*[[:space:]]+5[0-9][0-9]|"status"[[:space:]]*:[[:space:]]*5[0-9][0-9]|connection reset|ECONNRESET|TLS handshake timeout|timeout|timed out|ETIMEDOUT|DNS|ENOTFOUND|EAI_AGAIN|socket|SIGKILL|usable result|HTTP 5[0-9][0-9]|502|503|504|temporar(y|ily)|try again|service unavailable|gateway' >/dev/null
}

ham_merge_error_auth_rejected() {
  grep -Eiq 'HTTP 401|bad credentials|authentication required' "$1"
}

ham_merge_error_permanent() {
  if grep -Eq '^github-rate-limit: (primary|secondary|deferred)$' "$1"; then return 1; fi
  grep -Eiq 'match-head-commit|head.*(mismatch|changed|does not match)|not authorized|permission denied|not accessible by integration|must have (admin|write) rights|HTTP 401|HTTP 403|bad credentials|authentication required|forbidden|branch protection|ruleset|required check|status checks? (not|have not)|not mergeable|merge conflict|pull request.*(not open|closed|draft)' "$1"
}

ham_merge_error_already_merged() {
  grep -Eiq 'already merged' "$1"
}

# A live holder is never preempted on age. Refresh its fence at the retry
# boundaries so the audit's expiry check also permits the full CI window; this
# does not move the CI deadline or scale another budget.
ham_renew_ci_retry_lease() {
  HAM_RETRY_LEASE_ID="$HAM_MERGE_LEASE_ID" HAM_RETRY_BASE="$BASE_BRANCH" \
    "$HAM_NODE_BIN" --input-type=module <<'NODE'
import { inspectMergeLease, renewMergeLease } from '<<ROOT_DIR>>/src/ama/merge-lease.mjs';
const identity = { rootDir: '<<ROOT_DIR>>', repo: '<<REPO>>', base: process.env.HAM_RETRY_BASE };
const { lease } = inspectMergeLease(identity);
if (!lease || lease.leaseId !== process.env.HAM_RETRY_LEASE_ID || Number(lease.holderPr) !== Number('<<PR_NUMBER>>')) process.exit(1);
if (!renewMergeLease({ ...identity, ...lease }).renewed) process.exit(1);
NODE
}

# After retry CI, publication refreshes range.json and HAM_AUDIT_COMMENT_BODY.
# Rebuild the claim afterward; never reuse old-head range, CI or verdict
# authority. Original finding/doc claims survive.
ham_validate_ci_retry() {
  HAM_VERDICT_READY_FILE=""
  ham_renew_ci_retry_lease || { HAM_PHASE_OUTCOME=merge-lease-lost; return 1; }
  ham_publish_phase || return $?
  HAM_PHASE_OUTCOME=retry-predicate-not-eligible
  ham_pr --json number,headRefOid,state,isDraft,mergeable,mergeStateStatus,labels,statusCheckRollup,author,baseRefName,headRefName > "<<RUN_DIR>>/pr-after.json" || return 1
  ham_pr --json reviews > "<<RUN_DIR>>/reviews.json" || return 1
  ham_gh api "repos/<<REPO>>/issues/<<PR_NUMBER>>/timeline" --paginate > "<<RUN_DIR>>/timeline.json" || return 1
  ham_gh api "repos/<<REPO>>/commits/$POST_REMEDIATION_SHA" > "<<RUN_DIR>>/commit.json" || return 1
  jq --arg head "$POST_REMEDIATION_SHA" --arg body "$HAM_AUDIT_COMMENT_BODY" \
    --slurpfile commit "<<RUN_DIR>>/commit.json" \
    '.commit.sha = $head | .commit.parentSha = $commit[0].parents[0].sha | .auditComment.body = $body' \
    "<<RUN_DIR>>/terminal-remediation.json" > "<<RUN_DIR>>/retry-terminal-remediation.json" || return 1
  "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/ama-check.mjs \
    --pr "<<RUN_DIR>>/pr-after.json" --reviews "<<RUN_DIR>>/reviews.json" \
    --protection "<<RUN_DIR>>/protection.json" --timeline "<<RUN_DIR>>/timeline.json" \
    --repo <<REPO>> --root-dir <<ROOT_DIR>> <<TENURE_REVIEW_ARG>>--reviewed-sha <<REVIEWED_SHA>> \
    --reviewer <<REVIEWER>> --risk-class <<RISK_CLASS>> \
    --ham-terminal-remediation "<<RUN_DIR>>/retry-terminal-remediation.json" \
    --ham-commit "<<RUN_DIR>>/commit.json" --ham-range "<<RUN_DIR>>/range.json" > "$HAM_VERDICT_FILE" || return 1
  jq -e --arg head "$POST_REMEDIATION_SHA" \
    '.eligible == true and .trace.headMatch.current == $head' "$HAM_VERDICT_FILE" >/dev/null || return 20
  [ "$HAM_PUBLISHED_AUDIT_HEAD" = "$POST_REMEDIATION_SHA" ] || return 20
  HAM_VERDICT_READY_FILE="$HAM_VERDICT_FILE"
}

ham_check_merge_admission() {
  HAM_MERGE_CAPABILITY_ENFORCEMENT="${AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_MERGE_CAPABILITY_ENFORCEMENT:-${MERGE_CAPABILITY_ENFORCEMENT:-observe}}"
  ham_normalize_merge_token_class() {
    printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr '[:upper:]_' '[:lower:]-'
  }
  ham_merge_capability_known_provider_class() {
    case "$1" in
      builder|builder-class|codex|claude-code|gemini|clio-agent|codex-agent|claude-agent|gemini-agent|github-app-codex-agent|github-app-claude-agent|github-app-gemini-agent|lacey-codex-agent|lacey-claude-agent|lacey-gemini-agent|merge-agent|hammer|hammer-claude|the-hammer|github-app-merge-agent|lacey-merge-agent|the-hammer-lacey)
        return 0
        ;;
    esac
    return 1
  }
  ham_first_nonempty_merge_token_class() {
    for ham_candidate_value in "$@"; do
      ham_candidate_class="$(ham_normalize_merge_token_class "$ham_candidate_value")"
      if [ -n "$ham_candidate_class" ]; then
        printf '%s\n' "$ham_candidate_class"
        return 0
      fi
    done
    return 1
  }
  ham_first_known_merge_provider_class() {
    for ham_candidate_value in "$@"; do
      ham_candidate_class="$(ham_normalize_merge_token_class "$ham_candidate_value")"
      if [ -n "$ham_candidate_class" ] && ham_merge_capability_known_provider_class "$ham_candidate_class"; then
        printf '%s\n' "$ham_candidate_class"
        return 0
      fi
    done
    return 1
  }
  HAM_MERGE_TOKEN_CLASS="$(ham_first_nonempty_merge_token_class \
    "${AGENT_OS_GITHUB_TOKEN_CLASS:-}" \
    "${AGENT_OS_MERGE_TOKEN_CLASS:-}" \
    "${GITHUB_TOKEN_CLASS:-}" \
    "${GH_TOKEN_CLASS:-}" \
    "${HQ_GITHUB_TOKEN_CLASS:-}" \
    "${OAUTH_BROKER_TOKEN_CLASS:-}" \
    || true)"
  if [ -z "$HAM_MERGE_TOKEN_CLASS" ]; then
    HAM_MERGE_TOKEN_CLASS="$(ham_first_known_merge_provider_class \
      "${OAUTH_BROKER_PROVIDER:-}" \
      "${OAUTH_BROKER_GITHUB_APP_PROVIDER:-}" \
      "${OAUTH_BROKER_MERGE_AGENT_PROVIDER:-}" \
      "${OAUTH_BROKER_HAMMER_PROVIDER:-}" \
      "${OAUTH_BROKER_CODEX_PROVIDER:-}" \
      "${OAUTH_BROKER_CLAUDE_PROVIDER:-}" \
      "${OAUTH_BROKER_GEMINI_PROVIDER:-}" \
      "${OAUTH_BROKER_CODEX_REVIEWER_PROVIDER:-}" \
      "${OAUTH_BROKER_CLAUDE_REVIEWER_PROVIDER:-}" \
      "${OAUTH_BROKER_GEMINI_REVIEWER_PROVIDER:-}" \
      || true)"
  fi
  case "$HAM_MERGE_TOKEN_CLASS" in
    builder|builder-class|codex|claude-code|gemini|clio-agent|codex-agent|claude-agent|gemini-agent|github-app-codex-agent|github-app-claude-agent|github-app-gemini-agent|lacey-codex-agent|lacey-claude-agent|lacey-gemini-agent)
      if [ "$HAM_MERGE_CAPABILITY_ENFORCEMENT" = "enforce" ]; then
        printf '{"schemaVersion":1,"event":"merge_capability_enforcement","mode":"enforce","action":"deny","surface":"hammer","repo":"<<REPO>>","prNumber":<<PR_NUMBER>>,"headSha":"%s","tokenClass":"%s","reason":"builder-token-merge-refused"}\n' "$POST_REMEDIATION_SHA" "$HAM_MERGE_TOKEN_CLASS" >&2
        ham_append_terminal_audit failed-without-merge builder-token-merge-refused || true
        ham_release_merge_lease
        return 20
      fi
      printf '{"schemaVersion":1,"event":"merge_capability_enforcement","mode":"observe","action":"would-deny","surface":"hammer","repo":"<<REPO>>","prNumber":<<PR_NUMBER>>,"headSha":"%s","tokenClass":"%s","reason":"builder-token-merge-refused"}\n' "$POST_REMEDIATION_SHA" "$HAM_MERGE_TOKEN_CLASS" >&2
      ;;
  esac

  ham_read_protective_predecessor_value() {
    local ham_pph_label="$1"
    local ham_pph_out_var="$2"
    shift 2
    local ham_pph_attempts=0
    local ham_pph_stderr="<<RUN_DIR>>/${ham_pph_label}.stderr"
    local ham_pph_output=""
    while [ "$ham_pph_attempts" -lt "$HAM_MERGE_RETRY_CAP" ]; do
      ham_pph_attempts=$((ham_pph_attempts + 1))
      : > "$ham_pph_stderr"
      if ham_pph_output=$("$@" 2> "$ham_pph_stderr"); then
        printf -v "$ham_pph_out_var" '%s' "$ham_pph_output"
        rm -f "$ham_pph_stderr"
        return 0
      fi
      if ! ham_merge_error_retryable "$ham_pph_stderr"; then
        cat "$ham_pph_stderr" >&2 || true
        rm -f "$ham_pph_stderr"
        return 2
      fi
      if [ "$ham_pph_attempts" -ge "$HAM_MERGE_RETRY_CAP" ]; then
        cat "$ham_pph_stderr" >&2 || true
        rm -f "$ham_pph_stderr"
        return 1
      fi
      HAM_PPH_BACKOFF_MULTIPLIER=$((1 << (ham_pph_attempts - 1)))
      HAM_PPH_JITTER=$(awk 'BEGIN{srand(); print int(rand()*3)}')
      HAM_PPH_SLEEP=$((HAM_MERGE_BACKOFF_BASE_SECONDS * HAM_PPH_BACKOFF_MULTIPLIER + HAM_PPH_JITTER))
      echo "HAM protective predecessor ${ham_pph_label} transient failure; retrying ${ham_pph_attempts}/${HAM_MERGE_RETRY_CAP} after ${HAM_PPH_SLEEP}s" >&2
      sleep "$HAM_PPH_SLEEP"
    done
    return 1
  }

  HAM_PROTECTIVE_PREDECESSOR_BODY=""
  ham_read_protective_predecessor_value body HAM_PROTECTIVE_PREDECESSOR_BODY \
    ham_pr --json body --jq '.body // ""'
  HAM_PROTECTIVE_PREDECESSOR_READ_STATUS=$?
  if [ "$HAM_PROTECTIVE_PREDECESSOR_READ_STATUS" -ne 0 ]; then
    echo "HAM hard-blocker: protective predecessor body read failed; refusing merge" >&2
    if [ "$HAM_PROTECTIVE_PREDECESSOR_READ_STATUS" -eq 1 ]; then
      ham_append_terminal_audit failed-without-merge protective-predecessor-read-failed || true
      ham_mark_merge_lease_retryable_abort protective-predecessor-read-failed
      ham_release_merge_lease
      return 1
    fi
    ham_append_terminal_audit failed-without-merge protective-predecessor-state-unreadable || true
    ham_release_merge_lease
    return 20
  fi
  HAM_PROTECTIVE_PREDECESSORS=$(printf '%s\n' "$HAM_PROTECTIVE_PREDECESSOR_BODY" | awk '/^[[:space:]]*Protects-Against-Unsafe-Merge-Until-PR[[:space:]]*:/ {print $0}')
  if [ -n "$HAM_PROTECTIVE_PREDECESSORS" ]; then
    while IFS= read -r predecessor_line; do
      HAM_PROTECTOR_PR=$(printf "%s" "$predecessor_line" | sed -nE 's/^[[:space:]]*Protects-Against-Unsafe-Merge-Until-PR[[:space:]]*:[[:space:]]*#?([1-9][0-9]*)[[:space:]]*$/\1/p')
      if [ -z "$HAM_PROTECTOR_PR" ]; then
        echo "HAM hard-blocker: malformed protective predecessor trailer; refusing merge" >&2
        ham_append_terminal_audit failed-without-merge protective-predecessor-malformed-trailer || true
        ham_release_merge_lease
        return 20
      fi
      if [ "$HAM_PROTECTOR_PR" = "<<PR_NUMBER>>" ]; then
        echo "protective predecessor declaration points at this PR; ignoring malformed self-reference" >&2
        continue
      fi
      HAM_PROTECTOR_STATE=""
      ham_read_protective_predecessor_value "state-${HAM_PROTECTOR_PR}" HAM_PROTECTOR_STATE \
        ham_gh pr view "$HAM_PROTECTOR_PR" --repo "<<REPO>>" --json state --jq '.state // ""'
      HAM_PROTECTOR_STATE_READ_STATUS=$?
      if [ "$HAM_PROTECTOR_STATE_READ_STATUS" -ne 0 ]; then
        echo "HAM hard-blocker: protective predecessor state unreadable for PR #$HAM_PROTECTOR_PR; refusing merge" >&2
        if [ "$HAM_PROTECTOR_STATE_READ_STATUS" -eq 1 ]; then
          ham_append_terminal_audit failed-without-merge protective-predecessor-read-failed || true
          ham_mark_merge_lease_retryable_abort protective-predecessor-read-failed
          ham_release_merge_lease
          return 1
        fi
        ham_append_terminal_audit failed-without-merge protective-predecessor-state-unreadable || true
        ham_release_merge_lease
        return 20
      fi
      if [ -z "$HAM_PROTECTOR_STATE" ]; then
        echo "HAM hard-blocker: protective predecessor state empty for PR #$HAM_PROTECTOR_PR; refusing merge" >&2
        ham_append_terminal_audit failed-without-merge protective-predecessor-read-failed || true
        ham_mark_merge_lease_retryable_abort protective-predecessor-read-failed
        ham_release_merge_lease
        return 1
      fi
      if [ "$HAM_PROTECTOR_STATE" = "OPEN" ]; then
        echo "HAM hard-blocker: protective predecessor PR #$HAM_PROTECTOR_PR is still open; refusing merge" >&2
        ham_append_terminal_audit failed-without-merge protective-predecessor-open || true
        ham_release_merge_lease
        return 20
      fi
    done <<EOF_HAM_PROTECTIVE_PREDECESSORS
$HAM_PROTECTIVE_PREDECESSORS
EOF_HAM_PROTECTIVE_PREDECESSORS
  fi

  return 0
}

# Preserve the controller's merge-phase diagnostics during a predicate refresh.
ham_merge_refresh_predicate() {
  local HAM_CLOSE_STAGE HAM_PROCEDURE_STEP HAM_PHASE_OUTCOME
  declare -F ham_close_build_predicate >/dev/null && ham_close_build_predicate
}

ham_merge_reacquire_lease() {
  local status=0
  HAM_LEASE_PROBE_TRANSIENT=0
  ham_acquire_merge_lease || status=$?
  if [ "$status" -ne 0 ] && [ "${HAM_LEASE_PROBE_TRANSIENT:-0}" -eq 1 ]; then
    ham_append_terminal_audit deferred merge-lease-timeout || return 1
    HAM_PHASE_OUTCOME=parked:merge-lease-timeout
    return 20
  fi
  # Acquisition owns the contention audit and normalizes CLI timeout 75.
  return "$status"
}

ham_dispatch_missing_ci() {
  local gate_timeout
  [ "$(date +%s)" -lt "$HAM_REMOTE_CI_DEADLINE" ] || return 0
  [ "$ham_dispatch_attempted_head" != "$POST_REMEDIATION_SHA" ] || return 0
  [ "${HAM_PUBLISHED_AUDIT_HEAD:-}" = "$POST_REMEDIATION_SHA" ] || return 0
  jq -e '.dispatchRollup | arrays' "$HAM_GATE_JSON" >/dev/null || return 0
  if [ "${HAM_MERGE_LEASE_HELD:-0}" -ne 1 ]; then
    ham_merge_reacquire_lease || return $?
  fi
  [ "$(date +%s)" -lt "$HAM_REMOTE_CI_DEADLINE" ] || return 0
  if [ "$ham_wait_only" -eq 1 ] &&
    { [ "${HAM_VERDICT_READY_FILE:-}" != "${HAM_VERDICT_FILE:-}" ] || [ -z "${HAM_VERDICT_READY_FILE:-}" ]; }; then
    ham_merge_refresh_predicate || return 0
  fi
  [ "${HAM_PUBLISHED_AUDIT_HEAD:-}" = "$POST_REMEDIATION_SHA" ] &&
    [ -n "${HAM_VERDICT_READY_FILE:-}" ] && [ "$HAM_VERDICT_READY_FILE" = "$HAM_VERDICT_FILE" ] &&
    ham_verdict_allows_ci_wait || return 0
  "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/stacked-base-check.mjs <<ROOT_DIR>> <<REPO>> <<PR_NUMBER>> || return 0
  if ham_base_touches_pr_files validated-head "$(jq -r '.mergeable // empty' "$HAM_GATE_JSON")" "$(jq -r '.mergeStateStatus // empty' "$HAM_GATE_JSON")"; then
    return 0
  fi
  ham_check_merge_admission || return $?
  local base_sha writer_hold=0
  base_sha=$(jq -er '.baseSha | strings' "$HAM_GATE_JSON") || return 0
  "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/hammer-writer-hold.mjs" "<<HQ_ROOT>>" "<<REPO>>" "<<PR_NUMBER>>" \
    "$POST_REMEDIATION_SHA" "$base_sha" "$BASE_BRANCH" "<<ROOT_DIR>>" "$HAM_MERGE_LEASE_ID" || writer_hold=$?
  if [ "$writer_hold" -ne 0 ]; then return 0; fi
  gate_timeout=$((HAM_REMOTE_CI_DEADLINE - $(date +%s)))
  [ "$gate_timeout" -gt 0 ] || return 0
  ham_dispatch_attempted_head="$POST_REMEDIATION_SHA"
  HAM_DISPATCH_GATE="$HAM_GATE_JSON" HAM_DISPATCH_LEASE="$HAM_MERGE_LEASE_ID" HAM_DISPATCH_BASE="$BASE_BRANCH" \
    /usr/bin/perl -e 'alarm shift; exec @ARGV' "$gate_timeout" "$HAM_NODE_BIN" --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
import { startMissingRequiredWorkflows } from '<<ROOT_DIR>>/src/ci-recovery.mjs';
import { inspectMergeLease } from '<<ROOT_DIR>>/src/ama/merge-lease.mjs';
const rootDir = '<<ROOT_DIR>>';
const repo = '<<REPO>>';
const prNumber = Number('<<PR_NUMBER>>');
const base = process.env.HAM_DISPATCH_BASE;
const gate = JSON.parse(readFileSync(process.env.HAM_DISPATCH_GATE, 'utf8'));
await startMissingRequiredWorkflows({ rootDir, repo, prNumber, base, baseSha: gate.baseSha, headSha: gate.expectedHead,
  rollup: gate.dispatchRollup, requiredContexts: gate.requiredContexts, hammerToken: true,
  stillOwns: () => {
    const { lease, holderLiveness, pastDeadline } = inspectMergeLease({ rootDir, repo, base });
    return lease?.leaseId === process.env.HAM_DISPATCH_LEASE && Number(lease.holderPr) === prNumber
      && lease.holderHead === gate.expectedHead && holderLiveness === 'live' && !pastDeadline;
  },
});
NODE
  # A bounded dispatch with an unknown response leaves CI pending.
  return 0
}

# The hammer does NOT run a local test battery or the PPH pre-push CI mirror as a
# merge gate. GitHub required checks are the SOLE CI authority: the poll loop
# below waits (bounded) for the required gate to go green on this exact head and
# never merges a red or not-yet-green gate. Set the audit status once so the
# localCiStatus audit-JSON sites populate an honest value.
HAM_LOCAL_CI_STATUS=local-battery-skipped-github-required-gate-authoritative

if [ "${HAM_CI_WAIT_HEAD:-}" != "$POST_REMEDIATION_SHA" ]; then
  HAM_REMOTE_CI_STARTED_AT=""
  HAM_CI_BASE_RETRY=0
fi
HAM_CI_WAIT_ACTIVE=0
# Scale once and share one absolute deadline across pre-predicate/merge and rebase.
if [ -z "${HAM_REMOTE_CI_STARTED_AT:-}" ]; then
HAM_REMOTE_CI_EFFECTIVE_WAIT_SECONDS=$("$HAM_NODE_BIN" <<ROOT_DIR>>/bin/load-aware-timeout.mjs "$HAM_REMOTE_CI_WAIT_SECONDS" 2>/dev/null || true)
case "$HAM_REMOTE_CI_EFFECTIVE_WAIT_SECONDS" in
  ''|*[!0-9]*|0) HAM_REMOTE_CI_EFFECTIVE_WAIT_SECONDS="$HAM_REMOTE_CI_WAIT_SECONDS" ;;
esac
HAM_REMOTE_CI_STARTED_AT=$(date +%s)
HAM_REMOTE_CI_DEADLINE=$(( HAM_REMOTE_CI_STARTED_AT + HAM_REMOTE_CI_EFFECTIVE_WAIT_SECONDS ))
fi
HAM_CI_WAIT_HEAD="$POST_REMEDIATION_SHA"
local ham_dispatch_attempted_head=""
if [ "$ham_review_wait" -eq 1 ]; then
  local ham_conflict_progress="" ham_conflict_since=0 ham_next_conflict_progress ham_review_now
  local ham_conflict_idle_seconds=120
  HAM_PHASE_OUTCOME=required-checks-pending
  echo "HAM remote CI: waiting for required checks on ${POST_REMEDIATION_SHA}" >&2
  while [ "$(date +%s)" -lt "$HAM_REMOTE_CI_DEADLINE" ]; do
    if ham_refresh_github_gate_once "$HAM_REMOTE_CI_DEADLINE"; then
      if ! jq -e '(.headMatches or .previousHead) and .open' "$HAM_GATE_JSON" >/dev/null; then
        HAM_PHASE_OUTCOME=head-changed
        break
      fi
      case "$(jq -r '.conclusion' "$HAM_GATE_JSON")" in
        SUCCESS) HAM_PHASE_OUTCOME=ci-settled; break ;;
        PENDING)
          ham_next_conflict_progress=$(jq -r '
            select(.headMatches == true and .open == true)
            | .conflictProgress | strings | select(test("^[a-f0-9]{64}$"))' "$HAM_GATE_JSON")
          ham_review_now=$(date +%s)
          if [ "$ham_next_conflict_progress" != "$ham_conflict_progress" ]; then
            ham_conflict_progress="$ham_next_conflict_progress"
            ham_conflict_since="$ham_review_now"
          elif [ -n "$ham_conflict_progress" ] \
            && [ "$((ham_review_now - ham_conflict_since))" -ge "$ham_conflict_idle_seconds" ]; then
            echo 'HAM remote CI: conflicting published head made no check progress; proceeding to exact-head review handoff' >&2
            break
          fi ;;
        null) echo 'HAM remote CI: no required contexts declared for this repository' >&2; break ;;
        *) HAM_PHASE_OUTCOME=github-gate-red; break ;;
      esac
    else
      ham_conflict_progress=""
    fi
    ham_wait_for_check_poll "$HAM_REMOTE_CI_DEADLINE" || break
    # The next gate read performs the actual poll using this cadence.
    HAM_LAST_CHECK_POLL_AT=0
  done
  rm -f "$HAM_GATE_JSON"
  [ "$HAM_PHASE_OUTCOME" = ci-settled ]
  return $?
fi
while :; do
HAM_REMOTE_CI_STATUS=waiting
HAM_CI_WAIT_ACTIVE=1
HAM_REMOTE_CI_GATE_READ_FAILURES=0
# The first wait is lease-free except at the missing-workflow start boundary.
# The single base retry retains its lease.
HAM_ALREADY_MERGED_VALIDATED_HEAD=0
if [ "$HAM_CI_BASE_RETRY" -eq 0 ] && [ "${HAM_CI_SETTLED_HEAD:-}" != "$POST_REMEDIATION_SHA" ]; then
  ham_release_merge_lease --yield || return 1
fi
while :; do
  if [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]; then
    ham_ci_timeout
    return 20
  fi
  HAM_REQUIRED_CHECKS_WAITED_SECONDS=$(( $(date +%s) - HAM_REMOTE_CI_STARTED_AT ))
  if ! ham_refresh_github_gate; then
    if [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]; then
      ham_ci_timeout
      return 20
    fi
    HAM_REMOTE_CI_GATE_READ_FAILURES=$((HAM_REMOTE_CI_GATE_READ_FAILURES + 1))
    HAM_REMOTE_CI_STATUS=gate-read-transient-failure
    if [ "$HAM_REMOTE_CI_GATE_READ_FAILURES" -ge "$HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT" ] || [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]; then
      echo "HAM hard-blocker: unable to read GitHub gate through src/github-api.mjs adapter after ${HAM_REMOTE_CI_GATE_READ_FAILURES} consecutive failures" >&2
      ham_append_terminal_audit failed-without-merge github-gate-read-failed || true
      ham_mark_merge_lease_retryable_abort github-gate-read-failed
      ham_release_merge_lease
      return 1
    fi
    echo "HAM remote CI: transient GitHub gate read failure ${HAM_REMOTE_CI_GATE_READ_FAILURES}/${HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT}; retrying within remote CI wait window" >&2
    ham_ci_sleep "$HAM_REMOTE_CI_POLL_SECONDS" || true
    continue
  fi
  HAM_REMOTE_CI_GATE_READ_FAILURES=0
  if ham_already_merged_validated_head; then
    echo "HAM preflight: PR is already merged at validated head; proceeding to post-merge validation" >&2
    HAM_REMOTE_CI_STATUS=already-merged-at-validated-head
    HAM_ALREADY_MERGED_VALIDATED_HEAD=1
    HAM_PRE_MERGE_ELIGIBLE=1
    break
  fi
  if ham_live_head_moved; then
    echo "HAM race: live PR head moved off validated head; releasing lease without merge or re-dispatch" >&2
    HAM_REMOTE_CI_STATUS=live-head-moved
    ham_append_terminal_audit superseded live-head-moved-before-merge || true
    ham_release_merge_lease
    return 20
  fi
  if jq -e '.terminalReviewProof.ok == false' "$HAM_GATE_JSON" >/dev/null; then
    HAM_PHASE_OUTCOME=$(jq -r '.terminalReviewProof.reason' "$HAM_GATE_JSON")
    ham_append_terminal_audit deferred "$HAM_PHASE_OUTCOME" || true
    ham_release_merge_lease
    return 20
  fi
  if [ "$ham_wait_only" -eq 0 ] && ham_required_gate_conflict_only; then
    ham_yield_for_final_conflict
    return $?
  fi
  # CONFLICTBEFORECI-01: admit positive conflict to the existing bounded
  # repair path before absent CI can stall it. Reacquisition below repeats
  # cancellation, hold and exact-head fences before any source mutation.
  if [ "$HAM_CI_BASE_RETRY" -eq 0 ] && jq -e '.state == "OPEN" and .headMatches == true and
    (.mergeable == "CONFLICTING" or .mergeStateStatus == "DIRTY")' "$HAM_GATE_JSON" >/dev/null; then
    HAM_REMOTE_CI_STATUS=conflict-before-ci
    break
  fi
  if { [ "$ham_wait_only" -eq 1 ] && jq -e '.state == "OPEN" and .headMatches == true and .checksConclusion == "SUCCESS"' "$HAM_GATE_JSON" >/dev/null; } || ham_required_gate_ok || { [ "$HAM_CI_BASE_RETRY" -eq 0 ] &&
    jq -e '.state == "OPEN" and .headMatches == true and .checksConclusion == "SUCCESS" and
      .mergeStateStatus == "BEHIND" and
      (.reasons | length > 0 and all(.[]; . == "pr-not-mergeable"))' "$HAM_GATE_JSON" >/dev/null &&
    ham_base_touches_pr_files validated-head "$(jq -r '.mergeable // empty' "$HAM_GATE_JSON")" "$(jq -r '.mergeStateStatus // empty' "$HAM_GATE_JSON")"; }; then
    HAM_REMOTE_CI_STATUS=remote-ci-green
    break
  fi
  if ham_required_gate_red; then
    echo "HAM hard-blocker: GitHub required gate is red for validated head" >&2
    cat "$HAM_GATE_JSON" >&2
    HAM_REMOTE_CI_STATUS=remote-ci-red
    ham_append_terminal_audit failed-without-merge github-gate-red || true
    ham_release_merge_lease
    return 20
  fi
  ham_dispatch_missing_ci || return $?
  # Pending checks retain the full CI wait window even when mergeability's
  # shorter sampling budget is spent. The CI deadline still bounds this wait.
  if ham_required_gate_mergeability_unknown && ! ham_live_head_moved \
    && jq -e '.state == "OPEN"' "$HAM_GATE_JSON" >/dev/null && {
    { [ "$HAM_CI_BASE_RETRY" -eq 0 ] && jq -e '.checksConclusion == "SUCCESS"' "$HAM_GATE_JSON" >/dev/null; } \
      || [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]
  }; then
    ham_defer_unknown_mergeability
    return 20
  fi
  if [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]; then
    ham_ci_timeout
    return 20
  fi
  # Remote CI does not own the serialized merge lane. Reacquisition below
  # repeats the live exact-head gate before any merge attempt. Keep the
  # yield retryable; only the later predicate refusal consumes the cap.
  if [ "$HAM_CI_BASE_RETRY" -eq 0 ] && [ "${HAM_MERGE_LEASE_HELD:-0}" -eq 1 ]; then
    ham_release_merge_lease --yield || return 1
  fi
  echo "HAM remote CI: waiting for required checks on ${POST_REMEDIATION_SHA}" >&2
  ham_ci_sleep "$HAM_REMOTE_CI_POLL_SECONDS" || true
done
HAM_CI_WAIT_ACTIVE=0
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ] && [ "${HAM_MERGE_LEASE_HELD:-0}" -ne 1 ]; then
  ham_merge_reacquire_lease || return $?
fi
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ] && ham_base_touches_pr_files validated-head "$(jq -r '.mergeable // empty' "$HAM_GATE_JSON")" "$(jq -r '.mergeStateStatus // empty' "$HAM_GATE_JSON")"; then
  # Queue service can outlast CI patience. A ready unchanged head can proceed;
  # a source mutation needs remaining time to validate its result.
  if [ -n "${HAM_REMOTE_CI_DEADLINE:-}" ] && [ "$(date +%s)" -ge "$HAM_REMOTE_CI_DEADLINE" ]; then
    ham_ci_timeout
    return 20
  fi
  if [ "$HAM_CI_BASE_RETRY" -eq 1 ]; then
    # Non-cooperating writers can still move the base while we own the lease.
    ham_mark_merge_lease_retryable_abort base-advanced
    ham_append_terminal_audit deferred retry-base-not-contained || true
    ham_release_merge_lease
    return 20
  fi
  HAM_CI_BASE_RETRY=1
  echo "HAM base advanced during first CI wait; rebasing and validating once under the merge lease" >&2
  HAM_REBASED_ONTO_BASE_SHA="${HAM_CURRENT_BASE_SHA:-}"
  if ham_rebase_head --ci-retry; then
    ham_ci_retry_needs_validation=1
    if ! ham_renew_ci_retry_lease; then
      ham_append_terminal_audit failed-without-merge merge-lease-lost || true
      ham_release_merge_lease
      return 20
    fi
    # Preserve serialization for a short new-head CI run, never a load-scaled
    # validation hold. The configured wall-clock ceiling only SHORTENS the original
    # deadline; 120 seconds is the default and minimum. Pending CI defers via
    # the existing exact-head recovery receipt;
    # it never authorizes another rewrite, a reset CI budget or a merge.
    HAM_CI_RETRY_WAIT_SECONDS="${HAM_CI_RETRY_WAIT_SECONDS:-120}"
    if [[ ! "$HAM_CI_RETRY_WAIT_SECONDS" =~ ^[1-9][0-9]{0,5}$ ]] \
      || [ "$HAM_CI_RETRY_WAIT_SECONDS" -lt 120 ]; then
      HAM_CI_RETRY_WAIT_SECONDS=120
    fi
    HAM_CI_RETRY_DEADLINE=$(( $(date +%s) + HAM_CI_RETRY_WAIT_SECONDS ))
    if [ "$HAM_REMOTE_CI_DEADLINE" -gt "$HAM_CI_RETRY_DEADLINE" ]; then
      HAM_REMOTE_CI_DEADLINE="$HAM_CI_RETRY_DEADLINE"
    fi
    # New head, new CI evidence and predicate. Publication follows green CI.
    HAM_VERDICT_READY_FILE=""
    HAM_PUBLISHED_AUDIT_HEAD=""
    continue
  else
    HAM_CI_REBASE_EXIT=$?
    if [ "$HAM_PHASE_OUTCOME" = factory-custody-held ]; then
      ham_append_terminal_audit deferred "$HAM_PHASE_OUTCOME" || true
      return "$HAM_CI_REBASE_EXIT"
    fi
    # Once publication moves the head, the controller owns any handoff retry.
    if [ -n "${HAM_PUSHED_HEAD:-}" ] && [ "$HAM_PUSHED_HEAD" != "<<REVIEWED_SHA>>" ]; then
      return "$HAM_CI_REBASE_EXIT"
    fi
    ham_append_terminal_audit failed-without-merge "$HAM_PHASE_OUTCOME" || true
    ham_release_merge_lease
    return "$HAM_CI_REBASE_EXIT"
  fi
fi
break
done
HAM_CI_WAIT_HEAD="$POST_REMEDIATION_SHA"
if [ "$ham_wait_only" -eq 1 ]; then
  # The caller refreshes all predicate inputs and re-publishes the audit if
  # the shared base retry established a different head.
  ham_pr --json number,headRefOid,state,isDraft,mergeable,mergeStateStatus,labels,statusCheckRollup,author,baseRefName > "<<RUN_DIR>>/pr-after.json" || { HAM_PHASE_OUTCOME=ci-wait-pr-refresh-failed; return 1; }
  rm -f "$HAM_MERGE_STDOUT" "$HAM_MERGE_STDERR" "$HAM_GATE_JSON" "$HAM_POST_MERGE_JSON" "$HAM_POST_MERGE_STDERR"
  HAM_CI_SETTLED_HEAD="$POST_REMEDIATION_SHA"
  HAM_PHASE_OUTCOME=ci-settled
  return 0
fi
if [ "$ham_ci_retry_needs_validation" -eq 1 ] && [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ]; then
  if ! ham_validate_ci_retry; then
    ham_append_terminal_audit failed-without-merge "$HAM_PHASE_OUTCOME" || true
    ham_release_merge_lease
    return 20
  fi
fi
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ] &&
  ! jq -e --arg head "$POST_REMEDIATION_SHA" '.eligible == true and .trace.headMatch.current == $head' "$HAM_VERDICT_FILE" >/dev/null; then
  if ! ham_merge_refresh_predicate ||
    ! jq -e --arg head "$POST_REMEDIATION_SHA" '.eligible == true and .trace.headMatch.current == $head' "$HAM_VERDICT_FILE" >/dev/null; then
    ham_append_terminal_audit failed-without-merge predicate-not-eligible || true
    ham_release_merge_lease
    return 20
  fi
fi
HAM_PRE_MERGE_ELIGIBLE=1

HAM_MERGE_ATTEMPTS=0
HAM_MERGE_EXIT=1
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -eq 1 ]; then
  HAM_MERGE_EXIT=0
else
  HAM_PRE_MERGE_ATTEMPT_FILE=$(mktemp "${HAM_MERGE_TMP_PREFIX}.pre-merge-attempt.XXXXXX") || { ham_release_merge_lease; return 1; }
  jq -n \
    --arg reviewedHead "<<REVIEWED_SHA>>" \
    --arg validatedHead "$POST_REMEDIATION_SHA" \
    --arg mergeMethod "<<MERGE_METHOD>>" \
    --arg rebasedOntoBase "${HAM_REBASED_ONTO_BASE_SHA:-}" \
    --arg localCiStatus "${HAM_LOCAL_CI_STATUS:-unknown}" \
    --arg remoteCiStatus "${HAM_REMOTE_CI_STATUS:-unknown}" \
    --arg remediatedFindings "$HAM_REMEDIATED_FINDINGS" \
    --arg failingTestsFixed "${HAM_FAILING_TESTS_FIXED:-}" \
    --argjson rebaseAttempts "${HAM_REBASE_ATTEMPTS:-0}" \
    --argjson eligibilityTrace "$(cat "$HAM_VERDICT_FILE")" \
    --argjson githubGate "$(cat "$HAM_GATE_JSON")" \
    '{
      preMergeEligible: true,
      attemptPhase: "before-hammer-gh-pr-merge",
      headMatchEvidence: "ham_terminal_remediation_validated",
      reviewedHead: $reviewedHead,
      validatedHead: $validatedHead,
      mergeMethod: $mergeMethod,
      rebasedOntoBase: $rebasedOntoBase,
      localCiStatus: $localCiStatus,
      remoteCiStatus: $remoteCiStatus,
      remediatedFindings: $remediatedFindings,
      failingTestsFixed: $failingTestsFixed,
      rebaseAttempts: $rebaseAttempts,
      eligibilityTrace: $eligibilityTrace,
      githubGate: $githubGate
    }' > "$HAM_PRE_MERGE_ATTEMPT_FILE"
  "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/ama-audit.mjs append \
    --hq-root <<HQ_ROOT>> \
    --root-dir <<ROOT_DIR>> --lease-head <<TARGET_REMEDIATION_SHA>> \
    --repo <<REPO>> \
    --pr <<PR_NUMBER>> \
    --head "$POST_REMEDIATION_SHA" \
    --outcome in_progress \
    --closure-authority ham-terminal-remediation \
    --reviewer <<REVIEWER>> --risk-class <<RISK_CLASS>> \
    --attempt-json "$HAM_PRE_MERGE_ATTEMPT_FILE" || { ham_release_merge_lease; return 1; }
  rm -f "$HAM_PRE_MERGE_ATTEMPT_FILE"
  ham_fire_watcher_merge_wake
fi
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ]; then
  HAM_MERGE_ATTEMPTS=1
  if ! ham_refresh_github_gate; then
    echo "HAM merge gate read failed after bounded retries" >&2
    ham_append_terminal_audit failed-without-merge github-gate-read-failed || true
    ham_mark_merge_lease_retryable_abort github-gate-read-failed
    ham_release_merge_lease
    return 1
  fi
  if ham_already_merged_validated_head; then
    echo "HAM merge gate: PR is already merged at validated head; proceeding to post-merge validation" >&2
    HAM_MERGE_EXIT=0
    HAM_ALREADY_MERGED_VALIDATED_HEAD=1
  fi
fi
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ]; then
  if ham_live_head_moved; then
    echo "HAM race: live PR head moved off validated head before merge retry; releasing lease without merge or re-dispatch" >&2
    ham_append_terminal_audit superseded live-head-moved-before-merge || true
    ham_release_merge_lease
    return 20
  fi
  if jq -e '.terminalReviewProof.ok == false' "$HAM_GATE_JSON" >/dev/null; then
    ham_append_terminal_audit deferred "$(jq -r '.terminalReviewProof.reason' "$HAM_GATE_JSON")" || true
    ham_release_merge_lease
    return 20
  fi
  if ! ham_required_gate_ok; then
    if ham_required_gate_conflict_only; then
      ham_yield_for_final_conflict
      return $?
    fi
    if ham_required_gate_mergeability_unknown && ! ham_required_gate_red \
      && ! ham_live_head_moved && jq -e '.state == "OPEN"' "$HAM_GATE_JSON" >/dev/null; then
      ham_defer_unknown_mergeability
      return 20
    fi
    echo "HAM hard-blocker: GitHub required gate stopped being green before merge" >&2
    cat "$HAM_GATE_JSON" >&2
    ham_append_terminal_audit failed-without-merge github-gate-not-green || true
    ham_release_merge_lease
    return 20
  fi

  ham_check_merge_admission || return $?

  ham_commit_message_abort() {
    ham_append_terminal_audit failed-without-merge "$1" || true
    ham_mark_merge_lease_retryable_abort "$1"
    ham_release_merge_lease
  }
  HAM_PR_TITLE=""
  ham_read_protective_predecessor_value title HAM_PR_TITLE \
    ham_pr --json title --jq '.title // ""'
  HAM_TITLE_READ_STATUS=$?
  if [ "$HAM_TITLE_READ_STATUS" -ne 0 ]; then
    if [ "$HAM_TITLE_READ_STATUS" -eq 1 ]; then
      ham_commit_message_abort commit-title-read-failed
      return 1
    fi
    ham_append_terminal_audit failed-without-merge commit-title-read-failed || true
    ham_release_merge_lease
    return 20
  fi
  if [ -z "${HAM_PR_TITLE//[[:space:]]/}" ]; then
    ham_commit_message_abort merge-title-missing
    return 1
  fi
  export HAM_PR_TITLE
  HAM_COMMIT_BODY_JSON=$(printf '%s' "$HAM_PROTECTIVE_PREDECESSOR_BODY" |
    "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/merge-commit-body.mjs <<REPO>> <<PR_NUMBER>> "$POST_REMEDIATION_SHA") || {
    HAM_SANITIZER_STATUS=$?
    if [ "$HAM_SANITIZER_STATUS" -eq 64 ] || [ "$HAM_SANITIZER_STATUS" -eq 78 ]; then
      ham_append_terminal_audit failed-without-merge commit-body-sanitization-failed || true
      ham_release_merge_lease
      return 20
    fi
    ham_commit_message_abort commit-body-sanitization-failed
    return 1
  }
  HAM_COMMIT_BODY=$(printf '%s' "$HAM_COMMIT_BODY_JSON" | jq -er '.text') || {
    ham_commit_message_abort commit-body-decode-failed
    return 1
  }
  HAM_COMMIT_SUBJECT=$(printf '%s' "$HAM_COMMIT_BODY_JSON" | jq -er '.subject') || {
    ham_commit_message_abort commit-subject-decode-failed
    return 1
  }
  HAM_CLOSING_KEYWORD_REWRITES=$(printf '%s' "$HAM_COMMIT_BODY_JSON" | jq -ce '.rewrites | select(type == "array")') || {
    ham_commit_message_abort commit-rewrites-decode-failed
    return 1
  }

  # Revalidate HAMFINAL withdrawals and distinguish an already-dismissed
  # superseded review of findings covered by terminal remediation.
  if ! "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/dismiss-withdrawn-reviews.mjs" \
    --root-dir "<<ROOT_DIR>>" --repo <<REPO>> --pr <<PR_NUMBER>> \
    --head-sha "$POST_REMEDIATION_SHA" --verdict-file "$HAM_VERDICT_FILE"; then
    ham_append_terminal_audit failed-without-merge withdrawn-review-dismissal-failed || true
    ham_release_merge_lease
    return 1
  fi
fi

local ham_writer_auth_attempted=0 ham_writer_refresh_auth=0
local ham_writer_first_base="" ham_writer_retry_delay=0
local ham_writer_permanent=0 ham_writer_stale_auth=0 ham_writer_prior_unresolved=null
# The initial click and any re-clicks share one writer budget and lease.
while :; do
if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ]; then
  if ! ham_refresh_github_gate_once "$((HAM_LANE_WRITE_DEADLINE_MS / 1000))"; then break; fi
  if ham_already_merged_validated_head; then
    HAM_ALREADY_MERGED_VALIDATED_HEAD=1
  elif [ "$(jq -r '.baseRefName // empty' "$HAM_GATE_JSON")" != "$BASE_BRANCH" ] \
    || ! ham_required_gate_ok || ! ham_renew_ci_retry_lease; then
    break
  fi
fi
if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ]; then
  # A parent PR can merge while this hammer waits on CI. Recheck on every click.
  if ! HAM_STACKED_BASE_REASON=$("$HAM_NODE_BIN" <<ROOT_DIR>>/bin/stacked-base-check.mjs <<ROOT_DIR>> <<REPO>> <<PR_NUMBER>> 2>&1); then
    if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ]; then break; fi
    # The CLI emits its reason last; preceding diagnostics must not change it.
    case "$(printf '%s\n' "$HAM_STACKED_BASE_REASON" | awk 'NF { reason=$0 } END { print reason }')" in
      stacked-base-merged) ham_append_terminal_audit deferred stacked-base-merged || true ;;
      *) ham_append_terminal_audit deferred stacked-base-read-failed || true ;;
    esac
    printf '%s\n' "$HAM_STACKED_BASE_REASON" >&2
    ham_release_merge_lease
    return 20
  fi
  # Repeat the live GitHub conflict/strict-BEHIND policy at the click boundary.
  if ham_base_touches_pr_files validated-head "$(jq -r '.mergeable // empty' "$HAM_GATE_JSON")" "$(jq -r '.mergeStateStatus // empty' "$HAM_GATE_JSON")"; then
    if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ]; then break; fi
    ham_mark_merge_lease_retryable_abort base-advanced
    ham_append_terminal_audit deferred retry-base-not-contained || true
    ham_release_merge_lease
    return 20
  fi
  # A canceled or parked launch never merges. The controller clears this click
  # only on a fresh permitted launch read, taking one first when its newest is stale.
  if [ -n "${HQ_LAUNCH_REQUEST_ID:-${AGENT_OS_WORKER_LRQ_ID:-${LAUNCH_REQUEST_ID:-}}}" ]; then
    local ham_launch_status=0 ham_launch_reason=controller-owner-lost
    "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/hammer-controller.mjs" assert-launch || ham_launch_status=$?
    if [ "$ham_launch_status" -ne 0 ]; then
      if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ]; then break; fi
      if [ "$ham_launch_status" -eq 75 ]; then ham_launch_reason=controller-observation-unavailable; fi
      HAM_PHASE_OUTCOME="$ham_launch_reason"
      ham_append_terminal_audit failed-without-merge "$ham_launch_reason" || true
      ham_release_merge_lease
      return 1
    fi
  fi
  # CLEAN and non-strict heads skip the rebase probe. Capture a fresh base for
  # every click so a server conflict can distinguish concurrent base movement.
  if ! ham_capture_current_base_sha; then
    if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ]; then break; fi
    ham_append_terminal_audit failed-without-merge github-gate-read-failed || true
    ham_mark_merge_lease_retryable_abort github-gate-read-failed
    ham_release_merge_lease
    return 1
  fi
  if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ] && { [ "$HAM_CAPTURED_BASE_SHA" != "$ham_writer_first_base" ] \
    || [ "$(( $(date +%s) * 1000 ))" -ge "$HAM_LANE_WRITE_DEADLINE_MS" ]; }; then break; fi
  HAM_MERGE_ATTEMPT_BASE_SHA="$HAM_CAPTURED_BASE_SHA"
  local ham_writer_hold_exit=0
  if [ "$HAM_MERGE_ATTEMPTS" -eq 1 ]; then
    "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/hammer-writer-hold.mjs" "<<HQ_ROOT>>" "<<REPO>>" "<<PR_NUMBER>>" \
    "$POST_REMEDIATION_SHA" "$HAM_MERGE_ATTEMPT_BASE_SHA" "$BASE_BRANCH" "<<ROOT_DIR>>" "$HAM_MERGE_LEASE_ID" || ham_writer_hold_exit=$?
    if [ "$ham_writer_hold_exit" -ne 0 ]; then
      HAM_PHASE_OUTCOME=merge-writer-audit-unreadable
      if [ "$ham_writer_hold_exit" -eq 75 ]; then HAM_PHASE_OUTCOME=merge-writer-deferred; fi
      ham_release_merge_lease
      return 20
    fi
  fi
  ham_writer_first_base="$HAM_MERGE_ATTEMPT_BASE_SHA"
  # The retry can bypass only this lease owner's preceding intent, after fresh
  # readback, gate and base checks. Later invocations still see the intent.
  HAM_WRITER_DIAGNOSTICS=$(mktemp "${HAM_MERGE_TMP_PREFIX}.writer.XXXXXX") || { ham_release_merge_lease; return 1; }
  # Write intent before entering the legacy lane. If the controller is
  # stopped before readback, the next pass must reconcile this head first.
  if [ "$HAM_MERGE_ATTEMPTS" -gt 1 ] && [ "$ham_writer_stale_auth" -eq 0 ]; then
    ham_writer_prior_unresolved="$HAM_WRITER_JSON"
  fi
  HAM_WRITER_JSON=$(jq -cn --arg baseSha "$HAM_MERGE_ATTEMPT_BASE_SHA" --arg baseRef "$BASE_BRANCH" \
    '{baseSha:$baseSha, baseRef:$baseRef, phase:"review-proof", write:"unknown", readback:"unavailable"}') || {
    rm -f "$HAM_WRITER_DIAGNOSTICS"
    ham_release_merge_lease
    return 1
  }
  if ! ham_append_terminal_audit in_progress merge-writer-intent; then
    rm -f "$HAM_WRITER_DIAGNOSTICS"
    ham_release_merge_lease
    return 1
  fi
  HAM_MERGE_EXECUTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  if [ "$HAM_MERGE_ATTEMPTS" -eq 1 ]; then
    HAM_LANE_WRITE_DEADLINE_MS=$(( ($(date +%s) + 60) * 1000 ))
  fi
  HAM_MERGE_EXIT=0
  HAM_MERGE_FORCE_CREDENTIAL_REFRESH="$ham_writer_refresh_auth" "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/legacy-lane-write.mjs" \
    --root "<<ROOT_DIR>>" --repo "<<REPO>>" --base "$BASE_BRANCH" --deadline-ms "$HAM_LANE_WRITE_DEADLINE_MS" \
    --pr "<<PR_NUMBER>>" --diagnostics "$HAM_WRITER_DIAGNOSTICS" \
    --review-validated-at "$(jq -r '.reviewValidatedAt // "unavailable"' "$HAM_GATE_JSON")" -- \
    "$HAM_NODE_BIN" "<<ROOT_DIR>>/bin/metered-gh.mjs" exec-hammer pr merge <<PR_URL>> \
    --<<MERGE_METHOD>> \
    --match-head-commit "$POST_REMEDIATION_SHA" \
    --subject "$HAM_COMMIT_SUBJECT" \
    --body "$HAM_COMMIT_BODY" \
    > "$HAM_MERGE_STDOUT" \
    2> "$HAM_MERGE_STDERR" || HAM_MERGE_EXIT=$?
  HAM_WRITER_JSON=$(jq -ce --argjson prior "$HAM_WRITER_JSON" \
    '$prior + select(type == "object")' "$HAM_WRITER_DIAGNOSTICS" 2>/dev/null) || true
  if [ -z "$HAM_WRITER_JSON" ]; then
    HAM_WRITER_JSON=$(jq -cn --arg baseSha "$HAM_MERGE_ATTEMPT_BASE_SHA" --arg baseRef "$BASE_BRANCH" \
      --argjson exitCode "$HAM_MERGE_EXIT" \
      '{baseSha:$baseSha,baseRef:$baseRef,phase:"writer-unconfirmed",exitCode:$exitCode,write:"unknown",readback:"unavailable"}')
  fi
  rm -f "$HAM_WRITER_DIAGNOSTICS"
  if [ "$HAM_MERGE_ATTEMPTS" -eq 1 ] && [ "$HAM_MERGE_EXIT" -eq 75 ] && jq -e '.write == "not-invoked"' >/dev/null <<< "$HAM_WRITER_JSON"; then
    HAM_CLICK_HOLD=$(sed -nE 's/^legacy lane write refused: (operator-review-changes-requested|terminal-review-evidence-unavailable|terminal-review-issuer-unverifiable|review-changed-since-validation|live-head-moved-before-merge|legacy-writer-timeout|merge-target-unparseable)$/\1/p' "$HAM_MERGE_STDERR")
    if [ -n "$HAM_CLICK_HOLD" ] && [ "$HAM_CLICK_HOLD" != legacy-writer-timeout ]; then
      cat "$HAM_MERGE_STDERR" >&2
      if [ "$HAM_CLICK_HOLD" = live-head-moved-before-merge ]; then
        ham_append_terminal_audit superseded "$HAM_CLICK_HOLD" || true
      else
        ham_append_terminal_audit deferred "$HAM_CLICK_HOLD" || true
      fi
      ham_release_merge_lease
      return 20
    fi
  fi
  if [ "$HAM_MERGE_ATTEMPTS" -eq 1 ] && [ "$HAM_MERGE_EXIT" -eq 75 ] \
    && jq -e '.write == "not-invoked" and .reason == "owner-operation-in-flight"' >/dev/null <<< "$HAM_WRITER_JSON" \
    && grep -Eq '^legacy lane write refused: owner-operation-in-flight; lane-busy; waited [0-9]+ms$' "$HAM_MERGE_STDERR"; then
    cat "$HAM_MERGE_STDERR" >&2 || true
    echo 'HAM lane-busy: merge deferred; retry on the next closure pass' >&2
    ham_append_terminal_audit deferred lane-busy || true
    ham_mark_merge_lease_retryable_abort lane-busy
    ham_release_merge_lease
    return 75
  fi
  if [ "$HAM_MERGE_EXIT" -eq 0 ]; then
    if grep -Eiq 'The merge strategy for .+ is set by the merge queue|Pull request .+ (will be added to the merge queue|is already queued to merge|will be automatically merged)' \
      "$HAM_MERGE_STDOUT" "$HAM_MERGE_STDERR"; then
      HAM_WRITER_JSON=$(jq -c '. + {acknowledgement:"queued"}' <<< "$HAM_WRITER_JSON")
    elif ! ham_merge_error_already_merged "$HAM_MERGE_STDOUT" && ! ham_merge_error_already_merged "$HAM_MERGE_STDERR"; then
      HAM_MERGE_ACCEPTED=1
    fi
  else
    cat "$HAM_MERGE_STDERR" >&2
  fi
fi

sleep 2
HAM_POST_STATE="" HAM_POST_HEAD="" HAM_POST_BASE_REF="" HAM_MERGED_AT="" HAM_MERGE_COMMIT=""
HAM_POST_VIEW_ATTEMPTS=0
HAM_POST_VIEW_EXIT=1
local ham_post_remaining ham_post_retry
# Readback gets a separate fixed 15-second window; the writer cannot click
# beyond its original deadline or three-click cap.
local ham_post_read_deadline=$(( $(date +%s) + 15 ))
while [ "$HAM_POST_VIEW_ATTEMPTS" -lt "$HAM_MERGE_RETRY_CAP" ]; do
  HAM_POST_VIEW_ATTEMPTS=$((HAM_POST_VIEW_ATTEMPTS + 1))
  HAM_POST_VIEW_EXIT=0
  ham_post_remaining=$(( ham_post_read_deadline - $(date +%s) ))
  if [ "$ham_post_remaining" -gt 0 ]; then
    /usr/bin/perl -e 'alarm shift; exec @ARGV' "$ham_post_remaining" \
      "$HAM_NODE_BIN" <<ROOT_DIR>>/bin/hammer-pr-read.mjs <<REPO>> <<PR_NUMBER>> \
      --json state,mergedAt,mergeCommit,headRefOid,baseRefName,mergeable \
      > "$HAM_POST_MERGE_JSON" 2> "$HAM_POST_MERGE_STDERR" || HAM_POST_VIEW_EXIT=$?
  elif [ "$HAM_POST_VIEW_ATTEMPTS" -eq 1 ] || [ "$HAM_WRITER_JSON" = null ]; then
    # Preserve the first reconciliation read after a long writer run and the
    # existing no-write confirmation path for an already-merged target.
    ham_pr --json state,mergedAt,mergeCommit,headRefOid,baseRefName \
      > "$HAM_POST_MERGE_JSON" 2> "$HAM_POST_MERGE_STDERR" || HAM_POST_VIEW_EXIT=$?
  else
    HAM_POST_VIEW_EXIT=142
    break
  fi
  ham_post_retry=0
  if [ "$HAM_POST_VIEW_EXIT" -eq 0 ]; then
    if [ "$HAM_MERGE_EXIT" -eq 0 ] && [ "$HAM_WRITER_JSON" != null ] &&
      jq -e --arg head "$POST_REMEDIATION_SHA" --arg base "$BASE_BRANCH" \
        '.state == "OPEN" and .headRefOid == $head and .baseRefName == $base' "$HAM_POST_MERGE_JSON" >/dev/null; then
      ham_post_retry=1
    fi
  elif ham_merge_error_retryable "$HAM_POST_MERGE_STDERR"; then
    ham_post_retry=1
  fi
  if [ "$ham_post_retry" -ne 1 ] || [ "$HAM_POST_VIEW_ATTEMPTS" -ge "$HAM_MERGE_RETRY_CAP" ]; then
    break
  fi
  HAM_POST_VIEW_BACKOFF_MULTIPLIER=$((1 << (HAM_POST_VIEW_ATTEMPTS - 1)))
  HAM_POST_VIEW_JITTER=$(awk 'BEGIN{srand(); print int(rand()*3)}')
  HAM_POST_VIEW_SLEEP=$((HAM_MERGE_BACKOFF_BASE_SECONDS * HAM_POST_VIEW_BACKOFF_MULTIPLIER + HAM_POST_VIEW_JITTER))
  if [ "$HAM_WRITER_JSON" != null ] &&
    [ "$(( $(date +%s) + HAM_POST_VIEW_SLEEP ))" -ge "$ham_post_read_deadline" ]; then break; fi
  echo "HAM post-merge confirmation pending; rereading after ${HAM_POST_VIEW_SLEEP}s" >&2
  sleep "$HAM_POST_VIEW_SLEEP"
done
if [ "$HAM_POST_VIEW_EXIT" -eq 0 ]; then
  HAM_POST_STATE=$(jq -r '.state // ""' "$HAM_POST_MERGE_JSON")
  HAM_MERGED_AT=$(jq -r '.mergedAt // ""' "$HAM_POST_MERGE_JSON")
  HAM_MERGE_COMMIT=$(jq -r '(.mergeCommit?.oid // "") | ascii_downcase' "$HAM_POST_MERGE_JSON")
  HAM_POST_HEAD=$(jq -r '(.headRefOid // "") | ascii_downcase' "$HAM_POST_MERGE_JSON")
  HAM_POST_BASE_REF=$(jq -r '.baseRefName // ""' "$HAM_POST_MERGE_JSON")
fi
HAM_WRITER_READBACK=unavailable
if ham_is_full_sha "$HAM_POST_HEAD"; then
  case "$HAM_POST_STATE" in
    MERGED) if ham_is_full_sha "$HAM_MERGE_COMMIT" && [ -n "$HAM_MERGED_AT" ]; then HAM_WRITER_READBACK=merged; fi ;;
    CLOSED) HAM_WRITER_READBACK=closed ;;
    OPEN) HAM_WRITER_READBACK=open ;;
  esac
fi
if [ "$HAM_WRITER_READBACK" = unavailable ]; then
  # Lease release accepts MERGED only when the complete readback was verified.
  HAM_POST_STATE=""
fi
if [ "$HAM_WRITER_JSON" != null ]; then
  HAM_WRITER_JSON=$(jq -c --arg readback "$HAM_WRITER_READBACK" --arg head "$HAM_POST_HEAD" \
    --argjson readExit "$HAM_POST_VIEW_EXIT" \
    '. + {readback:$readback, readbackHead:(if $head | test("^[a-fA-F0-9]{40}$") then $head else null end), readExit:$readExit}' \
    <<< "$HAM_WRITER_JSON")
fi
ham_writer_permanent=0
ham_writer_stale_auth=0
if jq -e '.write == "rejected" and .reason == "stale-credential-rejected"' >/dev/null <<< "$HAM_WRITER_JSON"; then
  ham_writer_stale_auth=1
elif jq -e '.write == "rejected" and .reason == "refreshed-credential-rejected"' >/dev/null <<< "$HAM_WRITER_JSON"; then
  ham_writer_permanent=1
elif [ "$HAM_MERGE_EXIT" -ne 0 ] && jq -e '.phase == "transport" and .write == "unknown" and (.reason == "writer-error" or (.reason | startswith("legacy writer command timed out after ")))' >/dev/null <<< "$HAM_WRITER_JSON" \
  && ! ham_merge_error_auth_rejected "$HAM_MERGE_STDERR" && ham_merge_error_permanent "$HAM_MERGE_STDERR"; then
  ham_writer_permanent=1
fi
# A timeout in the proof or lane is never a transport retry. A failed
# readback, moved head, or changed base also leaves reconciliation to recovery.
if [ "$HAM_WRITER_READBACK" != open ] || [ "$HAM_POST_HEAD" != "$POST_REMEDIATION_SHA" ] \
  || [ "$HAM_POST_BASE_REF" != "$BASE_BRANCH" ] \
  || [ "$HAM_MERGE_EXIT" -eq 0 ] || [ "$HAM_MERGE_ATTEMPTS" -ge "$HAM_MERGE_RETRY_CAP" ] \
  || [ "$HAM_MERGE_ATTEMPTS" -ge 3 ]; then
  break
fi
ham_writer_refresh_auth=0
if [ "$ham_writer_stale_auth" -eq 1 ]; then
  if [ "$ham_writer_auth_attempted" -eq 1 ]; then break; fi
  ham_writer_auth_attempted=1
  ham_writer_refresh_auth=1
elif [ "$ham_writer_permanent" -eq 1 ] || ham_merge_error_auth_rejected "$HAM_MERGE_STDERR" \
  || ! jq -e '.phase == "transport" and .write == "unknown" and (.reason == "writer-error" or (.reason | startswith("legacy writer command timed out after ")))' >/dev/null <<< "$HAM_WRITER_JSON" \
  || ! ham_merge_error_retryable "$HAM_MERGE_STDERR"; then
  break
fi
ham_writer_retry_delay=$(( HAM_MERGE_BACKOFF_BASE_SECONDS * (1 << (HAM_MERGE_ATTEMPTS - 1)) ))
if [ "$(( ($(date +%s) + ham_writer_retry_delay) * 1000 ))" -ge "$HAM_LANE_WRITE_DEADLINE_MS" ]; then break; fi
if ! ham_append_terminal_audit in_progress merge-writer-intent; then break; fi
sleep "$ham_writer_retry_delay"
HAM_MERGE_ATTEMPTS=$((HAM_MERGE_ATTEMPTS + 1))
done
if [ "$HAM_WRITER_READBACK" = open ] && [ "$HAM_POST_HEAD" = "$POST_REMEDIATION_SHA" ] \
  && [ "$HAM_MERGE_ATTEMPTS" -eq 1 ] && [ "$HAM_MERGE_EXIT" -ne 0 ] \
  && jq -e '.phase == "transport" and .reason == "writer-error"' >/dev/null <<< "$HAM_WRITER_JSON" \
  && grep -Eiq 'not mergeable|merge conflict|rebase|base.*(changed|modified|advanced)' "$HAM_MERGE_STDERR" \
  && ham_capture_current_base_sha; then
  if [ "$HAM_CAPTURED_BASE_SHA" != "$HAM_MERGE_ATTEMPT_BASE_SHA" ]; then
    ham_mark_merge_lease_retryable_abort base-advanced-during-server-rebase
    ham_append_terminal_audit deferred rebase-conflict || true
    ham_release_merge_lease || return 1
    return 21
  fi
  # The bounded post-click read already includes live mergeability. GitHub
  # computes it asynchronously, including after updatePullRequestBranch.
  if [ "$HAM_POST_BASE_REF" = "$BASE_BRANCH" ] && grep -Eiq 'not mergeable' "$HAM_MERGE_STDERR" \
    && jq -e '.mergeable == "UNKNOWN"' "$HAM_POST_MERGE_JSON" >/dev/null; then
    ham_defer_unknown_mergeability
    return 20
  fi
fi
if [ "$HAM_WRITER_READBACK" = merged ] && [ "$HAM_POST_HEAD" = "$POST_REMEDIATION_SHA" ]; then
  HAM_OWN_MERGE_EXECUTED="$HAM_MERGE_ACCEPTED"
  ham_append_terminal_audit succeeded merged
  HAM_MERGED_AUDIT_APPEND_EXIT=$?
  if [ "$HAM_MERGED_AUDIT_APPEND_EXIT" -ne 0 ]; then
    ham_release_merge_lease
    return "$HAM_MERGED_AUDIT_APPEND_EXIT"
  fi
  if ! ham_emit_git_merge_signal; then
    echo "HAM hard-blocker: merge signal emission failed after confirmed merge; AMA closer lease remains retryable" >&2
    ham_release_merge_lease
    return 1
  fi
  if ! ham_mark_ama_closer_lease_succeeded; then
    echo "HAM hard-blocker: failed to mark AMA closer lease succeeded after confirmed merge signal" >&2
    ham_release_merge_lease
    return 1
  fi
  trap - EXIT
  ham_release_merge_lease
else
  if [ "$HAM_WRITER_READBACK" != unavailable ] && [ "$HAM_POST_HEAD" != "$POST_REMEDIATION_SHA" ]; then
    ham_append_terminal_audit superseded live-head-moved-before-merge || true
  elif [ "$HAM_WRITER_JSON" = null ]; then
    ham_append_terminal_audit deferred merge-confirmation-read-failed-after-merge-accepted || true
  elif [ "$ham_writer_prior_unresolved" = null ] \
    && [ "$HAM_MERGE_EXIT" -ne 0 ] \
    && { [ "$ham_writer_stale_auth" -eq 1 ] || jq -e '.write == "not-invoked"' >/dev/null <<< "$HAM_WRITER_JSON"; }; then
    local ham_no_write_reason=legacy-writer-preflight-refused
    if jq -e '.reason == "legacy-writer-timeout"' >/dev/null <<< "$HAM_WRITER_JSON"; then
      ham_no_write_reason=legacy-writer-timeout
    fi
    ham_append_terminal_audit deferred "$ham_no_write_reason" || true
    ham_release_merge_lease
    return 20
  elif [ "$HAM_WRITER_READBACK" = open ] && [ "$ham_writer_prior_unresolved" = null ] \
    && [ "$ham_writer_permanent" -eq 1 ]; then
    HAM_PHASE_OUTCOME=permanent-merge-rejection
    ham_append_terminal_audit failed-without-merge permanent-merge-rejection || true
    ham_release_merge_lease
    return 1
  else
    # A later refusal cannot settle an earlier ambiguous write.
    if [ "$ham_writer_prior_unresolved" != null ] && { [ "$ham_writer_permanent" -eq 1 ] \
      || jq -e '.write == "not-invoked" or .write == "rejected"' >/dev/null <<< "$HAM_WRITER_JSON"; }; then
      HAM_WRITER_JSON="$ham_writer_prior_unresolved"
    fi
    echo "HAM merge deferred for $POST_REMEDIATION_SHA: GitHub readback=$HAM_WRITER_READBACK; closure recovery owns reconciliation." >&2
    local ham_writer_wait=merge-writer-deferred
    if jq -e '.acknowledgement == "queued"' >/dev/null <<< "$HAM_WRITER_JSON"; then ham_writer_wait=merge-queue-pending; fi
    HAM_PHASE_OUTCOME="$ham_writer_wait"
    ham_append_terminal_audit deferred "$ham_writer_wait" || true
  fi
  ham_release_merge_lease
  return 20
fi
# Read by the wrapper sourcing this procedure.
# shellcheck disable=SC2034
HAM_PHASE_OUTCOME=merged
return 0
}
ham_merge_phase "$@"
