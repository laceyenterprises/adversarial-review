#!/usr/bin/env node
import { carryHammerWithdrawals, createReviewCurrencyReader, currencyGit } from '../src/ama/review-currency.mjs';
import { fleetStopReason } from '../src/fleet-stop.mjs';
import { tenureHeadNeedsReview } from '../src/pr-tenure.mjs';
/**
 * AMA eligibility CLI shim.
 *
 * The AMA closer worker (dispatched by AMA-03) runs this script as the
 * final pre-merge recheck. Reads four JSON fixtures + flags, normalizes
 * them into the (reviewState, prMetadata, cfg) shape that
 * `src/ama/eligibility.mjs::isEligibleForAmaClosure` consumes, and emits
 * the verdict as JSON on stdout.
 *
 * Returns the verdict on stdout. Exit code:
 *   0 — verdict emitted (eligible OR not; both are valid outcomes)
 *   1 — usage error / unparseable input
 *
 * The exit code is NOT a yes/no signal. The caller MUST parse the JSON
 * verdict from stdout — that's the contract the eligibility module
 * exports.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { blockingFindingIdentitiesFromBody, hammerWithdrawalsFromComments, readHammerWithdrawals } from '../src/ama/hammer-adjudication.mjs';
import { loadEffectiveMergeAuthorityConfig } from '../src/ama/effective-policy.mjs';
import {
  classifyBlockingFindings,
  classifyNonBlockingFindings,
} from '../src/merge-agent-finding-classification.mjs';
import { normalizeGithubMergeability } from '../src/github-mergeability.mjs';
import { extractNonBlockingFindingIdentities } from '../src/kernel/remediation-reply.mjs';
import { amaAuthoritativeReviewerLoginsForModel, amaReviewerFamilyForLogin, isCurrentAuthoritativeFamilyReview, latestAuthoritativeReviewInAncestry, terminalReviewProofMatches } from '../src/ama/reviewer-authority.mjs';
import { exactHammerValidation, hammerRangeMatches } from '../src/ama/hammer-head-validation.mjs';
import { resolveGateStatusContext } from '../src/adversarial-gate-context.mjs';
import { extractReviewVerdict, normalizeReviewVerdict } from '../src/kernel/verdict.mjs';
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';
import { readPublicHammerPublication } from '../src/ama/public-hammer-publication.mjs';

// Blocking-finding state for a head with NO authoritative review body to
// classify (no review on the reviewed head, blank body). The AMA gate fails
// closed on `unknown`; never synthesize `known: 0` out of nothing. Mirrors
// `adversarial-gate-status.mjs::UNKNOWN_BLOCKERS`.
const UNKNOWN_BLOCKERS = Object.freeze({
  blockingFindingState: 'unknown',
  blockingFindingCount: 0,
  nonBlockingFindingState: 'unknown',
  nonBlockingFindingCount: 0,
  // `null` = non-blocking finding identities could not be resolved. The AMA
  // coverage gate fails closed on a null identity list (no waiver). Mirrors
  // `adversarial-gate-status.mjs::UNKNOWN_BLOCKERS`.
  nonBlockingFindingIdentities: null,
  // HAMFINAL-01: `null` = blocking identities unresolved; no hammer withdrawal
  // can resolve a finding of this body.
  blockingFindingIdentities: null,
});

// Dismissal removes GitHub's veto, not the review body's finding authority.
// Retain that body so a withdrawal-only merge can retry after dismissal.
const SUBMITTED_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']);

function normalizeLogin(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\[bot\]$/, '');
}

function reviewAuthorLogin(review) {
  return review?.author?.login || review?.user?.login || null;
}

function reviewCommitOid(review) {
  return review?.commit?.oid || review?.commit_id || review?.commitId || null;
}

function reviewSubmittedAt(review) {
  return review?.submittedAt || review?.submitted_at || null;
}

function normalizedStructuredVerdict(body) {
  return String(normalizeReviewVerdict(extractReviewVerdict(body)) || '').toLowerCase();
}

function isAuthoritativeReview(review, reviewedSha, authoritativeReviewerLogins) {
  if (!reviewSubmittedAt(review) || String(reviewCommitOid(review) || '') !== String(reviewedSha || '')) {
    return false;
  }
  if (!SUBMITTED_REVIEW_STATES.has(String(review?.state || '').toUpperCase())) {
    return false;
  }
  if (!authoritativeReviewerLogins.has(normalizeLogin(reviewAuthorLogin(review)))) {
    return false;
  }
  return true;
}

// Matches a markdown `## Blocking Issues` (or `Blocking Issue`) heading on its
// own line, any heading level / surrounding whitespace. The AMA path requires
// this section to be PRESENT before it will trust a known-zero blocker count.
const BLOCKING_SECTION_HEADING_RE = /^[ \t]*#{1,6}[ \t]+Blocking[ \t]+Issues?[ \t]*$/im;

// Classify standing blocking findings from the SAME authoritative review body
// the verdict is derived from, reusing the merge-agent classifier so the
// AMA-closer pre-merge path and the merge-agent path agree. A present `##
// Blocking Issues` section that is empty / `- None.` resolves to `known: 0`; a
// populated section yields `count >= 1`; a missing/blank body fails closed to
// `unknown`. Mirrors `classifyBlockersFromBody` in `adversarial-gate-status.mjs`.
//
// AMA-specific stricter contract: the shared `classifyBlockingFindings`
// returns `{ known: 0 }` for a non-`Request changes` body that omits the
// `## Blocking Issues` section ENTIRELY (lenient merge-agent behavior). For
// autonomous closure that is a fail-open — a missing structured section is not
// evidence of zero blockers, it is absence of evidence. So we require the
// section to be present before trusting known-zero; an absent section fails
// closed to `unknown` and the closer parks at `blocking-findings-unknown`.
function classifyBlockersFromReviewBody(body, verdict) {
  const text = String(body ?? '');
  if (!text.trim()) return { ...UNKNOWN_BLOCKERS };
  if (!BLOCKING_SECTION_HEADING_RE.test(text)) return { ...UNKNOWN_BLOCKERS };
  const blocking = classifyBlockingFindings(text, {
    lastVerdict: verdict || null,
  });
  const nonBlocking = classifyNonBlockingFindings(text, {
    lastVerdict: verdict || null,
  });
  return {
    blockingFindingState: blocking.state,
    blockingFindingCount: blocking.count,
    nonBlockingFindingState: nonBlocking.state,
    nonBlockingFindingCount: nonBlocking.count,
    // Per-finding non-blocking identities (normalized titles) from the SAME
    // authoritative on-head body the verdict + counts came from. `null` when no
    // parseable non-blocking section → AMA coverage gate fails closed.
    nonBlockingFindingIdentities: extractNonBlockingFindingIdentities(text),
    blockingFindingIdentities: blockingFindingIdentitiesFromBody(text),
  };
}

function exactHeadReviewsClear(reviews, headSha) {
  if (!Array.isArray(reviews)) return false;
  const latest = new Map();
  for (const review of reviews) {
    if (reviewCommitOid(review) !== headSha || !SUBMITTED_REVIEW_STATES.has(String(review.state).toUpperCase())) continue;
    const family = amaReviewerFamilyForLogin(normalizeLogin(reviewAuthorLogin(review)));
    if (!family) continue;
    const submitted = Date.parse(reviewSubmittedAt(review));
    if (!Number.isFinite(submitted)) return false;
    const verdict = normalizedStructuredVerdict(review.body);
    const { blockingFindingState, blockingFindingCount } = classifyBlockersFromReviewBody(review.body, verdict);
    const clear = String(review.state).toUpperCase() !== 'CHANGES_REQUESTED'
      && ['approved', 'comment-only'].includes(verdict)
      && blockingFindingState === 'known' && blockingFindingCount === 0;
    const previous = latest.get(family);
    if (!previous || submitted > previous.submitted) latest.set(family, { submitted, clear });
    else if (submitted === previous.submitted) previous.clear &&= clear;
  }
  return [...latest.values()].every(({ clear }) => clear);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = resolve(__dirname, '..');

const USAGE = `\
Usage:
  ama-check --pr <pr.json> --reviews <reviews.json>
            --protection <protection.json> --timeline <timeline.json>
            --reviewed-sha <sha> --reviewer <model> --risk-class <class>

Inputs:
  --pr            JSON from \`gh pr view --json number,headRefOid,state,isDraft,
                  mergeable,mergeStateStatus,labels,statusCheckRollup,author,baseRefName\`
  --repo          owner/name slug for the PR; required for final-hammer
                  exhaustion recomputation
  --root-dir      adversarial-review checkout root containing data/follow-up-jobs
                  (default: repository root containing this script)
  --reviews       JSON from \`gh pr view --json reviews\`
  --protection    JSON from \`gh api repos/<owner>/<repo>/branches/<base>/protection\`
  --timeline      JSON from \`gh api repos/<owner>/<repo>/issues/<n>/timeline --paginate\`
  --reviewed-sha  the head SHA the watcher authorized; the predicate's
                  head-match gate is against this value.
  --reviewer      expected reviewer model/family from reviewed_prs.reviewer
                  or the configured builder route. Unknown values fail closed.
  --risk-class    resolved risk class from the spec/plan/dispatch sidecar
                  (low | medium | high | critical | unknown)
  --ham-terminal-remediation
                  optional JSON evidence for SPEC §1.1.1 HAM terminal
                  remediation validation. When present and valid, the
                  predicate records ham_terminal_remediation_validated.
  --ham-commit    JSON from \`gh api repos/<owner>/<repo>/commits/<head>\`;
                  required with --ham-terminal-remediation so commit parent
                  and trailers are verified from GitHub, not self-attested.
  --rebase-assessment
                  optional legacy JSON from ama-rebase-authority.mjs assess.
                  Eligibility requires a review at the live head.

  --tenure-review
                  dispatch observed a tenured build launch; a changed head
                  requires independent exact-head review and cannot use HAM
                  terminal-remediation or rebase review exemptions.

Emits:
  JSON object on stdout: { eligible: bool, reasons: string[], trace: {...} }
`;

function parseInputs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      pr: { type: 'string' },
      reviews: { type: 'string' },
      protection: { type: 'string' },
      timeline: { type: 'string' },
      'reviewed-sha': { type: 'string' },
      'tenure-review': { type: 'boolean', default: false },
      reviewer: { type: 'string' },
      'risk-class': { type: 'string' },
      repo: { type: 'string' },
      'root-dir': { type: 'string' },
      // AMA final hammer: the watcher passes the dispatch-time observation for
      // audit context only. Exhaustion is recomputed from the durable ledger at
      // closer runtime before any waiver is applied.
      'review-cycle-exhausted': { type: 'string' },
      'ham-terminal-remediation': { type: 'string' },
      'ham-commit': { type: 'string' },
      'ham-range': { type: 'string' },
      'rebase-assessment': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  return values;
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function isBranchProtectionUnavailableSentinel(value) {
  return value?.branchProtectionUnavailable === true && value?.reason === 'github_plan';
}

function classifyProtectionFixtureReason(value, requiredContexts) {
  if (isBranchProtectionUnavailableSentinel(value)) return 'branch-protection-unavailable-github-plan';
  if (String(value?.status || '').trim() === '404') return 'branch-protection-missing';
  if (String(value?.status || '').trim() === '403') return 'branch-protection-forbidden';
  return requiredContexts.includes(resolveGateStatusContext(process.env))
    ? 'required-context-present'
    : 'required-context-missing';
}

function loadProtectionJson(path, cfg) {
  const parsed = loadJson(path);
  if (cfg?.branchProtection?.required === false) {
    return parsed;
  }
  if (isBranchProtectionUnavailableSentinel(parsed)) {
    throw new Error(
      'branch protection is required but protection input reported GitHub plan unavailability',
    );
  }
  return parsed;
}

async function recomputeReviewCycleExhausted({ rootDir, repo, prNumber, publicResume = false, labels }) {
  const normalizedRepo = String(repo || '').trim();
  const normalizedPr = Number(prNumber);
  if (!normalizedRepo) {
    throw new Error('missing --repo for review-cycle exhaustion recomputation');
  }
  if (!Number.isFinite(normalizedPr)) {
    throw new Error('missing PR number for review-cycle exhaustion recomputation');
  }

  const { summarizePRRemediationLedger, resolveRoundBudgetForJob } = await import('../src/follow-up-jobs.mjs');
  const ledger = summarizePRRemediationLedger(rootDir, {
    repo: normalizedRepo,
    prNumber: normalizedPr,
  });
  const resolution = resolveRoundBudgetForJob(
    { riskClass: ledger.latestRiskClass },
    { rootDir },
  );
  const latestMaxRounds = Number(ledger.latestMaxRounds);
  const effectiveRoundBudget =
    Number.isInteger(latestMaxRounds) && latestMaxRounds > resolution.roundBudget
      ? latestMaxRounds
      : resolution.roundBudget;

  const remediationExhausted = (
    Number.isFinite(effectiveRoundBudget)
    && effectiveRoundBudget > 0
    && Number(ledger.completedRoundsForPR) >= effectiveRoundBudget
  );
  if (remediationExhausted || !publicResume) return remediationExhausted;

  const [{ default: Database }, { countCompletedReviewerRereviewRounds, reviewCycleExhaustedFromRounds },
    { getReviewRow }, { isReviewCycleCapRoutedToHammer }] = await Promise.all([
    import('better-sqlite3'),
    import('../src/review-ceiling-metrics.mjs'),
    import('../src/review-state.mjs'),
    import('../src/review-cycle-cap-hammer.mjs'),
  ]);
  const db = new Database(join(rootDir, 'data', 'reviews.db'), { readonly: true, fileMustExist: true });
  try {
    const reviewRow = getReviewRow(db, { repo: normalizedRepo, prNumber: normalizedPr });
    if (isReviewCycleCapRoutedToHammer({ db, repoPath: normalizedRepo, prNumber: normalizedPr,
      reviewRow, labelNames: labels })) return true;
    return reviewCycleExhaustedFromRounds({
      effectiveRoundBudget,
      completedRereviewRounds: countCompletedReviewerRereviewRounds({ db, repoPath: normalizedRepo, prNumber: normalizedPr }),
    });
  } finally { db.close(); }
}

/**
 * Normalize a `gh pr view --json reviews` payload + the
 * `--reviewed-sha` flag into the `reviewState` shape the eligibility
 * predicate consumes. Ordinary checks use the reviewed head; terminal
 * validation supplies the canonical latest applicable review independently
 * of the dispatch SHA, which remains the range/provenance binding.
 *
 * Reviewer-family resolution is fail-closed: live review authority is scoped
 * to the reviewer model/family from the dispatch context. If that route cannot
 * be resolved, no live review body is trusted.
 */
function buildReviewState({
  reviewsJson,
  prJson,
  timelineJson,
  reviewedSha,
  reviewer,
  riskClass,
  reviewCycleExhausted = false,
  applicableReview,
}) {
  const reviews = Array.isArray(reviewsJson?.reviews) ? reviewsJson.reviews : [];
  const authoritativeReviewerLogins = new Set(
    amaAuthoritativeReviewerLoginsForModel(reviewer).map((login) => normalizeLogin(login)),
  );
  // Use the newest submitted review on the reviewed head from the routed
  // adversarial reviewer bot. The body from that exact review is merge
  // authority; malformed or unknown verdict prose fails closed instead of
  // searching backward for an older permissive verdict.
  const authoritativeReviewsForHead = authoritativeReviewerLogins.size
    ? reviews
      .filter((r) => isAuthoritativeReview(r, reviewedSha, authoritativeReviewerLogins))
      .map((review) => ({
        review,
        verdict: normalizedStructuredVerdict(review?.body),
      }))
      .sort((a, b) => String(reviewSubmittedAt(b.review) || '').localeCompare(String(reviewSubmittedAt(a.review) || '')))
    : [];
  const authoritativeReview = applicableReview === undefined ? authoritativeReviewsForHead[0] || null
    : applicableReview ? { review: applicableReview, verdict: normalizedStructuredVerdict(applicableReview.body) } : null;
  const verdict = authoritativeReview?.verdict === 'unknown'
    ? ''
    : authoritativeReview?.verdict || '';

  // Findings come from the selected authoritative review body. A terminal
  // caller may supply a newer applicable review on the validated head.
  // Without this, `reviewState.blockingFindingState` is `undefined`, so the
  // eligibility predicate's `classifyBlockingFindings` returns
  // `{ known: false }` for EVERY PR, pushing `blocking-findings-unknown` +
  // `verdict-not-settled-success` and deferring every settled-success closure
  // (the watcher's eligibility pass set these from the durable job, so it
  // passed while this pre-merge re-verification always failed closed).
  const {
    blockingFindingState,
    blockingFindingCount,
    nonBlockingFindingState,
    nonBlockingFindingCount,
    nonBlockingFindingIdentities,
    blockingFindingIdentities,
  } = authoritativeReview
    ? (verdict
      ? classifyBlockersFromReviewBody(authoritativeReview.review.body, verdict)
      : { ...UNKNOWN_BLOCKERS })
    : { ...UNKNOWN_BLOCKERS };

  // Walk the timeline for the latest current-head `operator-approved`
  // labeled event. The eligibility predicate applies the head-scope +
  // attribution + non-author rules itself; this layer only normalizes
  // the shape.
  const timeline = Array.isArray(timelineJson) ? timelineJson : [];
  const latestLabeledFor = (label) => {
    const events = timeline
      .filter((e) => e?.event === 'labeled' && String(e?.label?.name || '').toLowerCase() === label)
      .slice()
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return events[0] || null;
  };
  const opApprovedEvent = latestLabeledFor('operator-approved');

  const reviewState = {
    verdict,
    headSha: reviewedSha,
    findingsHeadSha: reviewCommitOid(authoritativeReview?.review),
    riskClass,
    // Remediation-pending is operator-side state the closer can't fully
    // observe; default false here. The watcher's eligibility check
    // already gated on this; if the head changed since dispatch, the
    // head-match gate will fail and the closer defers.
    remediationPending: false,
    // AMA final hammer: the dispatched value is audit context only. The
    // merge-time closer recomputes exhaustion from the durable ledger before
    // passing a true value here.
    reviewCycleExhausted: reviewCycleExhausted === true,
    // Authoritative blocking-finding classification from the on-head review
    // body. The eligibility predicate's settled-success gate requires
    // `blockingFindingState === 'known'` AND `blockingFindingCount === 0`.
    blockingFindingState,
    blockingFindingCount,
    nonBlockingFindingState,
    nonBlockingFindingCount,
    // Non-blocking finding identities (normalized titles) from the same
    // on-head body the verdict/counts came from. Drives the HAM non-blocking
    // waiver coverage gate; `null` → identities unknown → fail closed.
    nonBlockingFindingIdentities,
    // HAMFINAL-01: blocking identities the hammer's withdrawals resolve.
    blockingFindingIdentities,
    operatorApprovedEvidence: opApprovedEvent?.commit_id
      ? {
          applied: true,
          observedRevisionRef: opApprovedEvent.commit_id,
          actor: opApprovedEvent?.actor?.login || null,
          eventId: String(opApprovedEvent?.node_id || opApprovedEvent?.id || ''),
          observedAt: opApprovedEvent?.created_at || null,
        }
      : null,
    prAuthor: prJson?.author?.login || null,
    reviewerFamily: null,
  };
  return reviewState;
}

function buildPrMetadata({ prJson, protectionJson }) {
  // Branch-protection contexts come from
  // `required_status_checks.contexts` or, on newer GitHub responses,
  // `required_status_checks.checks[].context`.
  const checks = protectionJson?.required_status_checks || {};
  const requiredContexts = []
    .concat(Array.isArray(checks?.contexts) ? checks.contexts : [])
    .concat(Array.isArray(checks?.checks) ? checks.checks.map((c) => c?.context).filter(Boolean) : []);

  return {
    prNumber: Number(prJson?.number),
    headSha: String(prJson?.headRefOid || ''),
    isOpen: String(prJson?.state || '').toUpperCase() === 'OPEN',
    isDraft: prJson?.isDraft === true,
    mergeableState: normalizeGithubMergeability(prJson),
    labels: Array.isArray(prJson?.labels)
      ? prJson.labels.map((l) => String(l?.name || l)).filter(Boolean)
      : [],
    statusCheckRollup: Array.isArray(prJson?.statusCheckRollup) ? prJson.statusCheckRollup : [],
    branchProtection: {
      requiredContexts,
      reason: classifyProtectionFixtureReason(protectionJson, requiredContexts),
    },
    author: prJson?.author?.login || null,
  };
}

function parseCommitTrailers(message) {
  const lines = String(message || '').replace(/\r\n/g, '\n').split('\n');
  const trailers = {};
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) {
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9-]*):[ \t]*(.+)$/.exec(line);
    if (!match) break;
    trailers[match[1]] = match[2].trim();
  }
  return trailers;
}

function buildVerifiedHamCommit(commitJson) {
  if (!commitJson || typeof commitJson !== 'object') return null;
  const sha = String(commitJson?.sha || commitJson?.oid || '').trim();
  const parentSha = String(
    commitJson?.parents?.[0]?.sha
      || commitJson?.parents?.nodes?.[0]?.oid
      || commitJson?.parentSha
      || '',
  ).trim();
  const message = commitJson?.commit?.message || commitJson?.message || '';
  const changedFiles = Array.isArray(commitJson?.files)
    ? commitJson.files
      .map((file) => String(file?.filename || file?.path || '').trim())
      .filter(Boolean)
    : [];
  return {
    sha,
    parentSha,
    trailers: parseCommitTrailers(message),
    // Preserve hosting-service verification for the HAM-author/web-flow shape.
    ...(commitJson.commit ? { commit: commitJson.commit } : {}),
    author: commitJson?.author?.login || commitJson?.commit?.author?.login || null,
    committer: commitJson?.committer?.login || commitJson?.commit?.committer?.login || null,
    changedFiles,
  };
}

function timelineCommentBody(event) {
  if (!event || typeof event !== 'object') return '';
  if (typeof event.body === 'string') return event.body;
  if (typeof event.comment?.body === 'string') return event.comment.body;
  return '';
}

function findVerifiedHamAuditComment(timelineJson, evidence) {
  const claimedBody = String(evidence?.auditComment?.body || '').trim();
  if (!claimedBody) return null;
  const timeline = Array.isArray(timelineJson) ? timelineJson : [];
  const match = timeline.find((event) => {
    const body = timelineCommentBody(event).trim();
    return body === claimedBody;
  });
  if (!match) return null;
  return {
    body: timelineCommentBody(match).trim(),
    id: match?.id || match?.node_id || match?.comment?.id || match?.comment?.node_id || null,
    createdAt: match?.created_at || match?.createdAt || match?.comment?.created_at || null,
    author: match?.user?.login || match?.actor?.login || match?.comment?.user?.login || null,
  };
}

async function main(argv = process.argv.slice(2)) {
  const args = parseInputs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  for (const required of ['pr', 'reviews', 'protection', 'timeline', 'reviewed-sha', 'reviewer', 'risk-class']) {
    if (!args[required]) {
      process.stderr.write(`error: --${required} is required\n${USAGE}`);
      return 1;
    }
  }
  const rootDir = args['root-dir'] ? resolve(args['root-dir']) : DEFAULT_ROOT_DIR;
  let cfg, prJson, reviewsJson, protectionJson, timelineJson;
  try {
    prJson = loadJson(args.pr);
    cfg = loadEffectiveMergeAuthorityConfig({ rootDir, repo: args.repo,
      prNumber: args.repo ? prJson.number : undefined });
    reviewsJson = loadJson(args.reviews);
    protectionJson = loadProtectionJson(args.protection, cfg);
    timelineJson = loadJson(args.timeline);
  } catch (err) {
    process.stderr.write(`error: failed to load input JSON: ${err.message}\n`);
    return 1;
  }
  // The timeline also includes state changes and reviews. Apply provenance
  // comment bounds to actual comments, including flat comment-only snapshots.
  const provenanceComments = Array.isArray(timelineJson) ? timelineJson.filter(entry =>
    entry?.event === 'commented' || (entry?.event === undefined && typeof entry?.body === 'string')) : [];
  const dispatchedReviewCycleExhausted =
    String(args['review-cycle-exhausted'] || '').trim().toLowerCase() === 'true';
  let reviewCycleExhausted = false;
  if (dispatchedReviewCycleExhausted) {
    try {
      reviewCycleExhausted = await recomputeReviewCycleExhausted({
        rootDir,
        repo: args.repo,
        prNumber: prJson?.number,
      });
    } catch (err) {
      process.stderr.write(
        `warning: failed to recompute review-cycle exhaustion; final-hammer waiver disabled: ${err.message}\n`,
      );
      reviewCycleExhausted = false;
    }
  }
  let reviewState = buildReviewState({
    reviewsJson,
    prJson,
    timelineJson,
    reviewedSha: args['reviewed-sha'],
    reviewer: args.reviewer,
    riskClass: args['risk-class'],
    reviewCycleExhausted,
  });
  const prMetadata = buildPrMetadata({ prJson, protectionJson });
  let hamCommitJson = null;
  let hamTerminalRemediation = null;
  let hamTerminalRemediationGroundTruth = null;
  if (args['ham-terminal-remediation']) {
    if (!args['ham-commit']) {
      process.stderr.write('error: --ham-commit is required with --ham-terminal-remediation\n');
      return 1;
    }
    try {
      hamTerminalRemediation = loadJson(args['ham-terminal-remediation']);
      hamCommitJson = loadJson(args['ham-commit']);
      hamTerminalRemediationGroundTruth = {
        commit: buildVerifiedHamCommit(hamCommitJson),
        range: args['ham-range'] ? loadJson(args['ham-range']) : null,
        auditComment: findVerifiedHamAuditComment(timelineJson, hamTerminalRemediation),
      };
    } catch (err) {
      process.stderr.write(`error: failed to load HAM terminal remediation inputs: ${err.message}\n`);
      return 1;
    }
  }
  if (args['rebase-assessment']) {
    try {
      loadJson(args['rebase-assessment']);
    } catch (err) {
      process.stderr.write(`error: failed to load rebase assessment input: ${err.message}\n`);
      return 1;
    }
  }
  let terminalReviewProof = null;
  if (hamTerminalRemediationGroundTruth?.auditComment) {
    const compare = async (from, to) => {
      if (from === to) return { status: 'identical' };
      if (from === args['reviewed-sha'] && to === prMetadata.headSha
        && hammerRangeMatches(hamTerminalRemediationGroundTruth.range, from, to)) return { status: 'ahead' };
      try {
        await currencyGit(['merge-base', '--is-ancestor', from, to]);
        return { status: 'ahead' };
      } catch {
        try {
          await currencyGit(['merge-base', '--is-ancestor', to, from]);
          return { status: 'behind' };
        } catch {
          // Missing objects cannot establish inapplicability.
          await currencyGit(['cat-file', '-e', `${from}^{commit}`]);
          await currencyGit(['cat-file', '-e', `${to}^{commit}`]);
          return { status: 'diverged' };
        }
      }
    };
    try {
      const get = async path => {
        if (path.includes('/compare/')) return compare(...path.split('/compare/')[1].split('...'));
        if (path.endsWith(`/pulls/${prJson.number}`)) {
          const base = prJson.baseRefOid || (await currencyGit(['rev-parse', `origin/${prJson.baseRefName || 'main'}`])).trim();
          return { head: { sha: prMetadata.headSha }, base: { sha: base } };
        }
        if (hamCommitJson && path.endsWith(`/commits/${hamCommitJson.sha}`)) return hamCommitJson;
        throw new Error('authenticated HAM remediation commit absent from supplied snapshot');
      };
      const currency = createReviewCurrencyReader({ repo: args.repo, prNumber: prJson.number, rootDir, comments: provenanceComments, get });
      const logins = amaAuthoritativeReviewerLoginsForModel(args.reviewer);
      const applicableReview = await latestAuthoritativeReviewInAncestry(
        (reviewsJson?.reviews || []).filter(review => reviewSubmittedAt(review)
          && logins.includes(normalizeLogin(reviewAuthorLogin(review)))).map(review => ({
          ...review, user: { login: normalizeLogin(reviewAuthorLogin(review)) },
          commit_id: reviewCommitOid(review),
        })).sort((a, b) => String(reviewSubmittedAt(a)).localeCompare(String(reviewSubmittedAt(b)))),
        prMetadata.headSha, compare, currency,
      );
      reviewState = buildReviewState({ reviewsJson, prJson, timelineJson,
        reviewedSha: args['reviewed-sha'], reviewer: args.reviewer, riskClass: args['risk-class'],
        reviewCycleExhausted, applicableReview: applicableReview ?? null });
      terminalReviewProof = await terminalReviewProofMatches({
        reviews: reviewsJson?.reviews, headSha: prMetadata.headSha,
        validatedAt: hamTerminalRemediationGroundTruth.auditComment.createdAt, compare, currency,
      });
    } catch {
      terminalReviewProof = { ok: false, reason: 'terminal-review-evidence-unavailable' };
    }
  }
  const recordedWithdrawals = hammerWithdrawalsFromComments(timelineJson, readHammerWithdrawals({
    rootDir,
    repo: args.repo, prNumber: prJson?.number,
  }));
  let hammerWithdrawnFindings = recordedWithdrawals;
  if (recordedWithdrawals.some(entry => entry.headSha !== prMetadata.headSha)) {
    // Fixture-driven CLI: provenance comes from the supplied live snapshot;
    // patch proofs read local objects only, never an implicit network fetch.
    const get = async path => {
      if (path.includes('/compare/')) {
        const [from, to] = path.split('/compare/')[1].split('...');
        try { await currencyGit(['merge-base', '--is-ancestor', from, to]); return { status: 'ahead' }; } catch { /* Try rebase proof. */ }
        try { await currencyGit(['merge-base', '--is-ancestor', to, from]); return { status: 'behind' }; } catch { return { status: 'diverged' }; }
      }
      if (path.endsWith(`/pulls/${prJson.number}`)) {
        const base = prJson.baseRefOid || (await currencyGit(['rev-parse', `origin/${prJson.baseRefName || 'main'}`])).trim();
        return { head: { sha: prMetadata.headSha }, base: { sha: base } };
      }
      if (hamCommitJson && path.endsWith(`/commits/${hamCommitJson.sha}`)) return hamCommitJson;
      throw new Error('authenticated HAM remediation commit absent from supplied snapshot');
    };
    const currency = createReviewCurrencyReader({ repo: args.repo, prNumber: prJson.number, rootDir, comments: provenanceComments, get });
    reviewState.reviewCurrency = await currency(args['reviewed-sha'], prMetadata.headSha);
    const reviews = (Array.isArray(reviewsJson?.reviews) ? reviewsJson.reviews : []).map(entry => ({ ...entry, commit_id: reviewCommitOid(entry),
      user: { login: reviewAuthorLogin(entry) } }))
      .sort((a, b) => String(reviewSubmittedAt(a) || '').localeCompare(String(reviewSubmittedAt(b) || '')));
    const logins = amaAuthoritativeReviewerLoginsForModel(args.reviewer);
    const review = reviews.findLast(entry => entry.commit_id === args['reviewed-sha']
      && logins.includes(normalizeLogin(entry.user.login)));
    let currentReview = false, cappedReviewProof;
    try {
      currentReview = review && await isCurrentAuthoritativeFamilyReview(review, reviews, prMetadata.headSha,
        (from, to) => get(`repos/${args.repo}/compare/${from}...${to}`), currency);
    } catch (error) {
      if (!error?.proofLimit) throw error;
      cappedReviewProof = error.missingProof || error.message;
    }
    if (!currentReview) {
      reviewState.reviewCurrency = { ...reviewState.reviewCurrency, current: false,
        missingProof: cappedReviewProof || reviewState.reviewCurrency.missingProof
          || 'cited review is missing or superseded by a newer authoritative review' };
    }
    hammerWithdrawnFindings = await carryHammerWithdrawals(recordedWithdrawals, prMetadata.headSha, currency);
  }
  let publicHammerPublication = null;
  if (args.repo && !args['tenure-review'] && reviewState.headSha !== prMetadata.headSha
      && terminalReviewProof?.ok === true
      && exactHammerValidation(hamTerminalRemediationGroundTruth?.auditComment, prMetadata.headSha)
      && exactHeadReviewsClear(reviewsJson?.reviews, prMetadata.headSha)
      && isPublicHygieneRepo(args.repo)) {
    try {
      const budgetExhausted = reviewCycleExhausted || await recomputeReviewCycleExhausted({
        rootDir, repo: args.repo, prNumber: prMetadata.prNumber, publicResume: true, labels: prMetadata.labels,
      });
      if (budgetExhausted) {
        const publication = await readPublicHammerPublication({
          repo: args.repo, prNumber: prMetadata.prNumber, branch: prJson.headRefName,
        });
        if (publication) publicHammerPublication = { ...publication, budgetExhausted };
      }
    } catch {
      process.stderr.write('warning: public HAM publication or review-budget evidence unavailable\n');
    }
  }
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    hamTerminalRemediation,
    hamTerminalRemediationGroundTruth,
    terminalReviewProof,
    publicHammerPublication,
    // HAMFINAL-01 ("Hammers judgement is final"): HAM-authored
    // `withdrawn-by-hammer` comments must match successful durable admission.
    hammerWithdrawnFindings,
  });
  if (tenureHeadNeedsReview(args['tenure-review'], args['reviewed-sha'], prMetadata.headSha)) {
    // Refusal-only input derived from the public build-launch read at
    // dispatch. It grants no authority and keeps this fixture CLI offline.
    result.eligible = false;
    result.reasons.push('tenure-independent-review-required');
  }
  const stopReason = fleetStopReason();
  if (stopReason) {
    result.eligible = false;
    if (!result.reasons.includes(stopReason)) result.reasons.push(stopReason);
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
