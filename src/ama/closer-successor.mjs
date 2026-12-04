import { readLaunchRequestStatusFromLedgerAsync } from '../session-ledger-read-adapter.mjs';
import { isCurrentAmaCloserLease, readAmaCloserLease } from './closer-lease.mjs';
import { isTerminalLaunchRequestStatus, launchRequestInFlight } from './launch-request-status.mjs';
import { closureOwnerStopped } from './closure-owner-expiry.mjs';
import { deferredDecisionFiles, raiseDeferredDecision, readDeferredDecision, readDeferredDecisionAnswer } from './deferred-source-decision.mjs';
import { observeClosureWait } from './closure-wait.mjs';
import { resolveHqRoot } from '../hq-root.mjs';
import { closerInconclusiveRetryPolicy, readCloserInconclusiveRetries } from './closer-inconclusive-retry.mjs';
import { readMergeLeaseHolders } from './merge-lease.mjs';
import { DEFERRED_SOURCE_HOLD, continueDeferredSourceCustody, deferredOwnerExpired, deferredProcessInspectionUnavailable,
  deferredSourceNotice, deferredSourcePublishedCiAuthoritative, deferredSourceRedrive, deferredSourceRedriveObservation, deferredSourceReleaseOverdue,
  readDeferredSourceHold, recordDeferredSourceCapSurface, withCurrentDeferredSourceHold } from './deferred-source-custody.mjs';

const CUSTODY_OWNER_RETRY_MS = 10 * 60_000;
const CUSTODY_OWNER_FAILURE_DELAYS_MS = [0, 60_000, 2 * 60_000, 5 * 60_000];
const custodyOwnerProbes = new Map();
// Pace overdue lookups across watcher passes. A skipped probe supplies no
// ownership evidence, so it can never authorize release.
function reserveCustodyOwnerProbe(hold, answer, nowMs, kind = 'owner') {
  const key = JSON.stringify([hold.path, hold.attempt, hold.launchRequestId, answer?.answeredAt, kind]);
  const previous = custodyOwnerProbes.get(key);
  if (previous && nowMs >= previous.atMs && nowMs - previous.atMs < previous.delayMs) return null;
  const reservation = { atMs: nowMs, delayMs: CUSTODY_OWNER_RETRY_MS, failures: 0 };
  custodyOwnerProbes.delete(key);
  custodyOwnerProbes.set(key, reservation);
  if (custodyOwnerProbes.size > 1_000) custodyOwnerProbes.delete(custodyOwnerProbes.keys().next().value);
  return outcome => {
    if (custodyOwnerProbes.get(key) !== reservation) return;
    if (outcome === 'forget') custodyOwnerProbes.delete(key);
    if (outcome === 'read-failed') {
      // Give an isolated outage one immediate retry before slowing repeated failures.
      const index = Math.min(previous?.failures ?? 0, CUSTODY_OWNER_FAILURE_DELAYS_MS.length - 1);
      reservation.failures = index + 1;
      reservation.delayMs = CUSTODY_OWNER_FAILURE_DELAYS_MS[index];
    }
  };
}

export async function observeDeferredSourceDecision({ rootDir, hqRoot, repo, prNumber, headSha,
  now = new Date().toISOString(), requiredContexts = [], retryPolicy = closerInconclusiveRetryPolicy(), enabled = true, signal, env,
  readLaunch = readLaunchRequestStatusFromLedgerAsync,
  observeWaitImpl = observeClosureWait, pageImpl, logger = console }) {
  const identity = { repo, prNumber, headSha };
  const ciEvidence = { liveHead: headSha, requiredContexts };
  if (!Number.isFinite(Date.parse(now))) now = new Date().toISOString();
  const observedAtMs = Date.parse(now);
  let hold = readDeferredSourceHold(hqRoot, identity, { includeContinued: true });
  const wait = { status: DEFERRED_SOURCE_HOLD, reason: DEFERRED_SOURCE_HOLD, recoveryWait: true };
  const inspectionUnavailable = deferredProcessInspectionUnavailable(hold);
  if (hold?.continuedAt && !inspectionUnavailable) return null;
  let files, answer;
  const readAnswer = () => {
    try { return readDeferredDecisionAnswer(files); }
    catch (cause) {
      throw Object.assign(new Error(`deferred custody answer read failed: ${cause.message}`, { cause }),
        { code: 'DEFERRED_CUSTODY_ANSWER_INVALID' });
    }
  };
  const observeRedrivePending = (answer, exact) => {
    if (!answer && enabled && deferredSourceRedriveObservation(exact, headSha, retryPolicy)) {
      return { status: 'custody-redrive-pending', reason: 'custody-redrive-pending', recoveryWait: true };
    }
    return null;
  };
  const notify = async (reason, decisionCommand, custodyDecision) => {
    try {
      await observeWaitImpl({ rootDir, ...identity, reason, waitClass: DEFERRED_SOURCE_HOLD,
        immediate: true, refreshOnReasonChange: true, now: observedAtMs, pageImpl });
    } catch (error) {
      logger?.warn?.(`[ama-closer] deferred source decision delivery failed for ${repo}#${prNumber}: ${error.message}`);
    }
    return { ...wait, needsOperator: true, ...(decisionCommand && { decisionCommand }),
      ...(custodyDecision && { custodyDecision }),
      launchRequestId: hold.launchRequestId, custodyPath: hold.path };
  };
  try {
    files = deferredDecisionFiles(hqRoot, hold);
    answer = readAnswer();
    if (answer?.answer === 'keep-custody') return { ...wait, custodyDecision: 'kept' };
    const pending = observeRedrivePending(answer, !answer && enabled ? deferredSourceRedrive(hold) : null);
    if (pending) return pending;
    if (hold && !hold.unreadable) {
      const watcherEvidence = { rootDir, repo, prNumber, ...ciEvidence, readAnswer };
      if (!deferredOwnerExpired(hold) && (answer || (hold.clean === true && hold.sourceHead === headSha.toLowerCase()
        && requiredContexts.length && !inspectionUnavailable))) {
        signal?.throwIfAborted();
        const overdue = deferredSourceReleaseOverdue(hold, observedAtMs, answer);
        let finishProbe;
        if (overdue) {
          try {
            if (!readMergeLeaseHolders(watcherEvidence).length) {
              finishProbe = reserveCustodyOwnerProbe(hold, answer, observedAtMs);
            }
          } catch (error) {
            if (reserveCustodyOwnerProbe(hold, answer, observedAtMs, 'lease-warning')) {
              logger?.warn?.(`[ama-closer] deferred source merge lease read failed for ${repo}#${prNumber}: ${error.message}`);
            }
          }
        }
        if (!overdue || finishProbe) {
          const options = { rootDir, hqRoot, signal, env };
          try {
            const probe = await readLaunch({ ...options, launchRequestId: hold.launchRequestId, includeRetryChain: true });
            signal?.throwIfAborted();
            watcherEvidence.ownerStopped = probe?.row?.launch_request_id === hold.launchRequestId
              && probe.row.identity_ambiguous !== true && isTerminalLaunchRequestStatus(probe.row)
              && await closureOwnerStopped(probe, options);
            if (watcherEvidence.ownerStopped) finishProbe?.('forget');
            else if (probe?.ok === false && (probe.transient || probe.timedOut)) finishProbe?.('read-failed');
          } catch (error) {
            finishProbe?.(signal?.aborted ? 'forget' : 'read-failed');
            signal?.throwIfAborted();
            logger?.warn?.(`[ama-closer] deferred source owner read failed for ${repo}#${prNumber}: ${error.message}`);
          }
        }
      }
      if ((!inspectionUnavailable || answer) && continueDeferredSourceCustody(hold, { watcherEvidence, waitMs: 0 })) return null;
    }
    if (!hold) {
      const retries = readCloserInconclusiveRetries(rootDir, identity);
      const entry = retries.heads[headSha];
      hold = entry?.launches?.findLast(launch => launch?.reason === 'canonical-validation-deferred'
        && launch.custodyRequired === true);
    }
    if (!hold) return null;
    let question = deferredSourceNotice(hold, inspectionUnavailable);
    let decisionCommand;
    if (files) {
      const releaseWait = `Custody release is overdue for ${hold.launchRequestId} / ${hold.attempt}. `
        + 'Verify the launch and retry family have stopped and inspect the PR merge lease.';
      const prepared = withCurrentDeferredSourceHold(hold, current => {
        if (current.continuedAt && !deferredProcessInspectionUnavailable(current)) return { released: true };
        const saved = readAnswer();
        if (saved) return { saved: saved.answer, overdue: saved.answer === 'discard-remediation'
          && deferredSourceReleaseOverdue(current, observedAtMs, saved) };
        const exact = deferredSourceRedrive(current);
        const redrivePending = observeRedrivePending(saved, exact);
        if (redrivePending) return { redrivePending };
        // Safe evidence still needs stopped ownership and a clear merge lease.
        // HQ projects a previously raised decision as resolved from hold.json.
        const publishedCi = deferredSourcePublishedCiAuthoritative(current, ciEvidence);
        if (publishedCi) {
          if (!deferredSourceReleaseOverdue(current, observedAtMs)) return { awaitingRelease: true };
          question = `${releaseWait} ${question}`;
        }
        // Existing decisions are write-once audit records. Do not invent source
        // attribution for a decision raised before cap evidence was recorded.
        const existingDecision = readDeferredDecision(files);
        if (existingDecision) {
          const recoveryReason = existingDecision.question.match(
            / (?:Automatic recovery was refused \([^\n]+\)|Automatic recovery is disabled|The automatic recovery attempt limit was reached)\.$/,
          );
          if (recoveryReason) question += recoveryReason[0];
          return { command: raiseDeferredDecision(files, question, now) };
        }
        const capSurface = enabled && !publishedCi
          ? recordDeferredSourceCapSurface(exact, retryPolicy, observedAtMs) : null;
        const refusal = exact?.source.redrive?.refusal;
        if (refusal) question += ` Automatic recovery was refused (${refusal}).`;
        else if (exact && !enabled) question += ' Automatic recovery is disabled.';
        else if (capSurface) {
          question += ' The automatic recovery attempt limit was reached.';
        }
        return { command: raiseDeferredDecision(files, question, now, capSurface) };
      });
      if (prepared.released) return null;
      if (prepared.redrivePending) return prepared.redrivePending;
      if (prepared.overdue) return notify(`${releaseWait} The discard answer is already saved.`, null, 'answer-saved');
      if (prepared.saved) return { ...wait, custodyDecision: prepared.saved === 'keep-custody' ? 'kept' : 'answer-saved' };
      if (prepared.awaitingRelease) return wait;
      decisionCommand = prepared.command;
    }
    const guidance = decisionCommand ? ` ${decisionCommand} (or use --answer discard-remediation).`
      : ' Restore the exact custody marker so HQ can record an answer.';
    return notify(question + guidance, decisionCommand);
  } catch (error) {
    signal?.throwIfAborted();
    if (['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) return wait;
    logger?.warn?.(`[ama-closer] deferred source reconciliation failed for ${repo}#${prNumber}: ${error.message}`);
    if (!hold) return wait;
    const reason = error.code === 'DEFERRED_CUSTODY_ANSWER_INVALID'
      ? `Deferred custody answer is unreadable or invalid. Inspect ${files.answer} and its matching decision before retrying.`
      : `Deferred custody could not be reconciled. Inspect the watcher log and ${hold.path || 'the retained attempt'}.`;
    return notify(reason);
  }
}

// Synchronous enrollment lets the pre-claim cap stop transfer custody durably
// before returning. The watcher executes it using fresh admission evidence.
