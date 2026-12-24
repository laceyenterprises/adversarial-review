import { DOCS_WITHDRAWAL_REASON, docsReviewRequested, readDocsFastPath } from './docs-only.mjs';
import { publishAdversarialGateStatus, readGateRecord } from './adversarial-gate-status.mjs';
import { createBranchProtectionChecker } from './branch-protection.mjs';
import { runDaemonCleanMergeAttempt } from './daemon-clean-merge.mjs';
import { mergeLeaseMaxGateAttempts, readMergeLeaseAttempts } from './ama/merge-lease.mjs';

// Holds the merge lease records as no-merge releases when the live base cannot
// be read. Unlike CI that has not settled, they do not resolve by waiting.
const BASE_READ_HOLD_REASONS = new Set(['stacked-base-read-failed', 'live-base-unresolved']);

const readProtection = createBranchProtectionChecker();

export async function maybeRunDocsFastPath({ subject, reviewRow, cfg, loadCfg = () => cfg, rootDir, repoPath, prNumber,
  execFileImpl, logger = console,
  readReviewRow = () => reviewRow, readDocsFastPathImpl = readDocsFastPath,
  publishStatusImpl = publishAdversarialGateStatus,
  readGateRecordImpl = readGateRecord,
  fetchProtectionImpl = readProtection,
  runDaemonImpl = runDaemonCleanMergeAttempt,
  readAttemptsImpl = readMergeLeaseAttempts } = {}) {
  if (subject.terminal || subject.isDraft) return null;
  const waiverWithdrawn = headSha => {
    const gate = rootDir && headSha && readGateRecordImpl(rootDir, { repo: repoPath, prNumber, headSha });
    return gate?.docsFastPathWithdrawn === true
      || (gate?.state === 'pending' && gate.reason === DOCS_WITHDRAWAL_REASON);
  };
  const withdrawWaiver = async (headSha, reason = 'docs-review-requested') => {
    try {
      await publishStatusImpl(rootDir, { repo: repoPath, prNumber, headSha,
        decision: { state: 'pending', reason, description: 'Adversarial review pending; docs waiver withdrawn.' }, execFileImpl });
      return null;
    } catch (error) {
      logger.warn?.(`[docs-fast-path] waiver withdrawal unavailable: ${error.message}`);
      return 'docs-waiver-withdrawal-unavailable';
    }
  };
  if (docsReviewRequested({ ...subject, ...reviewRow })) {
    return waiverWithdrawn(subject.headSha) ? null : withdrawWaiver(subject.headSha);
  }
  // A PR that entered review continues through exact-head review after a push.
  // Reclassification after a closer removes code must not grant a docs waiver.
  if (reviewRow?.reviewer && (reviewRow.revision_ref === subject.headSha
    || reviewRow.reviewer_head_sha)) return null;
  // A same-head unrouted wait still belongs to ordinary review after withdrawal.
  if ((reviewRow?.reviewer ?? '') === '' && reviewRow?.revision_ref === subject.headSha
    && waiverWithdrawn(subject.headSha)) return null;
  let evidence = null;
  const read = async args => {
    const current = await readDocsFastPathImpl({ repoPath, prNumber, execFileImpl, ...args });
    // Live labels and native review requests belong to the reader; the row
    // independently retains operator retriggers between discovery snapshots.
    return docsReviewRequested({ labels: [], ...readReviewRow() })
      ? { ...(current || evidence), reviewRequested: true } : current;
  };
  try { evidence = await read({ subject }); }
  catch (error) {
    logger.warn?.(`[docs-fast-path] classification unavailable: ${error.message}`);
    return null;
  }
  if (!evidence) return null;
  const evidenceHead = evidence.headSha || subject.headSha;
  if (waiverWithdrawn(evidenceHead)) return null;
  if (evidence.reviewRequested) return withdrawWaiver(evidenceHead);
  // An eligible docs head owns its wait, including disabled authority and unsettled CI.
  // Neither a reviewer nor a closer is useful while these deterministic gates wait.
  try {
    cfg = loadCfg();
    if (!cfg?.enabled || cfg.autonomousMergeExecutionEnabled === false) {
      return 'docs-merge-disabled';
    }
    const branchProtection = await fetchProtectionImpl({
      repoPath, baseBranch: evidence.baseBranch, execFileImpl });
    const publishDocsWaiver = () => publishStatusImpl(rootDir, { repo: repoPath, prNumber, headSha: evidence.headSha,
      decision: { state: 'success', reason: 'docs-fast-path', description: 'Docs-only head: adversarial review waived by DOCSFASTPATH-01.' }, execFileImpl });
    const result = await runDaemonImpl({ rootDir, repoPath, prNumber, cfg, docsFastPath: evidence,
      readDocsFastPathImpl: read, publishDocsWaiver, candidate: { headSha: evidence.headSha, baseBranch: evidence.baseBranch,
        labels: subject.labels, branchProtection }, currentPrHeadSha: evidence.headSha,
      reviewState: {}, execFileImpl, logger });
    if (result?.liveGate?.docsFastPath?.reviewRequested) {
      return withdrawWaiver(evidence.headSha);
    }
    const reason = result?.reason || result?.disposition || 'docs-merge-deferred';
    const gates = result?.reasons?.join(',');
    logger.log?.(`[docs-fast-path] ${repoPath} PR ${prNumber}: ${reason}${gates ? ` gates=${gates}` : ''}${result?.readError ? ` readError=${result.readError}` : ''}`);
    if (result?.merged || ['MERGED', 'CLOSED'].includes(result?.liveGate?.prState)) {
      return 'terminal';
    }
    // Tenure refusals, settled CI failures, and definite mergeability refusals take ordinary review.
    if (reason === 'tenure-independent-review-required' || result?.docsReviewRequired) {
      return withdrawWaiver(evidence.headSha, DOCS_WITHDRAWAL_REASON);
    }
    // A head the lease keeps releasing for an unreadable base is not waiting on
    // anything this path can settle. The existing no-merge record sets the limit.
    if (baseReadHoldExhausted({ rootDir, repoPath, prNumber, evidence, readAttemptsImpl, logger })) {
      logger.warn?.(`[docs-fast-path] ${repoPath} PR ${prNumber}: withdrawing waiver after repeated base read holds`);
      return withdrawWaiver(evidence.headSha, DOCS_WITHDRAWAL_REASON);
    }
    return reason;
  } catch (error) {
    logger.warn?.(`[docs-fast-path] merge deferred: ${error.message}`);
    return 'docs-merge-unavailable';
  }
}

function baseReadHoldExhausted({ rootDir, repoPath, prNumber, evidence, readAttemptsImpl, logger }) {
  if (!rootDir) return false;
  try {
    const record = readAttemptsImpl(rootDir, { repo: repoPath, base: evidence.baseBranch })
      .find(attempt => Number(attempt.pr) === Number(prNumber) && attempt.head === evidence.headSha);
    return BASE_READ_HOLD_REASONS.has(record?.noMergeReason)
      && record.noMergeReleases >= mergeLeaseMaxGateAttempts();
  } catch (error) {
    // Unreadable retry evidence keeps the wait; it never grants or removes authority.
    logger.warn?.(`[docs-fast-path] retry record unavailable: ${error.message}`);
    return false;
  }
}
