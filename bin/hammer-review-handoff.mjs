#!/usr/bin/env node
// Exact-head review owns the next decision whenever the hammer publishes a new head.
import { findLiveAmaCloserLease, readAmaCloserLease, rekeyAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrimaryReversalReview } from '../src/ama/primary-reversal-review.mjs';
import { readMergeAuthorityDomain } from '../src/ama/effective-policy.mjs';
import { resolveHqRoot } from '../src/hq-root.mjs';
import { postFixReviewReason } from '../src/pr-tenure.mjs';
import { HAMMER_REVIEW_CYCLE_PARKED } from '../src/hammer-review-cycle-cap.mjs';

function baselineValidationEvidence(runDir, headSha) {
  if (!runDir) return {};
  // The publish path can bypass the merge phase and its terminal audit.
  try {
    const { head, checks } = JSON.parse(readFileSync(join(runDir, `validation-baseline-red-${headSha}.json`), 'utf8'));
    if (head === headSha && Array.isArray(checks) && checks.length) {
      return { validatedHead: headSha, localCiStatus: 'baseline-red', baselineRedChecks: checks };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') process.stderr.write('Exact-head review handoff could not read baseline-red evidence\n');
  }
  return {};
}

async function handoffExactHead({ rootDir, repo, prNumber, headSha, reviewedHead,
  fetchPr, cwd = process.cwd(), env = process.env }) {
  fetchPr ??= (await import('../src/hammer-pr-read.mjs')).fetchHammerPr;
  const { getReviewRow, openReviewStateDb, queuePrimaryReversalReview } = await import('../src/review-state.mjs');
  const { appendAmaAuditAttempt, PUBLISHED_AWAITING_EXACT_HEAD_REVIEW } = await import('../src/ama/audit.mjs');
  const { headSha: liveHead, state, isDraft, baseRefName } = await fetchPr(repo, prNumber, { withChecks: false });
  const identity = { repo, prNumber, headSha };
  const lrq = env.HQ_LAUNCH_REQUEST_ID || env.AGENT_OS_WORKER_LRQ_ID || env.LAUNCH_REQUEST_ID;
  if (liveHead !== headSha || headSha === reviewedHead || state !== 'OPEN' || isDraft !== false || !lrq) {
    throw new Error('Exact-head review handoff lost its PR or launch binding');
  }
  let lease = readAmaCloserLease(rootDir, identity);
  if (!lease) {
    const live = findLiveAmaCloserLease(rootDir, identity);
    if (live?.lease?.lrqId !== lrq) throw new Error('Exact-head review handoff lost its closer lease');
    const rekey = rekeyAmaCloserLease({ rootDir, repo, prNumber, fromHeadSha: live.headSha, toHeadSha: headSha });
    if (!rekey.rekeyed) throw new Error(`Exact-head review handoff could not rekey: ${rekey.reason}`);
    lease = rekey.lease;
  }
  if (lease.lrqId !== lrq || !['dispatched', 'handed-to-review'].includes(lease.status)) {
    throw new Error('Exact-head review handoff lost its closer lease');
  }
  const context = await collectPrimaryReversalReview({ cwd, reviewedHead, headSha, baseRef: baseRefName })
    .catch(error => {
      const diagnostic = String(error.code || error.name || 'git-diff-failed').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      process.stderr.write(`Exact-head review comparison unavailable for ${reviewedHead} -> ${headSha} (${diagnostic})\n`);
      return { headSha, reviewedHead, unavailable: true };
    });
  if (lease.status === 'dispatched') {
    updateAmaCloserLease({ rootDir, ...identity, status: 'handed-to-review', expectedLease: lease });
  }
  const postFixReason = readMergeAuthorityDomain({ rootDir, repo, prNumber }) === 'code-pr'
    ? postFixReviewReason(reviewedHead, headSha) : null;
  const request = queuePrimaryReversalReview({ rootDir, ...identity, postFixReason,
    context: context ?? { headSha, reviewedHead, unavailable: true } });
  const parked = request?.reason === HAMMER_REVIEW_CYCLE_PARKED;
  if (!request?.triggered && !parked) {
    const stateDb = openReviewStateDb(rootDir);
    let row;
    try { row = getReviewRow(stateDb, identity); } finally { stateDb.close(); }
    const pending = row?.revision_ref === headSha
      && ['pending', 'pending-upstream', 'ci-blocked', 'reviewing'].includes(row.review_status);
    const posted = row?.reviewer_head_sha === headSha && row.review_status === 'posted';
    if (row?.pr_state !== 'open' || (!pending && !posted)) {
      throw new Error(`Exact-head review request refused: ${request?.reason || 'unconfirmed'}`);
    }
  }
  appendAmaAuditAttempt({ ...identity, hqRoot: env.HAM_HQ_ROOT || resolveHqRoot(env),
    attempt: { outcome: PUBLISHED_AWAITING_EXACT_HEAD_REVIEW, reason: 'exact-head-review-required',
      launchRequestId: lrq, deliveryKey: `${PUBLISHED_AWAITING_EXACT_HEAD_REVIEW}:${lrq}`,
      ...baselineValidationEvidence(env.HAM_RUN_DIR, headSha) },
    metadata: { closureAuthority: 'ham-terminal-remediation' } });
  return { outcome: parked ? HAMMER_REVIEW_CYCLE_PARKED : 'exact-head-review-required', headSha };
}

export { handoffExactHead };

export async function handoffHammerReview({ rootDir, repo, prNumber, headSha }) {
  const identity = { repo, prNumber, headSha };
  const live = findLiveAmaCloserLease(rootDir, identity);
  if (live && live.headSha !== headSha) {
    const rekey = rekeyAmaCloserLease({ rootDir, repo, prNumber, fromHeadSha: live.headSha, toHeadSha: headSha });
    if (!rekey.rekeyed) throw new Error(`hammer retry lease rekey: ${rekey.reason}`);
  }
  if (live) updateAmaCloserLease({ rootDir, ...identity, status: 'terminal', terminalOutcome: 'failed-without-merge' });
  return { outcome: 'hammer-retry-required', headSha };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rootDir, repo, pr, headSha, mode, reviewedHead] = process.argv.slice(2);
  if (!rootDir || !repo || !Number.isInteger(Number(pr)) || !/^[a-f0-9]{40}$/.test(headSha || '')
    || (mode !== undefined && (mode !== '--exact-head' || !/^[a-f0-9]{40}$/.test(reviewedHead || '')))) {
    throw new Error('usage: hammer-review-handoff ROOT REPO PR HEAD [--exact-head PREVIOUS_REVIEWED_HEAD]');
  }
  const handoff = mode === '--exact-head' ? handoffExactHead : handoffHammerReview;
  const result = await handoff({ rootDir, repo, prNumber: Number(pr), headSha, reviewedHead });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
