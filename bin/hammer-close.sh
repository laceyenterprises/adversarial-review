#!/usr/bin/env bash
# HAMCONTROLLERSCRIPT-01: the hammer's one close command.
#
#   /bin/bash <deployed-root>/bin/hammer-close.sh <run-dir>/close-plan.json
#
# The closer writes only data (the plan JSON, the audit details file and
# terminal-remediation.json). This shipped launcher sources the run's
# inputs.sh itself, resolves the launch environment, then runs the shipped
# close controller under the launch-bound hammer controller. It never reads a
# terminal or standard input, so it behaves the same in a non-tty sandbox.
exec 0</dev/null

ham_close_usage() {
  echo 'usage: /bin/bash <deployed-root>/bin/hammer-close.sh <run-dir>/close-plan.json' >&2
  exit 64
}
[ "$#" -eq 1 ] && [ -n "$1" ] || ham_close_usage
HAM_CLOSE_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P) || exit 1
HAM_CLOSE_PLAN_DIR=$(cd "$(dirname "$1")" 2>/dev/null && pwd -P) || {
  echo 'hammer-close: close-plan-invalid: the plan directory does not exist' >&2
  exit 65
}
HAM_CLOSE_PLAN="$HAM_CLOSE_PLAN_DIR/$(basename "$1")"

# The ordering the closer used to transcribe: inputs first, then everything else.
if [ ! -f "$HAM_CLOSE_PLAN_DIR/inputs.sh" ]; then
  "${HAM_NODE_BIN:-node}" "$HAM_CLOSE_ROOT/bin/hammer-terminal-audit.mjs" dispatch-inputs-missing || true
  echo 'hammer-close: dispatch-inputs-missing: initialize inputs.sh (Appendix A) in the plan directory first' >&2
  exit 1
fi
# shellcheck disable=SC1091
source "$HAM_CLOSE_PLAN_DIR/inputs.sh" || exit 1
# Every helper resolves from this checkout by absolute path, never from PATH.
if [ "$(cd "${HAM_ROOT_DIR:-/nonexistent}" 2>/dev/null && pwd -P)" != "$HAM_CLOSE_ROOT" ] \
  || [ "$(cd "${HAM_RUN_DIR:-/nonexistent}" 2>/dev/null && pwd -P)" != "$HAM_CLOSE_PLAN_DIR" ]; then
  echo 'hammer-close: dispatch-inputs-missing: inputs.sh names another checkout or run directory' >&2
  exit 1
fi
"$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-close-plan.mjs" check "$HAM_CLOSE_PLAN" || exit $?
ham_close_check_validation() {
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-validate.mjs" --check-deferred
}
ham_close_deferred_status=0
ham_close_check_validation || ham_close_deferred_status=$?
case "$ham_close_deferred_status" in
  0) ;;
  1) printf 'HAM close result: {"status":1,"outcome":"validation-failed"}\n'; exit 1 ;;
  75) printf 'HAM close result: {"status":75,"outcome":"canonical-validation-deferred"}\n'; exit 75 ;;
  *) printf 'HAM close: validation preflight exited with status %s\n' "$ham_close_deferred_status" >&2
     printf 'HAM close result: {"status":%s,"outcome":"validation-preflight-failed"}\n' "$ham_close_deferred_status"
     exit "$ham_close_deferred_status" ;;
esac
"$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-controller.mjs" resolve-environment || exit $?
ham_close_round=1
while :; do
  ham_close_retry_status=
  rm -f "$HAM_RUN_DIR/close-result.json"
  "$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-controller.mjs" run \
    "$HAM_CLOSE_ROOT/bin/hammer-close-controller.sh" "$HAM_CLOSE_PLAN"
  ham_close_status=$?
  # MRQ-20: inconclusive validation may stop the whole controller round. If its
  # UNKNOWN receipt defers to exact-head CI, one fresh round reuses that receipt
  # (no second battery) and continues to the CI-gated predicate and merge.
  ham_close_head=$(git rev-parse --verify 'HEAD^{commit}' 2>/dev/null) || ham_close_head=
  if [ "$ham_close_round" -eq 1 ] && [ -n "$ham_close_head" ] \
    && [ -f "$HAM_RUN_DIR/validation-deferred-$ham_close_head.json" ]; then
    case "$ham_close_status" in
      75|124|125|137|143)
        if [ ! -f "$HAM_RUN_DIR/close-result.json" ] \
          || jq -e '.stage == "local-validation" and
            (.outcome == "canonical-validation-deferred" or .outcome == "harness-fault:socket-path")' \
            "$HAM_RUN_DIR/close-result.json" >/dev/null; then
          ham_close_retry_status=0
          HAM_CLOSE_VALIDATION_HEAD="$ham_close_head" ham_close_check_validation || ham_close_retry_status=$?
          case "$ham_close_retry_status" in
            0) ham_close_round=2; continue ;;
            1) ham_close_status=1; rm -f "$HAM_RUN_DIR/close-result.json" ;;
          esac
        fi ;;
    esac
  fi
  break
done
if [ -f "$HAM_RUN_DIR/close-result.json" ]; then
  printf 'HAM close result: '
  cat "$HAM_RUN_DIR/close-result.json"
else
  # Teardown can stop the controller shell before it writes close-result.json.
  ham_close_outcome=controller-shell-ended
  if [ -z "$ham_close_retry_status" ]; then
    ham_close_retry_status=0
    ham_close_check_validation || ham_close_retry_status=$?
  fi
  case "$ham_close_retry_status" in
    1) ham_close_outcome=validation-failed; ham_close_status=1 ;;
    75) ham_close_outcome=canonical-validation-deferred ;;
  esac
  printf 'HAM close result: {"status":%s,"outcome":"%s"}\n' "$ham_close_status" "$ham_close_outcome"
fi
# The controller has drained. Scratch can already be gone after lease settlement.
# A delivery failure leaves the controller's merge outcome and exit status intact.
if [ "$ham_close_status" -eq 0 ] && [ "${HAM_FINALIZATION_EXECUTOR:-}" = queue-v2 ]; then
  # MRQ-21: nothing merged in this run; the queue executor owns the merge.
  echo 'HAM queue handoff admitted: no closing comment; end the run.'
elif [ "$ham_close_status" -eq 0 ]; then
  if ham_close_comment=$("$HAM_NODE_BIN" "$HAM_CLOSE_ROOT/bin/hammer-closing-comment.mjs" \
    "$HAM_REPO" "$HAM_PR_NUMBER" "$HAM_HQ_ROOT"); then
    printf 'HAM closing comment: %s\n' "$ham_close_comment"
  else
    echo 'HAM closing comment: unconfirmed; run the standalone closing-comment command' >&2
  fi
fi
exit "$ham_close_status"
