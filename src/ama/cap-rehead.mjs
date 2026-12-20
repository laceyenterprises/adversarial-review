import { prepareLegacyActor } from '../finalization/legacy-actor-boundary.mjs';
// CAPREHEAD-01: bounded branch maintenance; this grants no merge authority.
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsExt from 'fs-ext';
import { SETTLED_SUCCESS_VERDICTS } from './eligibility.mjs';
import { owesExhaustedHeadVerdict } from '../exhausted-head-verdict.mjs';
import { capReheadUpdateMode } from './cap-rehead-update.mjs';
import { createHistoryReader } from './history-reader.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { resolveAmaDispatchTimeoutMs } from './dispatch-closer.mjs';
import { writeFileAtomic } from '../atomic-write.mjs';
import { classifyCheckRollup } from '../checks-summary.mjs';
import { probeOrphanOwnership } from './orphan-watchdog.mjs';
import { readLaunchRequestStatusFromLedgerAsync } from '../session-ledger-read-adapter.mjs';
import { launchRequestOwned } from './launch-request-status.mjs';
import { builderClassFromTitle, KNOWN_TAGS } from '../pr-title-tagging.mjs';
import { resolveHqBin } from '../remediation-hq-dispatch.mjs';
import { resolveHqRoot } from '../hq-root.mjs';
import { OPERATOR_HOLD_LABELS } from '../operator-hold-labels.mjs';
import { kbCommitGuidance, isKbRepository, kbNoRequiredChecks, resolveKbDispatchRoute } from '../kb-repository.mjs';
import { parseDispatchJsonOutput, readDispatchReceipt } from '../producer-contracts/dispatch-receipt.mjs';
import { dispatchConfigurationRefusal } from './dispatch-configuration-refusal.mjs';
import { attestationRecordErrorDetails } from '../attestation-record-error.mjs';

const execFileAsync = promisify(execFile);
const PROMPT = fileURLToPath(new URL('../../templates/cap-rehead-prompt.md', import.meta.url));
const RETRY_DELAYS_MS = [60_000, 120_000, 240_000];
const DISPATCH_KEY_VERSION = 2;
const counts = { dispatched: 0, skipped: 0 };
export function capReheadCounters() { return { ...counts }; }
export function resetCapReheadCountersForTesting() {
  counts.dispatched = 0;
  counts.skipped = 0;
}
export function capReheadLedgerPath(rootDir, repo, prNumber) {
  const key = createHash('sha256').update(JSON.stringify([repo.toLowerCase(), Number(prNumber)])).digest('hex');
  return join(rootDir, 'data', 'follow-up-jobs', 'cap-rehead', `${key}.json`);
}

export async function maybeDispatchCapRehead({ rootDir, repo, prNumber, headSha, branch, baseBranch, title,
  wake, reviewState, requiredChecks, requiredCheckContexts = [], mergeable,
  lifetimeExhausted = false, cfg = {}, defaultBuilder = 'codex', reviewStateRow,
  env = process.env, signal, logger = console,
  readCurrentPrImpl = null, revalidateIntegration = null,
  probeOwnershipImpl = probeOrphanOwnership, execFileImpl = execFileAsync,
  readLaunchImpl = readLaunchRequestStatusFromLedgerAsync,
  classifyUpdateModeImpl = capReheadUpdateMode,
  owesExhaustedHeadVerdictImpl = owesExhaustedHeadVerdict,
  now = () => new Date().toISOString(),
} = {}) {
  if (wake?.outcome !== 'skipped' || !['retry-exhausted', 'hammer-retry-cap-exhausted'].includes(wake.reason)) return null;
  const route = await prepareLegacyActor({ rootDir, repo, base: baseBranch || reviewStateRow?.base_branch, prNumber, head: headSha, cfg });
  if (!route.ok) return { dispatched: false, reason: route.reason };
  const report = (dispatched, reason, extra = {}) => {
    counts[dispatched ? 'dispatched' : 'skipped']++;
    const result = { dispatched, reason, ...extra };
    try { (logger.info || logger.log)?.call(logger, JSON.stringify({
      event: `ama.cap_rehead.${dispatched ? 'dispatched' : 'skipped'}`, repo, prNumber, headSha, ...result,
    })); } catch { /* Observability cannot change dispatch authority. */ }
    return result;
  };
  if (await capReheadInFlight(rootDir, { repo, prNumber, headSha }, readLaunchImpl)) {
    return report(false, 'live-owner', { custody: true });
  }
  if (cfg.capReheadEnabled === false) { report(false, 'disabled'); return null; }
  if (typeof reviewState?.reviewCycleExhausted !== 'boolean') return report(false, 'cycle-unknown');
  if (!SETTLED_SUCCESS_VERDICTS.has(reviewState.verdict)
    || reviewState.blockingFindingState !== 'known' || reviewState.blockingFindingCount !== 0) return report(false, 'blocking-findings');
  const checksGreen = async (rollup, base, fresh = false) => {
    const conclusion = classifyCheckRollup(rollup, { requiredContexts: requiredCheckContexts });
    return conclusion === 'SUCCESS' || (Array.isArray(rollup) && rollup.length === 0
      && conclusion === null && await kbNoRequiredChecks({ repo, base, head: headSha,
        env, execFileImpl, signal, logger, fresh }));
  };
  const kbCheckProofNeeded = Array.isArray(requiredChecks) && requiredChecks.length === 0;
  if (!kbCheckProofNeeded && !await checksGreen(requiredChecks, baseBranch)) return report(false, 'checks-red');
  if (!['MERGEABLE', 'CONFLICTING'].includes(mergeable)) return report(false, 'mergeability-unknown');
  if (lifetimeExhausted) return report(false, 'lifetime-cap');
  const cap = cfg.capReheadLifetimeCap ?? 2;
  if (!Number.isInteger(cap) || cap < 0) return report(false, 'lifetime-cap');
  if (!repo || !Number.isInteger(prNumber) || prNumber <= 0 || !headSha || !branch) return report(false, 'identity-unavailable');
  // Project the promised fresh builder commit, not the currently capped head.
  // Use a canonical SHA distinct from the source, including an all-zero source.
  // The watcher still classifies the actual SHA before admitting its verdict.
  const exhaustedBuilderHead = owesExhaustedHeadVerdictImpl({
    exhausted: reviewState.reviewCycleExhausted,
    headSha: (headSha === '0'.repeat(40) ? '1' : '0').repeat(40), reviewedHeadSha: headSha,
    closerAuthored: false, deliveredReviews: 0,
  });
  if (reviewState.reviewCycleExhausted && !exhaustedBuilderHead) return report(false, 'cycle-exhausted');
  if (process.env.NODE_TEST_CONTEXT && execFileImpl === execFileAsync) {
    return report(false, 'offline-transport-required');
  }
  const file = capReheadLedgerPath(rootDir, repo, prNumber);
  mkdirSync(join(rootDir, 'data', 'follow-up-jobs', 'cap-rehead'), { recursive: true });
  const fd = openSync(`${file}.lock`, 'a', 0o600);
  try {
    try { fsExt.flockSync(fd, 'exnb'); } catch (error) {
      if (['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) return report(false, 'live-owner');
      throw error;
    }
    let ledger;
    try { ledger = JSON.parse(readFileSync(file, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') return report(false, 'ledger-unreadable');
      ledger = { schemaVersion: 1, repo, prNumber, attempts: [] };
    }
    if (!ledger || typeof ledger !== 'object' || ledger.schemaVersion !== 1 || typeof ledger.repo !== 'string'
      || ledger.repo.toLowerCase() !== repo.toLowerCase() || ledger.prNumber !== prNumber
      || !Array.isArray(ledger.attempts) || ledger.attempts.some(a => typeof a?.headSha !== 'string' || !a.headSha
        || !['reserved', 'dispatched', 'unacknowledged'].includes(a.status)
        || typeof a.workerClass !== 'string' || !Number.isFinite(Date.parse(a.recordedAt))
        || (a.dispatchKeyVersion !== undefined && a.dispatchKeyVersion !== DISPATCH_KEY_VERSION)
        || (a.retryCount !== undefined && (!Number.isInteger(a.retryCount) || a.retryCount < 0))
        || (a.nextRetryAt !== undefined && (typeof a.nextRetryAt !== 'string' || !Number.isFinite(Date.parse(a.nextRetryAt))))
        || (a.status === 'dispatched' && (typeof a.launchRequestId !== 'string' || !a.launchRequestId)))) return report(false, 'ledger-unreadable');
    const args = { rootDir, repo, prNumber, headSha, branch, reviewStateRow, env, signal, timeoutMs: 8000 };
    // No launch ID for this head is unresolved, not owned: a lost response may still have launched; the same key resolves it.
    const pending = ledger.attempts.find(a => a.headSha === headSha && !a.launchRequestId && !a.refused);
    const retryCount = pending?.dispatchKeyVersion === DISPATCH_KEY_VERSION ? (pending.retryCount ?? 0) + 1 : 0;
    for (const attempt of ledger.attempts) {
      if (!attempt.launchRequestId) continue;
      const launch = await readLaunchImpl({ ...args, launchRequestId: attempt.launchRequestId, includeRetryChain: true });
      if (launchRequestOwned(launch) !== false) return report(false, 'live-owner', { custody: launchRequestOwned(launch) === true });
    }
    if (retryCount > RETRY_DELAYS_MS.length) return report(false, 'dispatch-retry-exhausted');
    if (pending?.nextRetryAt && Date.parse(now()) < Date.parse(pending.nextRetryAt)) {
      return report(false, 'dispatch-retry-backoff', { nextRetryAt: pending.nextRetryAt });
    }
    if (!pending && ledger.attempts.some(a => a.headSha === headSha)) return report(false, 'already-attempted');
    if (!pending && ledger.attempts.length >= cap) return report(false, 'lifetime-cap');
    if (kbCheckProofNeeded && !await checksGreen(requiredChecks, baseBranch)) return report(false, 'checks-red');
    const workerClass = pending?.workerClass || builderClassFromTitle(title) || defaultBuilder;
    const hasCodeBuilder = KNOWN_TAGS.includes(workerClass) || workerClass === 'codex-corp';
    if (!hasCodeBuilder && !isKbRepository(repo, env)) return report(false, 'builder-unavailable');
    let owner;
    try { owner = await probeOwnershipImpl({ rootDir, repo, prNumber, headSha, branch, reviewStateRow, env, signal, logger,
      readStatusImpl: readLaunchImpl }); }
    catch { return report(false, 'live-owner'); }
    if (owner?.owned === true) return report(false, 'live-owner', { custody: true });
    if (owner?.owned !== false || owner.uncertain !== false) return report(false, 'live-owner',
      { custody: false, detail: owner?.reasons?.[0], readDetail: owner?.detail });
    let updateMode = pending?.updateMode;
    try {
      updateMode ??= await classifyUpdateModeImpl({ rootDir, repo, prNumber, headSha,
        get: createHistoryReader({ env, signal }) });
      if (!['squash', 'merge-main'].includes(updateMode)) throw new Error('invalid update mode');
      // An exhausted cycle needs a distinct builder commit even if main already
      // contains the change. Squash removes inherited closer/final-round history.
      if (exhaustedBuilderHead && !pending?.updateMode) updateMode = 'squash';
    } catch { return report(false, 'history-unavailable'); }
    // Ownership reads can yield while a builder pushes or an operator holds
    // the PR. Reserve only against a fresh, still eligible current head.
    let live;
    try { live = await readCurrentPrImpl?.({ repo, prNumber, signal, logger }); }
    catch { return report(false, 'preflight-unavailable'); }
    if (!live || !Array.isArray(live.labels)) return report(false, 'preflight-unavailable');
    if (live.headSha !== headSha || live.state !== 'OPEN' || live.isDraft !== false) return report(false, 'head-changed');
    if (live.labels.some(label => [...OPERATOR_HOLD_LABELS, 'duplicate-family-hold',
      'adversarial-merge-blocked'].includes(label))) return report(false, 'operator-hold');
    if (!await checksGreen(live.statusCheckRollup, live.baseBranch, true)) return report(false, 'checks-red');
    if (!['MERGEABLE', 'CONFLICTING'].includes(live.mergeable)) return report(false, 'mergeability-unknown');
    if (revalidateIntegration && !await revalidateIntegration(signal)) {
      return report(false, 'final-remediation-integration-changed');
    }
    if (signal?.aborted) return report(false, 'aborted');
    // KBCLOSE-01: a KB repository takes only `iq` with its declared source agent.
    // An unresolved agent spends no attempt and never falls back to a code class.
    const kbRoute = await resolveKbDispatchRoute({ repo, prNumber, headSha, env, execFileImpl, signal, logger });
    if (signal?.aborted) return report(false, 'aborted');
    if (kbRoute.kb && !kbRoute.kbSourceAgent) {
      return report(false, kbRoute.hold || 'kb-source-read-deferred', {
        needsOperator: Boolean(kbRoute.hold), detail: kbRoute.detail || kbRoute.deferred,
      });
    }
    if (!kbRoute.kbSourceAgent && !hasCodeBuilder) return report(false, 'builder-unavailable');
    const dispatchClass = pending?.workerClass || (kbRoute.kbSourceAgent ? kbRoute.workerClass : workerClass);
    const attempt = pending || { headSha, workerClass: dispatchClass, updateMode, status: 'reserved', recordedAt: now() };
    const save = () => writeFileAtomic(file, JSON.stringify(ledger, null, 2) + '\n');
    const idempotencyKey = `cap-rehead.${createHash('sha256').update(JSON.stringify([repo.toLowerCase(), prNumber, headSha])).digest('hex')}`;
    const promptPath = file.replace(/\.json$/, `-${headSha}.prompt.md`);
    writeFileAtomic(promptPath, `Verified dispatch context (retain the exact source head):\n${JSON.stringify({ repo, prNumber, oldHead: headSha, branch, updateMode })}\n\n${readFileSync(PROMPT, 'utf8')}${kbCommitGuidance(kbRoute.kbSourceAgent)}`);
    const argv = ['dispatch', '--idempotency-key', idempotencyKey,
      '--worker-class', dispatchClass, '--task-kind', 'coding',
      '--completion-shape', 'branch-push', '--required-outcome', 'push',
      '--fleet-retry-policy', 'origin-owned',
      '--project', 'adversarial-merge-authority', '--repo', repo.split('/').at(-1),
      '--pr', String(prNumber), '--ticket', `CAPREHEAD-PR-${prNumber}`,
      '--parent-session', env.HQ_PARENT_SESSION || 'session:unknown:watcher',
      '--prompt', promptPath, '--root', resolveHqRoot(env)];
    if (live.mergeable === 'CONFLICTING') argv.push('--allow-conflicted-base');
    if (kbRoute.kbSourceAgent) argv.push('--kb-source-agent', kbRoute.kbSourceAgent);
    const timeout = resolveAmaDispatchTimeoutMs(cfg);
    if (!pending) ledger.attempts.push(attempt);
    // Persist the key migration with the charge so interruption cannot reset the retry budget again.
    attempt.dispatchKeyVersion = DISPATCH_KEY_VERSION;
    attempt.retryCount = retryCount;
    const delay = RETRY_DELAYS_MS[retryCount];
    const retryAt = (extraMs = 0) => new Date(Date.parse(now()) + delay + extraMs).toISOString();
    if (delay) attempt.nextRetryAt = retryAt(timeout);
    else delete attempt.nextRetryAt;
    save();

    let stdout, stderr, dispatchError;
    try {
      ({ stdout, stderr } = await execFileImpl(resolveHqBin(env), argv, { env, signal, timeout, maxBuffer: 1024 * 1024 }));
    } catch (error) {
      dispatchError = error;
      stdout = error?.stdout;
    }
    let receipt;
    try { receipt = readDispatchReceipt(parseDispatchJsonOutput(stdout)); }
    catch { /* Empty or malformed stdout supplies no receipt evidence. */ }
    const launchRequestId = receipt?.launchRequestId;
    const invalidArguments = dispatchError?.code === 2
      && /^(?:hq dispatch|hq): error: (?:unrecognized arguments:|argument .+?:)/m.test(dispatchError.stderr);
    const refused = (receipt?.status.terminal && !receipt.status.succeeded)
      || (!launchRequestId && (invalidArguments || dispatchConfigurationRefusal(dispatchError)));
    const acknowledged = launchRequestId && !refused;
    attempt.status = acknowledged ? 'dispatched' : 'unacknowledged';
    if (launchRequestId) attempt.launchRequestId = launchRequestId;
    if (refused) attempt.refused = true;
    if (refused || launchRequestId || !delay) delete attempt.nextRetryAt;
    else attempt.nextRetryAt = retryAt();
    save();
    if (!acknowledged) {
      const timedOut = dispatchError?.killed || dispatchError?.code === 'ABORT_ERR'
        || dispatchError?.name === 'AbortError' || signal?.aborted;
      const detail = refused ? 'refused' : timedOut ? 'timeout' : receipt ? 'no-acknowledgement' : 'transport-failure';
      const { exitCode, stderrTail } = attestationRecordErrorDetails(dispatchError ?? { code: 0, stderr }, env);
      return report(false, 'dispatch-refused', { detail, exitCode, stderrTail });
    }
    return report(true, 'retry-exhausted', { workerClass: dispatchClass, launchRequestId });
  } finally { closeSync(fd); }
}


// Notification only: a known live/retry successor retains custody at any head.
// Unknown and terminal attempts do not suppress the existing recovery page.
export async function capReheadInFlight(rootDir, identity, readLaunchImpl = readLaunchRequestStatusFromLedgerAsync) {
  let ledger;
  try { ledger = JSON.parse(readFileSync(capReheadLedgerPath(rootDir, identity.repo, identity.prNumber), 'utf8')); }
  catch { return false; }
  if (!ledger || typeof ledger !== 'object' || ledger.schemaVersion !== 1 || typeof ledger.repo !== 'string' || ledger.repo.toLowerCase() !== identity.repo?.toLowerCase()
    || ledger.prNumber !== Number(identity.prNumber) || !Array.isArray(ledger.attempts)) return false;
  for (const attempt of ledger.attempts) {
    if (!attempt || typeof attempt.launchRequestId !== 'string' || !attempt.launchRequestId || attempt.status !== 'dispatched') continue;
    try {
      const launch = await readLaunchImpl({ rootDir, ...identity, launchRequestId: attempt.launchRequestId,
        includeRetryChain: true, timeoutMs: loadAwareTimeoutMs(1000) });
      if (launchRequestOwned(launch) === true) return true;
    } catch { /* Missing evidence grants no page suppression. */ }
  }
  return false;
}
