import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { createHoldRecord, evaluateHoldRecord, markHoldEscalated, holdEscalatedInProcess } from './hold-record.mjs';
import { creditHammerDispatchBudgets, readHammerRetryCapLedger, updateHammerRetryCapLedger } from './hammer-retry-cap.mjs';
import { meteredExecFile } from '../metered-gh.mjs';
import { COMPANION_PR_MISSING } from './hammer-stop-origin.mjs';

export const COMPANION_WAIT_REASONS = new Set([COMPANION_PR_MISSING, 'companion-submodule-pr-unmerged', 'companion-float-pending', 'companion-submodule-float-pending']);
export const WAITING_ON_COMPANION = 'waiting-on-companion';

export function companionWaitOwnsAction(decision) {
  if (decision.action === 'daemon-merge') return true;
  return decision.action === 'hammer' && decision.queue?.intent === 'dispatch'
    && !['R05-structural', 'R09-ci-red', 'R10-conflict', 'R14-findings'].includes(decision.row);
}

// Normal all-submodule float backstop (24h), plus one hour of scheduling margin.
export const COMPANION_FLOAT_WAIT_MS = 25 * 60 * 60_000;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[a-f0-9]{40}$/i;
const safePath = value => typeof value === 'string' && value.length > 0
  && !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..');

export function companionOnlyStop(stop) {
  const reasons = [...(stop?.reasons || []), ...(stop?.eligibilityTrace?.reasons || []),
    ...(stop?.githubGate?.reasons || []), stop?.predicate || stop?.reason]
    .filter(reason => reason && !['predicate-not-eligible', 'not-eligible', 'reason-not-recorded'].includes(reason));
  return reasons.length > 0 && reasons.every(reason => COMPANION_WAIT_REASONS.has(reason));
}

export function companionReference(value) {
  return value && REPO.test(value.repo) && Number.isSafeInteger(value.prNumber) && value.prNumber > 0
    && safePath(value.submodulePath)
    ? { repo: value.repo, prNumber: value.prNumber, submodulePath: value.submodulePath } : null;
}

export function missingCompanionReference(value) {
  if (typeof value?.repo !== 'string' || !REPO.test(value.repo)) return null;
  const { repo, branch, prNumber, submodulePath, baseGitlinkSha } = value;
  return { repo,
    ...(typeof branch === 'string' && /^[^\s\p{Cc}]{1,1024}$/u.test(branch) ? { branch } : {}),
    ...(Number.isSafeInteger(prNumber) && prNumber > 0 ? { prNumber } : {}),
    ...(safePath(submodulePath) ? { submodulePath } : {}),
    ...(typeof baseGitlinkSha === 'string' && SHA.test(baseGitlinkSha) ? { baseGitlinkSha } : {}),
  };
}

function repoFromUrl(value) {
  const match = String(value || '').match(/^(?:https:\/\/github\.com\/|git:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  return match?.[1] || null;
}

async function readBaseSubmodules(get, repo, baseSha) {
  const modules = await get(`repos/${repo}/contents/.gitmodules?ref=${baseSha}`);
  const text = Buffer.from(modules.content || '', 'base64').toString('utf8');
  return text.split(/\[submodule\s+[^\]]+\]/).slice(1).map(block => ({
    submodulePath: block.match(/^\s*path\s*=\s*"?([^\n"]+)"?\s*$/m)?.[1]?.trim(),
    repo: repoFromUrl(block.match(/^\s*url\s*=\s*"?([^\n"]+)"?\s*$/m)?.[1]?.trim()),
  }));
}

async function readBaseGitlink(get, repo, baseSha, companion) {
  const path = companion.submodulePath.split('/').map(encodeURIComponent).join('/');
  const link = await get(`repos/${repo}/contents/${path}?ref=${baseSha}`);
  if (repoFromUrl(link.submodule_git_url)?.toLowerCase() !== companion.repo.toLowerCase() || !SHA.test(link.sha || '')) {
    throw new Error('base gitlink unavailable or repository mismatch');
  }
  return link.sha;
}

async function probeMissingCompanion({ get, repo, baseSha, companion, stop, verifiedBaseGitlinkSha }) {
  const result = { ...companion, baseSha, state: 'missing',
    ...(verifiedBaseGitlinkSha && { verifiedBaseGitlinkSha }) };
  try {
    let pull;
    if (result.prNumber) pull = await get(`repos/${result.repo}/pulls/${result.prNumber}`);
    else if (result.branch) {
      const head = encodeURIComponent(`${result.repo.split('/')[0]}:${result.branch}`);
      const pulls = await get(`repos/${result.repo}/pulls?head=${head}&state=all`);
      const candidates = pulls.filter(item => item.head?.repo?.full_name?.toLowerCase() === result.repo.toLowerCase()
        && item.head?.ref === result.branch && (item.state === 'open'
          || (item.merged_at && Date.parse(item.merged_at) >= Date.parse(stop.recordedAt))));
      if (candidates.length === 1) [pull] = candidates;
    }
    if (pull) {
      if (!['open', 'closed'].includes(pull.state)) throw new Error('companion state unavailable');
      if (Number.isSafeInteger(pull.number) && pull.number > 0) result.prNumber = pull.number;
      if (pull.state === 'closed' && Number.isFinite(Date.parse(pull.merged_at))) {
        return { ...result, state: 'merged', mergedAt: pull.merged_at };
      }
      result.state = pull.state;
    }
  } catch { result.state = 'unknown'; }
  try {
    if (!result.submodulePath) {
      const matching = (await readBaseSubmodules(get, repo, baseSha))
        .filter(item => item.repo?.toLowerCase() === result.repo.toLowerCase() && safePath(item.submodulePath));
      if (matching.length !== 1) throw new Error('base submodule unavailable or ambiguous');
      result.submodulePath = matching[0].submodulePath;
    }
    result.gitlinkSha = await readBaseGitlink(get, repo, baseSha, result);
    result.verifiedBaseGitlinkSha ||= result.gitlinkSha;
  } catch { result.evidenceUnreadable = true; }
  return result;
}

// Read only GitHub APIs, uncached and pinned to the observed superproject base.
// The injected executor keeps all regression coverage fully offline.
export async function probeCompanionWait({ repo, prNumber, headSha, prMetadata, stop, prior, execFileImpl }) {
  const get = async endpoint => {
    const { stdout } = await meteredExecFile(execFileImpl, 'gh', ['api', endpoint], { timeout: loadAwareTimeoutMs(15_000), maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout);
  };
  const missing = stop.predicate === COMPANION_PR_MISSING;
  let companion = missing ? missingCompanionReference(prior?.companionWait || stop.companionWait)
    : companionReference(stop.companionWait) || companionReference(prior?.companionWait);
  let baseSha = prMetadata?.baseSha;
  if (!SHA.test(baseSha || '') || !companion) {
    const parent = await get(`repos/${repo}/pulls/${prNumber}`);
    if (parent.state !== 'open' || parent.merged_at || parent.head?.sha !== headSha) throw new Error('superproject changed or terminal');
    baseSha = parent.base?.sha;
    if (!SHA.test(baseSha || '')) throw new Error('base unavailable');
    if (!companion) {
      // Legacy notes may name a PR URL without a structured wait. Only accept
      // a unique reference that maps to a real base submodule repository.
      const evidence = [stop.companionEvidence, String(parent.body || '').split('\n')
        .filter(line => /companion|submodule/i.test(line)).join('\n')].filter(Boolean).join('\n');
      const refs = [...evidence.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)];
      const matches = [];
      for (const item of await readBaseSubmodules(get, repo, baseSha)) {
        for (const ref of refs) if (item.repo?.toLowerCase() === ref[1].toLowerCase()) {
          const candidate = companionReference({ ...item, prNumber: Number(ref[2]) });
          if (candidate) matches.push(candidate);
        }
      }
      const unique = [...new Map(matches.map(item => [JSON.stringify(item), item])).values()];
      if (unique.length !== 1) throw new Error('companion identity unavailable or ambiguous');
      [companion] = unique;
    }
  }
  if (missing) {
    delete companion.baseGitlinkSha;
    return probeMissingCompanion({ get, repo, baseSha, companion, stop,
      verifiedBaseGitlinkSha: prior?.companionWait?.verifiedBaseGitlinkSha });
  }
  const pull = await get(`repos/${companion.repo}/pulls/${companion.prNumber}`);
  if (!pull.merged_at) {
    if (!['open', 'closed'].includes(pull.state)) throw new Error('companion state unavailable');
    return { ...companion, state: pull.state, mergeCommit: null, baseSha, containsMerge: false };
  }
  const mergeCommit = pull.merge_commit_sha;
  if (!SHA.test(mergeCommit || '') || !Number.isFinite(Date.parse(pull.merged_at))) throw new Error('merge evidence unavailable');
  const result = { ...companion, state: 'merged', mergeCommit, mergedAt: pull.merged_at, baseSha, containsMerge: false };
  // A contents response must actually be a submodule, belonging to this repo.
  try {
    result.gitlinkSha = await readBaseGitlink(get, repo, baseSha, companion);
    if (result.gitlinkSha === mergeCommit) result.containsMerge = true;
    else {
      const comparison = await get(`repos/${companion.repo}/compare/${mergeCommit}...${result.gitlinkSha}`);
      result.containsMerge = comparison.status === 'ahead' && comparison.merge_base_commit?.sha === mergeCommit;
    }
  } catch { result.evidenceUnreadable = true; }
  return result;
}

export function refundCompanionWaits(rootDir, identity, stop, now) {
  return refundDependencyWaits(rootDir, identity, stop, now, 'companionOnly', 'companionWaitRefund');
}

const MAIN_WAIT_REFUNDS_PER_HEAD = 2;

export function refundDependencyWaits(rootDir, identity, stop, now, evidence, receipt) {
  return updateHammerRetryCapLedger(rootDir, identity, ledger => {
    if (![ledger.attemptCount, ledger.targetAttemptCount, ledger.lifetimeAttemptCount]
      .every(value => Number.isSafeInteger(value) && value >= 0)) return false;
    const charges = Object.values(ledger.dispatchCharges || {});
    const mainWait = receipt === 'mainWaitRefund';
    const refundable = item => item[evidence] && (mainWait || item.predicate !== COMPANION_PR_MISSING);
    let remaining = mainWait ? MAIN_WAIT_REFUNDS_PER_HEAD - charges.filter(charge =>
      charge.headSha === stop.headSha && charge.mainWaitRefund).length : Infinity;
    let changed = false;
    for (const item of stop.refundStops || []) {
      if (remaining <= 0) break;
      if (!refundable(item) || !item.launchRequestId) continue;
      if (mainWait && item.headSha !== stop.headSha) continue;
      if (stop.refundStops.some(other => other.launchRequestId === item.launchRequestId && !refundable(other))) continue;
      const charge = charges.find(value => value.launchRequestId === item.launchRequestId
        && value.headSha === item.headSha && value.jobKey === item.auditHead);
      if (!charge || charge[receipt]) continue;
      const credited = charge.refundedBudgets || {};
      const budgets = { pr: !credited.pr && ledger.jobKey === charge.jobKey,
        head: !credited.head && ledger.targetRemediationSha === charge.headSha && ledger.targetChargeEpoch === charge.targetEpoch,
        lifetime: !credited.lifetime };
      if (budgets.pr) ledger.attemptCount = Math.max(0, ledger.attemptCount - 1);
      if (budgets.head) ledger.targetAttemptCount = Math.max(0, ledger.targetAttemptCount - 1);
      if (budgets.lifetime) ledger.lifetimeAttemptCount = Math.max(0, ledger.lifetimeAttemptCount - 1);
      creditHammerDispatchBudgets(ledger, item.launchRequestId, budgets);
      charge[receipt] = { stopKey: item.stopKey, refundedAt: now };
      remaining--;
      ledger.unexecutedLaunchRequestIds = [...new Set([...(ledger.unexecutedLaunchRequestIds || []), item.launchRequestId])];
      changed = true;
    }
    if (!changed) return false;
    ledger.suppressed = false;
    ledger.targetSuppressed = false;
    ledger.lifetimeSuppressed = false;
    return ledger;
  });
}

export function dependencyWaitRefundCount(rootDir, identity, headSha) {
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  return Object.values(ledger?.dispatchCharges || {}).filter(charge => charge.headSha === headSha
    && (charge.companionWaitRefund || charge.mainWaitRefund) && charge.refundedBudgets?.head).length;
}

export async function evaluateCompanionWait({ rootDir, repo, prNumber, headSha, prMetadata, stop, prior,
  execFileImpl, deliverAlertImpl, logger, now, persist, pageEvent, pagedInProcess }) {
  const sameStop = prior?.stopKey === stop.stopKey;
  const missing = stop.predicate === COMPANION_PR_MISSING;
  if (missing && sameStop && prior.releasedAt
    && (prior.releasedBy?.includes('companion-merged') || prior.companionWait?.verifiedBaseGitlinkSha)) {
    return { action: 'release', hammerStop: { ...stop, companionWait: prior.companionWait }, changed: prior.releasedBy };
  }
  const reference = missing ? missingCompanionReference : companionReference;
  const priorCompanion = reference(prior?.companionWait);
  const incoming = reference(stop.companionWait);
  const sameDependency = !missing && prior?.mode === 'companion' && prior.predicate !== COMPANION_PR_MISSING
    && (!incoming || JSON.stringify(incoming) === JSON.stringify(priorCompanion));
  let entry = sameDependency || sameStop ? { ...prior } : { firstObservedAt: now, pagedAt: null };
  if (prior?.mode !== 'companion') entry.pagedAt = null;
  entry.stopKey = stop.stopKey;
  entry.predicate = stop.predicate;
  entry.mode = 'companion';
  entry.owner = 'closure-recovery';
  delete entry.retryAfter;
  delete entry.refusal;
  // Old transient releases are not proof that the dependency is ready.
  delete entry.releasedAt;
  delete entry.releasedBy;
  entry.companionWait = missing ? (sameStop ? prior.companionWait || incoming : incoming)
    : incoming && JSON.stringify(incoming) !== JSON.stringify(priorCompanion) ? incoming : prior?.companionWait || incoming;
  try {
    entry.companionWait = await probeCompanionWait({ repo, prNumber, headSha, prMetadata, stop, prior: entry, execFileImpl });
    delete entry.probeError;
    if (entry.companionWait.evidenceUnreadable) entry.probeError = 'base gitlink evidence unreadable';
  } catch {
    // A previous closed/merged observation is not a fresh classification.
    // Retain timing/identity evidence, but require a readable next-pass probe.
    entry.companionWait = { ...entry.companionWait, state: 'unknown', containsMerge: false };
    entry.probeError = 'companion evidence unreadable';
  }
  const wait = entry.companionWait;
  // Credit only identified float waits. Missing-companion launches can be
  // re-armed by pointer movement, so they retain their charges.
  try { refundCompanionWaits(rootDir, { repo, prNumber }, stop, now); }
  catch { logger?.warn?.('companion wait refund unavailable; existing charges retained'); }
  const events = { ...(entry.events || {}) };
  if (wait?.state === 'merged' && !events.companionMergedAt) events.companionMergedAt = now;
  const deadline = Date.parse(wait?.mergedAt || entry.firstObservedAt) + COMPANION_FLOAT_WAIT_MS;
  entry.waitUntil = new Date(deadline).toISOString();
  entry.awaitedEvent = missing ? 'companion-merge-or-gitlink-change'
    : wait?.state === 'merged' ? 'base-gitlink-contains-merge' : 'companion-merge';
  const name = wait?.repo ? [wait.repo, wait.branch && `branch ${wait.branch}`, wait.prNumber && `PR ${wait.prNumber}`,
    wait.submodulePath && `(${wait.submodulePath})`].filter(Boolean).join(' ') : 'unidentified companion (dependency evidence pending)';
  const closingStatus = `Automated owner: closure-recovery; awaiting ${entry.awaitedEvent} for ${name}. Normal submodule float owns the base gitlink update.`;
  entry.closingStatus = closingStatus;
  if (missing) {
    entry.status = WAITING_ON_COMPANION;
    entry.recordedAt = stop.recordedAt;
  }
  const awaits = missing ? [{ kind: 'companion-merged', ...(reference(wait) || {}) },
    { kind: 'event', name: 'companion-gitlink-changed' }]
    : [{ kind: 'gitlink-contains-commit', ...(companionReference(wait) || {}),
      ...(wait?.mergeCommit ? { commit: wait.mergeCommit } : {}), changed: 'companion-floated' }];
  entry = createHoldRecord({ ...entry, holdType: 'hammer-stop', repo, prNumber, headSha,
    reason: stop.predicate, deadline: entry.waitUntil, onDeadline: pageEvent, awaits });
  const gitlinkChanged = missing && !entry.probeError && wait?.gitlinkSha && wait?.verifiedBaseGitlinkSha
    && wait.gitlinkSha.toLowerCase() !== wait.verifiedBaseGitlinkSha.toLowerCase();
  const evaluation = evaluateHoldRecord(entry, { now, namespace: rootDir, companionWait: wait,
    evidenceUnreadable: Boolean(entry.probeError), events: { 'companion-gitlink-changed': Boolean(gitlinkChanged) } });
  if (evaluation.action === 'release') {
    entry.releasedAt = sameStop && prior?.releasedAt || now;
    entry.releasedBy = evaluation.changed;
    delete entry.status;
    if (entry.releasedBy.includes('companion-floated') && !events.companionFloatedAt) events.companionFloatedAt = now;
  }
  entry.events = events;
  if (entry.releasedBy?.includes('companion-gitlink-changed')) logger?.log?.(JSON.stringify({
    event: 'ama_closer.hammer_stop_hold_released', repo, prNumber, headSha,
    stopKey: stop.stopKey, predicate: stop.predicate, changed: entry.releasedBy, companionWait: wait,
  }));
  for (const [key, changed] of [['companionMergedAt', 'companion-merged'], ['companionFloatedAt', 'companion-floated']]) {
    if (events[key] && !prior?.events?.[key]) logger?.log?.(JSON.stringify({
      event: 'ama_closer.hammer_stop_hold_released', repo, prNumber, headSha,
      stopKey: stop.stopKey, predicate: stop.predicate, changed: [changed], companionWait: wait,
    }));
  }
  const escalation = !entry.releasedAt && (wait?.state === 'closed' ? 'companion-closed-unmerged'
    : evaluation.escalate ? 'companion-float-timeout' : null);
  const debounceKey = `${rootDir}\0${repo}\0${prNumber}\0${headSha}\0companion\0${name}`;
  if (escalation && !holdEscalatedInProcess(entry, rootDir) && !entry.pagedAt && !pagedInProcess.has(debounceKey) && typeof deliverAlertImpl === 'function') {
    try {
      await deliverAlertImpl(`${closingStatus} Escalation: ${escalation}; companion ${name}.`, {
        event: pageEvent, payload: { repo, prNumber, headSha, predicate: stop.predicate,
          owner: entry.owner, awaitedEvent: entry.awaitedEvent, companionWait: wait, escalation },
      });
      markHoldEscalated(entry, rootDir);
      entry.pagedAt = now;
      pagedInProcess.add(debounceKey);
    } catch (err) { logger?.error?.(`companion wait escalation delivery failed: ${err?.code || 'delivery-error'}`); }
  }
  persist(entry);
  const hammerStop = { headSha, stopKey: stop.stopKey, predicate: stop.predicate, deterministic: false,
    launchRequestId: stop.launchRequestId,
    ...(entry.status && { status: entry.status }),
    owner: entry.owner, awaitedEvent: entry.awaitedEvent, closingStatus, companionWait: wait,
    since: entry.firstObservedAt, awaits: entry.awaits, deadline: entry.deadline, onDeadline: entry.onDeadline, waitUntil: entry.waitUntil, paged: Boolean(entry.pagedAt) };
  return entry.releasedAt ? { action: 'release', hammerStop, changed: entry.releasedBy }
    : { action: 'hold', hammerStop };
}
