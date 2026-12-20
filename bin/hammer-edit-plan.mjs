#!/usr/bin/env node
import { publicationRoot } from '../src/ama/hammer-publication-ownership.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execGhWithRetry } from '../src/gh-cli.mjs';
import { checkHammerEditPlan, refuseHammerReviewEvidence } from '../src/ama/hammer-edit-plan.mjs';
import { loadEffectiveMergeAuthorityConfig } from '../src/ama/effective-policy.mjs';
import { assertFindingDisputeOwner } from '../src/ama/finding-dispute-owner.mjs';
import { captureReadyFindings } from '../src/findings-backlog.mjs';
import { parseReviewFindings } from '../src/kernel/review-findings.mjs';
import { reportHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';

const usage = 'usage: hammer-edit-plan.mjs OWNER/REPO PR REVIEW_ID PLAN_JSON [--reviewed-head SHA]';
export const EDIT_PLAN_USAGE = `${usage}
Use the controller-pinned reviewed SHA (--reviewed-head or HAM_REVIEWED_SHA).
Omitted, non-string or empty reviewedHead values are filled from that pin.
For a cited review on another head, set reviewedHead to that review's commit_id.
One object per invocation; for several edits, invoke the helper once per finding.
Accepted plan shapes (coordinates refer to the reviewed head):
Blocking reversal:
\`\`\`json
{"kind":"blocking","findingNumber":1,"path":"src/example.mjs","startLine":2,"endLine":2,"editKind":"author-lines"}
\`\`\`
Uncited CI repair:
\`\`\`json
{"path":"test/example.test.mjs","startLine":2,"endLine":2,"editKind":"in-place","requiredCiRepair":true}
\`\`\`
Additive fix:
\`\`\`json
{"kind":"non-blocking","findingNumber":1,"editKind":"additive"}
\`\`\`
Non-blocking line edit:
\`\`\`json
{"kind":"non-blocking","findingNumber":1,"path":"src/example.mjs","startLine":2,"endLine":2,"editKind":"author-lines"}
\`\`\`
Uncited mandate 2c repair:
\`\`\`json
{"requiredDocRepair":true,"codeRepair":"canonical-docs","path":"docs/data-model/example.md","startLine":4,"endLine":4,"editKind":"author-lines"}
\`\`\`
Under non-strict policy with zero blocking findings, advisory edits defer by default.
On those cited advisory plans, set "codeRepair" to "required-ci" when fixing a
required check failed by the PR's code, or "conflict" when resolving a conflict
that needs code changes. Include applicable advisory edits in a required CI or
standalone conflict-repair commit. During a stopped rebase, stage only the edits
needed for the current conflict. Apply the advisory policy to remaining findings
after publication and independent review of the replayed head.
Set "codeRepair" to "canonical-docs" (with a "path") for a doc update mandate 2c
requires before landing; it is accepted only on canonical documentation surfaces
(docs/, README, walkthrough, changes/ fragment, state-machines.json, post-merge-verify.json).
For an uncited mandate 2c author-line repair, omit kind and findingNumber, set
"requiredDocRepair": true and "codeRepair": "canonical-docs", and give the path and
reviewed coordinates.
Under non-strict policy, use editKind "defer" with a one-line "reason" of at most
300 characters for a finding deferred to the batch. Path and lines are optional for defer,
which is recorded in the findings backlog and authorizes no edit.
Blocking in-place repair uses the blocking shape with editKind "in-place".
Only exit 0 from a plan check permits an edit; help performs no plan check.
`;

async function readReview(repo, pr, reviewId) {
  const { stdout } = await execGhWithRetry({
    hammerToken: true, args: ['api', `repos/${repo}/pulls/${pr}/reviews/${reviewId}`], timeoutMs: loadAwareTimeoutMs(15_000),
  });
  return JSON.parse(stdout);
}

export function editPlanExitCode(result) {
  return { allow: 0, defer: 20, correct: 21 }[result.action] ?? 1;
}

export async function main(argv = process.argv.slice(2), {
  readReviewImpl = readReview, captureImpl = captureReadyFindings,
  loadPolicy = loadEffectiveMergeAuthorityConfig, assertOwner = assertFindingDisputeOwner,
  rootDir, env = process.env,
} = {}) {
  const [repo, pr, reviewId, planFile, ...extra] = argv;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !/^[1-9]\d*$/.test(pr || '')
    || !/^[1-9]\d*$/.test(reviewId || '') || !planFile
    || (extra.length && (extra.length !== 2 || extra[0] !== '--reviewed-head'))) {
    throw Error(usage);
  }
  const pin = extra.length ? extra[1] : env.HAM_REVIEWED_SHA;
  const reviewedHead = typeof pin === 'string' ? pin.toLowerCase() : pin;
  if (typeof reviewedHead !== 'string' || !/^[a-f0-9]{40}$/.test(reviewedHead)) {
    return refuseHammerReviewEvidence('run-pin-invalid');
  }
  let plan;
  let planParseError = false;
  const planText = readFileSync(planFile, 'utf8');
  try {
    plan = JSON.parse(planText);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    planParseError = true;
  }
  if (plan && typeof plan === 'object' && !Array.isArray(plan)) {
    plan.reviewedHead = typeof plan.reviewedHead === 'string' && plan.reviewedHead.trim()
      ? plan.reviewedHead.toLowerCase() : reviewedHead;
  }
  rootDir ??= env.HAM_ROOT_DIR || publicationRoot;
  const review = await readReviewImpl(repo, pr, reviewId);
  const policy = loadPolicy({ rootDir, repo, prNumber: Number(pr) });
  if (!policy) throw Error('merge-policy-unavailable');
  const result = checkHammerEditPlan(review, plan, {
    planParseError, runReviewedHead: reviewedHead,
    strictNonBlockingRemediation: policy.strictNonBlockingRemediation === true,
  });
  if (result.action === 'defer') {
    const nonBlocking = parseReviewFindings(review.body).nonBlocking;
    if (nonBlocking.state !== 'known') throw Error('non-blocking-findings-unknown');
    try {
      assertOwner(rootDir);
    } catch (error) {
      error.exitCode = 78;
      throw error;
    }
    const reason = `Deferred to findings backlog: ${result.deferReason}`;
    captureImpl({ rootDir, repo, prNumber: Number(pr), headSha: review.commit_id,
      version: createHash('sha256').update(review.body).digest('hex'),
      count: nonBlocking.count,
      deferredFinding: { findingNumber: plan.findingNumber, reason } });
    return { ...result, reason, backlogRecorded: true };
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const argv = process.argv.slice(2);
    if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
      process.stdout.write(EDIT_PLAN_USAGE);
    } else {
      const result = await main(argv);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.action === 'stop') reportHammerEarlyFailure(result.reason);
      // A recorded deferral is handled feedback, but must never authorize an edit.
      process.exitCode = editPlanExitCode(result);
    }
  } catch (error) {
    process.stderr.write(`hammer edit pre-check failed; do not edit: ${error.message}\n`);
    if (error.message === usage || ['ENOENT', 'EISDIR'].includes(error.code)) {
      reportHammerEarlyFailure('helper-input-invalid');
      process.stderr.write(EDIT_PLAN_USAGE);
      process.exitCode = 21;
    } else {
      process.exitCode = error.exitCode || 1;
    }
  }
}
