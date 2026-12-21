import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readWorkerObservation } from './dispatch-read-client.mjs';
import { isTransientGhError } from './gh-cli.mjs';

const execFileAsync = promisify(execFile);

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const HEAD_ATTESTATION_CHAIN_RETRY_DELAYS_MS = [250, 1000];
const BUILD_IDENTITY_RETRY_DELAYS_MS = [100, 200];

function isTransientIdentityRead(result) {
  if (result?.ok || result?.transient === false) return false;
  return result?.transient === true || ['dispatch-read-unavailable',
    'worker-observation-unavailable'].includes(result?.reason);
}

// Attestation-resolve failure reasons that mean the LHA layer is structurally
// UNABLE to function (infra down) rather than healthily refusing a head. Only
// these degrade daemon identity to the pr_opened path; every other reason (no
// valid produced row, malformed attestation) fails closed to preserve the
// head-binding security property. `head-attestation-chain-read-failed` is what
// an unprovisioned/short HMAC key produces (the `hq attest chain` subprocess
// raises HCPHeadAttestationConfigurationError) — the 2026-07-15 outage class.
const ATTESTATION_INFRA_FAILURE_REASONS = new Set(['head-attestation-chain-read-failed']);

export async function readDaemonBuildIdentity(args, {
  readWorkerObservationImpl = readWorkerObservation,
  sleepImpl = sleepMs,
  nowMs = () => performance.now(),
} = {}) {
  // SDK 0.9.0 / producer f37c748: PR provenance defaults to the latest live
  // pr_opened row. builder_identity:true deliberately selects later completions
  // for review routing and MUST NOT be used for this stable opener identity.
  // Size once for this selector. Registration, all pages, attempts and backoff
  // share the original budget. Default identity reads reserve time for retries;
  // best-effort callers can opt into a single attempt with retryDelaysMs: [].
  const budgetMs = args.timeoutMs ?? loadAwareTimeoutMs(8000);
  const deadline = nowMs() + budgetMs;
  const retryDelaysMs = args.retryDelaysMs ?? BUILD_IDENTITY_RETRY_DELAYS_MS;
  const maxAttempts = retryDelaysMs.length + 1;
  let result;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remaining = deadline - nowMs();
    if (remaining <= 0) break;
    result = await readWorkerObservationImpl({observation:'provenance',repo:args.repo,
      pr_number:Number(args.prNumber),head_sha:args.headSha || undefined,limit:100,
      ...(args.includeTaskBrief === true && {include_task_brief: true})},
    {...args, timeoutMs: Math.min(remaining, Math.ceil(budgetMs / maxAttempts))});
    if (!isTransientIdentityRead(result)) {
      if (!result.ok) return {...result,reason:result.reason || 'missing-build-completion-signal'};
      if (result.rows.length !== 1) return {ok:false,reason:'unconfirmed-pr-opener-provenance'};
      return result;
    }
    const delay = retryDelaysMs[attempt];
    if (delay === undefined || deadline - nowMs() <= delay) break;
    await sleepImpl(delay);
  }
  // Keep transport diagnostics bounded/redacted by the public reader. The
  // explicit reason becomes the daemon decline detail, never merge authority.
  return {ok:false,reason:'identity-read-transient',transient:true,
    readFailureReason:result?.reason || 'worker-observation-unavailable'};
}

export async function resolveDaemonWorkerIdentityForPr({
  repo,
  prNumber,
  currentHeadSha = '',
  currentBranch = '',
  hqRoot,
  rootDir,
  env = process.env,
  ledgerTarget = null,
  dispatchSession = null,
  readBuildCompletionSignalForPrImpl = readDaemonBuildIdentity,
  readHeadAttestationChainForPrImpl = readHeadAttestationChainForPr,
  consumeHeadAttestations = null,
  logger = console,
} = {}) {
  const currentHead = String(currentHeadSha || '').trim();
  if (!currentHead) {
    return { ok: false, reason: 'missing-current-head-sha' };
  }
  // Set when attestation consumption is ON but the attestation layer could not
  // confirm identity and we degraded to the pr_opened path (see the block
  // below). Spread into every downstream return so the disposition/telemetry
  // records the degrade; null on the healthy path.
  let attestationDegrade = null;
  const stamp = (result) => (attestationDegrade ? { ...result, ...attestationDegrade } : result);
  // LHA-06 remediation (gemini blocking): consume ONLY when the caller resolved
  // the flag from the canonical AgentOSConfig (which layers YAML under env). The
  // removed env-only fallback returned `true` on an unset env var, silently
  // ignoring a YAML rollback (`consume_attestations: false`) on the default-param
  // path — a split-brain that would keep enforcing LHA even after an operator
  // disabled the cutover. Callers pass the resolved value; an unresolved value
  // fails safe to NOT consuming (legacy path), never to enforcing.
  if (consumeHeadAttestations === true) {
    const attested = await resolveDaemonWorkerIdentityFromHeadAttestation({
      repo,
      prNumber,
      currentHeadSha: currentHead,
      hqRoot,
      rootDir,
      env,
      readHeadAttestationChainForPrImpl,
    });
    if (attested.ok) {
      return attested;
    }
    // Durable degrade (2026-07-16, HAMMER-CLOSE-MODEL): degrade to the pr_opened
    // path ONLY when the attestation layer is structurally UNABLE to function —
    // an infra failure — never when it is healthy and actively refusing this
    // head. The discriminator is the reason:
    //   * `head-attestation-chain-read-failed` — `hq attest chain` errored. This
    //     is exactly what an unprovisioned/short LHA HMAC key produces:
    //     attest_verify -> _normalize_attestation_signing_key raises
    //     HCPHeadAttestationConfigurationError (re-raised past the generic
    //     catch), so the --json chain subprocess exits non-zero. It also covers
    //     a locked/broken ledger read. This is the class that zeroed autonomous
    //     merge fleet-wide on 2026-07-15 when the key went unprovisioned.
    //   * `missing-produced-head-attestation` / `invalid-produced-head-attestation` /
    //     `missing-launch-request-id` / `missing-worker-class` — the chain READ
    //     fine but has no usable produced row at head (a worker that did not
    //     attest, an attacker suppressing one, or a signing-key MISMATCH).
    //     That is the security signal LHA exists to enforce; degrading here would
    //     defeat the crypto, so we FAIL CLOSED (return the not-ok as before).
    // Attestation is a HEAD-BINDING enhancement layered on the pr_opened ledger
    // identity, not the sole identity authority — so on an infra failure we fall
    // through to pr_opened rather than parking. This can never manufacture an
    // identity absent from the ledger: if pr_opened ALSO fails to resolve, the
    // resolver still returns not-ok (fail closed). Head-binding security holds
    // downstream regardless — the verdict is pinned to commit_id===head, CI is
    // green at head, and the live head is re-read before the merge click.
    // Stamped + logged so a PERSISTENT degrade is an operator signal to
    // reprovision the key (GPR-01 Sentinel can aggregate on the reason).
    if (!ATTESTATION_INFRA_FAILURE_REASONS.has(attested.reason)) {
      return attested;
    }
    attestationDegrade = {
      attestationDegraded: true,
      attestationDegradeReason: attested.reason || 'attestation-unresolved',
    };
    logger?.warn?.(JSON.stringify({
      event: 'ama.identity.attestation_degraded_to_pr_opened',
      repo: String(repo || ''),
      pr: prNumber,
      head: currentHead,
      attestationReason: attestationDegrade.attestationDegradeReason,
    }));
  }
  // The daemon-clean-merge resolves the worker identity of a PR it is about to
  // merge (pre-merge). readBuildCompletionSignalForPrAsync defaults signalKind to
  // 'merged', but the 'merged' signal is only recorded AFTER a PR merges — an
  // open PR only has the 'pr_opened' signal (2026-07-11 #565: #3473/#3476/#3478
  // all had a 'pr_opened' row but zero 'merged' rows).
  //
  // Identity is a STABLE property of PR origin — WHICH worker/launch opened the
  // PR — recorded once in the single 'pr_opened' row; it does not change when a
  // later commit is pushed. Pinning identity resolution to the CURRENT head
  // (#565 added `headSha: currentHead`) re-introduced the head-move deadlock the
  // resolver was meant to kill: the 'pr_opened' row stays pinned to the OPEN
  // head, so after any remediation/CI/rebase commit the current head no longer
  // matches → worker-identity-unresolved → BOTH merge routes fail-closed → every
  // remediated PR parks for manual merge (2026-07-14: 571 distinct PRs, ~0
  // autonomous merges). Fix: try the strict current-head row first (fast path,
  // unmoved PRs), then fall back to the head-independent 'pr_opened' row and flag
  // headMovedAfterBuildCompletion. Authorizing the moved head is NOT identity's
  // job — the verdict pinned to commit_id===head, CI-green-at-head, the live-head
  // re-read before merge, and the LHA attestation chain police it downstream.
  const strictArgs = {
    repo,
    prNumber,
    signalKind: 'pr_opened',
    headSha: currentHead,
    hqRoot,
    rootDir,
    env,
    ledgerTarget, dispatchSession,
  };
  let resolved;
  try {
    resolved = await readBuildCompletionSignalForPrImpl(strictArgs);
  } catch (err) {
    return stamp({
      ok: false,
      reason: 'build-completion-read-failed',
      error: String(err?.message || err),
    });
  }
  let resolvedBy = 'current-head';
  if (resolved?.reason === 'identity-read-transient') return stamp(resolved);
  const scopeDenied = () => stamp({ ok: false, reason: 'worker-observation-scope-denied', repo });
  if (resolved?.reason === 'worker-observation-scope-denied') return scopeDenied();
  if (!resolved?.ok) {
    // Head-independent retry: resolve the single 'pr_opened' row by PR, ignoring
    // head_sha (the reader matches any head when headSha is null/empty). Recovers
    // identity for PRs whose head moved after opening — the common case once a
    // PR is remediated. Kept distinct via resolvedBy so downstream sees it moved.
    let byPr;
    try {
      byPr = await readBuildCompletionSignalForPrImpl({ ...strictArgs, headSha: null });
    } catch (err) {
      return {
        ok: false,
        reason: 'build-completion-read-failed',
        error: String(err?.message || err),
      };
    }
    // A failed PR-wide read cannot prove the opener is missing. Do not retain
    // the strict selector's empty result and turn an outage into a sticky park.
    if (byPr?.reason === 'identity-read-transient') return stamp(byPr);
    if (byPr?.reason === 'worker-observation-scope-denied') return scopeDenied();
    if (byPr?.ok) {
      resolved = byPr;
      resolvedBy = 'pr-opened-head-moved';
    }
  }
  if (!resolved?.ok) {
    const launchProvenance = await readDaemonWorkerLaunchProvenanceForPr({
      repo,
      prNumber,
      currentHeadSha: currentHead,
      currentBranch,
      env, rootDir, dispatchSession,
    });
    if (launchProvenance.reason === 'worker-observation-scope-denied') return scopeDenied();
    return stamp({
      ok: false,
      reason: resolved?.reason || 'missing-build-completion-signal',
      launchProvenanceReason: launchProvenance.reason,
    });
  }
  const launchRequestId = String(resolved.row?.launch_request_id ?? resolved.row?.launchRequestId ?? '').trim();
  const workerClass = String(resolved.row?.worker_class ?? resolved.row?.workerClass ?? '').trim();
  if (!launchRequestId || !workerClass) {
    return stamp({
      ok: false,
      reason: !launchRequestId ? 'missing-launch-request-id' : 'missing-worker-class',
      rowHeadSha: resolved.row?.head_sha ?? resolved.row?.headSha ?? null,
    });
  }
  const rowHeadSha = String(resolved.row?.head_sha ?? resolved.row?.headSha ?? '').trim();
  return stamp({
    ok: true,
    launchRequestId,
    workerClass,
    rowHeadSha: rowHeadSha || null,
    currentHeadSha: currentHead || null,
    resolvedBy,
    headMovedAfterBuildCompletion: Boolean(rowHeadSha && currentHead && rowHeadSha !== currentHead),
  });
}

export function deployAttestationVerifierEnv(env) {
  // Only pass the key-file reference to the existing HQ attestation command.
  if (env.AGENT_OS_HEAD_ATTESTATION_HMAC_KEY_V1 || env.AGENT_OS_HEAD_ATTESTATION_HMAC_KEY_FILE
    || !isAbsolute(env.AGENT_OS_ROOT || '')) return env;
  return { ...env, AGENT_OS_HEAD_ATTESTATION_HMAC_KEY_FILE: join(env.AGENT_OS_ROOT,
    '.secrets', 'local', 'head-attestation-hmac-key-v1') };
}

export async function readHeadAttestationChainForPr({
  repo,
  prNumber,
  hqRoot,
  env = process.env,
  execFileImpl = execFileAsync,
  useDeployVerifier = false,
  timeoutMs = loadAwareTimeoutMs(30_000),
  retryDelaysMs = HEAD_ATTESTATION_CHAIN_RETRY_DELAYS_MS,
  sleepImpl = sleepMs,
  logger = console,
} = {}) {
  const args = ['attest', 'chain', '--repo', String(repo || ''), '--pr', String(prNumber), '--json'];
  if (hqRoot) {
    args.splice(2, 0, '--root', String(hqRoot));
  }
  // The follow-up service supplies the deploy root. Give only the canonical
  // verifier the same key-file reference as the HCP signer. HQ owns reading
  // and validating the file, including its permissions.
  const verifyEnv = useDeployVerifier ? deployAttestationVerifierEnv(env) : env;
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : [];
  let stdout = '';
  for (let attempt = 0; ; attempt += 1) {
    try {
      ({ stdout } = await execFileImpl('hq', args, {
        env: verifyEnv,
        maxBuffer: 5 * 1024 * 1024,
        timeout: timeoutMs,
      }));
      break;
    } catch (err) {
      if (!isTransientHeadAttestationReadError(err) || attempt >= delays.length) throw err;
      const delayMs = Math.max(0, Number(delays[attempt]) || 0);
      logger?.warn?.(
        `[watcher] hq attest chain transient failure for ${repo}#${prNumber}; ` +
        `retrying ${attempt + 1}/${delays.length} after ${delayMs}ms: ${err?.message || err}`
      );
      if (delayMs > 0) await sleepImpl(delayMs);
    }
  }
  const rows = JSON.parse(String(stdout || '[]'));
  return Array.isArray(rows) ? rows : [];
}

function isTransientHeadAttestationReadError(err) {
  if (isTransientGhError(err)) return true;
  const code = String(err?.code || '').toUpperCase();
  if (['EAGAIN', 'EBUSY', 'EIO', 'EMFILE', 'ENFILE', 'ETIMEDOUT'].includes(code)) return true;
  const detail = String(err?.stderr || err?.message || err || '');
  return /database is locked|resource temporarily unavailable|socket hang up|could not connect to server|connection (?:to server .*?)?(?:refused|timed out)|server closed the connection unexpectedly|the database system is (?:starting up|shutting down|in recovery mode)/i.test(detail);
}

export async function resolveDaemonWorkerIdentityFromHeadAttestation({
  repo,
  prNumber,
  currentHeadSha,
  hqRoot,
  rootDir,
  env = process.env,
  requireExactSubject = false,
  readHeadAttestationChainForPrImpl = readHeadAttestationChainForPr,
} = {}) {
  const currentHead = String(currentHeadSha || '').trim();
  if (!currentHead) {
    return { ok: false, reason: 'missing-current-head-sha' };
  }
  let rows;
  try {
    rows = await readHeadAttestationChainForPrImpl({ repo, prNumber, hqRoot, rootDir, env });
  } catch (err) {
    return {
      ok: false,
      reason: 'head-attestation-chain-read-failed',
      error: String(err?.message || err),
      ...(isTransientHeadAttestationReadError(err) ? { transient: true } : {}),
    };
  }
  const producedAtHead = (Array.isArray(rows) ? rows : [])
    .filter((row) => (
      row?.kind === 'produced'
      && String(row?.head_sha || row?.headSha || '').trim() === currentHead
    ));
  const produced = producedAtHead
    .filter((row) => row?.valid === true)
    .sort((a, b) => {
      const left = String(a?.ts || '');
      const right = String(b?.ts || '');
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .at(-1);
  if (!produced) {
    // An unverified row is evidence of a refusal, not a missing attestation.
    return { ok: false, reason: producedAtHead.length
      ? 'invalid-produced-head-attestation' : 'missing-produced-head-attestation' };
  }
  if (requireExactSubject && (typeof repo !== 'string'
    || typeof produced.repo !== 'string'
    || produced.repo.toLowerCase() !== repo.toLowerCase()
    || !['number', 'string'].includes(typeof produced.pr_number)
    || !Number.isSafeInteger(Number(prNumber)) || Number(prNumber) <= 0
    || Number(produced.pr_number) !== Number(prNumber))) {
    return { ok: false, reason: 'produced-attestation-subject-mismatch' };
  }
  const payload = produced.payload && typeof produced.payload === 'object' ? produced.payload : {};
  const launchRequestId = String(
    payload.launch_request_id || payload.launchRequestId || produced.launch_request_id || produced.launchRequestId || '',
  ).trim();
  const workerClass = String(
    payload.worker_class || payload.workerClass || produced.worker_class || produced.workerClass || '',
  ).trim();
  if (!launchRequestId || !workerClass) {
    return {
      ok: false,
      reason: !launchRequestId ? 'missing-launch-request-id' : 'missing-worker-class',
      currentHeadSha: currentHead || null,
      attestationId: produced.attestation_id || produced.attestationId || null,
    };
  }
  return {
    ok: true,
    launchRequestId,
    workerClass,
    rowHeadSha: String(produced.head_sha || produced.headSha || '').trim() || null,
    currentHeadSha: currentHead || null,
    resolvedBy: 'head-attestation',
    headMovedAfterBuildCompletion: Boolean(produced.parent_head_sha || produced.parentHeadSha),
    attestationId: produced.attestation_id || produced.attestationId || null,
    producerIdentity: produced.producer_identity || produced.producerIdentity || null,
  };
}

async function readDaemonWorkerLaunchProvenanceForPr({ repo, prNumber, currentBranch,
  env, rootDir, dispatchSession, timeoutMs } = {}) {
  if (!repo || !Number.isInteger(Number(prNumber)) || Number(prNumber) <= 0) return {ok:false,reason:'missing-pr-identity'};
  if (!currentBranch) return {ok:false,reason:'missing-pr-branch'};
  const result = await readWorkerObservation({observation:'provenance',repo,branch:currentBranch,limit:100},
    {env,rootDir,dispatchSession,timeoutMs});
  if (!result.ok) return result;
  // Branch launch provenance can describe remediation as well as the opener.
  // A grant-filtered PR query may hide the opener while exposing exactly one
  // later launch here. This is diagnostic evidence only, never merge identity.
  const matches = result.rows.some(row => row.repo?.toLowerCase() === repo.toLowerCase()
    && row.branch === currentBranch && Number(row.pr_number) === Number(prNumber)
    && row.launch_request_id && row.worker_class);
  return {ok:false,reason:matches ? 'branch-provenance-does-not-prove-pr-opener' : 'missing-launch-provenance'};
}
