#!/usr/bin/env bash
# HAMCONTROLLERSCRIPT-01: the merge-agent's shipped rebase/validation/merge
# controller. The prompt used to make the model transcribe this sequence; now
# it only runs:
#
#   node <root>/bin/hammer-controller.mjs run <root>/bin/merge-agent-close-controller.sh \
#     --repo OWNER/REPO --base BRANCH --pr N --commands "$HAM_RUN_DIR/close-commands.json"
#
# Parameterized only by data: the arguments above and the commands file
# (bin/close-commands.mjs). It never reads a terminal or stdin. Safety
# semantics are unchanged: the blocking merge lease is acquired for this
# shell's pid and released by the EXIT trap on every path after acquisition;
# protective predecessors and the CI-cost check refuse merge; the merge is
# `--match-head-commit` on the validated head and never `--admin`, with the
# sanitized subject/body from bin/merge-commit-body.mjs (MERGEAGENTBODY-01).
set -euo pipefail
exec 0</dev/null

MERGE_CLOSE_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck disable=SC1091
source "$MERGE_CLOSE_ROOT/bin/hammer-node-runtime.sh"
MERGE_NODE="$HAM_NODE_BIN"
CONTROLLER_HELPER="$MERGE_CLOSE_ROOT/bin/hammer-controller.mjs"
MERGE_LEASE_HELPER="$MERGE_CLOSE_ROOT/bin/merge-lease.mjs"
VALIDATION_HELPER="$MERGE_CLOSE_ROOT/bin/hammer-validate.mjs"
CI_COST_CHECKER="$MERGE_CLOSE_ROOT/bin/ci-cost-check.mjs"
MERGE_COMMIT_BODY_HELPER="$MERGE_CLOSE_ROOT/bin/merge-commit-body.mjs"

merge_close_usage() {
  echo 'usage: merge-agent-close-controller.sh --repo OWNER/REPO --base BRANCH --pr N --commands FILE' >&2
  exit 64
}
MERGE_REPO='' MERGE_BASE='' MERGE_PR='' MERGE_COMMANDS_FILE=''
while [ "$#" -gt 0 ]; do
  [ "$#" -ge 2 ] || merge_close_usage
  case "$1" in
    --repo) MERGE_REPO="$2" ;;
    --base) MERGE_BASE="$2" ;;
    --pr) MERGE_PR="$2" ;;
    --commands) MERGE_COMMANDS_FILE="$2" ;;
    *) merge_close_usage ;;
  esac
  shift 2
done
[[ "$MERGE_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || merge_close_usage
[[ "$MERGE_PR" =~ ^[1-9][0-9]*$ ]] || merge_close_usage
[ -n "$MERGE_BASE" ] && [ -n "$MERGE_COMMANDS_FILE" ] || merge_close_usage
[ -n "${HAM_RUN_DIR:-}" ] && [ -d "$HAM_RUN_DIR" ] || { echo 'merge close: export HAM_RUN_DIR first' >&2; exit 64; }
[ ! -e "$HAM_RUN_DIR/close-result.json" ] || rm -f "$HAM_RUN_DIR/close-result.json"
# Capture custody scope alongside the existing validation-plan read. The
# controller re-reads config before writes. An empty scope skips the HQ policy
# subprocess and push-URL lookup.
# JSON null carries unknown custody through the push and merge checks.
MERGE_CLOSE_INPUT=$("$MERGE_NODE" --input-type=module - "$MERGE_CLOSE_ROOT" "$MERGE_COMMANDS_FILE" <<'NODE'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [, , root, commands] = process.argv;
const { parseCloseCommands, renderCloseCommands } = await import(pathToFileURL(`${root}/bin/close-commands.mjs`));
const { factoryCustodyExclusions } = await import(pathToFileURL(`${root}/src/factory-custody.mjs`));
try {
  const plan = renderCloseCommands(parseCloseCommands(readFileSync(commands, 'utf8')));
  let inherited;
  if (process.env.MERGE_CUSTODY_SCOPE) {
    inherited = null;
    try {
      const scope = JSON.parse(process.env.MERGE_CUSTODY_SCOPE);
      if (Array.isArray(scope)) inherited = scope;
    } catch { /* Malformed inherited scope is unknown. */ }
  }
  process.stdout.write(`${JSON.stringify(factoryCustodyExclusions(process.env, inherited))}\n${plan}`);
} catch (error) {
  console.error(`close-commands-invalid: ${error.code === 'ENOENT' ? 'commands file is missing' : error.message}`);
  process.exitCode = 65;
}
NODE
)
MERGE_CUSTODY_SCOPE=${MERGE_CLOSE_INPUT%%$'\n'*}
MERGE_VALIDATIONS=${MERGE_CLOSE_INPUT#*$'\n'}
if [ -n "$MERGE_VALIDATIONS" ] && [ -z "${HAM_VALIDATION_SLOT:-}" ]; then
  export MERGE_CUSTODY_SCOPE
  ham_exec_with_validation_slot "$MERGE_CLOSE_ROOT" "$BASH" "${BASH_SOURCE[0]}" \
    --repo "$MERGE_REPO" --base "$MERGE_BASE" --pr "$MERGE_PR" --commands "$MERGE_COMMANDS_FILE"
fi
require_merge_custody() {
  local pr="${2:-}" head="$MERGE_SOURCE_HEAD"
  [ -z "$pr" ] || head="$POST_REMEDIATION_SHA"
  MERGE_CUSTODY_SCOPE=$("$MERGE_NODE" --input-type=module - "$MERGE_CLOSE_ROOT" "$1" "$MERGE_CUSTODY_SCOPE" "$pr" "$head" <<'NODE'
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [, , root, target, scope, pr, head] = process.argv;
if (pr) {
  const { externalContributionBlockReason } = await import(pathToFileURL(`${root}/src/watcher-title-guardrails.mjs`));
  const reason = await externalContributionBlockReason(target, pr);
  if (reason) {
    console.error(`merge close: ${reason}`);
    process.exit(75);
  }
}
const { FACTORY_CUSTODY_HOLD, factoryCustodyExclusions, factoryCustodyHold } =
  await import(pathToFileURL(`${root}/src/factory-custody.mjs`));
const exclusions = factoryCustodyExclusions(process.env, JSON.parse(scope));
const hold = await factoryCustodyHold(target, 'merge-close-controller', { exclusions });
if (hold) {
  process.exitCode = 75;
  const { writeFileAtomic } = await import(pathToFileURL(`${root}/src/atomic-write.mjs`));
  writeFileAtomic(join(process.env.HAM_RUN_DIR, 'close-result.json'), JSON.stringify({
    schemaVersion: 1, status: 75, outcome: FACTORY_CUSTODY_HOLD,
    stage: pr ? 'merge' : 'push', postRemediationSha: head, factoryCustody: JSON.parse(hold),
  }), { mode: 0o600 });
}
process.stdout.write(JSON.stringify(exclusions));
NODE
  )
}

MERGE_PR_STATE_JSON=$(mktemp "$HAM_RUN_DIR/merge-pr-state.XXXXXX")
MERGE_LEASE_JSON="$HAM_RUN_DIR/merge-lease-acquire.json"
MERGE_REVALIDATION_JSON=$(mktemp "$HAM_RUN_DIR/merge-revalidation.XXXXXX")
MERGE_PR_MESSAGE_JSON=$(mktemp "$HAM_RUN_DIR/merge-pr-message.XXXXXX")
MERGE_LEASE_ID=""
cleanup_merge_lease() {
  status=$?
  if [ -n "${MERGE_LEASE_ID:-}" ] && [ "${HAM_CONTROLLER_CANCELLED:-0}" -eq 0 ] && "$MERGE_NODE" "$CONTROLLER_HELPER" assert-owner; then
    "$MERGE_NODE" "$MERGE_LEASE_HELPER" release --repo "$MERGE_REPO" --base "$MERGE_BASE" --pr "$MERGE_PR" --lease-id "$MERGE_LEASE_ID" || true
  fi
  rm -f "$MERGE_REVALIDATION_JSON" "$MERGE_PR_STATE_JSON" "$MERGE_PR_MESSAGE_JSON"
  exit "$status"
}
trap cleanup_merge_lease EXIT

gh pr view "$MERGE_PR" --repo "$MERGE_REPO" --json headRefName,headRefOid,body > "$MERGE_PR_STATE_JSON"
MERGE_HEAD_REF=$(jq -er '.headRefName | strings | select(length > 0)' "$MERGE_PR_STATE_JSON")
MERGE_SOURCE_HEAD=$(jq -er '.headRefOid | strings | select(test("^[0-9a-f]{40}$"))' "$MERGE_PR_STATE_JSON")
git check-ref-format "refs/heads/$MERGE_HEAD_REF"
POST_REMEDIATION_SHA=$(git rev-parse HEAD)
MERGE_GATE_ATTEMPT_HEAD="$POST_REMEDIATION_SHA"

set +e
"$MERGE_NODE" "$CONTROLLER_HELPER" assert-owner || exit 125
"$MERGE_NODE" "$MERGE_LEASE_HELPER" acquire --repo "$MERGE_REPO" --base "$MERGE_BASE" --pr "$MERGE_PR" --head "$MERGE_GATE_ATTEMPT_HEAD" --pr-state-file "$MERGE_PR_STATE_JSON" --owner-pid "$$" --wait 300 > "$MERGE_LEASE_JSON"
MERGE_LEASE_EXIT=$?
set -e
if [ "$MERGE_LEASE_EXIT" -eq 70 ] && jq -e '.parked == true' "$MERGE_LEASE_JSON" >/dev/null; then
  PARK_REASON=$(jq -r '.reason // "merge-gate-parked"' "$MERGE_LEASE_JSON")
  echo "merge gate parked PR: $PARK_REASON" >&2
  # Stop merge attempts and park/escalate with the emitted reason.
  exit 70
fi
if [ "$MERGE_LEASE_EXIT" -ne 0 ]; then
  exit "$MERGE_LEASE_EXIT"
fi
MERGE_LEASE_ID=$(jq -r '.leaseId' "$MERGE_LEASE_JSON")

# While holding the lease, rebase onto the latest base and validate the exact rebased head.
# If rebase or validation fails, exit non-zero here; the EXIT trap releases the lease.
git fetch --prune origin "$MERGE_BASE" "$MERGE_HEAD_REF"
if ! git merge-base --is-ancestor "$MERGE_SOURCE_HEAD" "$POST_REMEDIATION_SHA"; then
  echo 'merge close: source-publication-refused; local head does not contain the captured PR head' >&2
  exit 20
fi
VALIDATION_BASE=$(git rev-parse --verify "origin/$MERGE_BASE^{commit}")
# GENCONFLICT-01: registered committed outputs are regenerated per replayed commit.
# Failure aborts the rebase and removes this worktree; stop on nonzero status.
hq generated-conflicts rebase --worktree "$PWD" --onto "$VALIDATION_BASE"
# The project validation for this PR, from the commands file, against the
# rebased head. Each validator is a direct child of this shell; any timeout,
# cancellation or failure exits nonzero through the lease-release trap.
while IFS= read -r merge_validation; do
  [ -n "$merge_validation" ] || continue
  eval "set -- $merge_validation"
  "$MERGE_NODE" "$VALIDATION_HELPER" "$@"
done <<EOF_MERGE_VALIDATIONS
$MERGE_VALIDATIONS
EOF_MERGE_VALIDATIONS
if [ "${HAM_VALIDATION_SLOT_FD:-}" = 9 ]; then
  exec 9>&-
fi
unset HAM_VALIDATION_SLOT HAM_VALIDATION_SLOT_FD HAM_VALIDATION_SLOT_ID
git fetch --prune origin "$MERGE_BASE"
CURRENT_BASE=$(git rev-parse --verify "origin/$MERGE_BASE^{commit}")
POST_REMEDIATION_SHA=$(git rev-parse HEAD)
require_merge_custody "$MERGE_REPO"
if [ "$MERGE_CUSTODY_SCOPE" != '[]' ]; then
  if ! MERGE_PUSH_URLS=$(git remote get-url --push --all origin) || [ -z "$MERGE_PUSH_URLS" ]; then
    echo 'merge close: factory custody push destination is ambiguous' >&2
    require_merge_custody ''
    exit 75
  fi
  while IFS= read -r merge_url; do
    require_merge_custody "$merge_url"
  done <<< "$MERGE_PUSH_URLS"
fi
git push --force-with-lease="refs/heads/$MERGE_HEAD_REF:$MERGE_SOURCE_HEAD" origin "$POST_REMEDIATION_SHA:refs/heads/$MERGE_HEAD_REF"

set +e
"$MERGE_NODE" "$MERGE_LEASE_HELPER" needs-revalidation --repo-path "$PWD" --base "$MERGE_BASE" --validation-base "$VALIDATION_BASE" --current-base "$CURRENT_BASE" --changed-files-from "$POST_REMEDIATION_SHA" > "$MERGE_REVALIDATION_JSON"
MERGE_REVALIDATION_EXIT=$?
set -e
if [ "$MERGE_REVALIDATION_EXIT" -ne 0 ]; then
  echo "merge revalidation failed; escalate instead of retrying the same invocation" >&2
  exit "$MERGE_REVALIDATION_EXIT"
fi
if ! jq -e '.needsRevalidation == false' "$MERGE_REVALIDATION_JSON" >/dev/null; then
  if ! jq -e '.needsRevalidation == true' "$MERGE_REVALIDATION_JSON" >/dev/null; then
    echo "merge revalidation returned an unrecognized decision; escalate" >&2
    exit 64
  fi
  # Base moved with overlapping risk; restart rebase/validation under a fresh lease.
  exit 75
fi

if ! PROTECTIVE_PREDECESSORS=$(gh pr view "$MERGE_PR" --repo "$MERGE_REPO" --json body --jq '.body // ""' | awk '/^[[:space:]]*Protects-Against-Unsafe-Merge-Until-PR[[:space:]]*:/ {print $0}'); then
  echo "protective predecessor body read failed; refusing merge" >&2
  exit 75
fi
if [ -n "$PROTECTIVE_PREDECESSORS" ]; then
  while IFS= read -r predecessor_line; do
    PROTECTOR_PR=$(printf "%s" "$predecessor_line" | sed -nE 's/^[[:space:]]*Protects-Against-Unsafe-Merge-Until-PR[[:space:]]*:[[:space:]]*#?([1-9][0-9]*)[[:space:]]*$/\1/p')
    if [ -z "$PROTECTOR_PR" ]; then
      echo "malformed protective predecessor trailer; refusing merge" >&2
      exit 75
    fi
    if [ "$PROTECTOR_PR" = "$MERGE_PR" ]; then
      echo "protective predecessor declaration points at this PR; ignoring malformed self-reference" >&2
      continue
    fi
    if ! PROTECTOR_STATE=$(gh pr view "$PROTECTOR_PR" --repo "$MERGE_REPO" --json state --jq '.state // ""'); then
      echo "protective predecessor state unreadable for PR #$PROTECTOR_PR; refusing merge" >&2
      exit 75
    fi
    if [ -z "$PROTECTOR_STATE" ]; then
      echo "protective predecessor state unreadable for PR #$PROTECTOR_PR; refusing merge" >&2
      exit 75
    fi
    if [ "$PROTECTOR_STATE" = "OPEN" ]; then
      echo "protective predecessor PR #$PROTECTOR_PR is still open; refusing merge" >&2
      exit 75
    fi
  done <<EOF_PROTECTIVE_PREDECESSORS
$PROTECTIVE_PREDECESSORS
EOF_PROTECTIVE_PREDECESSORS
fi

"$MERGE_NODE" "$CI_COST_CHECKER" "$MERGE_REPO" "$MERGE_PR" "$POST_REMEDIATION_SHA"

# MERGEAGENTBODY-01: pass an explicit sanitized subject and body, as every other
# merge path does. Without them GitHub builds the squash message from the PR
# body, and a closing keyword written there as a cross-link ("Fixes #N") can
# close unrelated open work. Any read, sanitization or decode failure refuses
# the merge through the lease-release trap; there is no unsanitized fallback.
if ! gh pr view "$MERGE_PR" --repo "$MERGE_REPO" --json title,body > "$MERGE_PR_MESSAGE_JSON"; then
  echo 'merge close: commit-title-read-failed; refusing merge' >&2
  exit 75
fi
if ! MERGE_PR_TITLE=$(jq -er '.title // "" | strings' "$MERGE_PR_MESSAGE_JSON" 2>/dev/null); then
  echo 'merge close: commit-title-read-failed; refusing merge' >&2
  exit 75
fi
if [ -z "${MERGE_PR_TITLE//[[:space:]]/}" ]; then
  echo 'merge close: merge-title-missing; refusing merge' >&2
  exit 75
fi
if ! HAM_COMMIT_BODY_JSON=$(jq -j '.body // ""' "$MERGE_PR_MESSAGE_JSON" |
  HAM_PR_TITLE="$MERGE_PR_TITLE" HAM_AMA_TRAILERS='Closed-By: merge-agent' \
    "$MERGE_NODE" "$MERGE_COMMIT_BODY_HELPER" "$MERGE_REPO" "$MERGE_PR" "$POST_REMEDIATION_SHA"); then
  echo 'merge close: commit-body-sanitization-failed; refusing merge' >&2
  exit 64
fi
HAM_COMMIT_SUBJECT=$(printf '%s' "$HAM_COMMIT_BODY_JSON" | jq -er '.subject | strings | select(length > 0)') || {
  echo 'merge close: commit-subject-decode-failed; refusing merge' >&2
  exit 64
}
HAM_COMMIT_BODY=$(printf '%s' "$HAM_COMMIT_BODY_JSON" | jq -er '.text | strings') || {
  echo 'merge close: commit-body-decode-failed; refusing merge' >&2
  exit 64
}
require_merge_custody "$MERGE_REPO" "$MERGE_PR"
gh pr merge "$MERGE_PR" --repo "$MERGE_REPO" --squash --auto --match-head-commit "$POST_REMEDIATION_SHA" \
  --subject "$HAM_COMMIT_SUBJECT" --body "$HAM_COMMIT_BODY"
