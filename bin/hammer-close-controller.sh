#!/usr/bin/env bash
# HAMCONTROLLERSCRIPT-01: the shipped hammer close controller. Run only by
# bin/hammer-close.sh through `hammer-controller.mjs run`, which registers the
# owning shell, keeps FD 4 for launch/validation gates and releases an owned
# lease after drain. Its only inputs are data: the run's inputs.sh (written by
# Appendix A) and the plan path in $1. It never reads a terminal or stdin.
#
# Sequence: validate a completed local conflict repair, publish a new local
# commit (a conflicting PR's remediation is then repaired onto its base before
# any review handoff, CONFLICTCONVERGE-01), verify-head (lease, rebase, bounded
# outside-lease revalidation), publish the audit, exact-head CI wait, predicate
# inputs, claim, predicate, merge. Terminal stops write close-result.json and
# keep the phase's exit code. The named stop outcome determines retryability.
exec 0</dev/null

HAM_CLOSE_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P) || exit 1
HAM_CLOSE_PLAN=${1:-}
HAM_CLOSE_STAGE=setup
ham_close_validation_receipts=()

ham_close_finish() {
  local status="$1" outcome="${2:-${HAM_PHASE_OUTCOME:-procedure-step-failed}}"
  rm -f "${HAM_VERDICT_FILE:-}"
  HAM_VERDICT_READY_FILE=""
  # The owning shell's cleanup releases a still-held lease on every stop.
  if [ "${HAM_MERGE_LEASE_HELD:-0}" -eq 1 ] && declare -F ham_release_merge_lease >/dev/null; then
    ham_release_merge_lease || true
  fi
  local validation result
  validation=$(jq -sc '.' "${ham_close_validation_receipts[@]}" </dev/null 2>/dev/null) || validation='[]'
  result=$(mktemp "$HAM_RUN_DIR/close-result.XXXXXX") || result=''
  if [ -n "$result" ]; then
    if printf '%s\n' "$validation" | jq --argjson status "$status" --arg outcome "$outcome" --arg stage "$HAM_CLOSE_STAGE" \
      --arg head "${POST_REMEDIATION_SHA:-}" --arg leaseHeld "${HAM_MERGE_LEASE_HELD:-0}" \
      --arg note "${HAM_NO_MERGE_NOTE:-}" \
      --arg liveHeadReadRoute "${ham_close_live_route:-}" \
      '{schemaVersion: 1, status: $status, outcome: $outcome, stage: $stage,
        postRemediationSha: $head, leaseHeld: ($leaseHeld == "1"), noMergeNote: $note,
        localValidation: .} | if $liveHeadReadRoute == "" then . else . + {liveHeadReadRoute: $liveHeadReadRoute} end' \
      > "$result" 2>/dev/null; then
      mv -f "$result" "$HAM_RUN_DIR/close-result.json" || rm -f "$result"
    else
      rm -f "$result"
    fi
  fi
  printf '\nHAM close: stage=%s status=%s outcome=%s\n' "$HAM_CLOSE_STAGE" "$status" "$outcome" >&2
  exit "$status"
}

if [ -z "${HAM_RUN_DIR:-}" ] || [ ! -f "$HAM_RUN_DIR/inputs.sh" ]; then
  echo 'hammer-close-controller: run through bin/hammer-close.sh' >&2
  exit 64
fi
# Functions are not inherited across the controller boundary; source again.
# shellcheck disable=SC1091
source "$HAM_RUN_DIR/inputs.sh" || ham_close_finish 1 dispatch-inputs-missing
if ! declare -F ham_exec_with_validation_slot >/dev/null; then
  # shellcheck disable=SC1091
  source "$HAM_CLOSE_ROOT/bin/hammer-node-runtime.sh" || ham_close_finish 1 dispatch-inputs-missing
fi
unset HAM_CLOSE_REBASE_HEAD
"$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-controller.mjs" assert-owner || ham_close_finish 125 controller-setup-failed
for ham_close_phase_name in hammer-verify-head hammer-publish hammer-merge; do
  [ -f "$HAM_RUN_DIR/$ham_close_phase_name.sh" ] || ham_close_finish 1 dispatch-phase-scripts-missing
done

# Appendix A's status-capturing wrapper, as shipped code.
ham_close_phase() {
  PHASE="$1"; shift
  HAM_CLOSE_STAGE="$PHASE${1:+ $1}"
  HAM_PHASE_SCRIPT="$HAM_RUN_DIR/$PHASE.sh"
  HAM_PHASE_LOG=$(mktemp "$HAM_RUN_DIR/phase-log.XXXXXX") || return 1
  # A phase that fails before naming its outcome keeps the registered default.
  HAM_PHASE_OUTCOME="$PHASE-failed"
  # Descriptor 3 streams lease-wait progress; buffer diagnostics.
  # shellcheck disable=SC1090
  if source "$HAM_PHASE_SCRIPT" "$@" 3>&2 > "$HAM_PHASE_LOG" 2>&1; then
    HAM_PHASE_STATUS=0
  else
    HAM_PHASE_STATUS=$?
  fi
  tail -c 4096 "$HAM_PHASE_LOG"
  rm -f "$HAM_PHASE_LOG"
  printf '\nHAM phase %s: status=%s outcome=%s lease-held=%s\n' \
    "$PHASE" "$HAM_PHASE_STATUS" "$HAM_PHASE_OUTCOME" "${HAM_MERGE_LEASE_HELD:-0}"
  return "$HAM_PHASE_STATUS"
}
# Bounded reads run the helper under HAM_NODE_BIN by absolute path, never
# through a PATH lookup of `node`.
ham_close_read() {
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-helper-step.mjs" read:report "$1" 90 540 "$HAM_NODE_BIN" "${@:2}"
}
# Every new head published by this closer goes through independent review.
ham_close_review_head() {
  HAM_CLOSE_STAGE=review-handoff
  export POST_REMEDIATION_SHA="$1"
  if [ "${HAM_MERGE_LEASE_HELD:-0}" -eq 1 ]; then
    ham_release_merge_lease || ham_close_finish 75 review-handoff-unconfirmed
  fi
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-review-handoff.mjs" \
    "$HAM_CLOSE_ROOT" "$HAM_REPO" "$HAM_PR_NUMBER" "$1" --exact-head "$HAM_REVIEWED_SHA" \
    || ham_close_finish 75 review-handoff-unconfirmed
  ham_close_finish 20 exact-head-review-required
}
ham_close_phase_or_stop() {
  local status=0
  ham_close_phase "$@" || status=$?
  if [ "$HAM_PHASE_OUTCOME" != exact-head-review-required ] \
    && [ -n "${HAM_PUSHED_HEAD:-}" ] && [ "$HAM_PUSHED_HEAD" != "$HAM_REVIEWED_SHA" ]; then
    ham_close_review_head "$HAM_PUSHED_HEAD"
  fi
  [ "$status" -eq 0 ] || ham_close_finish "$status" "$HAM_PHASE_OUTCOME"
}

ham_close_validate() {
  local head="$1" base="$2" remote_head="$3" diff_base="${4:-$HAM_REVIEWED_SHA}" file changed_paths receipt status=0
  local target_base="${HAM_VALIDATION_TARGET_BASE-$base}"
  local files=()
  [ -n "${4:-}" ] || files=("${HAM_CLOSE_VALIDATION_FILES[@]}")
  HAM_CLOSE_STAGE=local-validation
  export HAM_PROCEDURE_STEP=local-validation
  HAM_PHASE_OUTCOME=targeted-validation-failed
  HAM_CLOSE_VALIDATION_OUTCOME=
  HAM_CLOSE_VALIDATION_LIVE_HEAD="$remote_head"
  rm -f "$HAM_RUN_DIR/validation-baseline-red-$head.json" || return 1
  if [ "${#files[@]}" -eq 0 ]; then
    changed_paths=$(mktemp "$HAM_RUN_DIR/validation-files.XXXXXX") || return 1
    if ! git diff -z --name-only --no-renames "$diff_base" "$head" -- > "$changed_paths"; then
      rm -f "$changed_paths"
      return 1
    fi
    while IFS= read -r -d '' file; do
      [ -n "$file" ] && files+=("$file")
    done < "$changed_paths"
    rm -f "$changed_paths"
  fi
  [ "${#files[@]}" -gt 0 ] || return 0
  receipt=$(mktemp "$HAM_RUN_DIR/local-validation.XXXXXX") || receipt=
  # The validator loads service-native dependencies and pins the target battery it spawns.
  ( export HAM_CLOSE_VALIDATION_HEAD="$head" HAM_CLOSE_VALIDATION_RECEIPT="$receipt" \
    HAM_CLOSE_VALIDATION_BASE="$base" HAM_CLOSE_VALIDATION_REMOTE_HEAD="$remote_head" HAM_VALIDATION_TARGET_BASE="$target_base"
    ham_exec_with_validation_slot "$HAM_CLOSE_ROOT" \
      "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-validate.mjs" --canonical -- "${files[@]}"
  ) || status=$?
  if [ -s "$receipt" ]; then
    ham_close_validation_receipts+=("$receipt")
    HAM_CLOSE_VALIDATION_OUTCOME=$(jq -r --arg head "$head" --argjson status "$status" \
      'select(.head == $head and .status == $status) | .outcome // empty' "$receipt" 2>/dev/null) \
      || HAM_CLOSE_VALIDATION_OUTCOME=
  elif [ -n "$receipt" ]; then
    rm -f "$receipt"
  fi
  # These statuses identify a pin stop even when its receipt could not be written.
  case "$status" in
    80) HAM_CLOSE_VALIDATION_OUTCOME=node-pin-unavailable; status=78 ;;
    81) HAM_CLOSE_VALIDATION_OUTCOME=node-pin-undeclared; status=78 ;;
  esac
  return "$status"
}

ham_close_validation_stop() {
  local status="$1" head="$2"
  HAM_CLOSE_STAGE=local-validation
  if [ "$status" -eq 75 ] && [ "${HAM_CLOSE_VALIDATION_OUTCOME:-}" = harness-fault:socket-path ] \
    && [ ! -f "$HAM_RUN_DIR/validation-deferred-$head.json" ]; then
    ham_close_finish 75 harness-fault:socket-path
  elif [ "$status" -eq 78 ] && [[ "${HAM_CLOSE_VALIDATION_OUTCOME:-}" = node-pin-unavailable || "${HAM_CLOSE_VALIDATION_OUTCOME:-}" = node-pin-undeclared ]]; then
    "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-terminal-audit.mjs" "$HAM_CLOSE_VALIDATION_OUTCOME" "$head" \
      || ham_close_finish $? procedure-step-failed
    ham_close_finish 78 "$HAM_CLOSE_VALIDATION_OUTCOME"
  elif [ "$status" -eq 1 ] && jq -e '.localFailureObserved == true' \
    "$HAM_RUN_DIR/validation-deferred-$head.json" >/dev/null 2>&1; then
    POST_REMEDIATION_SHA="$HAM_CLOSE_VALIDATION_LIVE_HEAD"
    ham_close_finish 1 validation-failed
  elif [ -f "$HAM_RUN_DIR/validation-deferred-$head.json" ]; then
    ham_close_finish "$status" canonical-validation-deferred
  elif [ "$status" -eq 78 ]; then
    ham_close_finish 78 validation-environment-failed
  elif [[ "$status" = 75 || "$status" = 124 || "$status" = 125 || "$status" = 137 || "$status" = 143 ]]; then
    ham_close_finish "$status" canonical-validation-deferred
  else
    POST_REMEDIATION_SHA="$HAM_CLOSE_VALIDATION_LIVE_HEAD"
    ham_close_finish "$status" targeted-validation-failed
  fi
}

ham_close_exports=$("$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-close-plan.mjs" exports "$HAM_CLOSE_PLAN") \
  || ham_close_finish 65 close-plan-invalid
eval "$ham_close_exports"

ham_close_stop_for_repair() {
  local status="$1" refusal audit_status=0
  refusal=$("$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-terminal-audit.mjs" needs-rebase-repair "$POST_REMEDIATION_SHA") \
    || audit_status=$?
  case "$audit_status" in
    0) ham_close_finish "$status" needs-rebase-repair ;;
    23) if [[ "$refusal" =~ ^[a-z][a-z0-9:-]*$ ]]; then
          ham_close_finish 20 "$refusal"
        fi ;;
  esac
  ham_close_finish "$audit_status" procedure-step-failed
}

ham_close_repair_conflict() {
  ham_close_conflict_count=0
  ham_close_conflict_budget="$HAM_RUN_DIR/final-gate-rebases"
  if [ -f "$ham_close_conflict_budget" ]; then
    read -r ham_close_conflict_count < "$ham_close_conflict_budget" || ham_close_finish 1 conflict-state-unwritable
  fi
  case "$ham_close_conflict_count" in
    0|1) ;;
    2) ham_close_stop_for_repair 20 ;;
    *) ham_close_finish 1 conflict-state-unwritable ;;
  esac
  printf '%s\n' "$((ham_close_conflict_count + 1))" > "$ham_close_conflict_budget" \
    || ham_close_finish 1 conflict-state-unwritable
  ham_close_conflict_status=0
  HAM_FINAL_CONFLICT_HEAD="$POST_REMEDIATION_SHA" /bin/bash "$HAM_CLOSE_ROOT/bin/hammer-conflict-repair.sh" \
    "$HAM_RUN_DIR/inputs.sh" || ham_close_conflict_status=$?
  case "$ham_close_conflict_status" in
    0) ;;
    22) ham_close_stop_for_repair 21 ;;
    20) ham_close_finish 20 head-changed ;;
    65) ham_close_finish 1 public-identity-refused ;;
    75) ham_close_finish 75 public-identity-unavailable ;;
    76) ham_close_finish 76 git-credential-refresh-failed ;;
    *) ham_close_finish "$ham_close_conflict_status" conflict-rebase-failed ;;
  esac
}

# CONFLICTSUBMODULE-01: $1 is the head the checkout was last synced to.
ham_close_sync_repaired_submodules() {
  local attempt status diagnostic="$HAM_RUN_DIR/publication-submodule-sync.stderr"
  for attempt in 1 2 3; do
    status=0
    ham_sync_replayed_submodules "$1" HEAD ham_step mutation submodule-sync 120 720 git 2>"$diagnostic" || status=$?
    cat "$diagnostic" >&2
    [ "$status" -ne 0 ] || return 0
    [ "$attempt" -lt 3 ] && { [ "$status" -eq 124 ] || ham_update_branch_transient "$diagnostic"; } \
      || return "$status"
    sleep $((attempt * 2))
  done
}

# Retry from source publication so the new head gets local validation before
# its fenced push, then fresh CI, review and merge evidence.
while :; do
# 1. Publish a local remediation or conflict-repair commit the PR does not have.
HAM_CLOSE_STAGE=live-head-read
export HAM_PROCEDURE_STEP=live-head-read
HAM_PHASE_OUTCOME=starting-pr-state-unavailable
ham_close_live_status=0
ham_close_read close-live-head "$HAM_CLOSE_ROOT/bin/hammer-pr-read.mjs" "$HAM_REPO" "$HAM_PR_NUMBER" \
  --close-live-head > "$HAM_RUN_DIR/close-live-head.json" || ham_close_live_status=$?
ham_close_live_route=$(jq -er '.liveHeadReadRoute // empty' "$HAM_RUN_DIR/close-live-head.json" 2>/dev/null) \
  || ham_close_live_route=unavailable
if [ "$ham_close_live_status" -ne 0 ]; then
  ham_close_live_reason=$(jq -er '.reason // empty' "$HAM_RUN_DIR/close-live-head.json" 2>/dev/null) \
    || ham_close_live_reason=starting-pr-state-unavailable
  ham_close_finish "$ham_close_live_status" "$ham_close_live_reason"
fi
ham_close_live_head=$(jq -er '.headRefOid | select(type == "string") | select(test("^[0-9a-fA-F]{40}$"))' \
  "$HAM_RUN_DIR/close-live-head.json") || ham_close_finish 1 starting-pr-state-unavailable
# CONFLICTCONVERGE-01: GitHub's own verdict on the head this pass starts from.
ham_close_live_mergeable=$(jq -r '.mergeable // empty' "$HAM_RUN_DIR/close-live-head.json" 2>/dev/null) || ham_close_live_mergeable=
ham_close_local_head=$(git rev-parse --verify 'HEAD^{commit}') || ham_close_finish 1 reviewed-head-unavailable
if [[ "$HAM_REPO" == */[aA][gG][eE][nN][tT]-[oO][sS] && ! -f "$HAM_RUN_DIR/conflict-repair-publish.env" ]]; then
  ham_gitlink_deploy="${AGENT_OS_DEPLOY_CHECKOUT:-$(dirname "$(dirname "$HAM_CLOSE_ROOT")")}"
  ham_gitlink_helper="$ham_gitlink_deploy/modules/worker-pool/lib/python/cwp_dispatch/gitlink_repair.py"
  if [ -f "$ham_gitlink_helper" ]; then
    ham_gitlink_python="${HQ_PYTHON3:-${AGENT_OS_PY:-$ham_gitlink_deploy/runtime/python/bin/python3}}"
    ham_gitlink_base=$(jq -er '.baseRefName' "$HAM_RUN_DIR/close-live-head.json") \
      || ham_close_finish 75 starting-pr-state-unavailable
    git check-ref-format "refs/heads/$ham_gitlink_base" || ham_close_finish 75 starting-pr-state-unavailable
    ham_bounded_git_sync --no-write-fetch-head --refmap= \
      "+refs/heads/$ham_gitlink_base:refs/remotes/origin/$ham_gitlink_base" || {
      ham_gitlink_fetch_status=$?
      [ "$ham_gitlink_fetch_status" -ne 76 ] || ham_close_finish 76 git-credential-refresh-failed
      ham_close_finish 75 conflict-base-unavailable
    }
    ham_gitlink_base_sha=$(git rev-parse --verify "refs/remotes/origin/$ham_gitlink_base^{commit}") \
      || ham_close_finish 75 conflict-base-unavailable
    if [ "$ham_close_local_head" = "$ham_close_live_head" ]; then
      ham_gitlink_repairs=$("$ham_gitlink_python" -IB "$ham_gitlink_helper" \
        "$ham_gitlink_base_sha" --inspect) || ham_close_finish 1 conflict-gitlink-repair-failed
      if [ -n "$ham_gitlink_repairs" ]; then
        POST_REMEDIATION_SHA="$ham_close_live_head"
        ham_close_repair_conflict
        continue
      fi
    else
      ham_gitlink_repairs=$("$ham_gitlink_python" -IB "$ham_gitlink_helper" \
        "$ham_gitlink_base_sha" --expect-head "$ham_close_local_head") \
        || ham_close_finish 1 conflict-gitlink-repair-failed
      if [ -n "$ham_gitlink_repairs" ]; then
        printf '%s\n' "$ham_gitlink_repairs" > "$HAM_RUN_DIR/publication-gitlinks.jsonl" \
          || ham_close_finish 1 conflict-state-unwritable
        ham_close_sync_repaired_submodules "$ham_close_local_head" || ham_close_finish 1 conflict-submodule-sync-failed
        ham_close_local_head=$(git rev-parse --verify 'HEAD^{commit}') || ham_close_finish 1 reviewed-head-unavailable
      fi
    fi
  fi
fi
ham_close_prevalidated_head=
if [ "$ham_close_local_head" != "$ham_close_live_head" ] \
  && ! { git cat-file -e "$ham_close_live_head^{commit}" 2>/dev/null \
    && git merge-base --is-ancestor "$ham_close_local_head" "$ham_close_live_head"; }; then
  ham_close_validation_exit=0
  if [ -f "$HAM_RUN_DIR/conflict-repair-publish.env" ]; then
    export HAM_CLOSE_REBASE_HEAD="$ham_close_local_head"
    # Use the repaired PR's diff, excluding unrelated changes from upstream.
    ham_close_repair_base=$(sed -n 's/^base=\([0-9a-f]\{40\}\)$/\1/p' "$HAM_RUN_DIR/conflict-repair-publish.env")
    HAM_VALIDATION_TARGET_BASE='' ham_close_validate "$ham_close_local_head" "${HAM_BASE_HEAD:-}" "$ham_close_live_head" "$ham_close_repair_base" \
      || ham_close_validation_exit=$?
  else
    ham_close_validate "$ham_close_local_head" "${HAM_BASE_HEAD:-}" "$ham_close_live_head" \
      || ham_close_validation_exit=$?
  fi
  [ "$ham_close_validation_exit" -eq 0 ] || ham_close_validation_stop "$ham_close_validation_exit" "$ham_close_local_head"
  [ "$(git rev-parse HEAD)" = "$ham_close_local_head" ] || ham_close_finish 20 head-changed
  ham_close_prevalidated_head="$ham_close_local_head"
  ham_close_published_clean=1
  export HAM_COMMIT_PUBLICATION_ONLY=1
  if ! ham_close_phase hammer-publish; then
    ham_close_published_clean=0
    # A confirmed push still needs independent review when later bookkeeping fails.
    if [ -z "${HAM_PUSHED_HEAD:-}" ] || [ "$HAM_PUSHED_HEAD" = "$HAM_REVIEWED_SHA" ]; then
      ham_close_finish "$HAM_PHASE_STATUS" "$HAM_PHASE_OUTCOME"
    fi
  fi
  unset HAM_COMMIT_PUBLICATION_ONLY HAM_CLOSE_REBASE_HEAD
  # CONFLICTCONVERGE-01: GitHub runs no required checks on a conflicting head
  # and cannot merge it, so a review of that head cannot end the pass. The
  # remediation is committed and published; repair the base on exactly that
  # head, then validate and publish the replay and hand off one review for it.
  # A replay head is never repaired again here: its publication is the end.
  if [ "$ham_close_published_clean" -eq 1 ] && [ "$ham_close_live_mergeable" = CONFLICTING ] \
    && [ ! -f "$HAM_RUN_DIR/conflict-repair-publish.env" ] \
    && [[ "${HAM_PUSHED_HEAD:-}" =~ ^[0-9a-f]{40}$ ]] && [ "$HAM_PUSHED_HEAD" != "$HAM_REVIEWED_SHA" ] \
    && [ "$(git rev-parse --verify 'HEAD^{commit}' 2>/dev/null)" = "$HAM_PUSHED_HEAD" ]; then
    export POST_REMEDIATION_SHA="$HAM_PUSHED_HEAD"
    ham_close_repair_conflict
    continue
  fi
fi

if [ -n "${HAM_PUSHED_HEAD:-}" ] && [ "$HAM_PUSHED_HEAD" != "$HAM_REVIEWED_SHA" ]; then
  if [ -f "$HAM_RUN_DIR/validation-deferred-$ham_close_local_head.json" ]; then
    export POST_REMEDIATION_SHA="$HAM_PUSHED_HEAD"
    # This read-only wait uses the actual published head, including API rewrites.
    # Always hand off independent review even if CI fails or stays pending.
    ham_close_phase hammer-merge --wait-ci-review || true
  fi
  ham_close_review_head "$HAM_PUSHED_HEAD"
fi

# 2. Verify the head under the lease; revalidate outside it when required.
ham_close_revalidations=0
while :; do
  if ! ham_close_phase hammer-verify-head; then
    [ "$HAM_PHASE_OUTCOME" = rebase-conflict ] || ham_close_finish "$HAM_PHASE_STATUS" "$HAM_PHASE_OUTCOME"
    ham_close_repair_conflict
    break
  fi
  [ "${HAM_NEEDS_REVALIDATION:-false}" = true ] || break
  ham_close_revalidations=$((ham_close_revalidations + 1))
  if [ "$ham_close_revalidations" -gt "${HAM_REBASE_ATTEMPT_CAP:-3}" ]; then
    ham_close_finish 20 rebase-attempt-cap-exceeded
  fi
  HAM_CLOSE_STAGE=local-validation
  ham_close_saved_head="$HAM_PRODUCED_HEAD"
  ham_close_saved_base="${HAM_CURRENT_BASE_SHA:-}"
  ham_release_merge_lease --yield local-validation || ham_close_finish 125 "${HAM_PHASE_OUTCOME:-controller-owner-lost}"
  if [ "$ham_close_saved_head" != "$ham_close_prevalidated_head" ] \
    || [ "$ham_close_saved_head" != "$ham_close_local_head" ] \
    || [ "$ham_close_saved_head" != "${HAM_PUSHED_HEAD:-$ham_close_live_head}" ]; then
    ham_close_validate "$ham_close_saved_head" "$ham_close_saved_base" "${HAM_PUSHED_HEAD:-$ham_close_live_head}" \
      || ham_close_validation_stop "$?" "$ham_close_saved_head"
  fi
  [ "$(git rev-parse HEAD)" = "$ham_close_saved_head" ] || ham_close_finish 20 head-changed
  export HAM_LOCALLY_VALIDATED_HEAD="$ham_close_saved_head"
  export HAM_LOCALLY_VALIDATED_BASE_SHA="$ham_close_saved_base"
done

[ "$HAM_PHASE_OUTCOME" != rebase-conflict ] || continue

# 3. Publish the validation audit under the lease.
ham_close_phase_or_stop hammer-publish

# MRQ-21: a queue-v2 lane ends here, at the published, exact-head-attested
# head. The queue executor owns the CI wait, the merge predicate and the merge;
# this run hands the head off and never reaches them. Legacy lanes skip this.
if [ "${HAM_FINALIZATION_EXECUTOR:-}" = queue-v2 ]; then
  HAM_CLOSE_STAGE=queue-handoff
  export HAM_PROCEDURE_STEP=queue-handoff
  HAM_PHASE_OUTCOME=queue-handoff-unadmitted
  rm -f "$HAM_RUN_DIR/queue-handoff.json"
  ham_close_queue_status=0
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-queue-handoff.mjs" || ham_close_queue_status=$?
  ham_close_queue_outcome=$(jq -er '.outcome | strings | select(test("^[a-z][a-z0-9-]*$"))' \
    "$HAM_RUN_DIR/queue-handoff.json" 2>/dev/null) || ham_close_queue_outcome=queue-handoff-unadmitted
  if [ "$ham_close_queue_status" -eq 0 ] && [ "$ham_close_queue_outcome" != queue-handoff-admitted ]; then
    ham_close_queue_status=75
  fi
  ham_close_finish "$ham_close_queue_status" "$ham_close_queue_outcome"
fi

ham_close_build_predicate() {
  # 5. Exact-head predicate inputs.
  HAM_CLOSE_STAGE=predicate-input-refresh
  export HAM_PROCEDURE_STEP=predicate-input-refresh
  HAM_PHASE_OUTCOME=predicate-input-refresh-failed
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-predicate-inputs.mjs" || return $?

  # 6. Bind the closer's claim to the established head.
  HAM_CLOSE_STAGE=claim-build
  export HAM_PROCEDURE_STEP=claim-build
  HAM_PHASE_OUTCOME=claim-build-failed
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-claim-head.mjs" "$HAM_RUN_DIR/terminal-remediation.json" \
    || return 1

  # 7. The live predicate. Eligibility is judged by hammer-merge.sh, not here.
  HAM_CLOSE_STAGE=predicate
  export HAM_PROCEDURE_STEP=predicate
  HAM_PHASE_OUTCOME=predicate-build-failed
  HAM_VERDICT_FILE=$(mktemp "$HAM_RUN_DIR/ham-verdict.XXXXXX") || return 1
  chmod 600 "$HAM_VERDICT_FILE"
  export HAM_VERDICT_FILE
  # HAMVERDICTREADY-01: hammer-merge.sh merges only when this marker names the
  # verdict file. It stays empty until ama-check has written this run's verdict.
  HAM_VERDICT_READY_FILE=""
  export HAM_VERDICT_READY_FILE
  local ham_tenure_review_args=()
  if [ "${HAM_TENURE_REVIEW_REQUIRED:-0}" = 1 ]; then ham_tenure_review_args=(--tenure-review); fi
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/ama-check.mjs" \
    "${ham_tenure_review_args[@]}" \
    --pr "$HAM_RUN_DIR/pr-after.json" \
    --reviews "$HAM_RUN_DIR/reviews.json" \
    --protection "$HAM_RUN_DIR/protection.json" \
    --timeline "$HAM_RUN_DIR/timeline.json" \
    --repo "$HAM_REPO" \
    --root-dir "$HAM_CLOSE_ROOT" \
    --reviewed-sha "$HAM_REVIEWED_SHA" \
    --reviewer "$HAM_REVIEWER" \
    --risk-class "$HAM_RISK_CLASS" \
    --ham-terminal-remediation "$HAM_RUN_DIR/terminal-remediation.json" \
    --ham-commit "$HAM_RUN_DIR/commit.json" \
    --ham-range "$HAM_RUN_DIR/range.json" \
    > "$HAM_VERDICT_FILE" || return 1
  HAM_VERDICT_READY_FILE="$HAM_VERDICT_FILE"
  # Kept for diagnosis (Appendix E1); the owned verdict file is removed after merge.
  cp "$HAM_VERDICT_FILE" "$HAM_RUN_DIR/predicate-verdict.json" 2>/dev/null || true
}

# 4. Bounded exact-head CI wait; a changed head republishes its audit.
ham_close_before_wait="${POST_REMEDIATION_SHA:-}"
ham_close_phase_or_stop hammer-merge --wait-ci
if [ "${POST_REMEDIATION_SHA:-}" != "$ham_close_before_wait" ]; then
  ham_close_phase_or_stop hammer-publish
fi

ham_close_build_predicate || ham_close_finish $? "$HAM_PHASE_OUTCOME"

# 8. In-lease merge with every existing fence (exact head, never --admin).
ham_close_phase hammer-merge
if [ "$HAM_PHASE_OUTCOME" != exact-head-review-required ] \
  && [ -n "${HAM_PUSHED_HEAD:-}" ] && [ "$HAM_PUSHED_HEAD" != "$HAM_REVIEWED_SHA" ]; then
  ham_close_review_head "$HAM_PUSHED_HEAD"
fi
ham_close_merge_status=$HAM_PHASE_STATUS
rm -f "$HAM_VERDICT_FILE"
HAM_VERDICT_READY_FILE=""
[ "$HAM_PHASE_OUTCOME" = retry-final-gate-conflict ] || ham_close_finish "$ham_close_merge_status" "$HAM_PHASE_OUTCOME"

ham_close_repair_conflict
done
