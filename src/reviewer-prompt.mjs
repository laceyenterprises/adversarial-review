import { formatPrimaryReversalReviewContext } from './ama/primary-reversal-review.mjs';
// Reviewer prompt assembly.
//
// ARC-10: extracted from `reviewer.mjs` so prompt construction is a cohesive,
// harness-agnostic unit. The model-execution harness (`reviewer-harness.mjs`)
// imports these builders; `reviewer.mjs` re-exports them so its public surface
// is unchanged. This module carries no model-spawn or credential knowledge —
// only how the adversarial prompt, stage selection, and diff framing are built.

import { createHash } from 'node:crypto';
import { isPublicHygieneRepo, PUBLIC_SAFE_REVIEW_ADDENDUM } from './public-hygiene.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStagePrompt, pickReviewerStage, resolvePromptSet } from './kernel/prompt-stage.mjs';
import { loadDomainConfig } from './domain-config.mjs';
import { readFindingDisputeReservations } from './ama/finding-dispute-context.mjs';
import { buildObviousDocsGuidance, fetchLinkedSpecContents, formatAdvisoryFindingsContext, formatPrIntentContext, formatFindingDisputeContext } from './prompt-context.mjs';
import { buildHardeningReviewContext } from './hardening-ledger-context.mjs';
import { buildSlimReviewerExtraContext } from './review-mode-selection.mjs';
import { formatGuardForbiddenPaths } from './guard-forbidden-paths.mjs';
import { changedPathsFromDiff, resolveLivePackRemediationContext } from './live-pack-cross-edit.mjs';
import { parseDiffEntries } from './reviewer-util.mjs';
import { formatTenureReviewRange, readTenureReviewRange } from './pr-tenure.mjs';
import { FILE_GROUNDING_GUIDANCE } from './reviewer-file-inventory.mjs';
import { formatV1GrowthContext } from './v1-growth-ratchet.mjs';
import { formatRemediationScopeObservation } from './remediation-scope-observation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '..');

// The reviewer's prompt set is sourced from the domain config
// (`domains/<id>.json` → `promptSet`), never a hardcoded literal. Resolution
// fails loud with a classified `PromptSetResolutionError` — there is no silent
// fallback to code-pr. ARR-only diffs select a different reviewer rubric within
// this same domain; identity, routing, remediation and verdict contracts stay put.
const REVIEWER_DOMAIN_ID = 'code-pr';
const REVIEWER_DOMAIN_CONFIG = loadDomainConfig(ROOT, REVIEWER_DOMAIN_ID);
const REVIEWER_PROMPT_SET = resolvePromptSet({
  rootDir: ROOT,
  domainConfig: REVIEWER_DOMAIN_CONFIG,
  domainId: REVIEWER_DOMAIN_ID,
});
const ADVERSARIAL_PROMPT = loadStagePrompt({
  rootDir: ROOT,
  promptSet: REVIEWER_PROMPT_SET,
  actor: 'reviewer',
  stage: 'first',
});

const ADVERSARIAL_PROMPT_FINAL_ROUND = loadStagePrompt({
  rootDir: ROOT,
  promptSet: REVIEWER_PROMPT_SET,
  actor: 'reviewer',
  stage: 'last',
});
const ADVERSARIAL_PROMPT_FINAL_ROUND_ADDENDUM = readFileSync(
  join(ROOT, 'prompts', REVIEWER_PROMPT_SET, 'reviewer.last.addendum.md'),
  'utf8',
).trim();

// Inspect both sides so renaming code into an ARR cannot select the docs rubric.
// Unreadable headers and empty diffs conservatively retain the code rubric.
export function selectReviewerRubric(diff) {
  const entries = parseDiffEntries(diff);
  const isArrPath = (path) => typeof path === 'string'
    && /^docs\/architecture\/reviews\/ARR-[A-Za-z0-9][A-Za-z0-9._-]*\.(?:md|json)$/.test(path);
  return entries.length > 0 && entries.every(({ parsed, oldPath, newPath }) => (
    parsed && isArrPath(oldPath) && isArrPath(newPath)
  )) ? 'architecture-review' : 'code-pr';
}

// Compatibility for older watchers lives with prompt-stage selection.
export function selectReviewerPromptStage({ verdictOnly = false, reviewAttemptNumber,
  completedRemediationRounds, maxRemediationRounds } = {}) {
  if (verdictOnly) return 'last';
  if (reviewAttemptNumber === undefined && completedRemediationRounds === undefined
    && maxRemediationRounds === undefined) return 'first';
  const rounds = completedRemediationRounds ?? (Number.isFinite(Number(reviewAttemptNumber))
    ? Number(reviewAttemptNumber) - 1 : undefined);
  return pickReviewerStage({ reviewAttemptNumber, completedRemediationRounds: rounds, maxRemediationRounds });
}

function buildReviewerPromptPrefix({
  isFinalRound = false,
  stage,
  reviewKind = 'code-pr',
  reviewAttemptNumber,
  completedRemediationRounds,
  maxRemediationRounds,
} = {}) {
  const inferredCompletedRemediationRounds = completedRemediationRounds ?? (
    Number.isFinite(Number(reviewAttemptNumber)) ? Number(reviewAttemptNumber) - 1 : undefined
  );
  const selectedStage = stage || (
    isFinalRound
      ? 'last'
      : (reviewAttemptNumber !== undefined || completedRemediationRounds !== undefined || maxRemediationRounds !== undefined)
        ? pickReviewerStage({
            reviewAttemptNumber,
            completedRemediationRounds: inferredCompletedRemediationRounds,
            maxRemediationRounds,
          })
        : 'first'
  );

  return loadStagePrompt({
    rootDir: ROOT,
    promptSet: reviewKind === 'architecture-review' ? 'architecture-review' : REVIEWER_PROMPT_SET,
    actor: 'reviewer',
    stage: selectedStage,
  });
}

async function buildReviewerExtraContext({
  repo,
  prNumber,
  prContext = null,
  reviewedHeadSha = null,
  diff = '',
  advisoryFindings = [],
  primaryReversalReview,
  guardForbiddenPaths = [],
  fileInventoryContext = '',
  reviewModeDecision = null,
  repoRoot = join(ROOT, '..', '..'),
  rootDir = ROOT,
  env = process.env,
  readFindingDisputeReservationsImpl = readFindingDisputeReservations,
  fetchLinkedSpecContentsImpl = fetchLinkedSpecContents,
  buildHardeningReviewContextImpl = buildHardeningReviewContext,
  fetchPRContextImpl,
  execFileImpl,
  log = console,
  readTenureReviewRangeImpl = readTenureReviewRange,
  getConfigImpl,
  v1GrowthRatchet = REVIEWER_DOMAIN_CONFIG?.v1GrowthRatchet,
  fetchV1GrowthFileAtRefImpl,
  resolveLivePackContextImpl = resolveLivePackRemediationContext,
} = {}) {
  // PR metadata can advance while a queued exact-head review is running.
  // Linked document reads and head-scoped context must use the reviewed head.
  if (reviewedHeadSha) prContext = { ...prContext, headRefOid: reviewedHeadSha };
  const livePackContext = await resolveLivePackContextImpl({
    repo, baseBranch: prContext?.baseRefOid || prContext?.baseRefName,
    headRef: reviewedHeadSha || prContext?.headRefOid, changedPaths: changedPathsFromDiff(diff), forReview: true, execFileImpl,
  });
  const trustedContext = formatPrimaryReversalReviewContext(primaryReversalReview, reviewedHeadSha) + livePackContext;
  const scopeContext = formatRemediationScopeObservation({ rootDir, repo, prNumber, env,
    headSha: reviewedHeadSha || prContext?.headRefOid || prContext?.head?.sha, log });
  if (isPublicHygieneRepo(repo, getConfigImpl)) {
    return trustedContext + PUBLIC_SAFE_REVIEW_ADDENDUM + formatGuardForbiddenPaths(guardForbiddenPaths) + fileInventoryContext + scopeContext;
  }
  // The range is daemon-owned metadata, never inferred from PR prose.
  let tenureContext = '';
  try {
    tenureContext = formatTenureReviewRange(readTenureReviewRangeImpl({
      rootDir, repo, prNumber, headSha: prContext?.headRefOid || prContext?.head?.sha,
    }));
  } catch (error) {
    // Ordinary/standalone reviews may have no local review-state store.
    log?.warn?.(`[reviewer] tenure remediation range unavailable: ${error.code || 'read-failed'}`);
  }
  // V1RATCHET-01: audit-only growth report; never alters findings or verdict.
  const v1GrowthContext = await formatV1GrowthContext({ diff, repo, title: prContext?.title, ratchet: v1GrowthRatchet,
    headSha: prContext?.headRefOid || prContext?.head?.sha, fetchFileAtRefImpl: fetchV1GrowthFileAtRefImpl });
  if (v1GrowthContext) log?.error?.(`[reviewer] V1RATCHET: ${v1GrowthContext.split('\n').filter((line) => line.startsWith('- ')).join(' ')}`);
  const disputeContext = formatFindingDisputeContext(prContext, readFindingDisputeReservationsImpl({
    rootDir, repo, prNumber, headSha: prContext?.headRefOid || prContext?.head?.sha, logger: log,
  }));
  // RPL-08: slim mode trims context, never the review contract. See
  // buildSlimReviewerExtraContext for what is dropped and why.
  if (reviewModeDecision?.slim) {
    return trustedContext + tenureContext + formatGuardForbiddenPaths(guardForbiddenPaths) + disputeContext + formatPrIntentContext(prContext?.body) + v1GrowthContext + buildSlimReviewerExtraContext({ repo, prNumber, decision: reviewModeDecision, advisoryFindings, log }) + fileInventoryContext + scopeContext;
  }

  let extraContext = buildObviousDocsGuidance();
  try {
    const linkedContext = await fetchLinkedSpecContentsImpl(repo, prNumber, {
      prContext,
      fetchPRContextImpl,
      execFileImpl,
    });
    if (linkedContext) {
      extraContext = `${linkedContext}${buildObviousDocsGuidance({ repoRootRelative: true, includeSelfContainedHint: true })}`;
      log?.error?.(`[reviewer] DEBUG: fetched linked PR context (${linkedContext.length} bytes)`);
    } else {
      log?.error?.('[reviewer] DEBUG: no linked PR context found; using obvious-docs fallback guidance');
    }
  } catch (err) {
    log?.error?.(`[reviewer] WARN: failed to fetch linked PR context: ${err.message}`);
  }

  const advisoryContext = formatAdvisoryFindingsContext(advisoryFindings);
  if (advisoryContext) {
    extraContext = `${extraContext}${advisoryContext}`;
  }

  try {
    const hardeningContext = await buildHardeningReviewContextImpl(diff, {
      repoRoot,
      logger: log,
    });
    if (hardeningContext) {
      extraContext = `${extraContext}${hardeningContext}`;
      log?.error?.(`[reviewer] DEBUG: added hardening-ledger context (${hardeningContext.length} bytes)`);
    }
  } catch (err) {
    log?.error?.(`[reviewer] WARN: failed to build hardening-ledger review context: ${err.message}`);
  }

  return trustedContext + tenureContext + formatGuardForbiddenPaths(guardForbiddenPaths) + extraContext + formatPrIntentContext(prContext?.body) + v1GrowthContext + disputeContext + fileInventoryContext + scopeContext;
}

function buildReviewerPrompt({ promptPrefix, extraContext = '', diff = '' } = {}) {
  return `${promptPrefix || ''}${extraContext}${FILE_GROUNDING_GUIDANCE}\n\n---\n\nHere is the PR diff to review:\n\n\`\`\`diff\n${diff}\`\`\``;
}

function buildPromptForReviewerModel(reviewerModel, diff, extraContext = '', {
  promptStage = 'first', runtime = null, reviewKind = selectReviewerRubric(diff),
} = {}) {
  const model = String(reviewerModel || '').trim().toLowerCase();
  const promptPrefix = model === 'gemini' && runtime === 'antigravity'
    ? buildAgyReviewerPromptPrefix({ stage: promptStage, reviewKind })
    : buildReviewerPromptPrefix({ stage: promptStage, reviewKind });
  return buildReviewerPrompt({ promptPrefix, extraContext, diff });
}

// Compute whether the current review attempt is the final one allowed
// under the bounded remediation cap. Convention:
//   reviewAttemptNumber=1 = initial review, no remediation done yet
//   reviewAttemptNumber=N = N-1 remediation rounds completed
// So when reviewAttemptNumber > maxRemediationRounds, the reviewer is
// looking at the work after the last remediation cycle and there are
// no more rounds left to fix anything blocked here. That is the
// "lenient threshold" round.
function isFinalReviewRound({ reviewAttemptNumber, maxRemediationRounds }) {
  const attempt = Number(reviewAttemptNumber);
  const cap = Number(maxRemediationRounds);
  if (!Number.isFinite(attempt) || attempt <= 0) return false;
  if (!Number.isFinite(cap) || cap <= 0) return false;
  return attempt > cap;
}

function buildAgyReviewerPromptPrefix({ stage, reviewKind = 'code-pr' }) {
  return `${buildReviewerPromptPrefix({ stage, reviewKind })}

Antigravity runtime instructions:
- This is a single-shot GitHub review. The PR diff and all needed context are already provided below.
- Review the PROVIDED diff. Do not re-list the repository, re-derive the diff with git, inspect unrelated files, or run exploratory filesystem/git commands.
- Use at most one narrowly targeted lookup inside the provided reviewer checkout only if the provided diff is insufficient to verify a concrete suspected bug. Otherwise use no tools. Never search absolute host paths such as /Users, /private, /tmp, or another checkout.
- Emit ONLY the final Markdown review block for GitHub. Do not narrate your plan, tool calls, exploration steps, uncertainty, or internal reasoning.
- Start with "## Adversarial Review — Gemini (gemini-reviewer-lacey)" unless an outer caller already supplied that header.
- The last line of "## Verdict" must be exactly one of: "Comment only", "Request changes", or "Approve". Only the optional final simplicity advisory from the shared guidance may follow it.
- Never copy the output template itself: every placeholder such as <Title>, <path>, <range> or <one paragraph> must be replaced by real content, and a reply that echoes the template is rejected and never posted.
- Verdict is a pure function of the structured Blocking issues list: if "## Blocking issues" is empty / "- None.", the Verdict MUST be "Comment only"; emit "Request changes" only when at least one blocking issue is listed. Non-blocking issues never escalate the verdict.
- Every blocking defect named in Verdict prose MUST appear as a complete finding under Blocking issues. Reconcile both sections before returning the review; never pair a blocking defect or blocking count in Verdict with "- None." or "Comment only".`;
}

export {
  REVIEWER_DOMAIN_ID,
  REVIEWER_PROMPT_SET,
  ADVERSARIAL_PROMPT,
  ADVERSARIAL_PROMPT_FINAL_ROUND,
  ADVERSARIAL_PROMPT_FINAL_ROUND_ADDENDUM,
  buildReviewerExtraContext,
  buildReviewerPromptPrefix,
  buildReviewerPrompt,
  buildPromptForReviewerModel,
  isFinalReviewRound,
  buildAgyReviewerPromptPrefix,
};

// Hash the final assembled text, including stage, runtime instructions and context.
export function reviewerPromptProvenance(prompt, { reviewKind = 'code-pr', promptStage = 'first', promptOverride = false } = {}) {
  return { promptSet: promptOverride ? null : reviewKind === 'architecture-review' ? 'architecture-review' : REVIEWER_PROMPT_SET,
    promptStage: promptOverride ? null : promptStage, promptDigest: createHash('sha256').update(prompt).digest('hex') };
}
