// HAMCONTROLLERSCRIPT-01: the closer's controllers are shipped, tested scripts.
// The model writes only data and runs one command. These synthetic fixtures run
// the shipped scripts with no controlling terminal and a closed stdin, stub only
// the process boundary (node helpers, gh, git remote, hq) and record the order
// of lease, validation and merge side effects.
import test from 'node:test';
import { hammerBootstrapInputs } from './helpers/hammer-bootstrap-inputs.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runHelperStep } from '../bin/hammer-helper-step.mjs';
import { handoffExactHead } from '../bin/hammer-review-handoff.mjs';
import { amaAuditFilePath, readAmaAuditEntry } from '../src/ama/audit.mjs';
import { acquireAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { resolveHammerShellHelper, HAMMER_SERVICE_ROOT } from '../src/ama/hammer-shell-helper-command.mjs';
import { parseClosePlan } from '../bin/hammer-close-plan.mjs';
import { parseCloseCommands } from '../bin/close-commands.mjs';
import { buildMergeAgentPrompt, FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER } from '../src/merge-agent-prompt.mjs';
import { hammerQueueInputs } from '../src/finalization/hammer-queue-command.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';

const root = resolve(import.meta.dirname, '..');
const template = readFileSync(join(root, 'templates/hammer-prompt.md'), 'utf8');
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

function staticMirrorGh(responses, calls) {
  const routes = Object.entries(responses).flatMap(([path, response]) => {
    if (response === 'unauthorized') {
      return [`${shellQuote(path)}) printf '%s\\n' 'HTTP 401 Unauthorized' >&2; exit 1 ;;`];
    }
    if (!response || response === true) return [];
    return [`${shellQuote(path)}) response=${shellQuote(JSON.stringify(response))} ;;`];
  });
  return `#!/bin/sh
jq -cn '$ARGS.positional' --args -- "$@" >> ${shellQuote(calls)} || { echo 'fixture gh: jq argv capture failed' >&2; exit 97; }
case "\${2-}" in
  ${routes.join('\n  ')}
  *) exit 1 ;;
esac
[ "\${1-}" = api ] || exit 1
shift 2
for arg do
  if [ "$arg" = 'If-None-Match: "fixture"' ]; then
    printf 'HTTP/2.0 304 Not Modified\\n\\n'
    exit 1
  fi
done
printf 'HTTP/2.0 200 OK\\nETag: "fixture"\\n\\n%s\\n' "$response"
`;
}

// Run with no controlling terminal (new session) and file descriptor 0 closed.
function runDetached(script, args, env, cwd, timeoutMs = 20_000) {
  return new Promise(done => {
    const child = spawn('/bin/bash', ['-c', 'exec 0<&-; exec /bin/bash "$@"', 'fixture', script, ...args], {
      env, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }, timeoutMs);
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('close', status => { clearTimeout(timer); done({ status, stdout, stderr }); });
  });
}

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the static validation transport records exact argv and refuses invalid requests', t => {
  const dir = scratch(t, 'hammer-mirror-gh-');
  const executable = join(dir, 'gh');
  const calls = join(dir, 'calls');
  const path = "repos/fixture/repo/content/a'b?ref=abc";
  const response = { content: 'quote "\'\n' };
  writeFileSync(executable, staticMirrorGh({ [path]: response, '/private': 'unauthorized' }, calls), { mode: 0o755 });
  const argv = [
    ['api', path, '--header', 'line one\nline two'],
    ['api', path, '--header', 'If-None-Match: "fixture"'],
    ['api', '/private'],
    ['api', '/missing'],
    ['pr', path],
  ];
  const results = argv.map(args => spawnSync(executable, args, { encoding: 'utf8' }));
  assert.deepEqual(results.map(({ status, stdout, stderr }) => [status, stdout, stderr]), [
    [0, `HTTP/2.0 200 OK\nETag: "fixture"\n\n${JSON.stringify(response)}\n`, ''],
    [1, 'HTTP/2.0 304 Not Modified\n\n', ''],
    [1, '', 'HTTP 401 Unauthorized\n'],
    [1, '', ''],
    [1, '', ''],
  ]);
  assert.deepEqual(readFileSync(calls, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)), argv);
});

test('the static validation transport diagnoses missing or failing jq', t => {
  const dir = scratch(t, 'hammer-mirror-jq-');
  const executable = join(dir, 'gh');
  writeFileSync(executable, staticMirrorGh({ '/route': { ok: true } }, join(dir, 'calls')), { mode: 0o755 });
  for (const failing of [false, true]) {
    if (failing) writeFileSync(join(dir, 'jq'), '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    const result = spawnSync(executable, ['api', '/route'], {
      encoding: 'utf8', env: { ...process.env, PATH: dir },
    });
    assert.equal(result.status, 97);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /fixture gh: jq argv capture failed/);
  }
});

function gitRepo(dir, { submodule } = {}) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } }).trim();
  mkdirSync(dir, { recursive: true });
  git('init', '-q', '-b', 'main');
  if (submodule) {
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', submodule.dir, 'synthetic-module');
    git('-C', 'synthetic-module', 'checkout', '-q', submodule.reviewed);
    git('add', 'synthetic-module');
    git('config', 'submodule.synthetic-module.update', 'none');
  }
  writeFileSync(join(dir, 'example.txt'), 'reviewed\n');
  git('add', 'example.txt'); git('commit', '-qm', 'Synthetic reviewed head');
  if (submodule) {
    git('-C', 'synthetic-module', 'checkout', '-q', submodule.head);
    git('add', 'synthetic-module');
  }
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/example.mjs'), 'export const fixed = true;\n');
  git('add', 'src/example.mjs'); git('commit', '-qm', 'Synthetic remediation');
  const [reviewed, head] = git('rev-parse', 'HEAD^', 'HEAD').split('\n');
  return { reviewed, head };
}

// ---------------------------------------------------------------- hammer close

function hammerFixture(t, { liveHead, queue = false, repo = 'fixture/repo', submodule } = {}) {
  const dir = scratch(t, 'hamcontrollerscript-');
  const run = join(dir, 'run');
  const checkout = join(dir, 'checkout');
  const bin = join(dir, 'fake-bin');
  mkdirSync(run, { mode: 0o700 }); mkdirSync(bin);
  const shas = gitRepo(checkout, { submodule });
  const log = join(dir, 'events.log');
  const fakeNode = join(bin, 'node');
  writeFileSync(fakeNode, `#!/bin/bash
log() { printf '%s\\n' "$*" >> "$FIXTURE_LOG"; }
[ -t 0 ] && { log 'stdin-is-a-tty'; exit 90; }
path="$1"; shift
case "\${path##*/}" in
  hammer-helper-step.mjs)
    if [ "$2" = close-live-head ] && [ -n "\${FIXTURE_CLOSE_READ:-}" ]; then
      exec ${shellQuote(process.execPath)} "$path" "$@"
    fi
    mode="$1"; step="$2"; shift 4
    if [ "$step" = submodule-sync ]; then
      log "submodule-sync $(git rev-parse HEAD)"
    fi
    "$@"; status=$?
    exit "$status" ;;
  hammer-pr-read.mjs)
    if [ "\${3:-}" = --close-live-head ] && [ -n "\${FIXTURE_CLOSE_READ:-}" ]; then
      exec ${shellQuote(process.execPath)} "$path" "$@"
    fi
    log "pr-read $*"
    live="$FIXTURE_LIVE_HEAD"
    if [ -n "\${FIXTURE_REBASE_REMOTE:-}" ]; then live=$(git --git-dir="$FIXTURE_REBASE_REMOTE" rev-parse refs/heads/feature); fi
    if [ "$*" = 'fixture/repo 42 --json state,isDraft,headRefOid,baseRefName,headRefName' ] \
      && [ -n "\${FIXTURE_CONFLICT_LIVE_HEAD:-}" ]; then
      printf '{"state":"OPEN","isDraft":false,"headRefOid":"%s","baseRefName":"main","headRefName":"feature"}\\n' "$FIXTURE_CONFLICT_LIVE_HEAD"
      exit 0
    fi
    printf '{"headRefOid":"%s","baseRefName":"%s","mergeable":"%s"}\\n' "$live" "\${FIXTURE_BASE_BRANCH:-main}" "\${FIXTURE_MERGEABLE:-MERGEABLE}" ;;
  hammer-controller.mjs)
    case "$1" in
      assert-owner) log assert-owner ;;
      resolve-environment) [ -n "\${HAM_RUN_DIR:-}" ] || { log 'resolve-before-inputs'; exit 125; }; log resolve-environment ;;
      run) shift; ctl="$1"; shift; log "controller-run \${ctl##*/}"
        if [[ "\${FIXTURE_REAL_CONTROLLER:-}" = 1 || "\${FIXTURE_BASELINE_MODE:-}" = fail || "\${FIXTURE_BASELINE_MODE:-}" = timeout || "\${FIXTURE_BASELINE_MODE:-}" = controller-timeout ]]; then
          exec ${shellQuote(process.execPath)} --input-type=module -e ${shellQuote(`
            import { pathToFileURL } from 'node:url';
            const [root, script, ...args] = process.argv.slice(1);
            const { runHammerController } = await import(pathToFileURL(root + '/src/ama/hammer-controller.mjs'));
            const launchRequestId = process.env.HQ_LAUNCH_REQUEST_ID;
            process.exitCode = await runHammerController(script, args, {
              pollMs: 50,
              readDispatchFilesImpl: () => ({ ok: true, metadata: {
                launchRequestId, launchEnvironment: { dispatchReadsEnabled: false },
              } }),
              readLaunchImpl: async () => ({ ok: true, row: { launch_request_id: launchRequestId, status: 'running' } }),
              releaseImpl: () => ({ reason: 'no-acquisition-receipt' }),
            });
          `)} -- ${shellQuote(root)} "$ctl" "$@"
        fi
        if [ -n "\${FIXTURE_TIMEOUT_EXIT:-}" ]; then
          export HAM_CONTROLLER_RECORD="$HAM_RUN_DIR/controller-00000000-0000-0000-0000-000000000000.json"
          /bin/bash "$ctl" "$@" < /dev/null
          status=$?
          if [ -f "$HAM_CONTROLLER_RECORD" ] && [ ! -f "$HAM_RUN_DIR/controller-drained" ]; then
            [ ! -f "$HAM_RUN_DIR/close-result.json" ] || log premature-close-result
            jq '.state = "quiescent" | .drained = true' "$HAM_CONTROLLER_RECORD" > "$HAM_CONTROLLER_RECORD.tmp"
            mv "$HAM_CONTROLLER_RECORD.tmp" "$HAM_CONTROLLER_RECORD"
            : > "$HAM_RUN_DIR/controller-drained"
            log controller-drained
          fi
          exit "$status"
        fi
        exec /bin/bash -c 'IFS= read -r ready || true; source "$@"' hammer-controller "$ctl" "$@" < /dev/null ;;
    esac ;;
  hammer-validate.mjs)
    if [ "$1" != --check-deferred ] && [ ! -f "\${FIXTURE_TIMEOUT_ONCE:-/nonexistent}" ]; then log "validate $*"; fi
    if [ "$1" = --canonical ] && [ -n "\${FIXTURE_VALIDATE_GITLINK:-}" ]; then
      [ "$(git -C synthetic-module rev-parse HEAD)" = "$FIXTURE_VALIDATE_GITLINK" ] || exit 1
    fi
    if [ -n "\${FIXTURE_VALIDATION_REMOTE_HEAD:-}" ] && [ "$1" != --check-deferred ]; then
      printf '%s\\n' "\${HAM_CLOSE_VALIDATION_REMOTE_HEAD:-}" > "$FIXTURE_VALIDATION_REMOTE_HEAD"
    fi
    if [ "\${FIXTURE_BASELINE_MODE:-}" = controller-timeout ] && [ "$1" = --canonical ]; then
      exec ${shellQuote(process.execPath)} "$path" --nominal-timeout 2 "$@"
    fi
    if [ -n "\${FIXTURE_REPLAY_FAIL:-}" ] && [ "$1" = --canonical ] && [ -f "$HAM_RUN_DIR/conflict-repair-publish.env" ]; then
      head=$(git rev-parse HEAD)
      jq -cn --arg head "$head" '{schemaVersion:1,head:$head,validation:"unknown",reason:"absolute-timeout",localFailureObserved:true,publishable:false,ciAuthoritative:false}' > "$HAM_RUN_DIR/validation-deferred-$head.json"
      exit 1
    fi
    if [ -n "\${FIXTURE_NOMINAL_TIMEOUT:-}" ] && [ "$1" = --canonical ]; then
      exec ${shellQuote(process.execPath)} "$path" --nominal-timeout "$FIXTURE_NOMINAL_TIMEOUT" "$@"
    fi
    if [ "\${FIXTURE_REAL_VALIDATE:-0}" = 1 ]; then exec ${shellQuote(process.execPath)} "$path" "$@"; fi
    if [ "$1" = --check-deferred ]; then
      log "check-deferred \${HAM_CLOSE_VALIDATION_HEAD:-preflight}"
      if [ -n "\${FIXTURE_PREFLIGHT_EXIT:-}" ]; then exit "$FIXTURE_PREFLIGHT_EXIT"; fi
      if [ -n "\${FIXTURE_CHECK_DEFERRED_EXIT:-}" ] && ls "$HAM_RUN_DIR"/validation-deferred-*.json >/dev/null 2>&1; then
        exit "$FIXTURE_CHECK_DEFERRED_EXIT"
      fi
      exec ${shellQuote(process.execPath)} "$path" "$@"
    fi
    if [ -n "\${FIXTURE_TIMEOUT_ONCE:-}" ] && [ -f "$FIXTURE_TIMEOUT_ONCE" ]; then
      exec ${shellQuote(process.execPath)} "$path" "$@"
    fi
    # MRQ-20: a validator timeout stops the whole controller round once.
    if [ -n "\${FIXTURE_TIMEOUT_ONCE:-}" ] && [ ! -f "$FIXTURE_TIMEOUT_ONCE" ]; then
      : > "$FIXTURE_TIMEOUT_ONCE"; log validation-timeout
      head=$(git rev-parse HEAD)
      if [ -n "\${FIXTURE_REBASE_REMOTE:-}" ] || [ "\${FIXTURE_NORMAL_KILL:-0}" -eq 1 ] \
        || [ "\${FIXTURE_SOCKET_DEFERRAL:-0}" -eq 1 ]; then
        record=controller-00000000-0000-0000-0000-000000000000.json
        stop_reason=absolute-timeout controller_reason=validation-stopped
        if [ "\${FIXTURE_NORMAL_KILL:-0}" -eq 1 ]; then
          stop_reason="\${FIXTURE_SHELL_EXIT_REASON:-validation-killed}" controller_reason=shell-exited
        elif [ "\${FIXTURE_SOCKET_DEFERRAL:-0}" -eq 1 ]; then
          stop_reason=harness-fault:socket-path controller_reason=shell-exited
        fi
        jq -cn --arg head "$head" --arg record "$record" --arg ci "\${FIXTURE_DECLARED_CI:-false}" \
          --arg receipt "$HAM_CLOSE_VALIDATION_RECEIPT" --arg reason "$stop_reason" --arg source "$HAM_CLOSE_VALIDATION_REMOTE_HEAD" \
          '{schemaVersion:1,head:$head,validation:"unknown",reason:$reason,localFailureObserved:false, failure:{liveHead:$source},
            cleanCheckout:true,ciAuthoritative:($ci == "true"),controllerRecord:$record,localValidationReceipt:$receipt}' \
          > "$HAM_RUN_DIR/validation-deferred-$head.json"
        case "\${FIXTURE_VALIDATION_EVIDENCE:-unknown}" in
          failed) jq -cn --arg head "$head" '{head:$head,checks:[{name:"fixture regression",result:"fail",failure:{tests:["fixture regression"],outputTail:"expected checksum"}}]}' ;;
          socket) jq -cn --arg head "$head" '{head:$head,status:75,outcome:"harness-fault:socket-path",checks:[{name:"socket",result:"inconclusive",socketPathFault:true}]}' ;;
          *) jq -cn --arg head "$head" '{head:$head,selectedCheckCount:1,checks:[{name:"local",result:"pass"}]}' ;;
        esac > "$HAM_CLOSE_VALIDATION_RECEIPT"
        if [ "$stop_reason" = harness-fault:socket-path ]; then
          jq '. + {status:75,outcome:"harness-fault:socket-path"}' "$HAM_CLOSE_VALIDATION_RECEIPT" > "$HAM_CLOSE_VALIDATION_RECEIPT.tmp"
          mv "$HAM_CLOSE_VALIDATION_RECEIPT.tmp" "$HAM_CLOSE_VALIDATION_RECEIPT"
        fi
        state="\${FIXTURE_DRAIN_STATE:-quiescent}"
        if [ -n "\${FIXTURE_TIMEOUT_EXIT:-}" ]; then state=running; fi
        jq -cn --arg launch "$HQ_LAUNCH_REQUEST_ID" --arg state "$state" --arg reason "$controller_reason" \
          '{launchRequestId:$launch,state:$state,reason:$reason,drained:($state == "quiescent"),leaseCleanup:{released:true}}' \
          > "$HAM_RUN_DIR/$record"
      else
        printf '{"validation":"unknown","reason":"absolute-timeout"}' > "$HAM_RUN_DIR/validation-deferred-$head.json"
      fi
      if [ -n "\${FIXTURE_TIMEOUT_EXIT:-}" ]; then exit "$FIXTURE_TIMEOUT_EXIT"; fi
      kill -TERM "$PPID"; exit 124
    fi
    if [ -n "\${FIXTURE_VALIDATION_ARGV:-}" ]; then
      ${shellQuote(process.execPath)} -e 'require("node:fs").appendFileSync(process.env.FIXTURE_VALIDATION_ARGV, JSON.stringify(process.argv.slice(1)) + "\\n")' -- "$@"
    fi
    if [ -n "\${FIXTURE_VALIDATION_OUTCOME:-}" ]; then
      jq -cn --arg head "$HAM_CLOSE_VALIDATION_HEAD" --arg outcome "$FIXTURE_VALIDATION_OUTCOME" \
        --argjson status "$FIXTURE_VALIDATE_EXIT" \
        '{head:$head,status:$status,outcome:$outcome}' > "$HAM_CLOSE_VALIDATION_RECEIPT"
    fi
    exit "\${FIXTURE_VALIDATE_EXIT:-0}" ;;
  hammer-predicate-inputs.mjs) log predicate-inputs ;;
  hammer-public-identity.mjs)
    if [ -n "\${FIXTURE_IDENTITY_EXIT:-}" ]; then exit "$FIXTURE_IDENTITY_EXIT"; fi
    exec ${shellQuote(process.execPath)} "$path" "$@" ;;
  hammer-review-handoff.mjs) log "review-handoff $4 $5" ;;
  hammer-public-identity.mjs)
    if [ -n "\${FIXTURE_PUBLIC_IDENTITY_EXIT:-}" ]; then exit "$FIXTURE_PUBLIC_IDENTITY_EXIT"; fi
    exec ${shellQuote(process.execPath)} "$path" "$@" ;;
  hammer-queue-handoff.mjs)
    log "queue-handoff head=$POST_REMEDIATION_SHA audit=$HAM_PUBLISHED_AUDIT_HEAD gen=$HAM_QUEUE_ROUTE_GENERATION"
    printf '{"outcome":"%s"}\n' "\${FIXTURE_QUEUE_OUTCOME:-queue-handoff-admitted}" > "$HAM_RUN_DIR/queue-handoff.json"
    exit "\${FIXTURE_QUEUE_EXIT:-0}" ;;
  ama-check.mjs) log "ama-check reviewed=$(printf '%s' "$*" | sed -n 's/.*--reviewed-sha \\([0-9a-f]*\\).*/\\1/p')"; echo '{"eligible":true}' ;;
  hammer-terminal-audit.mjs)
    log "terminal-audit $*"
    if [ -n "\${FIXTURE_TERMINAL_AUDIT_EXIT:-}" ]; then exit "$FIXTURE_TERMINAL_AUDIT_EXIT"; fi
    if [ -n "\${FIXTURE_REBASE_REMOTE:-}" ]; then exec ${shellQuote(process.execPath)} "$path" "$@"; fi ;;
  *) exec ${shellQuote(process.execPath)} "$path" "$@" ;;
esac
`, { mode: 0o755 });
  // Synthetic phases keep the real lease contract: acquire in verify-head,
  // release through an EXIT trap and on every refusal, merge on the exact head.
  const phasePrelude = `log() { printf '%s\\n' "$*" >> "$FIXTURE_LOG"; }
ham_release_merge_lease() {
  if [ "\${HAM_MERGE_LEASE_HELD:-0}" = 1 ]; then log "release \${*:-holder} lease=$HAM_MERGE_LEASE_ID"; fi
  HAM_MERGE_LEASE_HELD=0; HAM_MERGE_LEASE_ID=''
  return 0
}
`;
  writeFileSync(join(run, 'hammer-verify-head.sh'), `${phasePrelude}
log "verify-head validated=\${HAM_LOCALLY_VALIDATED_HEAD:-none}"
HAM_MERGE_LEASE_HELD=1; HAM_MERGE_LEASE_ID=ml_fixture; log acquire
trap ham_release_merge_lease EXIT
export POST_REMEDIATION_SHA HAM_PRODUCED_HEAD
if [ -n "\${FIXTURE_ADVANCE_REBASE:-}" ] && [ -z "\${HAM_LOCALLY_VALIDATED_HEAD:-}" ]; then
  git -c user.name=Fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m 'Synthetic next head' || return 1
  git push -q "$FIXTURE_REBASE_REMOTE" HEAD:refs/heads/feature || return 1
fi
POST_REMEDIATION_SHA=$(git rev-parse HEAD); HAM_PRODUCED_HEAD="$POST_REMEDIATION_SHA"; HAM_CURRENT_BASE_SHA="$HAM_REVIEWED_SHA"
if [ "\${FIXTURE_VERIFY_EXIT:-0}" != 0 ]; then HAM_PHASE_OUTCOME=rebase-conflict; ham_release_merge_lease; return "$FIXTURE_VERIFY_EXIT"; fi
if [ -n "\${FIXTURE_NEEDS_REVALIDATION:-}" ] && [ -z "\${HAM_LOCALLY_VALIDATED_HEAD:-}" ]; then HAM_NEEDS_REVALIDATION=true; else HAM_NEEDS_REVALIDATION=false; fi
if [ "\${HAM_NEEDS_REVALIDATION:-false}" = true ] && [ "\${FIXTURE_UNSET_POST_SHA:-0}" = 1 ]; then unset POST_REMEDIATION_SHA; fi
HAM_PHASE_OUTCOME=verified
return 0
`);
  writeFileSync(join(run, 'hammer-publish.sh'), `${phasePrelude}
log "publish publication-only=\${HAM_COMMIT_PUBLICATION_ONLY:-0} held=\${HAM_MERGE_LEASE_HELD:-0} total=$HAM_AUDIT_REMEDIATED_TOTAL doc=$HAM_DOC_CURRENCY"
[ -s "$HAM_AUDIT_DETAILS_FILE" ] || return 1
if [ "\${HAM_COMMIT_PUBLICATION_ONLY:-0}" = 1 ]; then
  published_head=$(git rev-parse HEAD) || return 1
  if [ -n "\${FIXTURE_REBASE_REMOTE:-}" ]; then
    lease="$FIXTURE_LIVE_HEAD"
    if [ -n "\${HAM_CLOSE_REBASE_HEAD:-}" ]; then
      [ "$HAM_CLOSE_REBASE_HEAD" = "$published_head" ] || return 1
      lease=$(grep '^source=' "$HAM_RUN_DIR/conflict-repair-publish.env" | cut -d= -f2)
    fi
    git push -q --force-with-lease="refs/heads/feature:$lease" "$FIXTURE_REBASE_REMOTE" "$published_head:refs/heads/feature" || return 1
    printf '%s\n' "$published_head" >> "$FIXTURE_LOG.pushes"
  fi
  export HAM_PUSHED_HEAD="$published_head"
  if [ "\${FIXTURE_SCOPE_DISCLOSURE_FAIL:-0}" = 1 ]; then
    HAM_PHASE_OUTCOME=pushed-attestation-unavailable
    return 1
  fi
fi
if [ "\${HAM_COMMIT_PUBLICATION_ONLY:-0}" != 1 ]; then export HAM_AUDIT_COMMENT_BODY="HAM-Validated-Head: $POST_REMEDIATION_SHA" HAM_PUBLISHED_AUDIT_HEAD="$POST_REMEDIATION_SHA"; fi
HAM_PHASE_OUTCOME=published
return 0
`);
  writeFileSync(join(run, 'hammer-merge.sh'), `${phasePrelude}
if [ "\${1:-}" = --wait-ci-review ]; then
  log "required-ci head=$POST_REMEDIATION_SHA"
  HAM_PHASE_OUTCOME=required-checks-pending
  if [ "$POST_REMEDIATION_SHA" = "\${FIXTURE_GREEN_HEAD:-}" ]; then HAM_PHASE_OUTCOME=ci-settled; return 0; fi
  return 20
fi
if [ "\${1:-}" = --wait-ci ]; then
  log "wait-ci held=$HAM_MERGE_LEASE_HELD"
  if [ -n "\${FIXTURE_CI_REBASE_HEAD:-}" ]; then
    export HAM_PUSHED_HEAD="$FIXTURE_CI_REBASE_HEAD"
    HAM_PHASE_OUTCOME=rebased-head-sync-failed
    return 1
  fi
  if [ -n "\${FIXTURE_REBASE_REMOTE:-}" ]; then
    log "required-ci head=$POST_REMEDIATION_SHA"
    [ "$POST_REMEDIATION_SHA" = "$(git --git-dir="$FIXTURE_REBASE_REMOTE" rev-parse refs/heads/feature)" ] || return 1
    if [[ "\${FIXTURE_GREEN_HEAD:-}" != any && "$POST_REMEDIATION_SHA" != "\${FIXTURE_GREEN_HEAD:-}" ]]; then
      HAM_PHASE_OUTCOME=required-checks-pending
      return 75
    fi
  fi
  HAM_PHASE_OUTCOME=ci-wait-not-needed
  return 0
fi
[ "\${HAM_MERGE_LEASE_HELD:-0}" = 1 ] || { HAM_PHASE_OUTCOME=merge-lease-not-held; return 1; }
if [ "\${1:-}" = --history-read-abort ]; then
  log "history-read-abort $HAM_HISTORY_READ_ERROR"; HAM_PHASE_OUTCOME=history-read-failed:transient:http-502
  ham_release_merge_lease
  return 1
fi
log "merge-phase held=1 verdict=$(cat "$HAM_VERDICT_FILE")"
if [ -n "\${FIXTURE_LATE_CONFLICTS:-}" ]; then
  attempts=0
  if [ -f "$HAM_RUN_DIR/final-gate-rebases" ]; then read -r attempts < "$HAM_RUN_DIR/final-gate-rebases"; fi
  if [ "$attempts" -lt "$FIXTURE_LATE_CONFLICTS" ]; then
    ham_release_merge_lease --yield final-gate-conflict
    HAM_PHASE_OUTCOME=retry-final-gate-conflict
    return 20
  fi
fi
if [ -n "\${FIXTURE_MERGE_REFUSE:-}" ]; then HAM_PHASE_OUTCOME=predicate-not-eligible; ham_release_merge_lease; return 20; fi
log "gh pr merge --squash --match-head-commit $POST_REMEDIATION_SHA"
trap - EXIT; ham_release_merge_lease merged
HAM_PHASE_OUTCOME=merged
return 0
`);
  const values = { ROOT_DIR: root, RUN_DIR: run, HQ_ROOT: dir, REPO: repo, PR_NUMBER: '42',
    PR_URL: `https://github.com/${repo}/pull/42`, REVIEWED_SHA: shas.reviewed,
    TARGET_REMEDIATION_SHA: shas.reviewed, RISK_CLASS: 'low', MERGE_METHOD: 'squash', HQ_OWNER: 'fixture',
    AUDIT_PATH: join(run, 'audit.json'), REVIEWER: 'codex', AMA_TRAILERS_SHELL: "''",
    ...(queue ? { QUEUE_INPUTS: hammerQueueInputs({ routeGeneration: 3, handoffCommand: ['/fixture/queue-handoff'],
      workerId: 'hammer-fixture', workerClass: 'hammer' }) } : {}) };
  // The dispatched inputs.sh body rendered with synthetic values.
  writeFileSync(join(run, 'inputs.sh'), hammerBootstrapInputs(values));
  writeFileSync(join(run, 'base-head'), shas.reviewed);
  writeFileSync(join(run, 'audit-details.md'), '**Findings addressed**\n- Synthetic correction (blocking): src/example.mjs; fixed\n');
  writeFileSync(join(run, 'terminal-remediation.json'), JSON.stringify({ active: true, commit: {}, auditComment: {} }));
  const plan = { auditDetailsFile: 'audit-details.md', remediated: { total: 1, blocking: 1, nonBlocking: 0 },
    failingTestsFixed: 'suite already green', docCurrency: { status: 'not applicable', reason: 'src/example.mjs: no doc' },
    validationFiles: ['src/example.mjs'] };
  writeFileSync(join(run, 'close-plan.json'), JSON.stringify(plan));
  const env = {
    // A minimal PATH: helpers must resolve from the checkout, not from PATH.
    PATH: '/usr/bin:/bin', HOME: dir, HAM_NODE_BIN: fakeNode, FIXTURE_LOG: log,
    FIXTURE_LIVE_HEAD: liveHead === 'reviewed' ? shas.reviewed : shas.head,
    HQ_LAUNCH_REQUEST_ID: 'lrq_fixture', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const close = (extra = {}, planName = 'close-plan.json', timeoutMs) => runDetached(join(root, 'bin/hammer-close.sh'), [join(run, planName)],
    { ...env, ...extra }, checkout, timeoutMs).then(result => ({ ...result,
    closeResult: existsSync(join(run, 'close-result.json')) ? JSON.parse(readFileSync(join(run, 'close-result.json'), 'utf8')) : null }));
  return { dir, run, checkout, shas, env, events, close, plan, bin,
    auditIdentity: { repo: values.REPO, prNumber: Number(values.PR_NUMBER) } };
}

test('the shipped hammer close runs with no tty and closed stdin, holds the lease through merge and releases it', async t => {
  const f = hammerFixture(t);
  const result = await f.close();
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'merged');
  assert.equal(result.closeResult.status, 0);
  assert.match(result.stdout, /HAM close result: \{/);
  const events = f.events();
  assert.ok(!events.includes('stdin-is-a-tty'));
  assert.ok(!events.includes('resolve-before-inputs'));
  // Inputs first, then environment, then the controller; never the reverse.
  assert.deepEqual(events.slice(0, 3),
    ['check-deferred preflight', 'resolve-environment', 'controller-run hammer-close-controller.sh']);
  const order = ['assert-owner', 'acquire', 'publish publication-only=0 held=1 total=1 doc=not applicable',
    'wait-ci held=1', 'predicate-inputs', `ama-check reviewed=${f.shas.reviewed}`,
    'merge-phase held=1 verdict={"eligible":true}', `gh pr merge --squash --match-head-commit ${f.shas.head}`,
    'release merged lease=ml_fixture'];
  let at = -1;
  for (const event of order) {
    const next = events.indexOf(event, at + 1);
    assert.ok(next > at, `missing or out of order: ${event}\n${events.join('\n')}`);
    at = next;
  }
  assert.equal(events.filter(event => event.startsWith('release ')).length, 1);
  assert.ok(!events.some(event => event.startsWith('publish publication-only=1')), 'no publication when the PR has the head');
  assert.ok(!events.some(event => /--admin/.test(event)));
  assert.ok(!events.some(event => event.startsWith('queue-handoff')), 'MRQ-21: a legacy lane never hands off');
  // The claim was bound to the exact merged head by the real helper.
  assert.equal(JSON.parse(readFileSync(join(f.run, 'terminal-remediation.json'), 'utf8')).commit.sha, f.shas.head);
});

for (const [label, primaryStatus, workerStatus, stderrOnly, rateLimitHeader] of [
  ['primary success', 200, null],
  ['primary non-404 overrides stderr', 403, null],
  ['primary rate limit in response headers', 403, null, false, 'x-ratelimit-remaining: 0'],
  ['primary secondary rate limit in response headers', 403, null, false, 'retry-after: 60'],
  ['fallback success', 404, 200],
  ['fallback failure', 404, 404],
  ['fallback credential refusal', 404, 403],
  ['fallback rate limit in response headers', 404, 403, false, 'x-ratelimit-remaining: 0'],
  ['fallback secondary rate limit in response headers', 404, 403, false, 'retry-after: 60'],
  ['fallback from multiline stderr', 404, 200, true],
]) {
  test(`close live-head route records ${label}`, async t => {
    const f = hammerFixture(t, { repo: 'fixture/private' });
    const calls = join(f.dir, 'live-head-calls');
    writeFileSync(join(f.bin, 'gh'), `#!/bin/sh
[ "$1 $2" = 'api repos/fixture/private/pulls/42' ] || exit 97
case "$GH_TOKEN $#" in
  'synthetic-hammer 3')
    echo hammer >> ${shellQuote(calls)}
    status=${primaryStatus}
    ${stderrOnly ? "echo 'fixture gh diagnostic' >&2" : `printf 'HTTP/2 %s\\n' "$status"; ${rateLimitHeader && workerStatus === null ? `printf '%s\\n' ${shellQuote(rateLimitHeader)}; ` : ''}printf '\\n'`} ;;
  'synthetic-worker 3')
    [ "$3" = '-i' ] || exit 99
    echo worker >> ${shellQuote(calls)}
    status=${workerStatus ?? 97}
    printf 'HTTP/2 %s\\n' "$status"
    ${rateLimitHeader ? `printf '%s\\n' ${shellQuote(rateLimitHeader)}` : ''}
    printf '\\n' ;;
  *) exit 98 ;;
esac
if [ "$status" = 200 ]; then
  printf '{"head":{"sha":"%s"},"base":{"ref":"main"},"mergeable":true}\\n' "$FIXTURE_LIVE_HEAD"
  exit 0
fi
if [ "$GH_TOKEN" = 'synthetic-worker' ]; then
  printf 'gh: request refused (HTTP %s)\\n' "$status" >&2
else
  echo 'gh: Not Found (HTTP 404)' >&2
fi
exit 1
`, { mode: 0o755 });
    const result = await f.close({
      PATH: `${f.bin}:/usr/bin:/bin`, FIXTURE_CLOSE_READ: '1',
      ADVERSARIAL_DISPATCH_READS_ENABLED: '1', GH_TOKEN: 'synthetic-worker',
      HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer', HAMMER_LACEY_GH_TOKEN_EXPIRES_AT: '2099-01-01T00:00:00Z',
      GHO_API_CALL_LOG_DISABLE: '1', GHO_RATE_LIMIT_SHARED_STATE_PATH: join(f.dir, 'budget.json'),
    });
    const route = workerStatus === null ? 'github-rest-hammer-reader' : 'github-rest-worker-credential';
    const success = (workerStatus ?? primaryStatus) === 200;
    assert.equal(result.status, success ? 0 : 1, result.stderr);
    assert.equal(result.closeResult.liveHeadReadRoute, route);
    const credentialReason = `live-head-${workerStatus === null ? 'hammer' : 'worker'}-credential-${workerStatus ?? primaryStatus}`;
    assert.equal(result.closeResult.outcome, success ? 'merged' : rateLimitHeader ? 'starting-pr-state-unavailable' : credentialReason);
    assert.equal(readFileSync(calls, 'utf8'), workerStatus === null ? 'hammer\n' : 'hammer\nworker\n');
    if (!success) {
      const helperReason = rateLimitHeader ? 'close-live-head-failed' : credentialReason;
      assert.ok(result.stderr.includes(`HAM helper failure reason=${helperReason} route=${route}`), result.stderr);
      if (!rateLimitHeader) {
        const audit = readAmaAuditEntry(f.dir, f.auditIdentity.repo, f.auditIdentity.prNumber, f.shas.reviewed);
        assert.equal(audit?.attempts?.find(attempt => attempt.launchRequestId === 'lrq_fixture')?.reason, credentialReason);
      }
      assert.equal(result.closeResult.stage, 'live-head-read');
      assert.ok(!f.events().includes('acquire'));
    }
  });
}

test('a closer with only deferred findings merges the reviewed head without publishing a commit', async t => {
  const f = hammerFixture(t, { liveHead: 'reviewed' });
  const git = (...args) => execFileSync('git', args, { cwd: f.checkout, env: f.env, encoding: 'utf8' }).trim();
  git('checkout', '-q', '--detach', f.shas.reviewed);
  writeFileSync(join(f.run, 'audit-details.md'), '**Findings addressed**\n- Synthetic simplification (non-blocking): deferred to the findings batch\n');
  writeFileSync(join(f.run, 'close-plan.json'), JSON.stringify({
    ...f.plan, remediated: { total: 0, blocking: 0, nonBlocking: 0 }, validationFiles: [],
  }));

  const result = await f.close();
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'merged');
  assert.equal(git('rev-parse', 'HEAD'), f.shas.reviewed);
  const events = f.events();
  assert.ok(events.includes('publish publication-only=0 held=1 total=0 doc=not applicable'));
  assert.ok(!events.some(event => event.startsWith('publish publication-only=1')));
  assert.ok(events.includes(`gh pr merge --squash --match-head-commit ${f.shas.reviewed}`));
  assert.equal(JSON.parse(readFileSync(join(f.run, 'terminal-remediation.json'), 'utf8')).commit.sha, f.shas.reviewed);
});

test('MRQ-21: a queue-v2 lane hands off the published head and never waits CI, runs the predicate or merges', async t => {
  const f = hammerFixture(t, { queue: true });
  const result = await f.close();
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'queue-handoff-admitted');
  assert.equal(result.closeResult.stage, 'queue-handoff');
  assert.equal(result.closeResult.postRemediationSha, f.shas.head);
  assert.match(result.stdout, /HAM queue handoff admitted: no closing comment/);
  const events = f.events();
  const order = ['acquire', 'publish publication-only=0 held=1 total=1 doc=not applicable',
    `queue-handoff head=${f.shas.head} audit=${f.shas.head} gen=3`, 'release holder lease=ml_fixture'];
  let at = -1;
  for (const event of order) {
    const next = events.indexOf(event, at + 1);
    assert.ok(next > at, `missing or out of order: ${event}\n${events.join('\n')}`);
    at = next;
  }
  for (const after of ['wait-ci', 'predicate-inputs', 'ama-check', 'merge-phase', 'gh pr merge']) {
    assert.ok(!events.some(event => event.startsWith(after)), `${after} ran on a queue-v2 lane\n${events.join('\n')}`);
  }
  assert.equal(events.filter(event => event.startsWith('release ')).length, 1);
});

test('MRQ-21: an unconfirmed or world-ended handoff stops without merge and releases the lease', async t => {
  for (const [exit, outcome] of [[75, 'queue-handoff-unadmitted'], [20, 'head-changed']]) {
    const f = hammerFixture(t, { queue: true });
    const result = await f.close({ FIXTURE_QUEUE_EXIT: String(exit), FIXTURE_QUEUE_OUTCOME: outcome });
    assert.equal(result.status, exit, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.closeResult.outcome, outcome);
    const events = f.events();
    assert.ok(!events.some(event => /^(wait-ci|ama-check|merge-phase|gh pr merge)/.test(event)), events.join('\n'));
    assert.equal(events.filter(event => event.startsWith('release ')).length, 1);
    assert.doesNotMatch(result.stdout, /no closing comment/);
  }
  // A zero exit without a durable admitted outcome is never success.
  const f = hammerFixture(t, { queue: true });
  const result = await f.close({ FIXTURE_QUEUE_OUTCOME: 'something-else' });
  assert.equal(result.status, 75);
  assert.equal(result.closeResult.outcome, 'something-else');
});

test('a local commit the PR lacks is validated once, published, and handed off for review', async t => {
  const f = hammerFixture(t, { liveHead: 'reviewed' });
  const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1' });
  assert.equal(result.status, 20, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  const events = f.events();
  assert.deepEqual(events.filter(event => /^(validate |publish |review-handoff |verify-head |acquire$|release )/.test(event)), [
    'validate --canonical -- src/example.mjs',
    'publish publication-only=1 held=0 total=1 doc=not applicable',
    `review-handoff ${f.shas.head} --exact-head`,
  ], events.join('\n'));
});

function gitlinkPublicationFixture(t, { mode = 'repair', inspect = false, moveGitlink = false, advanceRemote = false } = {}) {
  const receipt = { path: 'synthetic-module' };
  const receiptLine = `printf '%s\\n' ${shellQuote(JSON.stringify(receipt))}`;
  const helperBodies = {
    repair: `${moveGitlink ? `base_gitlink=$(git rev-parse "$fixture_base:synthetic-module") || exit 93
git update-index --cacheinfo "160000,$base_gitlink,synthetic-module" || exit 93
` : ''}git -c user.name=Fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m 'Synthetic gitlink repair' || exit 92
${receiptLine}`,
    inspect: receiptLine,
    empty: 'exit 0',
    failure: 'exit 42',
  };
  assert.ok(Object.hasOwn(helperBodies, mode), `Unknown gitlink helper fixture mode: ${mode}`);

  const moduleDir = moveGitlink ? scratch(t, 'hamcontroller-submodule-') : null;
  const submodule = moduleDir ? { dir: moduleDir, ...gitRepo(moduleDir) } : undefined;
  const f = hammerFixture(t, { liveHead: inspect ? undefined : 'reviewed', repo: 'fixture/Agent-OS', submodule });
  const remote = join(f.dir, 'remote.git');
  const git = (...args) => execFileSync('git', args, { cwd: f.checkout, env: f.env, encoding: 'utf8' }).trim();
  const base = git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit-tree', `${f.shas.reviewed}^{tree}`, '-p', f.shas.reviewed, '-m', 'Synthetic current base');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', `${base}:refs/heads/trunk`, `${f.env.FIXTURE_LIVE_HEAD}:refs/heads/feature`);
  let advancedHead;
  if (advanceRemote) {
    advancedHead = git(`--git-dir=${remote}`, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit-tree', `${f.shas.reviewed}^{tree}`, '-p', f.shas.reviewed, '-m', 'Synthetic remote advance');
    git(`--git-dir=${remote}`, 'update-ref', 'refs/heads/feature', advancedHead);
  }
  appendFileSync(join(f.run, 'inputs.sh'), '\nham_bounded_git_sync() { git fetch --no-tags origin "$@"; }\n');

  const deploy = join(f.dir, 'deployment');
  const helperDir = join(deploy, 'modules/worker-pool/lib/python/cwp_dispatch');
  mkdirSync(helperDir, { recursive: true });
  const helper = join(helperDir, 'gitlink_repair.py');
  writeFileSync(helper, '');
  const python = join(f.bin, 'fixture-python');
  const helperFlag = inspect ? '--inspect' : `--expect-head ${f.shas.head}`;
  // Only stub the gitlink helper. The same Python pin runs the admission shim.
  writeFileSync(python, `#!/bin/sh
if [ "$1" = -I ] && [ "$2" = ${shellQuote(join(root, 'bin', 'hammer-validation-slot.py'))} ]; then
  exec python3 "$@"
fi
[ "$#" -eq ${inspect ? 4 : 5} ] && [ "$1" = -IB ] && [ "$2" = ${shellQuote(helper)} ] &&
  [ "$3" = ${base} ] || exit 91
fixture_base="$3"
shift 3
[ "$*" = ${shellQuote(helperFlag)} ] || exit 91
printf 'gitlink-helper %s\\n' "$*" >> "$FIXTURE_LOG"
${helperBodies[mode]}
`, { mode: 0o755 });
  if (!inspect) {
    writeFileSync(join(f.run, 'hammer-publish.sh'), `
[ "$HAM_COMMIT_PUBLICATION_ONLY" = 1 ] || return 1
fixture_push_head=$(git rev-parse HEAD) || return 1
fixture_source=$(HAM_BASE_HEAD="$HAM_REVIEWED_SHA" ${shellQuote(process.execPath)} --input-type=module -e ${shellQuote(`
  import { inspectHammerSource } from ${JSON.stringify(pathToFileURL(join(root, 'src/ama/hammer-source-publication.mjs')).href)};
  const [previousHead, localHead] = process.argv.slice(1);
  try {
    console.log(await inspectHammerSource({ branch: 'feature', previousHead, localHead }));
  } catch (error) {
    if (!error.phaseOutcome) throw error;
    console.log(error.phaseOutcome);
  }
`)} "$FIXTURE_LIVE_HEAD" "$fixture_push_head") || return 1
case "$fixture_source" in
  fast-forward) ;;
  head-changed) printf 'publish head-changed %s\\n' "$FIXTURE_LIVE_HEAD" >> "$FIXTURE_LOG"
    HAM_PHASE_OUTCOME=head-changed; return 20 ;;
  *) HAM_PHASE_OUTCOME="$fixture_source"; return 1 ;;
esac
git push -q --force-with-lease="refs/heads/feature:$FIXTURE_LIVE_HEAD" origin "$fixture_push_head:refs/heads/feature" || return 1
HAM_PUSHED_HEAD="$fixture_push_head"
printf 'publish %s\\n' "$HAM_PUSHED_HEAD" >> "$FIXTURE_LOG"
HAM_PHASE_OUTCOME=published
`);
  }

  const config = join(f.dir, 'config.yaml');
  writeFileSync(config, 'version: 1\n');
  const close = (extra = {}) => f.close({ AGENT_OS_DEPLOY_CHECKOUT: deploy, AGENT_OS_CONFIG_PATH: config,
    HQ_PYTHON3: python, FIXTURE_BASE_BRANCH: 'trunk', FIXTURE_LIVE_HEAD: advancedHead ?? f.env.FIXTURE_LIVE_HEAD,
    ...(submodule && { FIXTURE_VALIDATE_GITLINK: submodule.reviewed }), ...extra });
  return { ...f, close, receipt, advancedHead, publicationReceipt: join(f.run, 'publication-gitlinks.jsonl'),
    localHead: () => git('rev-parse', 'HEAD'),
    hasLocalCommit: sha => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: f.checkout, env: f.env }).status === 0,
    remoteHead: () => git(`--git-dir=${remote}`, 'rev-parse', 'refs/heads/feature'),
    publicationEvents: () => f.events().filter(event => /^(gitlink-helper|conflict-pr-read|submodule-sync|publish |review-handoff|verify-head|merge-phase)/.test(event)) };
}

test('the gitlink fixture rejects an unknown helper mode before allocating scratch space', t => {
  // Scratch allocation registers its cleanup on this context.
  const registerCleanup = t.mock.method(t, 'after');
  assert.throws(() => gitlinkPublicationFixture(t, { mode: 'toString' }),
    /Unknown gitlink helper fixture mode: toString/);
  assert.equal(registerCleanup.mock.callCount(), 0);
});

test('the closer repairs local gitlinks against the live base before publication and hands off the repaired head', async t => {
  const f = gitlinkPublicationFixture(t);
  const result = await f.close();
  const repaired = f.localHead();
  assert.notEqual(repaired, f.shas.head);
  assert.equal(result.status, 20, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(result.closeResult.postRemediationSha, repaired);
  assert.equal(f.remoteHead(), repaired);
  assert.deepEqual(JSON.parse(readFileSync(f.publicationReceipt, 'utf8')), f.receipt);
  // CONFLICTSUBMODULE-01: no gitlink changed, so no submodule command runs.
  assert.deepEqual(f.publicationEvents(), [`gitlink-helper --expect-head ${f.shas.head}`,
    `publish ${repaired}`, `review-handoff ${repaired} --exact-head`]);
});

for (const advanceRemote of [false, true]) {
  test(`local gitlink repair syncs the checkout before ${advanceRemote ? 'refusing an unfetched remote advance' : 'publishing'}`, async t => {
    const f = gitlinkPublicationFixture(t, { moveGitlink: true, advanceRemote });
    if (advanceRemote) assert.equal(f.hasLocalCommit(f.advancedHead), false);
    const result = await f.close();
    assert.equal(result.status, 20, `${result.stderr}\n${result.stdout}`);
    const repaired = f.localHead();
    assert.equal(result.closeResult.outcome, advanceRemote ? 'head-changed' : 'exact-head-review-required');
    assert.equal(f.remoteHead(), f.advancedHead ?? repaired);
    const events = f.events().filter(event => /^(gitlink-helper|submodule-sync|validate |publish )/.test(event));
    assert.deepEqual(events, [
      `gitlink-helper --expect-head ${f.shas.head}`,
      `submodule-sync ${repaired}`,
      'validate --canonical -- src/example.mjs',
      advanceRemote ? `publish head-changed ${f.advancedHead}` : `publish ${repaired}`,
    ], f.events().join('\n'));
  });
}

test('the closer inspects live gitlinks and hands their repair to the conflict script with the observed head', async t => {
  const f = gitlinkPublicationFixture(t, { mode: 'inspect', inspect: true });
  // Simulate the PR moving between inspection and conflict repair's fresh read.
  appendFileSync(join(f.run, 'inputs.sh'), `
ham_pr() {
  [ "$*" = '--json state,isDraft,headRefOid,baseRefName,headRefName' ] || return 91
  printf 'conflict-pr-read %s\\n' "$HAM_FINAL_CONFLICT_HEAD" >> "$FIXTURE_LOG"
  printf '{"state":"OPEN","isDraft":false,"headRefOid":"%s","baseRefName":"trunk","headRefName":"feature"}\\n' ${f.shas.reviewed}
}
`);
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'head-changed');
  assert.equal(f.localHead(), f.shas.head);
  assert.equal(f.remoteHead(), f.shas.head);
  assert.equal(existsSync(f.publicationReceipt), false);
  assert.deepEqual(f.publicationEvents(), ['gitlink-helper --inspect', `conflict-pr-read ${f.shas.head}`]);
});

test('the closer verifies and merges the live head when gitlink inspection reports no repairs', async t => {
  const f = gitlinkPublicationFixture(t, { mode: 'empty', inspect: true });
  const result = await f.close();
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'merged');
  assert.equal(result.closeResult.postRemediationSha, f.shas.head);
  assert.equal(f.localHead(), f.shas.head);
  assert.equal(f.remoteHead(), f.shas.head);
  assert.ok(f.events().includes(`gh pr merge --squash --match-head-commit ${f.shas.head}`));
  assert.equal(existsSync(f.publicationReceipt), false);
  assert.equal(existsSync(join(f.run, 'final-gate-rebases')), false);
  assert.deepEqual(f.publicationEvents(), [
    'gitlink-helper --inspect',
    'verify-head validated=none',
    'publish publication-only=0 held=1 total=1 doc=not applicable',
    'merge-phase held=1 verdict={"eligible":true}',
  ]);
});

test('the closer publishes the original local head without a gitlink receipt or sync when there are no repairs', async t => {
  const f = gitlinkPublicationFixture(t, { mode: 'empty' });
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(result.closeResult.postRemediationSha, f.shas.head);
  assert.equal(f.remoteHead(), f.shas.head);
  assert.equal(existsSync(f.publicationReceipt), false);
  assert.deepEqual(f.publicationEvents(), [`gitlink-helper --expect-head ${f.shas.head}`,
    `publish ${f.shas.head}`, `review-handoff ${f.shas.head} --exact-head`]);
});

test('the closer stops before publication when the gitlink helper fails', async t => {
  for (const inspect of [false, true]) {
    await t.test(inspect ? 'live-head inspection' : 'local-head repair', async t => {
      const f = gitlinkPublicationFixture(t, { mode: 'failure', inspect });
      const result = await f.close();
      assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
      assert.equal(result.closeResult.outcome, 'conflict-gitlink-repair-failed');
      assert.equal(f.localHead(), f.shas.head);
      assert.equal(f.remoteHead(), f.env.FIXTURE_LIVE_HEAD);
      assert.equal(existsSync(f.publicationReceipt), false);
      assert.deepEqual(f.publicationEvents(),
        [inspect ? 'gitlink-helper --inspect' : `gitlink-helper --expect-head ${f.shas.head}`]);
    });
  }
});

test('outside-lease revalidation binds evidence to the live or pushed head without a post-remediation SHA', async t => {
  for (const liveHead of [undefined, 'reviewed']) {
    const f = hammerFixture(t, { liveHead });
    const receipt = join(f.run, 'remote-head');
    const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_UNSET_POST_SHA: '1',
      FIXTURE_VALIDATION_REMOTE_HEAD: receipt });
    if (liveHead === 'reviewed') {
      assert.equal(result.closeResult.outcome, 'exact-head-review-required');
      assert.ok(f.events().includes(`review-handoff ${f.shas.head} --exact-head`));
      assert.equal(readFileSync(receipt, 'utf8').trim(), f.shas.reviewed);
    } else {
      assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.equal(readFileSync(receipt, 'utf8').trim(), f.shas.head);
      assert.deepEqual(f.events().filter(event => /^(verify-head |release --yield local-validation|validate )/.test(event)), [
        'verify-head validated=none',
        'release --yield local-validation lease=ml_fixture',
        'validate --canonical -- src/example.mjs',
        `verify-head validated=${f.shas.head}`,
      ]);
    }
  }
});

test('a head pushed while waiting on CI goes to exact-head review', async t => {
  const f = hammerFixture(t);
  const head = 'b'.repeat(40);
  const result = await f.close({ FIXTURE_CI_REBASE_HEAD: head });
  assert.equal(result.status, 20);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(result.closeResult.postRemediationSha, head);
  const events = f.events();
  assert.ok(events.includes(`review-handoff ${head} --exact-head`));
  assert.ok(events.some(event => event.startsWith('release')));
  assert.ok(!events.some(event => /^(predicate-inputs|gh pr merge)/.test(event)));
});

function mirrorFixture(t, { entries, runs, manifestFailure, checkFailure, partialChecks, localFailure, remoteDrift, baseDrift, baseFailure, subcontext, duplicateGlobs, currentRegistry, jobDetails, deferJobReadsAfter } = {}) {
  const f = hammerFixture(t);
  const dir = join(f.checkout, 'scripts/ci-mirror');
  const path = 'scripts/ci-mirror/checks.json';
  mkdirSync(dir, { recursive: true });
  const commands = entries.map(([name, fields]) => ({ name, command: `fixture-command ${name}`, ...fields }));
  let manifest = { 'path-glob': { 'src/**': commands },
    'always-on-workflow-coverage': { 'fixture.yml': { mirrored_by: commands.map(check => check.name) } },
    'ratchet-placement': { 'local-only': { 'scripts/host-check.py': 'Requires local state' } } };
  if (duplicateGlobs) manifest['path-glob']['src/*.mjs'] = commands;
  if (currentRegistry) manifest = { checks: Object.fromEntries(commands.map(row => [row.name,
    { runs: ['ci', 'pre-push'], paths: ['src/**'], ...row }])) };
  writeFileSync(join(f.checkout, path), JSON.stringify(manifest));
  const subpath = 'scripts/ci-mirror/checks.adversarial-review.json';
  const submanifest = { 'path-glob': { 'src/**': [
    { name: 'sub-covered', command: 'fixture-command sub-covered', ci_jobs: ['build'] },
    { name: 'sub-local', command: 'fixture-command sub-local' },
  ] } };
  if (subcontext) writeFileSync(join(f.checkout, subpath), JSON.stringify(submanifest));
  writeFileSync(join(dir, 'run-ci-mirror.py'), readFileSync(join(root, 'test/fixtures/ci-mirror-contract.py')));
  const git = (...args) => execFileSync('git', args, { cwd: f.checkout, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('add', '--', 'scripts/ci-mirror');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-verify', '-qm', 'Synthetic mirror');
  const head = git('rev-parse', 'HEAD');
  const base = f.shas.head;
  const content = (path, data) => ({ type: 'file', path, encoding: 'base64',
    content: Buffer.from(JSON.stringify(data)).toString('base64') });
  const responses = {
    'repos/fixture/repo/pulls/42': { head: { sha: head }, base: { sha: base } },
    [`repos/fixture/repo/contents/${path}?ref=${head}`]: manifestFailure ? null : {
      type: 'file', path, encoding: 'base64',
      content: Buffer.from(JSON.stringify(remoteDrift ? {} : manifest)).toString('base64'),
    },
    [`repos/fixture/repo/contents/${path}?ref=${base}`]: baseFailure ? null : content(path, baseDrift || manifest),
    ...(subcontext ? {
      [`repos/fixture/repo/contents/${subpath}?ref=${head}`]: content(subpath, submanifest),
      [`repos/fixture/repo/contents/${subpath}?ref=${base}`]: content(subpath, submanifest),
    } : {}),
    [`repos/fixture/repo/commits/${head}/check-runs?per_page=100&page=1&filter=latest`]: checkFailure || {
      total_count: (runs || []).length + (partialChecks ? 1 : 0),
      check_runs: (runs || []).map(([name, overrides], index) => ({
        name, head_sha: head, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' },
        details_url: `https://github.com/fixture/repo/actions/runs/123/job/${index + 1}`, ...overrides,
      })),
    },
  };
  if (currentRegistry) for (const [index, [name]] of (runs || []).entries()) {
    responses[`repos/fixture/repo/actions/jobs/${index + 1}`] = jobDetails === false ? null : {
      id: index + 1, run_id: 123, head_sha: head, name, status: 'completed', conclusion: 'success',
      steps: commands.filter(row => row.ci?.job === name).map(row => ({
        name: row.ci.name, status: 'completed', conclusion: 'success',
      })), ...jobDetails,
    };
  }
  const calls = join(f.dir, 'gh-calls');
  const localChecks = join(f.dir, 'local-checks');
  // Only the quota-defer cases need to write dynamic credential state. Most
  // calls replay an already serialized HTTP response and record exact argv.
  const gh = !Number.isInteger(deferJobReadsAfter) ? staticMirrorGh(responses, calls) : `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const [action, path, ...args] = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify([action, path, ...args]) + '\\n');
const response = ${JSON.stringify(responses)}[path];
if (response === 'unauthorized') {
  console.error('HTTP 401 Unauthorized');
  process.exit(1);
}
if (response === true) process.exit(1);
if (action !== 'api' || !response) process.exit(1);
if (args.includes('If-None-Match: "fixture"')) {
  console.log('HTTP/2.0 304 Not Modified\\n');
  process.exit(1);
}
if ((${deferJobReadsAfter} === 0 && path.includes('/check-runs?')) ||
  path.endsWith('/actions/jobs/${deferJobReadsAfter}')) {
  const { createHash } = require('node:crypto');
  const { writeFileSync } = require('node:fs');
  const credential = 'token-' + createHash('sha256').update('synthetic-offline-token').digest('hex').slice(0, 24);
  writeFileSync(process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH, JSON.stringify({
    [credential + '/core']: { credential, resource: 'core', remaining: 100, limit: 5000,
      resetAt: new Date(Date.now() + 60000).toISOString(), observedAt: Date.now() },
  }));
}
console.log('HTTP/2.0 200 OK\\nETag: "fixture"\\n\\n' + JSON.stringify(response));
`;
  writeFileSync(join(f.bin, 'gh'), gh, { mode: 0o755 });
  const validationEnv = {
    PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LIVE_HEAD: head,
    FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_REAL_VALIDATE: '1', FIXTURE_LOCAL_CHECKS: localChecks,
    FIXTURE_LOCAL_FAILURE: localFailure, FIXTURE_SUBCONTEXT: subcontext ? '1' : undefined,
    MERGE_AGENT_GH_TOKEN: 'synthetic-offline-token', MERGE_AGENT_GH_TOKEN_EXPIRES_AT: '2099-01-01T00:00:00Z',
    GHO_API_CALL_LOG_DISABLE: '1', GHO_RATE_LIMIT_SHARED_STATE_PATH: join(f.dir, 'quota.json'),
  };
  const run = extra => f.close({ ...validationEnv, ...extra });
  const standalone = (extra, { runDir = f.run, checkout = f.checkout, timeoutMs = 20_000 } = {}) => runDetached('-c', [
    'source "$1/inputs.sh" && exec "$2" "$HAM_ROOT_DIR/bin/hammer-validate.mjs" --canonical -- src/example.mjs',
    'fixture', runDir, process.execPath], { ...f.env, ...validationEnv, ...extra }, checkout, timeoutMs);
  const read = path => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
  return { checkout: f.checkout, dir: f.dir, runDir: f.run, head, run, standalone,
    calls: () => read(calls).map(line => JSON.parse(line)),
    lowBudget() {
      const credential = `token-${createHash('sha256').update('synthetic-offline-token').digest('hex').slice(0, 24)}`;
      writeFileSync(join(f.dir, 'quota.json'), JSON.stringify({ [`${credential}/core`]: {
        credential, resource: 'core', remaining: 100, limit: 5000,
        resetAt: new Date(Date.now() + 60_000).toISOString(), observedAt: Date.now(),
      } }));
    },
    local: () => read(localChecks), events: f.events,
    earlyAuditExists: () => existsSync(amaAuditFilePath(f.dir, 'fixture/repo', 42, f.shas.reviewed)) };
}

test('standalone CI coverage falls back locally for dirty, stale, ambiguous and invalid evidence', async t => {
  for (const [options, dirty, reason] of [
    [{}, true, 'validation-head-unavailable'],
    [{ runs: [['build', { head_sha: 'f'.repeat(40) }]] }, false, 'ci-job-head-mismatch'],
    [{ runs: [['build'], ['build']] }, false, 'ci-job-ambiguous'],
    [{ baseDrift: {} }, false, 'manifest-base-mismatch'],
  ]) {
    const f = mirrorFixture(t, { entries: [['telegram-responder-guard', { ci_jobs: ['build'] }]], runs: [['build']], ...options });
    if (dirty) writeFileSync(join(f.checkout, 'src/example.mjs'), 'uncommitted fix\n');
    const result = await f.standalone({ FIXTURE_INSPECTION_DENIED: 'telegram-responder-guard' });
    assert.equal(result.status, dirty ? 75 : 0, result.stderr);
    assert.deepEqual(f.local(), ['fixture-command telegram-responder-guard']);
    const handoffPath = join(f.runDir, `validation-deferred-${f.head}.json`);
    assert.equal(existsSync(handoffPath), !dirty);
    const receiptPath = dirty ? result.stderr.match(/local validation evidence: (.+)/)?.[1]
      : JSON.parse(readFileSync(handoffPath, 'utf8')).localValidationReceipt;
    assert.ok(receiptPath, result.stderr);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    assert.deepEqual(receipt.checks.map(({ reason, result }) => [reason, result]), [[reason, 'inconclusive']]);
    if (dirty) {
      assert.equal(existsSync(handoffPath), false);
      assert.deepEqual(f.calls(), []);
    }
  }
});

test('a different check quoting the Telegram no-verdict line keeps its passing result', async t => {
  const f = mirrorFixture(t, { entries: [['unrelated-test', {}], ['later', {}]], runs: [] });
  const result = await f.standalone({ FIXTURE_INSPECTION_DENIED: 'unrelated-test' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), ['fixture-command unrelated-test', 'fixture-command later']);
  assert.equal(existsSync(join(f.runDir, `validation-deferred-${f.head}.json`)), false);
});

test('an UNKNOWN budget result can reach required CI only after the local-only guard passes', async t => {
  for (const guardFailed of [false, true]) {
    const f = mirrorFixture(t, { entries: [['covered', { ci_jobs: ['build'] }],
      ['guard', { ci_jobs: ['build'], local_only: true }], ['last', {}]], runs: [['build']] });
    const config = join(f.dir, 'config.yaml');
    writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts: [build]\n');
    const result = await f.standalone({ AGENT_OS_CONFIG_PATH: config, FIXTURE_BUDGET_AFTER_CHECKS: '1', FIXTURE_MULTI_BATCH: '1',
      HQ_WORKER_RUN_ID: 'wrun_fixture',
      ...(guardFailed ? { FIXTURE_FAILED_GUARD: 'guard', FIXTURE_CHILD_TIMEOUT: 'last' } : {}) }, { timeoutMs: 60_000 });
    const handoffPath = join(f.runDir, `validation-deferred-${f.head}.json`);
    assert.ok(existsSync(handoffPath), `${result.status}: ${result.stderr}\n${result.stdout}`);
    const handoff = JSON.parse(readFileSync(handoffPath, 'utf8'));
    const receipt = JSON.parse(readFileSync(handoff.localValidationReceipt, 'utf8'));
    assert.equal(receipt.selectedCheckCount, 3);
    assert.deepEqual(f.local(), ['fixture-command guard', 'fixture-command last']);
    assert.equal(receipt.checks[0].status, 'ci-covered');
    assert.equal(receipt.checks[1].reason, 'local-only');
    assert.equal(receipt.checks[1].result, guardFailed ? 'fail' : 'pass');
    assert.equal(receipt.validation, 'unknown');
    assert.equal(handoff.ciAuthoritative, !guardFailed);
    assert.equal(result.status, guardFailed ? 1 : 0, result.stderr);
    const phase = JSON.parse(readFileSync(join(f.dir,
      'dispatch/lrq_fixture/hammer-progress/wrun_fixture/last-phase.json'), 'utf8'));
    assert.equal(phase.reason, guardFailed ? 'validation-failed'
      : 'local-validation-unknown-github-required-gate-authoritative');
    if (!guardFailed) {
      const closed = await f.run({ AGENT_OS_CONFIG_PATH: config });
      assert.equal(closed.status, 0, `${closed.stderr}\n${closed.stdout}`);
      assert.equal(closed.closeResult.outcome, 'merged');
      assert.ok(f.events().includes(`gh pr merge --squash --match-head-commit ${f.head}`));
      assert.deepEqual(f.local(), ['fixture-command guard', 'fixture-command last'],
        'the shipped close preflight and controller reuse the qualifying UNKNOWN receipt');
    }
  }
});

test('MRQ-20: a timeout that cannot defer to CI gets no second controller round', async t => {
  const f = hammerFixture(t);
  const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_TIMEOUT_ONCE: join(f.dir, 'timed-out'),
    FIXTURE_CHECK_DEFERRED_EXIT: '75' });
  assert.notEqual(result.status, 0);
  assert.equal(result.closeResult, null);
  assert.match(result.stdout, /"outcome":"canonical-validation-deferred"/);
  const events = f.events();
  assert.equal(events.filter(event => event.startsWith('controller-run ')).length, 1, events.join('\n'));
  assert.equal(events.some(event => event.startsWith('gh pr merge')), false);
});

for (const [reason, status, resumes] of [
  ['validation-killed', 137, true],
  ['canonical-mirror-environment-unavailable', 75, true],
  ['harness-fault:socket-path', 75, true],
  ['unrecognized-stop', 75, false],
]) {
  test(`a shell-exited controller hands off ${reason} only when eligible`, async t => {
    const f = hammerFixture(t);
    const config = join(f.dir, 'config.yaml');
    writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts: [unit]\n');
    const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_TIMEOUT_ONCE: join(f.dir, 'killed'),
      FIXTURE_TIMEOUT_EXIT: String(status), FIXTURE_NORMAL_KILL: '1', FIXTURE_SHELL_EXIT_REASON: reason, AGENT_OS_CONFIG_PATH: config });
    assert.equal(result.status, resumes ? 0 : status, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.closeResult.outcome, resumes ? 'merged' : 'canonical-validation-deferred');
    const events = f.events();
    assert.equal(events.filter(event => event.startsWith('controller-run ')).length, resumes ? 2 : 1);
    assert.ok(events.includes('premature-close-result'), 'the stopped shell wrote a result before supervisor drain');
    assert.equal(events.filter(event => event === 'validation-timeout').length, 1);
  });
}

test('an unexpected validation preflight exit preserves its status and never starts a controller', async t => {
  const f = hammerFixture(t);
  const result = await f.close({ FIXTURE_PREFLIGHT_EXIT: '70' });
  assert.equal(result.status, 70, result.stderr);
  assert.equal(result.stdout, 'HAM close result: {"status":70,"outcome":"validation-preflight-failed"}\n');
  assert.deepEqual(f.events(), ['check-deferred preflight']);
});

test('a socket-path close result resumes from its exact-head receipt after supervisor drain', async t => {
  const f = hammerFixture(t);
  const config = join(f.dir, 'config.yaml');
  writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts: [unit]\n');
  const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_TIMEOUT_ONCE: join(f.dir, 'socket-stop'),
    FIXTURE_TIMEOUT_EXIT: '75', FIXTURE_SOCKET_DEFERRAL: '1', FIXTURE_VALIDATION_EVIDENCE: 'socket',
    AGENT_OS_CONFIG_PATH: config });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.closeResult.outcome, 'merged');
  const events = f.events();
  assert.equal(events.filter(event => event.startsWith('controller-run ')).length, 2);
  assert.ok(events.includes('controller-drained'));
  assert.equal(events.filter(event => event === 'validation-timeout').length, 1);
});

function conflictRebaseFixture(t, { declared = true, queue = false } = {}) {
  const f = hammerFixture(t, { queue });
  const git = (...args) => execFileSync('git', args, { cwd: f.checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...f.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } }).trim();
  const remote = join(f.dir, 'remote.git');
  git('init', '-q', '--bare', remote);
  git('push', '-q', remote, 'HEAD:refs/heads/feature');
  git('checkout', '-qb', 'upstream', f.shas.reviewed);
  mkdirSync(join(f.checkout, 'src'), { recursive: true });
  writeFileSync(join(f.checkout, 'src/example.mjs'), 'export const upstream = true;\n');
  writeFileSync(join(f.checkout, 'upstream-only.txt'), 'unrelated base change\n');
  git('add', 'src/example.mjs', 'upstream-only.txt');
  git('commit', '-qm', 'Synthetic upstream change');
  git('checkout', '-q', '--detach', f.shas.head);
  assert.throws(() => git('rebase', 'upstream'));
  writeFileSync(join(f.checkout, 'src/example.mjs'), 'export const fixed = true, upstream = true;\n');
  git('add', 'src/example.mjs');
  git('-c', 'core.editor=true', 'rebase', '--continue');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(join(f.run, 'conflict-repair-publish.env'),
    `source=${f.shas.head}\nhead=${head}\nbranch=feature\nbase=${git('rev-parse', 'upstream')}\n`);
  const config = join(f.dir, 'config.yaml');
  writeFileSync(config, declared
    ? 'version: 1\nroles:\n  adversarial:\n    reviewer:\n      load_aware:\n        enabled: false\n    merge_authority:\n      required_check_contexts: [unit]\n'
    : 'version: 1\n');
  const close = (extra = {}, planName, timeoutMs) => f.close({ FIXTURE_REBASE_REMOTE: remote, AGENT_OS_CONFIG_PATH: config,
    FIXTURE_DECLARED_CI: String(declared), ...extra }, planName, timeoutMs);
  return { ...f, close, head, remoteHead: () => git(`--git-dir=${remote}`, 'rev-parse', 'refs/heads/feature'),
    timeout: join(f.dir, 'timed-out') };
}

for (const mode of ['fail', 'warnings', 'pass', 'timeout', 'volatile-output', 'partial', 'missing-check', 'different-exit', 'different-output', 'missing-dependency',
  'different-phase', 'unavailable', 'controller-timeout', 'queue-v2']) {
  test(`a failing mirror check with exact target-base result ${mode} reaches only the appropriate close phase`, async t => {
    const f = conflictRebaseFixture(t, { queue: mode === 'queue-v2' });
    const trace = join(f.dir, 'check-trace');
    const git = (...args) => execFileSync('git', args, {
      cwd: f.checkout, encoding: 'utf8', env: { ...f.env, GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid' },
    }).trim();
    git('checkout', '-q', 'upstream');
    mkdirSync(join(f.checkout, 'scripts/ci-mirror'), { recursive: true });
    writeFileSync(join(f.checkout, 'scripts/ci-mirror/run-ci-mirror.py'),
      mode === 'unavailable' ? 'raise SystemExit("unsupported fixture")\n'
        : readFileSync(join(root, 'test/fixtures/ci-mirror-baseline.py')));
    writeFileSync(join(f.checkout, '.gitignore'), 'fixture_dependency.py\n__pycache__/\n');
    writeFileSync(join(f.checkout, 'check.py'), `
from pathlib import Path
import os
import subprocess
import sys

check = sys.argv[1]
candidate = Path("candidate").exists()
with open(os.environ["FIXTURE_BASELINE_TRACE"], "a") as trace:
    print(("candidate" if candidate else "base"), check, file=trace)
if check.startswith("passing"):
    sys.exit(0)
mode = os.environ["FIXTURE_BASELINE_MODE"]
if mode == "missing-dependency":
    import fixture_dependency
if mode == "volatile-output":
    print("TAP version 13")
    print(f"not ok 1 - {Path.cwd()}/check.py")
    print("  ---")
    print(f"  duration_ms: {1.23 if candidate else 4.56}")
    print(f"  location: '{os.environ['TMPDIR']}/tmp-file'")
    print("  ...")
    print(f"# duration_ms {7.89 if candidate else 0.12}")
else:
    distinct = mode == "different-output"
    print("Unrelated base failure" if distinct and not candidate else "Fixture assertion failed")
if candidate:
    sys.exit(1)
if mode in ("timeout", "controller-timeout"):
    child_code = "import time; print('base descendant', flush=True); time.sleep(30)"
    with open(os.environ["FIXTURE_BASELINE_TRACE"], "a") as trace:
        subprocess.run([sys.executable, "-c", child_code], stdout=trace, check=True)
if mode == "partial" and check == "extra-failure":
    sys.exit(0)
sys.exit({"pass": 0, "different-exit": 2}.get(mode, 1))
`);
    git('add', 'scripts/ci-mirror/run-ci-mirror.py', 'check.py', '.gitignore');
    git('commit', '-qm', 'Synthetic mirror on the base');
    git('checkout', '-q', '--detach', f.head);
    git('rebase', 'upstream');
    if (mode === 'unavailable') {
      writeFileSync(join(f.checkout, 'scripts/ci-mirror/run-ci-mirror.py'),
        readFileSync(join(root, 'test/fixtures/ci-mirror-baseline.py')));
    }
    writeFileSync(join(f.checkout, 'candidate'), 'synthetic candidate\n');
    git('add', 'candidate', 'scripts/ci-mirror/run-ci-mirror.py');
    git('commit', '-qm', 'Synthetic candidate selection');
    const candidate = git('rev-parse', 'HEAD');
    // Use a target tip beyond the fork point and require its exact SHA in the receipt.
    git('checkout', '-q', 'upstream');
    writeFileSync(join(f.checkout, 'upstream-only'), 'synthetic upstream-only marker\n');
    git('add', 'upstream-only');
    git('commit', '-qm', 'Synthetic target tip advancement');
    const target = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', candidate);
    writeFileSync(join(f.checkout, 'fixture_dependency.py'), '# present only in the candidate environment\n');
    const disclosure = join(f.run, `validation-baseline-red-${candidate}.json`);
    if (mode === 'pass') writeFileSync(disclosure, JSON.stringify({ head: candidate, checks: [{ name: 'stale' }] }));
    writeFileSync(join(f.run, 'conflict-repair-publish.env'),
      `source=${f.shas.head}\nhead=${candidate}\nbranch=feature\nbase=${target}\n`);
    const result = await f.close({ PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_REAL_VALIDATE: '1',
      HAM_LOCAL_VALIDATION_CI_DEDUP: '0', FIXTURE_BASELINE_TRACE: trace, FIXTURE_BASELINE_MODE: mode,
      FIXTURE_GREEN_HEAD: f.shas.head });
    const matched = ['fail', 'warnings', 'volatile-output', 'different-exit', 'different-output'].includes(mode);
    const timedOut = ['timeout', 'controller-timeout'].includes(mode);
    const mixed = ['partial', 'missing-check'].includes(mode);
    const warnings = ['warnings', 'partial'].includes(mode) ? ['advisory-one', 'advisory-two'] : [];
    const morePasses = mode === 'warnings' ? Array.from({ length: 28 }, (_, i) => `passing-${i + 1}`) : [];
    const publishes = matched || timedOut;
    assert.equal(result.status, publishes ? 20 : 1, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.closeResult.outcome, publishes ? 'exact-head-review-required' : 'validation-failed');
    assert.equal(f.remoteHead(), publishes ? candidate : f.shas.head);
    const [receipt] = result.closeResult.localValidation;
    assert.equal(receipt.head, candidate);
    assert.equal(receipt.status, matched ? 0 : timedOut ? 124 : 42);
    assert.deepEqual(receipt.checks.map(check => check.result),
      ['pass', matched || mixed ? 'baseline-red' : timedOut ? 'inconclusive' : 'fail',
        ...(mixed ? ['fail'] : []), ...(mode === 'different-output' ? ['baseline-red', 'baseline-red'] : []),
        ...morePasses.map(() => 'pass'), ...warnings.map(() => 'warn')]);
    assert.deepEqual(receipt.checks.filter(check => check.result === 'warn')
      .map(({ name, status, localReason }) => ({ name, status, localReason })),
      warnings.map(name => ({ name, status: 'run', localReason: 'advisory-only' })));
    if (matched) {
      assert.equal(receipt.baseSha, target);
      assert.deepEqual(receipt.checks[1].candidate.exitStatuses, [1]);
      assert.deepEqual(receipt.checks[1].base, { head: target, result: 'fail', exitStatuses: [mode === 'different-exit' ? 2 : 1] });
      const checks = receipt.checks.filter(check => check.result === 'baseline-red').map(({ name, candidate, base }) => ({ name, candidate, base }));
      assert.deepEqual(JSON.parse(readFileSync(disclosure, 'utf8')), { head: candidate, checks });
      if (mode === 'fail') {
        const identity = { ...f.auditIdentity, rootDir: f.dir, headSha: candidate };
        const db = openReviewStateDb(f.dir);
        try {
          ensureReviewStateSchema(db);
          db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,
            review_status,reviewer_head_sha,revision_ref)
            VALUES (?,?,'2026-10-23','claude','open','posted',?,?)`)
            .run(identity.repo, identity.prNumber, f.shas.reviewed, f.shas.reviewed);
        } finally { db.close(); }
        acquireAmaCloserLease(identity);
        updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: 'lrq_fixture' });
        await handoffExactHead({ ...identity, cwd: f.checkout, reviewedHead: f.shas.reviewed,
          env: { HAM_RUN_DIR: f.run, HAM_HQ_ROOT: f.dir, HQ_LAUNCH_REQUEST_ID: 'lrq_fixture' },
          fetchPr: async () => ({ headSha: candidate, state: 'OPEN', isDraft: false, baseRefName: 'upstream' }) });
        const audit = readAmaAuditEntry(f.dir, identity.repo, identity.prNumber, candidate);
        const attempt = audit.attempts.at(-1);
        assert.equal(attempt.validatedHead, candidate);
        assert.equal(attempt.localCiStatus, 'baseline-red');
        assert.deepEqual(attempt.baselineRedChecks, checks);
      }
    } else {
      assert.equal(existsSync(disclosure), false);
    }
    const deferred = join(f.run, `validation-deferred-${candidate}.json`);
    if (timedOut) {
      const timeoutReason = mode === 'timeout' ? 'child-check-timeout' : 'absolute-timeout';
      assert.match(result.stderr, new RegExp(`${timeoutReason} .*cleanup=finished status=124`));
      assert.equal(receipt.validation, 'unknown');
      assert.match(receipt.checks[1].provisionalFailure.outputTail, /Fixture assertion failed/);
      const handoff = JSON.parse(readFileSync(deferred, 'utf8'));
      assert.equal(handoff.reason, timeoutReason);
      assert.equal(handoff.publishable, true);
      assert.equal(handoff.localFailureObserved, false);
    }
    if (mode === 'pass') assert.match(result.stderr, /comparison declined \(base-checks-passed\)/);
    if (mode === 'queue-v2') assert.ok(!f.events().some(event => event.startsWith('queue-handoff')));
    const extraChecks = mixed ? ['extra-failure']
      : mode === 'different-output' ? ['overlay-import', 'workflow-parity'] : [];
    assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n'), ['candidate passing', 'candidate regression',
      ...[...extraChecks, ...morePasses, ...warnings].map(check => `candidate ${check}`),
      ...(['unavailable', 'different-phase', 'queue-v2'].includes(mode) ? [] : ['base regression']),
      ...(timedOut ? ['base descendant'] : []),
      ...(mode === 'missing-check' ? [] : extraChecks.map(check => `base ${check}`))]);
    assert.equal(f.events().includes(`required-ci head=${candidate}`), timedOut);
    assert.ok(!f.events().some(event => event.startsWith('gh pr merge')));
    assert.equal(existsSync(deferred), !matched);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  });
}

for (const [mode, auditExit] of [
  ['clean'], ['timeout'], ['semantic-conflict'], ['budget-exhausted'], ['changed-patch'], ['identity-unavailable'],
  ['semantic-conflict', 70], ['budget-exhausted', 70],
]) {
  test(`CLOSERCONFLICT-01 final gate recovery: ${mode}${auditExit ? ' with terminal audit failure' : ''}`, async t => {
    const f = hammerFixture(t);
    const gitEnv = { ...f.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
    const git = (...args) => execFileSync('git', args, {
      cwd: f.checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv,
    }).trim();
    const remote = join(f.dir, 'remote.git');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    let source = f.shas.head;
    if (mode === 'changed-patch') {
      writeFileSync(join(f.checkout, 'duplicate.txt'), 'landed on both sides\n');
      git('add', 'duplicate.txt');
      git('commit', '-qm', 'Shared change');
      source = git('rev-parse', 'HEAD');
    }
    git('push', '-q', 'origin', 'HEAD:refs/heads/feature');
    git('checkout', '-qb', 'upstream', f.shas.reviewed);
    if (mode === 'semantic-conflict') {
      mkdirSync(join(f.checkout, 'src'));
      writeFileSync(join(f.checkout, 'src/example.mjs'), 'export const upstream = true;\n');
      git('add', 'src/example.mjs');
    } else if (mode === 'changed-patch') {
      writeFileSync(join(f.checkout, 'duplicate.txt'), 'landed on both sides\n');
      git('add', 'duplicate.txt');
    } else {
      writeFileSync(join(f.checkout, 'upstream.txt'), 'base only\n');
      git('add', 'upstream.txt');
    }
    git('commit', '-qm', 'Synthetic base advancement');
    const base = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', 'HEAD:refs/heads/main');
    git('checkout', '-q', '--detach', source);
    const inputs = join(f.run, 'inputs.sh');
    writeFileSync(inputs, `${readFileSync(inputs, 'utf8')}
ham_bounded_git_sync() { git fetch -q origin "$@"; }
ham_pr() {
  printf '{"state":"OPEN","isDraft":false,"headRefOid":"%s","baseRefName":"main","headRefName":"feature"}\\n' \
    "$(git --git-dir="$FIXTURE_REBASE_REMOTE" rev-parse refs/heads/feature)"
}
`);
    const config = join(f.dir, 'config.yaml');
    writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts: [unit]\n');
    if (mode === 'budget-exhausted') {
      writeFileSync(join(f.run, 'final-gate-rebases'), '2\n');
      // Verify-head can record a gate cap and then route the conflicting head
      // to local repair. Use the same audit CLI and launch environment.
      const verify = join(f.run, 'hammer-verify-head.sh');
      const auditCli = realpathSync(join(root, 'bin', 'ama-audit.mjs'));
      const gateCapAudit = amaAuditFilePath(f.dir, f.auditIdentity.repo, f.auditIdentity.prNumber, source);
      writeFileSync(verify, `POST_REMEDIATION_SHA=${shellQuote(source)}
"$HAM_NODE_BIN" ${shellQuote(auditCli)} append \\
  --hq-root ${shellQuote(f.dir)} --repo ${shellQuote(f.auditIdentity.repo)} --pr ${f.auditIdentity.prNumber} \\
  --head "$POST_REMEDIATION_SHA" --outcome failed-without-merge \\
  --closure-authority ham-terminal-remediation \\
  --attempt-json ${shellQuote(join(f.dir, 'gate-cap.json'))} || return 1
test -f ${shellQuote(gateCapAudit)} || return 1
HAM_PHASE_OUTCOME=rebase-conflict
return 21
`);
      writeFileSync(join(f.dir, 'gate-cap.json'), JSON.stringify({
        reason: 'max-gate-attempts', attemptPhase: 'hammer-gate-attempt-cap',
      }));
    }
    const startedAt = Date.now();
    const result = await f.close({ ...gitEnv, FIXTURE_LIVE_HEAD: source, FIXTURE_REBASE_REMOTE: remote,
      ...(mode === 'budget-exhausted' ? { FIXTURE_VERIFY_EXIT: '20' } : {}),
      ...(mode === 'identity-unavailable' ? { FIXTURE_IDENTITY_EXIT: '75', FIXTURE_PUBLIC_IDENTITY_EXIT: '75' } : {}),
      ...(mode === 'timeout' ? { FIXTURE_TIMEOUT_ONCE: join(f.dir, 'timeout'), FIXTURE_TIMEOUT_EXIT: '124',
        AGENT_OS_CONFIG_PATH: config } : {}),
      ...(auditExit ? { FIXTURE_TERMINAL_AUDIT_EXIT: String(auditExit) } : {}),
      FIXTURE_GREEN_HEAD: 'any', FIXTURE_LATE_CONFLICTS: '1' });
    const finishedAt = Date.now();
    const expected = auditExit ? [auditExit, 'procedure-step-failed'] : {
      clean: [20, 'exact-head-review-required'], timeout: [20, 'exact-head-review-required'], 'semantic-conflict': [21, 'needs-rebase-repair'],
      'budget-exhausted': [20, 'needs-rebase-repair'], 'changed-patch': [20, 'exact-head-review-required'],
      'identity-unavailable': [75, 'public-identity-unavailable'] }[mode];
    assert.deepEqual([result.status, result.closeResult?.outcome], expected, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.closeResult.status, expected[0]);
    assert.equal(result.closeResult.leaseHeld, false);
    const events = f.events();
    const remoteHead = git(`--git-dir=${remote}`, 'rev-parse', 'refs/heads/feature');
    if (mode === 'identity-unavailable') {
      assert.equal(remoteHead, source);
      assert.ok(!events.some(event => /^(publish publication-only=1|gh pr merge)/.test(event)), events.join('\n'));
      return;
    }
    if (auditExit) {
      assert.ok(events.includes(`terminal-audit needs-rebase-repair ${source}`), events.join('\n'));
      assert.equal(remoteHead, source);
    } else if (mode === 'identity-unavailable') {
      assert.equal(remoteHead, source);
      assert.match(result.stderr, /HAM conflict repair: public-identity-unavailable/);
    } else if (mode === 'semantic-conflict' || mode === 'budget-exhausted') {
      assert.equal(remoteHead, source);
      const audit = readAmaAuditEntry(f.dir, f.auditIdentity.repo, f.auditIdentity.prNumber, source);
      const { continuation, reason, launchRequestId, stopOrigin } = audit.attempts.at(-1);
      assert.deepEqual([audit.status, reason, launchRequestId, stopOrigin], ['deferred', 'needs-rebase-repair', 'lrq_fixture', 'closer']);
      assert.deepEqual(continuation, { kind: 'redrive', owner: 'watcher', headSha: source,
        notBefore: new Date(continuation.notBefore).toISOString(), lease: 'fresh' });
      if (mode === 'budget-exhausted') {
        assert.equal(audit.attempts.at(-2)?.attemptPhase, 'hammer-gate-attempt-cap', result.stdout);
        assert.equal(audit.attempts.at(-2).launchRequestId, launchRequestId);
      }
      const notBefore = Date.parse(continuation.notBefore);
      // The parent and audit subprocess both use wall time, which can step during the close.
      const clockSkewMs = 1_000;
      assert.ok(notBefore >= startedAt - clockSkewMs && notBefore <= finishedAt + clockSkewMs,
        `Redrive scheduled at ${continuation.notBefore} outside the close run`);
      assert.equal(git('diff', '--name-only', '--diff-filter=U'), mode === 'semantic-conflict' ? 'src/example.mjs' : '');
    } else {
      assert.notEqual(remoteHead, source);
      git('merge-base', '--is-ancestor', base, remoteHead);
      const yieldIndex = events.indexOf('release --yield final-gate-conflict lease=ml_fixture');
      const validateIndex = events.findIndex(event => event.startsWith('validate '));
      const pushIndex = events.findIndex(event => event.startsWith('publish publication-only=1 held=0'));
      assert.ok(yieldIndex >= 0 && yieldIndex < validateIndex && validateIndex < pushIndex, events.join('\n'));
    }
    const merges = events.filter(event => event.startsWith('gh pr merge'));
    assert.deepEqual(merges, []);
    if (remoteHead !== source) assert.ok(events.includes(`review-handoff ${remoteHead} --exact-head`));
    if (mode === 'timeout') {
      assert.equal(events.filter(event => event.startsWith('controller-run ')).length, 2);
      assert.ok(events.indexOf('controller-drained') < events.findIndex(event => event.startsWith('publish publication-only=1')));
    }
  });
}

test('a drained validation timeout publishes the repaired rebase for exact-head review', async t => {
  for (const green of [false, true]) {
    const f = conflictRebaseFixture(t);
    const result = await f.close({ FIXTURE_TIMEOUT_ONCE: f.timeout, FIXTURE_NEEDS_REVALIDATION: '1',
      FIXTURE_GREEN_HEAD: green ? f.head : f.shas.head });
    assert.equal(result.status, 20, result.stderr);
    assert.equal(result.closeResult.outcome, 'exact-head-review-required');
    assert.equal(f.remoteHead(), f.head);
    const events = f.events();
    const publish = events.findIndex(event => event.startsWith('publish publication-only=1 held=0'));
    assert.ok(publish > events.indexOf('validation-timeout'), events.join('\n'));
    const wait = events.indexOf(`required-ci head=${f.head}`);
    assert.ok(wait > publish && events.indexOf(`review-handoff ${f.head} --exact-head`) > wait, events.join('\n'));
    // Only the initial battery starts. The launcher and fresh round reuse its receipt.
    assert.equal(events.filter(event => event.startsWith('validate --canonical ')).length, 1, events.join('\n'));
    assert.equal(events.filter(event => event === 'validation-timeout').length, 1, events.join('\n'));
    assert.equal([...result.stderr.matchAll(/hammer-validate: local-validation-unknown-github-required-gate-authoritative:/g)].length,
      2, result.stderr);
    assert.ok(!events.some(event => event.startsWith('gh pr merge')));
  }
});

test('a real child-check timeout publishes conflict repair after the controller confirms the drain', async t => {
  const f = conflictRebaseFixture(t);
  const dir = join(f.checkout, 'scripts/ci-mirror');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run-ci-mirror.py'), readFileSync(join(root, 'test/fixtures/ci-mirror-contract.py')));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify({ 'path-glob': { 'src/**': [
    { name: 'slow', command: 'fixture-command full-suite', tier: 'slow' },
    { name: 'OSS-readiness enforced gate', command: 'python3 scripts/audit-oss-readiness-hardcodes.py --strict' },
    { name: 'unit', command: 'fixture-command unit' },
  ] } }));
  // Keep the synthetic validator in the checkout without expanding the PR diff.
  writeFileSync(join(f.checkout, '.git/info/exclude'), '/scripts/ci-mirror/\n');
  const planPath = join(f.run, 'close-plan.json');
  const plan = JSON.parse(readFileSync(planPath));
  delete plan.validationFiles;
  writeFileSync(planPath, JSON.stringify(plan));
  const localChecks = join(f.dir, 'local-checks');
  const result = await f.close({ FIXTURE_REAL_CONTROLLER: '1', FIXTURE_REAL_VALIDATE: '1',
    PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LOCAL_CHECKS: localChecks,
    FIXTURE_CHILD_TIMEOUT: 'unit', HAM_LOCAL_VALIDATION_CI_DEDUP: '0' }, undefined, 60_000);
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(f.remoteHead(), f.head);
  // The validator survives its check's deadline, so one controller round validates,
  // publishes and waits for exact-head CI without a second round.
  assert.equal(f.events().filter(event => event.startsWith('controller-run ')).length, 1);
  assert.equal(f.events().filter(event => event.startsWith('validate ')).length, 1);
  assert.ok(f.events().filter(event => event.startsWith('validate ')).every(event => event === 'validate --canonical -- src/example.mjs'));
  assert.match(result.stderr, /child-check-timeout .*cleanup=finished status=124/);
  assert.equal(readFileSync(localChecks, 'utf8'), 'fixture-command unit\n');
  const receipt = JSON.parse(readFileSync(join(f.run, `validation-deferred-${f.head}.json`)));
  assert.equal(receipt.validation, 'unknown');
  assert.equal(receipt.reason, 'child-check-timeout');
  assert.equal(receipt.cleanup, 'finished');
  assert.equal(receipt.publishable, true);
  assert.equal(receipt.localFailureObserved, false);
  const events = f.events();
  const wait = events.indexOf(`required-ci head=${f.head}`);
  assert.ok(events.findIndex(event => event.startsWith('publish ')) > -1 && wait > events.findIndex(event => event.startsWith('publish ')), events.join('\n'));
  assert.ok(!events.some(event => event.startsWith('gh pr merge')));
});

// CONFLICTCONVERGE-01: a PR that conflicts with its base and carries a local
// remediation commit the PR lacks. The live PR is still the reviewed head.
function conflictingRemediationFixture(t, { mergeable = 'CONFLICTING', clean = true } = {}) {
  const f = hammerFixture(t, { liveHead: 'reviewed' });
  const gitEnv = { ...f.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: f.checkout, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv }).trim();
  const remote = join(f.dir, 'remote.git');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', `${f.shas.reviewed}:refs/heads/feature`);
  git('checkout', '-qb', 'upstream', f.shas.reviewed);
  mkdirSync(join(f.checkout, 'src'), { recursive: true });
  if (clean) {
    writeFileSync(join(f.checkout, 'upstream-only.txt'), 'base only\n');
    git('add', 'upstream-only.txt');
  } else {
    writeFileSync(join(f.checkout, 'src/example.mjs'), 'export const upstream = true;\n');
    git('add', 'src/example.mjs');
  }
  git('commit', '-qm', 'Synthetic base advancement');
  const base = git('rev-parse', 'HEAD');
  git('push', '-q', 'origin', 'HEAD:refs/heads/main');
  git('checkout', '-q', '--detach', f.shas.head);
  const inputs = join(f.run, 'inputs.sh');
  writeFileSync(inputs, `${readFileSync(inputs, 'utf8')}
ham_bounded_git_sync() { git fetch -q origin "$@"; }
ham_pr() {
  printf '{"state":"OPEN","isDraft":false,"headRefOid":"%s","baseRefName":"main","headRefName":"feature"}\\n' \\
    "$(git --git-dir="$FIXTURE_REBASE_REMOTE" rev-parse refs/heads/feature)"
}
`);
  const config = join(f.dir, 'config.yaml');
  writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts: [unit]\n');
  const close = (extra = {}, planName, timeoutMs) => f.close({ ...gitEnv, FIXTURE_REBASE_REMOTE: remote,
    FIXTURE_MERGEABLE: mergeable, AGENT_OS_CONFIG_PATH: config, FIXTURE_GREEN_HEAD: 'any', ...extra }, planName, timeoutMs);
  const pushLog = `${f.dir}/events.log.pushes`;
  const pushes = () => (existsSync(pushLog) ? readFileSync(pushLog, 'utf8').trim().split('\n') : []);
  return { ...f, git, close, base, pushes, remoteHead: () => git(`--git-dir=${remote}`, 'rev-parse', 'refs/heads/feature') };
}

// CONFLICTCONVERGE-01: install the synthetic mirror battery the real validator
// selects for a replay, and drop the plan's explicit file list so it does.
function installMirrorBattery(f) {
  const dir = join(f.checkout, 'scripts/ci-mirror');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run-ci-mirror.py'), readFileSync(join(root, 'test/fixtures/ci-mirror-contract.py')));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify({ 'path-glob': { 'src/**': [
    { name: 'OSS-readiness enforced gate', command: 'python3 scripts/audit-oss-readiness-hardcodes.py --strict' },
    { name: 'unit', command: 'fixture-command unit' },
  ] } }));
  writeFileSync(join(f.checkout, '.git/info/exclude'), '/scripts/ci-mirror/\n');
  const planPath = join(f.run, 'close-plan.json');
  const plan = JSON.parse(readFileSync(planPath));
  delete plan.validationFiles;
  writeFileSync(planPath, JSON.stringify(plan));
  return join(f.dir, 'local-checks');
}

test('CONFLICTCONVERGE-01: a conflicting PR with a local remediation is repaired onto its base before one review handoff', async t => {
  const f = conflictingRemediationFixture(t);
  // The replay must derive its changed paths from the repaired base.
  const planPath = join(f.run, 'close-plan.json');
  writeFileSync(planPath, JSON.stringify({ ...f.plan, validationFiles: ['remediation-plan-only.txt'] }));
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  // The remediation publishes first, then the exact replay of it onto the base.
  const [remediation, replay, ...rest] = f.pushes();
  assert.equal(remediation, f.shas.head);
  assert.deepEqual(rest, []);
  assert.equal(f.remoteHead(), replay);
  assert.notEqual(replay, remediation);
  f.git('merge-base', '--is-ancestor', f.base, replay);
  assert.equal(f.git('log', '--format=%s', `${f.base}..${replay}`), 'Synthetic remediation');
  const events = f.events();
  assert.deepEqual(events.filter(event => /^(validate |publish |review-handoff )/.test(event)), [
    'validate --canonical -- remediation-plan-only.txt',
    'publish publication-only=1 held=0 total=1 doc=not applicable',
    'validate --canonical -- src/example.mjs',
    'publish publication-only=1 held=0 total=1 doc=not applicable',
    `review-handoff ${replay} --exact-head`,
  ], events.join('\n'));
  assert.ok(!events.some(event => event.startsWith('gh pr merge')));
  assert.equal(readFileSync(join(f.run, 'final-gate-rebases'), 'utf8').trim(), '1');
});

test('a legacy replay binding without a base falls back to the plan validation files', async t => {
  const f = conflictRebaseFixture(t);
  const binding = join(f.run, 'conflict-repair-publish.env');
  writeFileSync(binding, readFileSync(binding, 'utf8').replace(/^base=.*\n/m, ''));
  writeFileSync(join(f.run, 'close-plan.json'), JSON.stringify({ ...f.plan, validationFiles: ['src/example.mjs'] }));
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.deepEqual(f.events().filter(event => event.startsWith('validate ')), ['validate --canonical -- src/example.mjs']);
  assert.equal(f.remoteHead(), f.head);
});

for (const mergeable of ['MERGEABLE', 'UNKNOWN']) {
  test(`CONFLICTCONVERGE-01: a ${mergeable} PR with a local remediation is published and reviewed as before`, async t => {
    const f = conflictingRemediationFixture(t, { mergeable });
    const result = await f.close();
    assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.closeResult.outcome, 'exact-head-review-required');
    assert.deepEqual(f.pushes(), [f.shas.head]);
    assert.equal(f.remoteHead(), f.shas.head);
    assert.ok(!existsSync(join(f.run, 'final-gate-rebases')));
    assert.deepEqual(f.events().filter(event => /^(validate |publish |review-handoff )/.test(event)), [
      'validate --canonical -- src/example.mjs',
      'publish publication-only=1 held=0 total=1 doc=not applicable',
      `review-handoff ${f.shas.head} --exact-head`,
    ]);
  });
}

test('CONFLICTCONVERGE-01: an exhausted conflict budget stops with needs-rebase-repair on the published remediation', async t => {
  const f = conflictingRemediationFixture(t);
  writeFileSync(join(f.run, 'final-gate-rebases'), '2\n');
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'needs-rebase-repair');
  assert.equal(result.closeResult.leaseHeld, false);
  assert.deepEqual(f.pushes(), [f.shas.head]);
  assert.equal(f.remoteHead(), f.shas.head);
  const events = f.events();
  assert.ok(events.includes(`terminal-audit needs-rebase-repair ${f.shas.head}`), events.join('\n'));
  assert.ok(!events.some(event => /^(review-handoff|gh pr merge)/.test(event)));
  const audit = readAmaAuditEntry(f.dir, f.auditIdentity.repo, f.auditIdentity.prNumber, f.shas.head);
  assert.equal(audit.attempts.at(-1).reason, 'needs-rebase-repair');
});

test('CONFLICTCONVERGE-01: a semantic conflict stops with needs-rebase-repair and leaves the replay unpublished', async t => {
  const f = conflictingRemediationFixture(t, { clean: false });
  const result = await f.close();
  assert.equal(result.status, 21, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'needs-rebase-repair');
  assert.deepEqual(f.pushes(), [f.shas.head]);
  assert.equal(f.remoteHead(), f.shas.head);
  assert.ok(!f.events().some(event => /^(review-handoff|gh pr merge)/.test(event)));
});

test('CONFLICTCONVERGE-01: a replay with an observed local failure is not published', async t => {
  const f = conflictingRemediationFixture(t);
  const result = await f.close({ FIXTURE_REPLAY_FAIL: '1' });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'validation-failed');
  assert.deepEqual(f.pushes(), [f.shas.head]);
  assert.equal(f.remoteHead(), f.shas.head);
  assert.ok(!f.events().some(event => /^(review-handoff|gh pr merge)/.test(event)));
});

test('CONFLICTCONVERGE-01: a PR head that moves before the repair stops without publishing the replay', async t => {
  const f = conflictingRemediationFixture(t);
  const inputs = join(f.run, 'inputs.sh');
  // The PR head moves between the remediation push and the repair's head check.
  writeFileSync(inputs, `${readFileSync(inputs, 'utf8')}
ham_pr() {
  printf '{"state":"OPEN","isDraft":false,"headRefOid":"%s","baseRefName":"main","headRefName":"feature"}\\n' \\
    "$(printf '%040d' 7)"
}
`);
  const result = await f.close();
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'head-changed');
  assert.deepEqual(f.pushes(), [f.shas.head]);
  assert.ok(!f.events().some(event => /^(review-handoff|gh pr merge)/.test(event)));
});

for (const variant of ['clean', 'artifacts']) test(`CONFLICTCONVERGE-01: a replay whose battery times out with no local failure is published (${variant} checkout)`, async t => {
  const f = conflictRebaseFixture(t);
  const localChecks = installMirrorBattery(f);
  const result = await f.close({ FIXTURE_REAL_CONTROLLER: '1', FIXTURE_REAL_VALIDATE: '1',
    PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LOCAL_CHECKS: localChecks,
    FIXTURE_HANG: 'unit', FIXTURE_NOMINAL_TIMEOUT: '3', FIXTURE_GREEN_HEAD: f.head,
    ...(variant === 'artifacts' ? { FIXTURE_HANG_DIRTY: 'build-output.tmp' } : {}),
    HAM_LOCAL_VALIDATION_CI_DEDUP: '0' }, undefined, 90_000);
  const receipt = JSON.parse(readFileSync(join(f.run, `validation-deferred-${f.head}.json`)));
  // The short deadline also caps the idle limit, so either timer can fire first.
  assert.match(receipt.reason, /^(absolute-timeout|no-progress-timeout)$/, `${result.stdout}\n${result.stderr}`);
  assert.match(readFileSync(localChecks, 'utf8'), /^fixture-command unit$/m);
  assert.equal(receipt.localFailureObserved, false);
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(f.remoteHead(), f.head);
  const events = f.events();
  assert.ok(events.includes(`review-handoff ${f.head} --exact-head`), events.join('\n'));
  assert.ok(!events.some(event => event.startsWith('gh pr merge')));
  // The battery's debris is gone and the receipt binds the exact committed head.
  assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: f.checkout, encoding: 'utf8' }), '');
  assert.equal(JSON.parse(readFileSync(join(f.run, `validation-deferred-${f.head}.json`))).cleanCheckout, true);
});

// The restore is bounded to an inconclusive replay: an observed failure or an
// ordinary (non-replay) head keeps the dirty checkout unpublishable.
for (const [name, extra, replay] of [
  ['a replay with an observed local failure', { FIXTURE_HANG_TAP: '1' }, true],
  ['an ordinary head', {}, false],
]) {
  test(`CONFLICTCONVERGE-01: ${name} whose battery left artifacts is not restored or published`, async t => {
    const f = conflictRebaseFixture(t);
    const localChecks = installMirrorBattery(f);
    if (!replay) {
      // An env file naming another head leaves the checkout an ordinary head.
      const env = join(f.run, 'conflict-repair-publish.env');
      writeFileSync(env, readFileSync(env, 'utf8').replace(/^head=.*$/m, `head=${'0'.repeat(40)}`));
    }
    const result = await f.close({ FIXTURE_REAL_CONTROLLER: '1', FIXTURE_REAL_VALIDATE: '1',
      PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LOCAL_CHECKS: localChecks,
      FIXTURE_HANG: 'unit', FIXTURE_NOMINAL_TIMEOUT: '3', FIXTURE_HANG_DIRTY: 'build-output.tmp',
      FIXTURE_GREEN_HEAD: f.head, HAM_LOCAL_VALIDATION_CI_DEDUP: '0', ...extra }, undefined, 90_000);
    assert.notEqual(result.status, 20, `${result.stdout}\n${result.stderr}`);
    assert.equal(f.remoteHead(), f.shas.head);
    assert.ok(!f.events().some(event => /^(publish |review-handoff |gh pr merge)/.test(event)));
    assert.ok(existsSync(join(f.checkout, 'build-output.tmp')));
  });
}

test('a replay keeps its artifacts when validation evidence is missing or cannot authorize publication', async t => {
  for (const evidence of ['missing', 'unsupported reason']) await t.test(evidence, async t => {
    const f = conflictRebaseFixture(t);
    installMirrorBattery(f);
    const receipt = join(f.run, 'validation-evidence.json');
    if (evidence !== 'missing') writeFileSync(receipt, JSON.stringify({ head: f.head, checks: [] }));
    writeFileSync(join(f.run, `validation-deferred-${f.head}.json`), JSON.stringify({
      schemaVersion: 1, head: f.head, validation: 'unknown', reason: evidence === 'missing' ? 'absolute-timeout' : 'unknown-reason',
      localFailureObserved: false, cleanCheckout: false, cleanup: 'finished', localValidationReceipt: receipt,
    }));
    writeFileSync(join(f.checkout, 'build-output.tmp'), 'keep for diagnosis');
    const result = await f.close({ FIXTURE_REAL_CONTROLLER: '1', FIXTURE_REAL_VALIDATE: '1', PATH: `${f.bin}:${process.env.PATH}` });
    assert.notEqual(result.status, 20, `${result.stdout}\n${result.stderr}`);
    assert.equal(f.remoteHead(), f.shas.head);
    assert.equal(readFileSync(join(f.checkout, 'build-output.tmp'), 'utf8'), 'keep for diagnosis');
  });
});

test('a scope disclosure failure after publication still hands off review', async t => {
  const f = conflictRebaseFixture(t);
  const result = await f.close({ FIXTURE_TIMEOUT_ONCE: f.timeout,
    FIXTURE_SCOPE_DISCLOSURE_FAIL: '1', FIXTURE_GREEN_HEAD: f.head });
  assert.equal(result.status, 20, result.stderr);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(f.remoteHead(), f.head);
  assert.match(result.stdout, /status=1 outcome=pushed-attestation-unavailable/);
  const events = f.events();
  assert.ok(events.includes(`review-handoff ${f.head} --exact-head`));
  assert.ok(!events.some(event => event.startsWith('terminal-audit ')));
});

test('a passing conflict repair hands off before subsequent exact-head checks', async t => {
  for (const moved of [false, true]) {
    const f = conflictRebaseFixture(t);
    const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_GREEN_HEAD: f.head,
      FIXTURE_ADVANCE_REBASE: moved ? '1' : '' });
    const events = f.events();
    assert.equal(result.status, 20, result.stderr);
    assert.equal(events.filter(event => event.startsWith('validate ')).length, 1, events.join('\n'));
    assert.ok(events.includes(`review-handoff ${f.remoteHead()} --exact-head`), events.join('\n'));
  }
});

test('conflict-repair timeout or load stop leaves publication to a fresh round after supervisor drain', async t => {
  for (const status of [75, 124, 137, 143]) {
    const f = conflictRebaseFixture(t);
    const result = await f.close({ FIXTURE_TIMEOUT_ONCE: f.timeout, FIXTURE_TIMEOUT_EXIT: String(status),
      FIXTURE_GREEN_HEAD: f.head });
    assert.equal(result.status, 20, result.stderr);
    assert.equal(f.remoteHead(), f.head);
    const events = f.events();
    assert.equal(events.filter(event => event.startsWith('controller-run ')).length, 2);
    assert.ok(events.indexOf('controller-drained') < events.indexOf(`review-handoff ${f.head} --exact-head`));
    assert.ok(events.indexOf('controller-drained') < events.findIndex(event => event.startsWith('publish ')));
  }
});

test('a failure in the final validation evidence prevents publication', async t => {
  const f = conflictRebaseFixture(t);
  const result = await f.close({ FIXTURE_TIMEOUT_ONCE: f.timeout, FIXTURE_VALIDATION_EVIDENCE: 'failed' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /"outcome":"validation-failed"/);
  assert.equal(f.remoteHead(), f.shas.head);
  const events = f.events();
  assert.ok(!events.some(event => /^(publish|wait-ci|gh pr merge)/.test(event)));
  assert.deepEqual(events.filter(event => event.startsWith('check-deferred ')),
    ['check-deferred preflight', `check-deferred ${f.head}`]);
  const audit = readAmaAuditEntry(f.env.HAM_HQ_ROOT || f.dir, f.auditIdentity.repo, f.auditIdentity.prNumber, f.shas.head);
  assert.equal(audit.attempts.at(-1).reason, 'validation-failed');
  assert.deepEqual(audit.attempts.at(-1).validationFailure.testNames, ['fixture regression']);
  assert.match(audit.attempts.at(-1).validationFailure.outputTail, /expected checksum/);
});

test('the close preflight preserves an unexpected validator exit', async t => {
  const f = hammerFixture(t);
  const result = await f.close({ FIXTURE_PREFLIGHT_EXIT: '42' });
  assert.equal(result.status, 42, result.stderr);
  assert.match(result.stderr, /validation preflight exited with status 42/);
  assert.doesNotMatch(result.stdout, /canonical-validation-deferred/);
  assert.deepEqual(f.events(), ['check-deferred preflight']);
});

test('a published rebase without declared CI authority still hands off to exact-head review', async t => {
  const f = conflictRebaseFixture(t, { declared: false });
  const result = await f.close({ FIXTURE_TIMEOUT_ONCE: f.timeout });
  assert.equal(result.status, 20, result.stderr);
  assert.equal(result.closeResult.outcome, 'exact-head-review-required');
  assert.equal(result.closeResult.postRemediationSha, f.head);
  assert.equal(f.remoteHead(), f.head);
  assert.ok(f.events().includes(`review-handoff ${f.head} --exact-head`));
  assert.ok(!f.events().some(event => /^(acquire|wait-ci|gh pr merge)/.test(event)));
});

test('the close skips only explicitly mapped, successful exact-head mirror checks and reports each decision', async t => {
  const f = mirrorFixture(t, {
    entries: [
      ['covered', { ci_jobs: ['build', 'lint'] }], ['skipped', { ci_jobs: ['skipped', 'build'] }],
      ['neutral', { ci_jobs: ['neutral'] }], ['old', { ci_jobs: ['old'] }],
      ['unmapped', {}], ['host', { ci_jobs: ['build'], local_only: true }],
      ['missing', { ci_jobs: ['missing'] }], ['duplicate', { ci_jobs: ['duplicate'] }],
      ['wrong-app', { ci_jobs: ['wrong-app'] }],
      ['ratchet', { ci_jobs: ['build'], command: 'python3 scripts/host-check.py' }],
    ],
    runs: [
      ['build'], ['lint'], ['skipped', { conclusion: 'skipped' }], ['neutral', { conclusion: 'neutral' }],
      ['old', { head_sha: 'a'.repeat(40) }], ['duplicate'], ['duplicate', { status: 'in_progress' }],
      ['wrong-app', { app: { slug: 'other-app' } }],
    ],
  });
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), [...['skipped', 'neutral', 'old', 'unmapped', 'host', 'missing', 'duplicate', 'wrong-app']
    .map(name => `fixture-command ${name}`), 'python3 scripts/host-check.py']);
  const [receipt] = result.closeResult.localValidation;
  assert.equal(receipt.head, f.head);
  assert.deepEqual(receipt.checks[0], { name: 'covered', cwd: null, status: 'ci-covered',
    commandSha256: createHash('sha256').update('fixture-command covered').digest('hex'),
    manifest: 'scripts/ci-mirror/checks.json',
    manifestSha256: createHash('sha256').update(readFileSync(join(f.checkout, 'scripts/ci-mirror/checks.json'))).digest('hex'),
    reason: 'exact-head-ci-success', jobs: [{ name: 'build', runId: '123' }, { name: 'lint', runId: '123' }] });
  assert.deepEqual(receipt.checks.slice(1).map(row => [row.status, row.reason]), [
    ['run', 'ci-job-skipped'], ['run', 'ci-job-neutral'], ['run', 'ci-job-head-mismatch'], ['run', 'no-ci-mapping'],
    ['run', 'local-only'], ['run', 'ci-job-missing'], ['run', 'ci-job-ambiguous'],
    ['run', 'ci-job-identity-unverified'], ['run', 'local-only'],
  ]);
  assert.equal(f.calls().length, 4);
  assert.equal((await f.run()).status, 0);
  assert.ok(f.calls().slice(4).every(call => call.includes('If-None-Match: "fixture"')));
});

test('a repository with workflow-level coverage alone runs the selected battery without coverage requests', async t => {
  const f = mirrorFixture(t, { entries: [['verify', {}]], runs: [['verify']] });
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), ['fixture-command verify']);
  assert.deepEqual(f.calls(), []);
  assert.equal(result.closeResult.localValidation[0].checks[0].reason, 'no-ci-mapping');
});

test('a non-matching skip probe executes the check locally and reports its actual failure', async t => {
  const f = mirrorFixture(t, { entries: [['verify', { ci_jobs: ['build'] }]],
    runs: [['build']], localFailure: 'verify' });
  const result = await f.run({ FIXTURE_SKIP_REASON: 'prefixed: ci-covered' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), ['fixture-command verify']);
  assert.deepEqual(result.closeResult.localValidation[0].checks, [{
    name: 'verify', cwd: null, status: 'failed', reason: 'ci-evidence-unavailable',
    commandSha256: createHash('sha256').update('fixture-command verify').digest('hex'),
    result: 'inconclusive', localReason: 'synthetic timeout',
  }]);
});

test('upstream signatures retain evidence across duplicate selection and submodule contexts', async t => {
  const f = mirrorFixture(t, { entries: [['covered', { ci_jobs: ['build'] }]],
    runs: [['build']], subcontext: true, duplicateGlobs: true });
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), ['fixture-command sub-local']);
  assert.deepEqual(result.closeResult.localValidation[0].checks.map(({ name, cwd, status }) => ({ name, cwd, status })), [
    { name: 'covered', cwd: null, status: 'ci-covered' },
    { name: 'sub-covered', cwd: 'tools/adversarial-review', status: 'ci-covered' },
    { name: 'sub-local', cwd: 'tools/adversarial-review', status: 'run' },
  ]);
});

test('a module-level mirror refusal preserves the environment failure without claiming coverage', async t => {
  const f = mirrorFixture(t, { entries: [['covered', { ci_jobs: ['build'] }]], runs: [['build']] });
  const result = await f.run({ FIXTURE_IMPORT_EXIT: '76' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.closeResult.outcome, 'merged');
  assert.deepEqual(f.local(), []);
  assert.deepEqual(result.closeResult.localValidation[0].checks.map(row => [row.status, row.reason, row.exitStatus]), [
    ['interrupted', 'canonical-mirror-environment-unavailable', 76],
  ]);
});

test('coverage reads preserve the reserved budget and fall back locally below the polling floor', async t => {
  const f = mirrorFixture(t, { entries: [['verify', { ci_jobs: ['build'] }]], runs: [['build']] });
  f.lowBudget();
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.calls(), []);
  assert.deepEqual(f.local(), ['fixture-command verify']);
  assert.equal(result.closeResult.localValidation[0].checks[0].reason, 'ci-budget-deferred');
});

test('PR changes to local-only markers or CI mappings cannot grant coverage', async t => {
  for (const fields of [{ local_only: true, ci_jobs: ['build'] }, { ci_jobs: ['trusted'] }]) {
    const f = mirrorFixture(t, { entries: [['verify', { ci_jobs: ['build'] }]], runs: [['build']],
      baseDrift: { 'path-glob': { 'src/**': [{ name: 'verify', command: 'fixture-command verify', ...fields }] } } });
    const result = await f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.local(), ['fixture-command verify']);
    assert.equal(result.closeResult.localValidation[0].checks[0].reason, 'manifest-base-mismatch');
    assert.ok(f.calls().every(call => !call[1].includes('/check-runs')));
  }
});

test('unreadable evidence, changed manifests and the off switch retain local validation and its failure outcome', async t => {
  const scenarios = [
    [{ manifestFailure: true }, {}, 'manifest-read-failed'],
    [{ remoteDrift: true }, {}, 'manifest-head-mismatch'],
    [{ baseDrift: {} }, {}, 'manifest-base-mismatch'],
    [{ baseFailure: true }, {}, 'manifest-read-failed'],
    [{ checkFailure: true }, {}, 'ci-check-read-failed'],
    [{ checkFailure: 'unauthorized' }, {}, 'ci-check-read-failed'],
    [{ partialChecks: true }, {}, 'ci-check-read-failed'],
    [{}, { HAM_LOCAL_VALIDATION_CI_DEDUP: '0' }, 'ci-dedup-disabled'],
  ];
  for (const [options, env, reason] of scenarios) {
    const f = mirrorFixture(t, { entries: [['verify', { ci_jobs: ['build'] }]], runs: [['build']],
      localFailure: 'verify', ...options });
    const result = await f.run(env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.closeResult.localValidation[0].validation, 'unknown');
    assert.deepEqual(f.local(), ['fixture-command verify']);
    assert.deepEqual(result.closeResult.localValidation[0].checks, [{
      name: 'verify', cwd: null, status: 'failed',
      commandSha256: createHash('sha256').update('fixture-command verify').digest('hex'), reason, result: 'inconclusive', localReason: 'synthetic timeout',
    }]);
    assert.ok(f.events().some(event => event.startsWith('wait-ci')));
    assert.equal(f.earlyAuditExists(), false, 'optional reads must not write a terminal audit');
    if (reason === 'ci-dedup-disabled') assert.deepEqual(f.calls(), []);
  }
});

test('the launcher resolves an unset or empty Node pin through the real inputs runtime resolver', async t => {
  for (const pin of [undefined, '']) {
    const f = hammerFixture(t);
    const result = await f.close({ HAM_NODE_BIN: pin, AGENT_OS_NODE_BIN: undefined,
      PATH: `${join(f.dir, 'fake-bin')}:/usr/bin:/bin` });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.closeResult.outcome, 'merged');
    assert.ok(f.events().includes('resolve-environment'));
  }
});

for (const [stage, alreadyPublished, status, outcome] of [
  ['before publication', false, 20, 'exact-head-review-required'],
  ['during verify-head revalidation', true, 0, 'merged'],
]) {
  test(`fallback validation ${stage} preserves unusual git paths as individual validator arguments`, async t => {
    const f = hammerFixture(t);
    const paths = ['src/with space.mjs', 'src/with\ttab.mjs', 'src/with\nnewline.mjs',
      'src/café.mjs', 'src/with"quote.mjs', 'src/with\\backslash.mjs'];
    for (const path of paths) writeFileSync(join(f.checkout, path), 'export const fixed = true;\n');
    execFileSync('git', ['add', '--', ...paths], { cwd: f.checkout });
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-verify', '-qm', 'Synthetic unusual paths'], { cwd: f.checkout });
    const { validationFiles: _omitted, ...plan } = f.plan;
    writeFileSync(join(f.run, 'close-plan.json'), JSON.stringify(plan));
    const argvPath = join(f.dir, 'validation-argv.jsonl');
    const localHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: f.checkout, encoding: 'utf8' }).trim();
    const result = await f.close({
      FIXTURE_LIVE_HEAD: alreadyPublished ? localHead : f.shas.reviewed,
      FIXTURE_NEEDS_REVALIDATION: '1',
      FIXTURE_VALIDATION_ARGV: argvPath,
    });
    assert.equal(result.status, status, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.closeResult.outcome, outcome);
    const phaseEvents = f.events().filter(event => /^(verify-head |publish |review-handoff |validate )/.test(event));
    const validation = phaseEvents.find(event => event.startsWith('validate --canonical -- '));
    assert.ok(validation, phaseEvents.join('\n'));
    if (alreadyPublished) {
      assert.deepEqual(phaseEvents, [
        'verify-head validated=none',
        validation,
        `verify-head validated=${localHead}`,
        'publish publication-only=0 held=1 total=1 doc=not applicable',
      ]);
    } else {
      assert.deepEqual(phaseEvents, [
        validation,
        'publish publication-only=1 held=0 total=1 doc=not applicable',
        `review-handoff ${localHead} --exact-head`,
      ]);
    }
    const calls = readFileSync(argvPath, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.length, 1, 'the controller validates exactly once');
    const [argv] = calls;
    assert.deepEqual(argv.slice(0, 2), ['--canonical', '--']);
    assert.deepEqual(argv.slice(2).sort(), ['src/example.mjs', ...paths].sort());
  });
}

test('a refusal at every stage stops without merge and releases a held lease', async t => {
  for (const [extra, status, outcome, stage, held] of [
    [{ FIXTURE_VERIFY_EXIT: '21', FIXTURE_CONFLICT_LIVE_HEAD: 'a'.repeat(40) }, 20, 'head-changed', 'hammer-verify-head', true],
    [{ FIXTURE_MERGE_REFUSE: '1' }, 20, 'predicate-not-eligible', 'hammer-merge', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '1' }, 1, 'targeted-validation-failed', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '75' }, 75, 'canonical-validation-deferred', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '78' }, 78, 'validation-environment-failed', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '78', FIXTURE_VALIDATION_OUTCOME: 'node-pin-unavailable' },
      78, 'node-pin-unavailable', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '78', FIXTURE_VALIDATION_OUTCOME: 'node-pin-undeclared' },
      78, 'node-pin-undeclared', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '80' },
      78, 'node-pin-unavailable', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '81' },
      78, 'node-pin-undeclared', 'local-validation', true],
    [{ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '75', FIXTURE_VALIDATION_OUTCOME: 'harness-fault:socket-path' },
      75, 'harness-fault:socket-path', 'local-validation', true],
  ]) {
    const f = hammerFixture(t);
    const result = await f.close(extra);
    assert.equal(result.status, status, `${JSON.stringify(extra)}\n${result.stderr}`);
    assert.equal(result.closeResult.outcome, outcome);
    assert.equal(result.closeResult.stage, stage);
    assert.equal(result.closeResult.leaseHeld, false);
    const events = f.events();
    assert.ok(!events.some(event => event.startsWith('gh pr merge')), events.join('\n'));
    if (extra.FIXTURE_CONFLICT_LIVE_HEAD) {
      const releaseAt = events.findIndex(event => event.startsWith('release '));
      const conflictReadAt = events.findIndex(event => event.includes('--json state,isDraft,headRefOid,baseRefName,headRefName'));
      assert.ok(releaseAt >= 0 && conflictReadAt > releaseAt, events.join('\n'));
    }
    if (held) assert.ok(events.some(event => event.startsWith('release ')), events.join('\n'));
    assert.equal(events.filter(event => event === 'acquire').length,
      events.filter(event => event.startsWith('release ')).length, 'every acquisition is released once');
  }
});

test('Node-pin terminal audit failures preserve the audit exit and release the lease', async t => {
  for (const outcome of ['node-pin-unavailable', 'node-pin-undeclared']) {
    for (const status of [21, 70]) {
      const f = hammerFixture(t);
      const result = await f.close({ FIXTURE_NEEDS_REVALIDATION: '1', FIXTURE_VALIDATE_EXIT: '78',
        FIXTURE_VALIDATION_OUTCOME: outcome, FIXTURE_TERMINAL_AUDIT_EXIT: String(status) });
      assert.equal(result.status, status, result.stderr);
      assert.equal(result.closeResult.outcome, 'procedure-step-failed');
      assert.equal(result.closeResult.stage, 'local-validation');
      assert.equal(result.closeResult.leaseHeld, false);
      const events = f.events();
      assert.ok(events.includes(`terminal-audit ${outcome} ${f.shas.head}`), events.join('\n'));
      assert.equal(events.filter(event => event.startsWith('release ')).length, 1);
      assert.ok(!events.some(event => /^(wait-ci|ama-check|gh pr merge)/.test(event)), events.join('\n'));
    }
  }
});

test('the close refuses before any controller or lease when inputs or plan data are missing', async t => {
  const missingInputs = hammerFixture(t);
  rmSync(join(missingInputs.run, 'inputs.sh'));
  let result = await missingInputs.close();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /dispatch-inputs-missing/);
  assert.deepEqual(missingInputs.events(), ['terminal-audit dispatch-inputs-missing']);

  const badPlan = hammerFixture(t);
  writeFileSync(join(badPlan.run, 'close-plan.json'), JSON.stringify({ ...badPlan.plan,
    remediated: { total: 3, blocking: 1, nonBlocking: 1 } }));
  result = await badPlan.close();
  assert.equal(result.status, 65);
  assert.match(result.stderr, /close-plan-invalid: remediated must hold/);
  assert.deepEqual(badPlan.events(), [], 'no environment read, controller or lease');
});

test('close plan data is validated and never carries shell', t => {
  const run = scratch(t, 'hamcontrollerscript-plan-');
  writeFileSync(join(run, 'details.md'), '**Findings addressed**\n');
  const planPath = join(run, 'close-plan.json');
  const plan = { auditDetailsFile: 'details.md', remediated: { total: 0, blocking: 0, nonBlocking: 0 },
    failingTestsFixed: 'suite already green', docCurrency: { status: 'applicable', reason: "it's $(id)" } };
  const parsed = parseClosePlan(JSON.stringify(plan), { planPath, runDir: run });
  assert.equal(parsed.HAM_DOC_CURRENCY_REASON, "it's $(id)");
  for (const [mutation, message] of [
    [{ script: 'echo' }, /unknown keys: script/],
    [{ auditDetailsFile: '../outside.md' }, /does not exist|in HAM_RUN_DIR/],
    [{ docCurrency: { status: 'updated', reason: 'x' } }, /docCurrency.status/],
    [{ docCurrency: { status: 'applicable', reason: 'two\nlines' } }, /docCurrency.reason/],
    [{ validationFiles: ['/etc/passwd'] }, /repository-relative/],
    [{ validationFiles: ['--all'] }, /repository-relative/],
  ]) assert.throws(() => parseClosePlan(JSON.stringify({ ...plan, ...mutation }), { planPath, runDir: run }), message);
});

// ------------------------------------------------------------ helper resolution

test('ham_gh, ham_git and ham_pr resolve to deployed executables with a minimal PATH', async t => {
  const dir = scratch(t, 'hamcontrollerscript-helper-');
  const fakeNode = join(dir, 'node');
  writeFileSync(fakeNode, `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o755 });
  const env = { PATH: '/nonexistent', HAM_NODE_BIN: fakeNode, HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: '42', TMPDIR: dir };
  assert.deepEqual(resolveHammerShellHelper('ham_gh', ['pr', 'comment'], { env }),
    { command: fakeNode, args: [join(HAMMER_SERVICE_ROOT, 'bin/metered-gh.mjs'), 'exec-hammer', 'pr', 'comment'] });
  assert.deepEqual(resolveHammerShellHelper('ham_pr', ['--json', 'state'], { env }).args,
    [join(HAMMER_SERVICE_ROOT, 'bin/hammer-pr-read.mjs'), 'fixture/repo', '42', '--json', 'state']);
  assert.deepEqual(resolveHammerShellHelper('git', ['status'], { env }), { command: 'git', args: ['status'] });
  let stdout = '';
  const status = await runHelperStep({ mode: 'mutation', step: 'no-merge-comment', nominal: 5, ceiling: 5,
    command: 'ham_gh', args: ['pr', 'comment', '42'], env }, {
    budget: nominal => nominal, stdout: text => { stdout += text; }, stderr: () => {},
    report: () => { throw new Error('no failure expected'); },
  });
  assert.equal(status, 0);
  assert.deepEqual(stdout.trim().split('\n'),
    [join(HAMMER_SERVICE_ROOT, 'bin/metered-gh.mjs'), 'exec-hammer', 'pr', 'comment', '42']);
});

// ------------------------------------------------------------ merge-agent close

function mergeFixture(t, { commands, predecessors = '', ciCostExit = 0, leaseExit = 0, validateExit = 0,
  afterController = false, movedSource = false, prTitle = 'Synthetic change', prBody = 'Synthetic body',
  messageReadExit = 0, messageJson, sanitizerExit = 0, sanitizerOutput, flipCustodyAfter = '',
  custodyRepository = 'fixture/repo', custodyHangs = false, custodyMalformed = false,
  custodyConfigured = Boolean(flipCustodyAfter) || custodyRepository !== 'fixture/repo' || custodyHangs } = {}) {
  const dir = scratch(t, 'hamcontrollerscript-merge-');
  const checkout = join(dir, 'checkout');
  const bin = join(dir, 'fake-bin');
  const run = join(dir, 'run');
  mkdirSync(bin); mkdirSync(run);
  const shas = gitRepo(checkout);
  const source = movedSource ? 'c'.repeat(40) : shas.head;
  const log = join(dir, 'events.log');
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'node'), `#!/bin/bash
log() { printf '%s\\n' "$*" >> "$FIXTURE_LOG"; }
path="$1"; shift
case "\${path##*/}" in
  hammer-validation-runtime.mjs)
    if [ -n "\${FIXTURE_SLOT_RUNTIME:-}" ]; then
      printf '%s\\nfixture-pythonpath\\n' "$FIXTURE_SLOT_RUNTIME"
    fi ;;
  hammer-controller.mjs) log "controller $*" ;;
  merge-lease.mjs)
    case "$1" in
      acquire) log "lease-acquire $*"
        if [ "$FIXTURE_LEASE_EXIT" = 70 ]; then echo '{"parked":true,"reason":"fixture-parked"}'; exit 70; fi
        echo '{"leaseId":"ml_fixture"}' ;;
      release) log "lease-release $*" ;;
      needs-revalidation) echo '{"needsRevalidation":false}' ;;
    esac ;;
  hammer-validate.mjs)
    log "validate $*"
    if [ "\${FIXTURE_BREAK_CUSTODY_CONFIG:-}" = 1 ]; then
      printf 'version: 1\\nfactory_custody: [' > "$AGENT_OS_CONFIG_PATH"
    fi
    exit "$FIXTURE_VALIDATE_EXIT" ;;
  ci-cost-check.mjs) log "ci-cost $*"; exit "$FIXTURE_CI_COST_EXIT" ;;
  merge-commit-body.mjs)
    log sanitizer
    [ "$FIXTURE_SANITIZER_EXIT" = 0 ] || exit "$FIXTURE_SANITIZER_EXIT"
    if [ "\${FIXTURE_SANITIZER_OUTPUT+x}" = x ]; then
      # Consume the pipeline input like the real helper before returning success.
      # Otherwise jq can race this stub's exit and fail with SIGPIPE under pipefail.
      cat >/dev/null
      printf '%s' "$FIXTURE_SANITIZER_OUTPUT"; exit 0
    fi
    exec ${shellQuote(process.execPath)} "$path" "$@" ;;
  *) exec ${shellQuote(process.execPath)} "$path" "$@" ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
args="$*"
printf 'gh %s\\n' "\${args//$'\\n'/\\\\n}" >> "$FIXTURE_LOG"
if [ "$1 $2" = 'pr merge' ]; then printf '%s\\0' "$@" > "$FIXTURE_LOG.merge-argv"; fi
case "$*" in
  "pr view 42 --repo fixture/repo --json title,body")
    [ "$FIXTURE_MESSAGE_READ_EXIT" = 0 ] || exit "$FIXTURE_MESSAGE_READ_EXIT"
    printf '%s\\n' "$FIXTURE_MESSAGE_JSON" ;;
  "pr view 42 --repo fixture/repo --json headRefName,headRefOid,body") echo '{"headRefName":"feature","headRefOid":"${source}","body":""}' ;;
  "pr view 42 --repo fixture/repo --json body --jq"*) printf '%s\\n' "$FIXTURE_PREDECESSORS" ;;
  "pr view 7 --repo fixture/repo --json state --jq"*) echo OPEN ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'git'), `#!/bin/bash
case "$1" in
  fetch) printf 'git %s\\n' "$*" >> "$FIXTURE_LOG"; exit 0 ;;
  push) printf 'git %s\\n' "$*" >> "$FIXTURE_LOG"; exit 0 ;;
  remote) log="git $*"; printf '%s\\n' "$log" >> "$FIXTURE_LOG"; printf 'git@github.com:fixture/repo.git\\n'; exit 0 ;;
  rev-parse) if [ "$2" = --verify ]; then echo "$FIXTURE_BASE"; exit 0; fi ;;
esac
exec ${shellQuote(realGit)} "$@"
`, { mode: 0o755 });
  writeFileSync(join(bin, 'hq'), `#!/bin/sh
printf 'hq %s\\n' "$*" >> "$FIXTURE_LOG"
if [ "$1 $2 $3" = 'factory custody check' ]; then
  if [ "$FIXTURE_CUSTODY_HANGS" = 1 ]; then exec sleep 30; fi
  if [ -n "$FIXTURE_CUSTODY_FLIP_AFTER" ] && grep -q "^$FIXTURE_CUSTODY_FLIP_AFTER" "$FIXTURE_LOG"; then
    printf '%s\\n' '{"repository":"fixture/repo","allowed":false,"reason":"custody-excluded","generation":"${'b'.repeat(64)}"}'
    exit 75
  fi
  printf '%s\\n' '{"repository":"${custodyRepository}","allowed":true,"reason":"agent-os-custody","generation":"${'a'.repeat(64)}"}'
fi
`, { mode: 0o755 });
  writeFileSync(join(run, 'close-commands.json'), JSON.stringify(commands
    ?? { validations: [{ pytest: true, args: ['tests/test_example.py'] }] }));
  const custodyConfig = join(dir, 'config.yaml');
  writeFileSync(custodyConfig, custodyMalformed ? 'version: 1\nfactory_custody: ['
    : custodyConfigured ? 'version: 1\nfactory_custody:\n  excluded_repositories: [fixture/repo]\n' : 'version: 1\n');
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, HAM_NODE_BIN: join(bin, 'node'), HAM_RUN_DIR: run,
    FIXTURE_LOG: log, FIXTURE_BASE: shas.reviewed, FIXTURE_PREDECESSORS: predecessors,
    FIXTURE_CI_COST_EXIT: String(ciCostExit), FIXTURE_LEASE_EXIT: String(leaseExit),
    FIXTURE_VALIDATE_EXIT: String(validateExit), GIT_CONFIG_GLOBAL: '/dev/null',
    FIXTURE_MESSAGE_JSON: messageJson ?? JSON.stringify({ title: prTitle, body: prBody }),
    FIXTURE_MESSAGE_READ_EXIT: String(messageReadExit), FIXTURE_SANITIZER_EXIT: String(sanitizerExit),
    FIXTURE_CUSTODY_FLIP_AFTER: flipCustodyAfter, FIXTURE_CUSTODY_HANGS: custodyHangs ? '1' : '0',
    AGENT_OS_CONFIG_PATH: custodyConfig,
    ...(sanitizerOutput === undefined ? {} : { FIXTURE_SANITIZER_OUTPUT: sanitizerOutput }) };
  let script = join(root, 'bin/merge-agent-close-controller.sh');
  if (afterController) {
    const deployedBin = join(dir, 'deployed', 'bin');
    mkdirSync(deployedBin, { recursive: true });
    for (const helper of ['hammer-node-runtime.sh', 'close-commands.mjs']) {
      writeFileSync(join(deployedBin, helper), readFileSync(join(root, 'bin', helper)));
    }
    symlinkSync(join(root, 'src'), join(dir, 'deployed', 'src'), 'dir');
    const extended = join(deployedBin, 'merge-agent-close-controller.sh');
    writeFileSync(extended, `${readFileSync(script, 'utf8')}\nprintf 'after-controller\\n' >> "$FIXTURE_LOG"\n`);
    script = extended;
  }
  const close = () => runDetached(script,
    ['--repo', 'fixture/repo', '--base', 'main', '--pr', '42', '--commands', join(run, 'close-commands.json')], env, checkout);
  const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const mergeArgv = () => (existsSync(`${log}.merge-argv`)
    ? readFileSync(`${log}.merge-argv`, 'utf8').split('\0').slice(0, -1) : null);
  return { checkout, shas, close, events, mergeArgv, env };
}

test('the standalone publisher releases the merge lease when its local input cannot contain the PR head', async t => {
  const f = mergeFixture(t, { movedSource: true });
  const result = await f.close();
  assert.equal(result.status, 20, result.stderr);
  assert.match(result.stderr, /source-publication-refused/);
  assert.ok(f.events().some(event => event.startsWith('lease-release')));
  assert.ok(!f.events().some(event => /^(?:git push|hq generated-conflicts|validate)/.test(event)));
});

test('the shipped merge-agent controller merges only with --match-head-commit on the validated head', async t => {
  const f = mergeFixture(t);
  const admission = join(f.env.HAM_RUN_DIR, 'admit');
  writeFileSync(admission, `#!/bin/bash
printf 'slot-wait\\n' >> "$FIXTURE_LOG"
if /usr/bin/grep -q '^lease-acquire' "$FIXTURE_LOG"; then exit 99; fi
export HAM_VALIDATION_SLOT='{"admission":"wait_ceiling","waitSeconds":300}'
shift 3
exec "$@"
`, { mode: 0o755 });
  f.env.FIXTURE_SLOT_RUNTIME = admission;
  const result = await f.close();
  assert.equal(result.status, 0, result.stderr);
  const events = f.events();
  const at = prefix => events.findIndex(event => event.startsWith(prefix));
  assert.equal(at('slot-wait'), 0);
  assert.ok(at('controller assert-owner') < at('lease-acquire'));
  assert.ok(at('lease-acquire') < at('hq generated-conflicts rebase'));
  assert.ok(at('hq generated-conflicts rebase') < at('validate --pytest -- tests/test_example.py'));
  assert.ok(at('validate') < at(`git push --force-with-lease=refs/heads/feature:${f.shas.head} origin ${f.shas.head}:refs/heads/feature`));
  assert.ok(at('git push') < at('ci-cost'));
  assert.deepEqual(f.mergeArgv(), ['pr', 'merge', '42', '--repo', 'fixture/repo', '--squash', '--auto',
    '--match-head-commit', f.shas.head, '--subject', 'Synthetic change (#42)',
    '--body', 'Synthetic body\n\nClosed-By: merge-agent']);
  assert.ok(at('ci-cost') < at('gh pr view 42 --repo fixture/repo --json title,body'));
  assert.ok(at('gh pr view 42 --repo fixture/repo --json title,body') < at('gh pr merge'));
  assert.ok(at('gh pr merge') < at('lease-release'));
  assert.match(events.find(event => event.startsWith('lease-release')), /--lease-id ml_fixture/);
  assert.match(events.find(event => event.startsWith('lease-acquire')), new RegExp(`--head ${f.shas.head} .*--owner-pid [1-9]`));
  assert.equal(at('hq factory custody check'), -1);
  assert.equal(at('git remote get-url'), -1);
});

test('the controller rechecks custody before the re-head and remote auto-merge enrollment', async t => {
  for (const [flipCustodyAfter, pushed] of [['validate', false], ['sanitizer', true]]) {
    const f = mergeFixture(t, { flipCustodyAfter });
    const result = await f.close();
    assert.equal(result.status, 75, result.stderr);
    assert.match(result.stderr, /custody-excluded/);
    assert.equal(f.events().some(event => event.startsWith('git push')), pushed);
    assert.equal(f.mergeArgv(), null);
    assert.ok(f.events().some(event => event.startsWith('lease-release')));
  }
});

test('the controller refuses a positive policy decision for a different repository', async t => {
  const f = mergeFixture(t, { custodyRepository: 'fixture/other' });
  const result = await f.close();
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /custody-target-ambiguous/);
  assert.equal(f.events().some(event => event.startsWith('git push')), false);
  assert.equal(f.mergeArgv(), null);
});

for (const repairWhileWaiting of [false, true]) test(`a cold controller holds an excluded repo with malformed config${
  repairWhileWaiting ? ' even after config changes during validation admission' : ''}`, async t => {
  const f = mergeFixture(t, { custodyMalformed: true, flipCustodyAfter: 'validate' });
  if (repairWhileWaiting) {
    const admission = join(f.env.HAM_RUN_DIR, 'admit');
    writeFileSync(admission, `#!/bin/bash
printf 'version: 1\\n' > "$AGENT_OS_CONFIG_PATH"
export HAM_VALIDATION_SLOT='{"admission":"wait_ceiling","waitSeconds":300}'
shift 3
exec "$@"
`, { mode: 0o755 });
    f.env.FIXTURE_SLOT_RUNTIME = admission;
  }
  const result = await f.close();
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /custody-config-unavailable/);
  assert.ok(f.events().includes('hq factory custody check --repo=fixture/repo'));
  assert.equal(f.events().some(event => event.startsWith('git push')), false);
  assert.equal(f.mergeArgv(), null);
  assert.ok(f.events().some(event => event.startsWith('lease-release')));
  const receipt = JSON.parse(readFileSync(join(f.env.HAM_RUN_DIR, 'close-result.json'), 'utf8'));
  assert.equal(receipt.outcome, 'factory-custody-held');
  assert.equal(receipt.status, 75);
  assert.equal(receipt.stage, 'push');
  assert.equal(receipt.postRemediationSha, f.shas.head);
  assert.equal(receipt.factoryCustody.reason, 'custody-config-unavailable');
  assert.equal(receipt.factoryCustody.repository, 'fixture/repo');
  f.env.FIXTURE_LEASE_EXIT = '70';
  assert.equal((await f.close()).status, 70);
  assert.equal(existsSync(join(f.env.HAM_RUN_DIR, 'close-result.json')), false);
});

test('the controller rechecks an initially empty config before pushing the validated commit', async t => {
  const f = mergeFixture(t, { custodyConfigured: false, flipCustodyAfter: 'validate' });
  f.env.FIXTURE_BREAK_CUSTODY_CONFIG = '1';
  const result = await f.close();
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /custody-config-unavailable/);
  assert.equal(f.events().filter(event => event === 'hq factory custody check --repo=fixture/repo').length, 1);
  assert.equal(f.events().some(event => event.startsWith('git push')), false);
  assert.equal(f.mergeArgv(), null);
});

test('the controller holds after a scoped default config disappears during slot admission', async t => {
  const f = mergeFixture(t, { flipCustodyAfter: 'slot-wait' });
  const defaultConfig = join(f.env.HOME, 'agent-os', 'config.yaml');
  mkdirSync(join(f.env.HOME, 'agent-os'));
  writeFileSync(defaultConfig, readFileSync(f.env.AGENT_OS_CONFIG_PATH));
  delete f.env.AGENT_OS_CONFIG_PATH;
  const admission = join(f.env.HAM_RUN_DIR, 'admit');
  writeFileSync(admission, `#!/bin/bash
set -e
[ "$MERGE_CUSTODY_SCOPE" = '["fixture/repo"]' ]
rm "$HOME/agent-os/config.yaml"
printf 'slot-wait\\n' >> "$FIXTURE_LOG"
export HAM_VALIDATION_SLOT='{"admission":"wait_ceiling","waitSeconds":300}'
shift 3
exec "$@"
`, { mode: 0o755 });
  f.env.FIXTURE_SLOT_RUNTIME = admission;

  const result = await f.close();
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /custody-config-unavailable/);
  assert.ok(f.events().includes('hq factory custody check --repo=fixture/repo'));
  assert.ok(f.events().some(event => event.startsWith('lease-release')));
  assert.equal(f.events().some(event => event.startsWith('git push')), false);
  assert.equal(f.mergeArgv(), null);
});

test('the controller bounds a hanging custody check and releases its merge lease', async t => {
  const f = mergeFixture(t, { custodyHangs: true });
  const result = await f.close();
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /custody-config-unavailable/);
  assert.equal(f.events().some(event => event.startsWith('git push')), false);
  assert.ok(f.events().some(event => event.startsWith('lease-release')));
});

// MERGEAGENTBODY-01: the fallback controller's squash message is the shared
// sanitizer's output, never GitHub's default built from the raw PR body.
test('the merge-agent controller neutralizes closing keywords exactly as the hammer merge helper does', async t => {
  const prTitle = 'Fix #9: synthetic title';
  const prBody = 'Synthetic change.\n\nFixes #123\ncloses acme/other#5\nResolves https://github.com/fixture/repo/issues/77\nCloses #42';
  const f = mergeFixture(t, { prTitle, prBody });
  const result = await f.close();
  assert.equal(result.status, 0, result.stderr);
  const argv = f.mergeArgv();
  assert.ok(argv, f.events().join('\n'));
  const subject = argv[argv.indexOf('--subject') + 1];
  const body = argv[argv.indexOf('--body') + 1];
  // Same helper, same input, as bin/hammer-merge.sh pipes it; only the trailer differs by closer.
  const hammer = execFileSync(process.execPath, [join(root, 'bin/merge-commit-body.mjs'), 'fixture/repo', '42', f.shas.head], {
    input: prBody, encoding: 'utf8', env: { ...f.env, PATH: process.env.PATH, HAM_PR_TITLE: prTitle, HAM_AMA_TRAILERS: 'Closed-By: hammer' },
  });
  const expected = JSON.parse(hammer);
  assert.equal(subject, expected.subject);
  assert.equal(body, expected.text.replace(/Closed-By: hammer$/, 'Closed-By: merge-agent'));
  assert.equal(subject, 'Fix PR #9: synthetic title (#42)');
  assert.match(body, /^Fixes PR #123$/m);
  assert.match(body, /^closes PR acme\/other#5$/m);
  assert.match(body, /^Resolves PR https:\/\/github\.com\/fixture\/repo\/issues\/77$/m);
  assert.match(body, /^Closes #42$/m, 'a reference to this PR stays a closing reference');
  assert.doesNotMatch(body, /^Fixes #123$/m);
  assert.ok(argv.includes('--match-head-commit') && !argv.includes('--admin'));
});

test('the merge-agent controller refuses to merge without a readable non-empty title and releases the lease', async t => {
  for (const options of [{ prTitle: '  ' }, { messageReadExit: 1 },
    { messageJson: 'not JSON' }, { messageJson: '{"title":42,"body":""}' }]) {
    const f = mergeFixture(t, options);
    const result = await f.close();
    const events = f.events();
    assert.equal(result.status, 75, `${JSON.stringify(options)}\n${result.stderr}`);
    assert.match(result.stderr, options.prTitle ? /merge-title-missing/ : /commit-title-read-failed/);
    assert.equal(f.mergeArgv(), null, JSON.stringify(options));
    assert.ok(!events.some(event => event.startsWith('gh pr merge')), JSON.stringify(options));
    assert.equal(events.filter(event => event.startsWith('lease-release')).length, 1, JSON.stringify(options));
    assert.ok(!events.includes('sanitizer'), 'unreadable titles must stop before sanitization');
  }
});

test('the merge-agent controller escalates sanitizer and decoder failures and releases the lease once', async t => {
  for (const [options, reason] of [
    [{ sanitizerExit: 1 }, 'commit-body-sanitization-failed'],
    [{ sanitizerOutput: 'not JSON' }, 'commit-subject-decode-failed'],
    [{ sanitizerOutput: '{"text":"body"}' }, 'commit-subject-decode-failed'],
    [{ sanitizerOutput: '{"subject":42,"text":"body"}' }, 'commit-subject-decode-failed'],
    [{ sanitizerOutput: '{"subject":"title"}' }, 'commit-body-decode-failed'],
    [{ sanitizerOutput: '{"subject":"title","text":42}' }, 'commit-body-decode-failed'],
  ]) {
    const f = mergeFixture(t, options);
    const result = await f.close();
    const events = f.events();
    assert.equal(result.status, 64, `${JSON.stringify(options)}\n${result.stderr}`);
    assert.ok(result.stderr.includes(`merge close: ${reason}; refusing merge`), result.stderr);
    assert.equal(f.mergeArgv(), null, JSON.stringify(options));
    assert.ok(!events.some(event => event.startsWith('gh pr merge')), JSON.stringify(options));
    assert.equal(events.filter(event => event === 'sanitizer').length, 1);
    assert.equal(events.filter(event => event.startsWith('lease-acquire')).length, 1);
    assert.equal(events.filter(event => event.startsWith('lease-release')).length, 1);
    assert.match(events.find(event => event.startsWith('lease-release')), /--lease-id ml_fixture/);
    assert.ok(events.indexOf('sanitizer') < events.findIndex(event => event.startsWith('lease-release')));
  }
});

test('the shipped merge-agent controller refuses on blockers and releases the lease on every path after acquisition', async t => {
  for (const [options, status, acquired] of [
    [{ predecessors: 'Protects-Against-Unsafe-Merge-Until-PR: #7' }, 75, true],
    [{ ciCostExit: 3 }, 3, true],
    [{ validateExit: 1 }, 1, true],
    [{ leaseExit: 70 }, 70, false],
    [{ commands: { validations: [] } }, 65, false],
    [{ commands: { validations: [{ args: ['ok'], shell: 'rm -rf /' }] } }, 65, false],
  ]) {
    const f = mergeFixture(t, options);
    const result = await f.close();
    const events = f.events();
    assert.equal(result.status, status, `${JSON.stringify(options)}\n${result.stderr}\n${events.join('\n')}`);
    assert.ok(!events.some(event => event.startsWith('gh pr merge')), JSON.stringify(options));
    assert.equal(events.some(event => event.startsWith('lease-acquire')), status !== 65, JSON.stringify(options));
    assert.equal(events.some(event => event.startsWith('lease-release')), acquired, JSON.stringify(options));
  }
});

test('a refused CI cost check exits before a subsequent diagnostic and preserves its status through cleanup', async t => {
  const f = mergeFixture(t, { ciCostExit: 3, afterController: true });
  const result = await f.close();
  assert.equal(result.status, 3, result.stderr);
  const events = f.events();
  assert.ok(events.some(event => event.startsWith('ci-cost ')));
  assert.ok(events.some(event => event.startsWith('lease-release ')));
  assert.ok(!events.some(event => event.startsWith('gh pr merge')));
  assert.ok(!events.includes('after-controller'));
});

test('close commands are argv data for hammer-validate', () => {
  assert.deepEqual(parseCloseCommands(JSON.stringify({ validations: [
    { pytest: true, args: ['tests/a.py'] }, { args: ['npm', 'test'] }] })),
  [['--pytest', '--', 'tests/a.py'], ['--', 'npm', 'test']]);
  for (const bad of ['[]', '{}', '{"validations":[{"args":[]}]}', '{"validations":[{"args":["a\\nb"]}]}',
    '{"validations":[{"pytest":"yes","args":["a"]}]}']) assert.throws(() => parseCloseCommands(bad));
});

// --------------------------------------------------------------- prompt bodies

test('neither closer prompt carries a controller shell body or a tty/stdin read', () => {
  const merge = buildMergeAgentPrompt({ repo: 'fixture/repo', prNumber: 42, baseBranch: 'main', headSha: 'a'.repeat(40) },
    { trigger: FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER });
  for (const prompt of [template, merge]) {
    assert.doesNotMatch(prompt, /close-controller\.sh"|set -euo pipefail|trap cleanup_merge_lease|Write the following complete/);
    assert.doesNotMatch(prompt, /<\s*\/dev\/(?:tty|stdin)|exec [0-9]*<\s*\/dev/);
  }
  assert.match(merge, /'[^']*\/bin\/hammer-controller\.mjs' run '[^']*\/bin\/merge-agent-close-controller\.sh' --repo 'fixture\/repo' --base 'main' --pr '42' --commands "\$HAM_RUN_DIR\/close-commands\.json"/);
  for (const script of ['hammer-close.sh', 'hammer-close-controller.sh', 'merge-agent-close-controller.sh']) {
    const source = readFileSync(join(root, 'bin', script), 'utf8');
    assert.match(source, /^exec 0<\/dev\/null$/m, script);
    assert.doesNotMatch(source, /\/dev\/tty|\/dev\/stdin|read -r[^\n]*<&0/, script);
  }
  // The real hammer merge phase keeps its exact-head, never-admin merge.
  const hammerMerge = readFileSync(join(root, 'bin/hammer-merge.sh'), 'utf8');
  const mergeCall = hammerMerge.match(/exec-hammer pr merge [^\n]*\\\n(?:[^\n]*\\\n)*[^\n]*/)?.[0] ?? '';
  assert.match(mergeCall, /--match-head-commit "\$POST_REMEDIATION_SHA"/);
  assert.doesNotMatch(hammerMerge, /--admin\b(?![^\n]*(?:never|Never|NOT))/);
});


test('current registry coverage requires successful exact workflow step evidence', async t => {
  const f = mirrorFixture(t, { currentRegistry: true,
    entries: [['covered', { ci: { job: 'build', name: 'Run covered' } }],
      ['skipped', { ci: { job: 'build', name: 'Run skipped' } }],
      ['local', { ci: { job: 'build', name: 'Run local' }, advisory: true }]],
    runs: [['build']], jobDetails: { steps: [
      { name: 'Run covered', status: 'completed', conclusion: 'success' },
      { name: 'Run skipped', status: 'completed', conclusion: 'skipped' },
      { name: 'Run local', status: 'completed', conclusion: 'success' },
    ] },
  });
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.local(), ['fixture-command skipped', 'fixture-command local']);
  const checks = result.closeResult.localValidation[0].checks;
  assert.deepEqual(checks.map(row => [row.status, row.reason]), [
    ['ci-covered', 'exact-head-ci-success'], ['run', 'ci-step-not-successful'], ['run', 'local-only'],
  ]);
  assert.equal(f.calls().filter(call => call[1]?.includes('/actions/jobs/')).length, 1);
  assert.deepEqual(checks[0].jobs, [{ name: 'build', runId: '123', jobId: '1', step: 'Run covered' }]);
});

test('current registry job-detail budget deferral stops reads and preserves completed evidence', async t => {
  for (const deferJobReadsAfter of [0, 1]) {
    const f = mirrorFixture(t, { currentRegistry: true, deferJobReadsAfter,
      entries: ['first', 'second', 'third'].map(name => [name, { ci: { job: name, name: `Run ${name}` } }]),
      runs: [['first'], ['second'], ['third']],
    });
    const result = await f.run();
    assert.equal(result.status, 0, result.stderr);
    const checks = result.closeResult.localValidation[0].checks;
    assert.deepEqual(checks.map(row => row.reason),
      ['first', 'second', 'third'].map((_, index) => index < deferJobReadsAfter ? 'exact-head-ci-success' : 'ci-budget-deferred'));
    assert.deepEqual(f.local(), ['first', 'second', 'third'].slice(deferJobReadsAfter).map(name => `fixture-command ${name}`));
    assert.equal(f.calls().filter(call => call[1]?.includes('/actions/jobs/')).length, deferJobReadsAfter);
  }
});

test('unverified current registries do not fetch unused job details beside verified legacy manifests', async t => {
  const f = mirrorFixture(t, { currentRegistry: true, remoteDrift: true, subcontext: true,
    entries: [['covered', { ci: { job: 'build', name: 'Run covered' } }]], runs: [['build']],
  });
  const result = await f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.closeResult.localValidation[0].checks[0].reason, 'manifest-head-mismatch');
  assert.deepEqual(f.local(), ['fixture-command covered', 'fixture-command sub-local']);
  assert.equal(f.calls().filter(call => call[1]?.includes('/actions/jobs/')).length, 0);
});

test('current registry unknown and mismatched workflow steps retain local validation', async t => {
  for (const [jobDetails, reason] of [
    [false, 'ci-step-read-failed'], [{ head_sha: 'a'.repeat(40) }, 'ci-step-job-mismatch'],
    [{ run_id: 124 }, 'ci-step-job-mismatch'], [{ steps: [] }, 'ci-step-missing'],
    [{ steps: [1, 2].map(() => ({ name: 'Run covered', status: 'completed', conclusion: 'success' })) }, 'ci-step-ambiguous'],
  ]) {
    const f = mirrorFixture(t, { currentRegistry: true,
      entries: [['covered', { ci: { job: 'build', name: 'Run covered' } }]], runs: [['build']], jobDetails,
    });
    const result = await f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.local(), ['fixture-command covered']);
    assert.equal(result.closeResult.localValidation[0].checks[0].reason, reason);
  }
});
