import { reviewCurrencyCovers, rebaseCurrencyCovers } from './review-currency.mjs';
import { exactHammerValidation, hammerRangeMatches } from './hammer-head-validation.mjs';
import { operatorLabelGateFailures } from './operator-label-gates.mjs';
import { checkPrimaryChange, guardRepairReviewCoverage } from './primary-change.mjs';
import { HAMMER_WITHDRAWN_RESOLUTION, resolveHammerAdjudication } from './hammer-adjudication.mjs';
/**
 * AMA-02 — Adversarial Merge Authority eligibility predicate.
 *
 * The canonical predicate from
 * `projects/adversarial-merge-authority/SPEC.md` §4.2. Both the watcher
 * dispatch gate (AMA-03) and the closer worker's final pre-merge recheck
 * (SPEC §6 AC#6) call this same pure function against a fresh read-only
 * snapshot. Centralizing the predicate avoids the two call sites drifting
 * apart and lets the watcher and closer share a single audit shape.
 *
 * This module is intentionally side-effect-free:
 *
 * - No `gh` shell-outs (the caller fetches the snapshot)
 * - No filesystem reads (CFG and label state come in as arguments)
 * - No `Date.now()` or clock reads (timing decisions belong to the caller)
 * - No randomness
 *
 * @module ama/eligibility
 */

import { summarizeChecksConclusion } from '../checks-summary.mjs';
import { resolveGateStatusContext } from '../adversarial-gate-context.mjs';
import {
  ADVERSARIAL_MERGE_BLOCKED_LABEL,
  ADVERSARIAL_MERGE_REQUESTED_LABEL,
} from './labels.mjs';
import {
  hamAuditCommentAuthorMatches,
  hamCommitIdentityMatches,
  isHamWorkerTicket,
  parseRemediatedFindingsTrailer,
} from './ham-provenance.mjs';
import { normalizeCoverageTitle } from '../kernel/remediation-reply.mjs';
import { DUPLICATE_FAMILY_HOLD_LABEL, DUPLICATE_FAMILY_UNRESOLVED_REASON } from '../duplicate-family-gate.mjs';

const OPERATOR_APPROVED_LABEL = 'operator-approved';
const MERGE_AGENT_REQUESTED_LABEL = 'merge-agent-requested';

/**
 * Hard-stop labels imported from the existing adversarial-review / merge-agent
 * contract (SPEC §4.2 #6). `adversarial-merge-blocked` is the new AMA-owned
 * label that AMA-05 introduces; including it here so the predicate is
 * already correct on the day AMA-05 lands.
 *
 * `merge-agent-stuck` records pipeline state, not an operator hold.
 * HAMCLOSE-01 keeps closure and exact-head review reachable under that label.
 */
const HARD_STOP_LABELS = Object.freeze([
  'merge-agent-skip',
  'do-not-merge',
  'no-merge-hold',
  DUPLICATE_FAMILY_HOLD_LABEL,
  ADVERSARIAL_MERGE_BLOCKED_LABEL,
]);

/**
 * Verdict shapes that count as a settled-success review for AMA closure
 * authority. SPEC §4.2 #1 — `Approved` and the existing adversarial-review
 * classifier's clean `Comment only` outcome, zero known structured
 * blocking findings, no remediation follow-up pending.
 *
 * Values are normalized to lowercase by the watcher record builder; the
 * predicate compares accordingly.
 */
export const SETTLED_SUCCESS_VERDICTS = new Set(['approved', 'comment-only']);

/**
 * @typedef {Object} OperatorApprovalEvidence
 *
 * Shape that mirrors the existing `revision-scoped operator-approved`
 * label-event evidence (see
 * `src/adapters/operator/github-pr-label-controls/index.mjs`).
 *
 * @property {boolean} applied               Label is current-head AND attributable.
 * @property {string}  observedRevisionRef   Head SHA the label was applied at.
 * @property {string}  actor                 Login of the operator who applied the label.
 * @property {string}  eventId               GitHub event id (audit linkage).
 * @property {string}  observedAt            ISO timestamp from the event.
 * @property {string=} reason                Optional descriptive reason.
 */

/**
 * @typedef {Object} MergeAgentRecoveryEvidence
 *
 * Tagged recovery-evidence union for the `merge-agent-stuck` carve-out.
 *
 * @property {'merge-agent-requested'} kind
 * @property {boolean} applied
 * @property {string} observedRevisionRef
 * @property {string} actor
 * @property {string} eventId
 * @property {string} observedAt
 * @property {string=} reason
 */

/**
 * @typedef {Object} ReviewState
 *
 * Current-head adversarial-review record (the watcher's job-state row).
 *
 * @property {string}                    verdict                  Normalized verdict: 'approved' | 'comment-only' | 'request-changes' | ...
 * @property {string}                    headSha                  Head SHA the review was scoped to.
 * @property {string}                    riskClass                Resolved risk class: 'low' | 'medium' | 'high' | 'critical' | 'unknown'.
 * @property {boolean}                   remediationPending       True iff remediation follow-up is still owed.
 * @property {OperatorApprovalEvidence?} operatorApprovedEvidence Latest current-head, attributable operator-approved label evidence.
 * @property {number=}                   blockingFindingCount     Structured blocking-finding count from the latest current-head review.
 * @property {string=}                   blockingFindingState     `'known'` when the count is trustworthy; `'unknown'` or missing fail closed.
 * @property {number=}                   nonBlockingFindingCount  Structured non-blocking-finding count from the latest current-head review.
 * @property {string=}                   nonBlockingFindingState  `'known'` when the count is trustworthy; `'unknown'` or missing fail closed in strict mode.
 * @property {string[]=}                 nonBlockingFindingIdentities  Normalized non-blocking finding titles parsed from the same current-head review body the counts came from. `null`/absent fails the HAM non-blocking waiver coverage gate closed.
 * @property {string[]=}                 blockingFindingIdentities  HAMFINAL-01: blocking finding identities (`sha256([title, file])`) parsed from the same body. Absent/`null` means no hammer withdrawal can resolve a finding.
 * @property {string=}                   prAuthor                 PR author login — audit-only in the current single-operator contract.
 * @property {string=}                   reviewerFamily           'codex' | 'claude' — audit-only field.
 */

/**
 * @typedef {Object} PrMetadata
 *
 * Live PR shape — the subset of `gh pr view`-equivalent fields the
 * predicate consumes.
 *
 * @property {number}   prNumber                       PR number for audit linkage / message strings.
 * @property {string}   headSha                        Current head SHA on the PR branch.
 * @property {boolean}  isOpen                         False for closed / merged PRs.
 * @property {boolean}  isDraft                        Draft PRs are not eligible.
 * @property {string}   mergeableState                 GitHub's mergeable-state — 'MERGEABLE' is required.
 * @property {Array<string|{name:string}>} labels      All current labels on the PR.
 * @property {Array}    statusCheckRollup              Raw rollup that feeds `summarizeChecksConclusion()`.
 * @property {Object}   branchProtection
 * @property {string[]} branchProtection.requiredContexts Required-context list from the GitHub branch-protection API.
 * @property {string=}  author                         PR author login (used as a fallback for self-approval rejection).
 */

/**
 * @typedef {Object} AmaEligibilityConfig
 *
 * Resolved `roles.adversarial.merge_authority` subtree.
 * `AgentOSConfig.getMergeAuthorityConfig()` returns this shape directly.
 *
 * @property {boolean} enabled
 * @property {string}  workerClass
 * @property {string}  mergeMethod
 * @property {string[]=} operatorLogins
 * @property {'observe'|'enforce'=} operatorLabelActorEnforcement
 * @property {boolean=} strictNonBlockingRemediation
 * @property {Object}  eligibility
 * @property {string[]} eligibility.riskClasses
 * @property {string[]} eligibility.fastMergeLabels
 * @property {Object}  branchProtection
 */

/**
 * @typedef {Object} EvaluateOptions
 * @property {Object=}        env                   Override `process.env` for the gate-context resolver.
 * @property {OperatorApprovalEvidence=} adversarialMergeRequested Optional current-head adversarial-merge-requested evidence. Same shape as operator-approved.
 * @property {MergeAgentRecoveryEvidence=} recoveryEvidence  Optional current-head recovery evidence for the `merge-agent-stuck` carve-out.
 * @property {Object=} fastMergeState                        Optional FML authorization/veto snapshot. AMA fails closed when the PR is in a fast-merge override state it does not import.
 * @property {AdversarialMergeBlockedEvidence=} adversarialMergeBlocked Optional current-head evidence for the AMA-05
 * `adversarial-merge-blocked` label. When a non-null evidence object is supplied:
 *   - `applied=true && observedRevisionRef === current head` → block (label respected).
 *   - `applied=false || stale revisionRef` → ignored (the label may be on the PR but its timeline
 *     event scope is not current-head).
 * When omitted or null, the predicate falls back to label-presence
 * (`prMetadata.labels.includes('adversarial-merge-blocked')`) → blocks. Fail-closed default for
 * watchers that have not yet wired the timeline-event fetch.
 * Unlike `operator-approved` / `adversarial-merge-requested`, AMA-05 §C explicitly permits PR-author
 * self-application of `adversarial-merge-blocked` (blocking your own PR is fine) so no author check
 * is applied to this evidence.
 * @property {Object=} nonReviewableHeadDelta Optional watcher-recorded proof that the
 * reviewed-head → current-head delta consists only of a non-reviewable bookkeeping
 * commit. Eligibility validates this evidence as exact-head, empty-diff, and
 * closer-trailer scoped; it never shells out or re-derives the classification.
 * @property {Object[]=} hammerWithdrawnFindings HAMFINAL-01 `withdrawn-by-hammer`
 * adjudications (`{identity, headSha, findingReviewedHead, evidenceSha256, resolution}`).
 * Only those naming a blocking finding identity of the cited review, with both
 * the review head and current evidence head matching, resolve it.
 */

/**
 * @typedef {Object} EligibilityResult
 *
 * @property {boolean}  eligible
 * @property {string[]} reasons  Empty when eligible=true; populated when false.
 *                               Each string is a stable kebab-case identifier so
 *                               operator audit JSON groups consistently.
 * @property {Object}   trace    Structured per-gate decision trace for audit:
 *                               `{ verdict, riskClass, ciGreen, branchProtection, blockLabels, mergeability, headMatch, remediation }`.
 */

/**
 * Detect a current-head, attributable operator-approved override. SPEC
 * §4.2 #1: when this is present, the verdict gate passes regardless of
 * the review outcome itself.
 *
 * @param {ReviewState} reviewState
 * @param {PrMetadata}  prMetadata
 * @returns {boolean}
 */
export function hasOperatorApprovedOverride(reviewState, prMetadata) {
  const evidence = reviewState?.operatorApprovedEvidence;
  if (!hasValidScopedOperatorApprovalEvidence(evidence, prMetadata)) return false;
  if (!hasCurrentLabel(prMetadata, OPERATOR_APPROVED_LABEL)) return false;
  const actorPolicy = classifyOperatorLabelActor(evidence, {
    operatorLogins: reviewState?.operatorLogins ?? prMetadata?.operatorLogins,
    enforcement: reviewState?.operatorLabelActorEnforcement ?? prMetadata?.operatorLabelActorEnforcement,
  });
  return actorPolicy.honored === true;
}

/**
 * Detect a current-head `adversarial-merge-requested` operator label
 * (per SPEC §4.2 #3). Same evidence shape as
 * operator-approved — current-head + attributable.
 *
 * @param {PrMetadata} prMetadata
 * @param {OperatorApprovalEvidence?} evidence
 * @returns {boolean}
 */
function hasAdversarialMergeRequestedOverride(prMetadata, evidence) {
  if (!hasValidScopedOverrideEvidence(evidence, prMetadata)) return false;
  if (!hasCurrentLabel(prMetadata, ADVERSARIAL_MERGE_REQUESTED_LABEL)) return false;
  const actor = normalizeLogin(evidence.actor);
  const author = normalizeLogin(prMetadata?.author || prMetadata?.prAuthor);
  if (author && actor === author) return false;
  if (
    String(evidence.observedRevisionRef || '') !==
    String(prMetadata?.headSha || '')
  ) return false;
  return true;
}

function normalizeLogin(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeLabelName(label) {
  if (typeof label === 'string') return label.trim().toLowerCase();
  if (typeof label?.name === 'string') return label.name.trim().toLowerCase();
  return '';
}

function currentLabelSet(prMetadata) {
  return new Set(
    (Array.isArray(prMetadata?.labels) ? prMetadata.labels : [])
      .map((label) => normalizeLabelName(label))
      .filter(Boolean),
  );
}

function hasCurrentLabel(prMetadata, labelName) {
  return currentLabelSet(prMetadata).has(String(labelName || '').toLowerCase());
}

function hasValidOverrideActor(actor) {
  const normalizedActor = normalizeLogin(actor);
  return normalizedActor !== '' && normalizedActor !== 'unknown';
}

function hasOverrideProvenance(evidence) {
  if (!evidence) return false;
  const eventId = evidence.eventId || evidence.eventNodeId || evidence.labelEventId || evidence.labelEventNodeId;
  const observedAt = evidence.observedAt || evidence.createdAt;
  return Boolean(eventId && observedAt);
}

function hasValidScopedOverrideEvidence(evidence, prMetadata) {
  if (!evidence || evidence.applied !== true) return false;
  if (!hasValidOverrideActor(evidence.actor)) return false;
  if (!hasOverrideProvenance(evidence)) return false;
  if (
    String(evidence.observedRevisionRef || evidence.headSha || '') !==
    String(prMetadata?.headSha || '')
  ) return false;
  return true;
}

function hasValidScopedOperatorApprovalEvidence(evidence, prMetadata) {
  if (!evidence || evidence.applied !== true) return false;
  if (!hasOverrideProvenance(evidence)) return false;
  if (
    String(evidence.observedRevisionRef || evidence.headSha || '') !==
    String(prMetadata?.headSha || '')
  ) return false;
  return true;
}

function hasAuditableOperatorApprovalEvidence(evidence) {
  if (!evidence || evidence.applied !== true) return false;
  if (!hasOverrideProvenance(evidence)) return false;
  return true;
}

function normalizeOperatorLabelActorEnforcement(value) {
  const normalized = String(value ?? 'observe').trim().toLowerCase();
  return normalized === 'enforce' ? 'enforce' : 'observe';
}

function operatorLoginSet(logins) {
  return new Set(
    (Array.isArray(logins) ? logins : [])
      .map((login) => normalizeLogin(login))
      .filter(Boolean),
  );
}

function classifyOperatorLabelActor(evidence, {
  operatorLogins = [],
  enforcement = 'observe',
} = {}) {
  const actor = normalizeLogin(evidence?.actor);
  const allowlist = operatorLoginSet(operatorLogins);
  const knownActor = actor !== '' && actor !== 'unknown';
  const allowed = knownActor && allowlist.has(actor);
  const normalizedEnforcement = normalizeOperatorLabelActorEnforcement(enforcement);
  return {
    event: 'operator_mutation_audit',
    label: OPERATOR_APPROVED_LABEL,
    actor: actor || null,
    allowed,
    enforcement: normalizedEnforcement,
    honored: knownActor && (allowed || normalizedEnforcement === 'observe'),
    reason: allowed
      ? 'allowlisted-operator'
      : (knownActor ? 'operator-login-not-allowlisted' : 'operator-provenance-missing'),
  };
}

/**
 * Detect the `merge-agent-stuck` carve-out per SPEC §4.2 #6 — the only
 * way the predicate can clear that label is when the caller supplies a
 * current-head `merge-agent-requested` recovery event and the label is still
 * present on the PR. `operator-approved` is not a stuck recovery signal, and
 * `merge-agent-recovery-in-flight` is a transient handoff marker validated by
 * its caller, not merge authorization.
 *
 * The other four hard-stop labels are absolute and have no recovery path.
 *
 * @param {OperatorApprovalEvidence?} evidence
 * @param {PrMetadata}                prMetadata
 * @returns {boolean}
 */
function hasStuckRecoveryEvidence(evidence, reviewState, prMetadata) {
  if (!hasValidScopedOverrideEvidence(evidence, prMetadata)) return false;
  if (evidence.kind !== MERGE_AGENT_REQUESTED_LABEL) return false;
  return hasCurrentLabel(prMetadata, MERGE_AGENT_REQUESTED_LABEL);
}

/**
 * Apply the SPEC §4.2 hard-stop label gate.
 *
 * Returns the list of present hard-stop labels (after carve-outs). Empty
 * list means the gate passes.
 *
 * @param {PrMetadata}                prMetadata
 * @param {OperatorApprovalEvidence?} recoveryEvidence
 * @returns {string[]}
 */
function presentHardStopLabels(reviewState, prMetadata, recoveryEvidence, adversarialMergeBlockedEvidence) {
  const labels = currentLabelSet(prMetadata);
  const hits = [];
  for (const stop of HARD_STOP_LABELS) {
    if (!labels.has(stop)) continue;
    if (stop === 'merge-agent-stuck' && hasStuckRecoveryEvidence(recoveryEvidence, reviewState, prMetadata)) {
      // Documented scoped recovery path per SPEC §4.2 #6.
      continue;
    }
    if (stop === 'adversarial-merge-blocked' && adversarialMergeBlockedEvidence !== undefined) {
      // AMA-05 §B.1 — head-scoped evidence wins over bare label presence.
      // Caller supplied evidence: only block when the latest timeline event
      // for the label was scoped to the current head. Stale events (head
      // advanced past the labeled commit) are ignored regardless of whether
      // the label is still attached to the PR.
      //
      // Author self-application is intentionally NOT checked here: SPEC
      // §4.5 + AMA-05 prompt §C carve out that the author may block their
      // own PR (blocking is fine; requesting closure is not).
      const evidence = adversarialMergeBlockedEvidence;
      const headScoped = evidence
        && evidence.applied === true
        && String(evidence.observedRevisionRef || '') === String(prMetadata?.headSha || '');
      if (!headScoped) {
        continue;
      }
    }
    hits.push(stop);
  }
  return hits;
}

/**
 * Classify CI checks per SPEC §4.2 #5. AMA reuses the existing
 * `summarizeChecksConclusion()` classifier (see
 * `follow-up-merge-agent.mjs`) verbatim — including its `SUCCESS`,
 * `NEUTRAL`, `SKIPPED` accept set and its self-gate exclusion of the
 * adversarial-review pipeline's own status context.
 *
 * FAIL-CLOSED (EMPTY-CHECKS): that classifier maps an explicit EMPTY rollup to
 * `null` (unknown), or `PENDING` when explicit required contexts are configured,
 * so this eligibility gate reads NOT green on a repo with no external CI — and
 * on a rollup fetched before GitHub registered the head's checks. This now
 * CONVERGES with the MSM merge predicate (`requiredChecksGreen` in
 * `merge-eligibility.mjs`), which already fails closed on an empty rollup at the
 * actual merge decision. A zero-external-check PR accrues `ci-not-green` here
 * rather than auto-closing; the daemon clean-park path emits an operator-visible
 * "manual close required" signal so a genuinely no-CI clean PR is observable
 * rather than silently held (EMPTY-CHECKS Fix 2). The merge-time
 * `--match-head-commit <reviewedSha>` pin remains the head-move backstop.
 *
 * @param {PrMetadata} prMetadata
 * @param {Object}     env
 * @returns {{ green: boolean, conclusion: string|null }}
 */
function classifyCiGreen(prMetadata, env) {
  const conclusion = summarizeChecksConclusion(
    prMetadata?.statusCheckRollup,
    { env },
  );
  return {
    // `null` is unknown/fail-closed here: the classifier returns it for
    // missing, malformed, AND (since EMPTY-CHECKS) explicit-empty rollups, so a
    // PR with zero external checks reads NOT green.
    green: conclusion === 'SUCCESS',
    conclusion,
  };
}

/**
 * Normalize structured blocker state from the current-head review. The
 * merge gate fails closed unless the caller provides an explicit known
 * count; that mirrors the existing merge-agent contract for clean
 * `comment-only` / `approved` verdicts.
 *
 * @param {ReviewState} reviewState
 * @returns {{ count: number, known: boolean, state: string }}
 */
function classifyBlockingFindings(reviewState) {
  const state = String(reviewState?.blockingFindingState || '').trim().toLowerCase();
  if (state !== 'known') {
    return { count: 0, known: false, state: 'unknown' };
  }
  const rawCount = Number(reviewState?.blockingFindingCount);
  if (!Number.isFinite(rawCount) || rawCount < 0) {
    return { count: 0, known: false, state: 'unknown' };
  }
  return { count: rawCount, known: true, state };
}

function classifyNonBlockingFindings(reviewState) {
  const state = String(reviewState?.nonBlockingFindingState || '').trim().toLowerCase();
  if (state !== 'known') {
    return { count: 0, known: false, state: 'unknown' };
  }
  const rawCount = Number(reviewState?.nonBlockingFindingCount);
  if (!Number.isFinite(rawCount) || rawCount < 0) {
    return { count: 0, known: false, state: 'unknown' };
  }
  return { count: rawCount, known: true, state };
}

/**
 * Resolve the adversarial-gate status context for the host per SPEC §4.7.
 *
 * @param {Object} env
 * @returns {string|null}
 */
function resolveRequiredGateContext(env) {
  try {
    return resolveGateStatusContext(env);
  } catch {
    return null;
  }
}

/**
 * Per SPEC §4.2 #9 — branch protection for the target branch must already
 * require the resolved adversarial-gate context. AMA refuses to enable
 * automated closure unless branch protection is already enforcing the
 * configured gate.
 *
 * @param {PrMetadata} prMetadata
 * @param {string|null} requiredContext
 * @returns {boolean}
 */
function branchProtectionRequiresGate(prMetadata, requiredContext) {
  if (!requiredContext) return false;
  const required = Array.isArray(prMetadata?.branchProtection?.requiredContexts)
    ? prMetadata.branchProtection.requiredContexts
    : [];
  const normalized = new Set(required.map((c) => String(c || '').toLowerCase()));
  return normalized.has(String(requiredContext).toLowerCase());
}

function classifyFastMergeState(prMetadata, cfg, fastMergeState) {
  const labels = currentLabelSet(prMetadata);
  const configuredLabels = new Set(
    (cfg?.eligibility?.fastMergeLabels || []).map((label) => normalizeLogin(label))
      .filter(label => label !== 'fast-merge:docs'),
  );
  const configuredLabelPresent = [...configuredLabels].some((label) => labels.has(label));
  const vetoPresent = labels.has('fast-merge-veto') || fastMergeState?.vetoPresent === true;
  const authorizedHeadSha = String(fastMergeState?.authorizedHeadSha || '');
  const currentHeadAuthorized =
    fastMergeState?.currentHeadAuthorized === true ||
    (authorizedHeadSha !== '' && authorizedHeadSha === String(prMetadata?.headSha || ''));
  const active =
    fastMergeState?.active === true ||
    configuredLabelPresent ||
    vetoPresent ||
    currentHeadAuthorized;
  return {
    active,
    configuredLabelPresent,
    vetoPresent,
    authorizedHeadSha,
    currentHeadAuthorized,
  };
}

function normalizeTrailerMap(value) {
  if (!value || typeof value !== 'object') return {};
  const out = {};
  for (const [key, trailerValue] of Object.entries(value)) {
    out[String(key || '').trim().toLowerCase()] = String(trailerValue || '').trim();
  }
  return out;
}

function shaClaimMatches(claimed, verified) {
  const lhs = String(claimed || '').trim();
  const rhs = String(verified || '').trim();
  if (!lhs || !rhs) return false;
  if (lhs === rhs) return true;
  const minPrefixLength = 7;
  return lhs.length >= minPrefixLength && rhs.startsWith(lhs);
}

function verifiedCommitHasNonEmptyDiff(verifiedCommit) {
  if (!verifiedCommit || !Object.prototype.hasOwnProperty.call(verifiedCommit, 'changedFiles')) {
    return false;
  }
  return Array.isArray(verifiedCommit.changedFiles) && verifiedCommit.changedFiles.length > 0;
}

function validateRebaseReviewCoverageEvidence(
  evidence,
  {
    reviewedHead,
    currentHead,
  } = {},
) {
  const active = evidence?.active === true;
  const coveredReviewedHead = String(evidence?.reviewedHead || '').trim();
  const coveredCurrentHead = String(evidence?.currentHead || '').trim();
  const marker = String(evidence?.evidence || '').trim();
  const contentEquivalence = evidence?.contentEquivalence || null;
  const reviewedPatchIdCount = Number(contentEquivalence?.reviewedCount);
  const rebasedPatchIdCount = Number(contentEquivalence?.rebasedCount);
  const checks = {
    active,
    reviewedHead:
      coveredReviewedHead !== ''
      && coveredReviewedHead === String(reviewedHead || '').trim(),
    currentHead:
      coveredCurrentHead !== ''
      && coveredCurrentHead === String(currentHead || '').trim(),
    marker: marker === 'content_equivalent_rebased_head',
    contentEquivalent: contentEquivalence?.equivalent === true,
    contentEquivalenceNonEmpty:
      Number.isSafeInteger(reviewedPatchIdCount)
      && Number.isSafeInteger(rebasedPatchIdCount)
      && reviewedPatchIdCount > 0
      && rebasedPatchIdCount > 0
      && reviewedPatchIdCount === rebasedPatchIdCount
      && Array.isArray(contentEquivalence?.dropped)
      && contentEquivalence.dropped.length === 0
      && Array.isArray(contentEquivalence?.added)
      && contentEquivalence.added.length === 0,
  };
  const ok = Object.values(checks).every(Boolean);
  return {
    active,
    ok,
    checks,
    reviewedHead: coveredReviewedHead || null,
    currentHead: coveredCurrentHead || null,
    marker: ok ? 'content_equivalent_rebased_head' : null,
    contentEquivalence,
  };
}

function validateNonReviewableHeadDeltaEvidence(
  evidence,
  {
    reviewedHead,
    currentHead,
  } = {},
) {
  const active = evidence?.active === true;
  const coveredReviewedHead = String(evidence?.reviewedHead || '').trim();
  const coveredCurrentHead = String(evidence?.currentHead || '').trim();
  const marker = String(evidence?.evidence || evidence?.marker || '').trim();
  const reason = String(evidence?.reason || evidence?.suppression?.reason || '').trim();
  const commit = evidence?.commit || {};
  const commitSha = String(commit?.sha || evidence?.headSha || '').trim();
  const parentSha = String(commit?.parentSha || evidence?.parentSha || '').trim();
  const changedFiles = Array.isArray(commit?.changedFiles)
    ? commit.changedFiles
    : Array.isArray(evidence?.changedFiles)
      ? evidence.changedFiles
      : null;
  const checks = {
    active,
    reviewedHead:
      coveredReviewedHead !== ''
      && coveredReviewedHead === String(reviewedHead || '').trim(),
    currentHead:
      coveredCurrentHead !== ''
      && coveredCurrentHead === String(currentHead || '').trim(),
    marker: marker === 'non_reviewable_head_delta',
    suppression: evidence?.suppression?.suppressed === true,
    reason: reason === 'closer-commit-trailer',
    commitSha:
      commitSha !== ''
      && commitSha === String(currentHead || '').trim(),
    parentSha:
      parentSha !== ''
      && parentSha === String(reviewedHead || '').trim(),
    emptyDiff: Array.isArray(changedFiles) && changedFiles.length === 0,
  };
  const ok = Object.values(checks).every(Boolean);
  return {
    active,
    ok,
    checks,
    reviewedHead: coveredReviewedHead || null,
    currentHead: coveredCurrentHead || null,
    reason: reason || null,
    marker: ok ? 'non_reviewable_head_delta' : null,
    commit: {
      sha: commitSha || null,
      parentSha: parentSha || null,
      changedFiles,
    },
  };
}

function validateHamFindingMap(findings) {
  if (!Array.isArray(findings)) {
    return { ok: false, count: 0, blocking: 0, nonBlocking: 0, nonBlockingTitles: [] };
  }
  if (findings.length === 0) {
    return { ok: true, count: 0, blocking: 0, nonBlocking: 0, nonBlockingTitles: [] };
  }
  let blocking = 0;
  let nonBlocking = 0;
  // Normalized titles of the HAM's addressed NON-blocking findings. Used by the
  // non-blocking waiver coverage gate to prove the hammer addressed EVERY
  // current standing non-blocking finding by identity (not just by count).
  // Reuses the same `normalizeCoverageTitle` normalizer the review-body parser
  // uses so the two title sets compare on identical normalization.
  const nonBlockingTitles = [];
  for (const finding of findings) {
    const title = String(finding?.title || finding?.finding || '').trim();
    const addressed = finding?.addressed === true;
    if (!title || !addressed) {
      return { ok: false, count: findings.length, blocking, nonBlocking, nonBlockingTitles };
    }
    if (finding?.blocking === true) {
      blocking += 1;
    } else {
      nonBlocking += 1;
      const normalized = normalizeCoverageTitle(title);
      if (normalized) nonBlockingTitles.push(normalized);
    }
  }
  return { ok: true, count: findings.length, blocking, nonBlocking, nonBlockingTitles };
}

function hamAuditBodyCoversFindings(body, findings) {
  const text = String(body || '').toLowerCase();
  if (!text) return false;
  for (const finding of findings || []) {
    const title = String(finding?.title || finding?.finding || '').trim().toLowerCase();
    const file = String(finding?.file || finding?.path || '').trim().toLowerCase();
    if (!title || !text.includes(title)) return false;
    if (file && !text.includes(file)) return false;
  }
  return true;
}

function hamDocCurrencyLine(body) {
  const lines = String(body || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  return lines.find((line) => /^[ \t]*doc-currency\s*:/i.test(line))
    // Older validation lists used an unclassified Doc-currency bullet.
    || lines.find((line) => /^[ \t]*-[ \t]+doc-currency\s*:/i.test(line)
      && !/\((?:blocking|non-blocking)\)/i.test(line))
    // Retain legacy inline audit prose, but never consume a finding bullet.
    || lines.find((line) => !/^[ \t]*[-*][ \t]+/.test(line)
      && !/\((?:blocking|non-blocking)\)/i.test(line) && /\bdoc-currency\s*:/i.test(line)) || '';
}

function normalizePathList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function samePathSet(left, right) {
  const leftSet = new Set(normalizePathList(left));
  const rightSet = new Set(normalizePathList(right));
  if (leftSet.size !== rightSet.size) return false;
  for (const item of leftSet) {
    if (!rightSet.has(item)) return false;
  }
  return true;
}

function pathSetIncludesAll(haystack, needles) {
  const haystackSet = new Set(normalizePathList(haystack));
  const normalizedNeedles = normalizePathList(needles);
  if (normalizedNeedles.length === 0) return false;
  return normalizedNeedles.every((path) => haystackSet.has(path));
}

function bodyMentionsEveryPath(body, paths) {
  const text = String(body || '').toLowerCase();
  const normalized = normalizePathList(paths);
  if (!text || normalized.length === 0) return false;
  return normalized.every((path) => text.includes(path.toLowerCase()));
}

function validateHamDocCurrencyEvidence(evidence, verifiedCommit, verifiedAuditBody) {
  const claim = evidence?.auditComment?.docCurrency || evidence?.docCurrency || null;
  const changedFiles = normalizePathList(verifiedCommit?.changedFiles);
  if (!claim || typeof claim !== 'object' || changedFiles.length === 0) {
    return { ok: false, status: null, changedFiles };
  }
  const claimedChangedFiles = normalizePathList(claim.changedFiles);
  const status = String(claim.status || '').trim().toLowerCase();
  const docsUpdated = normalizePathList(claim.docsUpdated);
  const skippedSuperprojectDocs = normalizePathList(claim.skippedSuperprojectDocs);
  const body = String(verifiedAuditBody || '');
  const docCurrencyLine = hamDocCurrencyLine(body);
  const lowerDocCurrencyLine = docCurrencyLine.toLowerCase();
  const baseOk =
    samePathSet(claimedChangedFiles, changedFiles)
    && lowerDocCurrencyLine.includes('doc-currency')
    && bodyMentionsEveryPath(body, changedFiles);
  let statusOk = false;
  const docsUpdatedInCommit = pathSetIncludesAll(changedFiles, docsUpdated);
  if (status === 'updated') {
    statusOk = docsUpdatedInCommit && bodyMentionsEveryPath(docCurrencyLine, docsUpdated);
  } else if (status === 'skipped_superproject') {
    statusOk =
      skippedSuperprojectDocs.length > 0
      && lowerDocCurrencyLine.includes('skipped superproject-doc obligation')
      && bodyMentionsEveryPath(docCurrencyLine, skippedSuperprojectDocs);
  } else if (status === 'not_applicable') {
    statusOk = lowerDocCurrencyLine.includes('not applicable');
  }
  return {
    ok: baseOk && statusOk,
    status: status || null,
    changedFiles,
    claimedChangedFiles,
    docsUpdated,
    docsUpdatedInCommit,
    skippedSuperprojectDocs,
  };
}

function validateHamTerminalRemediationEvidence(
  evidence,
  {
    reviewedHead,
    currentHead,
    verifiedCommit = null,
    verifiedAuditComment = null,
    verifiedRange = null,
    blockingFindings = { known: false, count: 0 },
    strictNonBlockingRemediation = false,
    terminalReviewProof = null,
    logger = null,
  } = {},
) {
  const verifiedTrailers = normalizeTrailerMap(verifiedCommit?.trailers);
  const findingMap = validateHamFindingMap(
    evidence?.auditComment?.findings || evidence?.addressedFindings,
  );
  const commitSha = String(evidence?.commit?.sha || evidence?.headSha || '').trim();
  const parentSha = String(evidence?.commit?.parentSha || evidence?.parentSha || '').trim();
  const verifiedCommitSha = String(verifiedCommit?.sha || '').trim();
  const verifiedParentSha = String(verifiedCommit?.parentSha || '').trim();
  const verifiedReviewedHeadSha = String(verifiedTrailers['reviewed-head'] || '').trim();
  const claimedAuditBody = String(evidence?.auditComment?.body || '').trim();
  const verifiedAuditBody = String(verifiedAuditComment?.body || '').trim();
  const docCurrency = validateHamDocCurrencyEvidence(
    evidence,
    verifiedCommit,
    verifiedAuditBody,
  );
  const ticket = String(verifiedTrailers.ticket || verifiedTrailers['worker-ticket'] || '').trim();
  const closedBy = String(verifiedTrailers['closed-by'] || '').trim();
  const remediatedFindings = String(verifiedTrailers['remediated-findings'] || '').trim();
  const remediatedFindingCounts = parseRemediatedFindingsTrailer(remediatedFindings);
  const expectedBlockingCount = Number(blockingFindings?.count);
  const blockingCountMatches =
    blockingFindings?.known === true
      ? Number.isInteger(expectedBlockingCount) && findingMap.blocking === expectedBlockingCount
      : false;
  const remediatedFindingCountsMatch =
    remediatedFindingCounts !== null
    && remediatedFindingCounts.total === findingMap.count
    && remediatedFindingCounts.total === findingMap.blocking + findingMap.nonBlocking
    && remediatedFindingCounts.blocking === findingMap.blocking
    && remediatedFindingCounts.nonBlocking === findingMap.nonBlocking
    && (!blockingFindings?.known || remediatedFindingCounts.blocking === expectedBlockingCount);
  const directReviewedParent =
    verifiedParentSha !== ''
    && verifiedParentSha === String(reviewedHead || '')
    && shaClaimMatches(parentSha, verifiedParentSha);
  // HSC-01: the rebase-coverage branch must stay satisfiable for BOTH claim
  // shapes, or it is dead code that re-creates the SEV1 "guard encoded an
  // unsatisfiable condition" deadlock.
  //
  // Two callers build the claim:
  //   1. the hammer worker, which reports `commit.parentSha = <REVIEWED_SHA>`
  //      per templates/hammer-prompt.md ("if the mandatory rebase rewrites the
  //      commit parent, the verified Reviewed-Head trailer must still match"), and
  //   2. `buildHamTerminalRemediationEvidenceFromGroundTruth`, the closer's
  //      reconstruction, which necessarily reports the commit's ACTUAL parent
  //      because it rebuilds the claim FROM the verified commit.
  //
  // Requiring only `parentSha === reviewedHead` collapsed shape 2 back into
  // `directReviewedParent`, so a hammer head with commits between it and the
  // reviewed head could never self-certify. Accept either honest claim: the
  // reviewed-head binding comes from the trailer (attested by a verified hammer
  // identity and HAM provenance via `checks.commitIdentity`), and the claim
  // must still agree with ground truth about the parent it names.
  const parentClaimHonest =
    shaClaimMatches(parentSha, String(reviewedHead || ''))
    || (verifiedParentSha !== '' && shaClaimMatches(parentSha, verifiedParentSha));
  const reviewedHeadTrailerCoversRebase =
    String(reviewedHead || '') !== ''
    && verifiedReviewedHeadSha !== ''
    && shaClaimMatches(verifiedReviewedHeadSha, String(reviewedHead || ''))
    && parentClaimHonest;
  const exactValidation = exactHammerValidation(verifiedAuditComment, currentHead)
    && hammerRangeMatches(verifiedRange, reviewedHead, currentHead);
  const checks = {
    reviewCurrent: terminalReviewProof?.ok !== false,
    exactValidation,
    workerClass: verifiedTrailers['worker-class'] === 'hammer',
    ticket: isHamWorkerTicket(ticket),
    head:
      verifiedCommitSha !== ''
      && verifiedCommitSha === String(currentHead || '')
      && shaClaimMatches(commitSha, verifiedCommitSha),
    parent: exactValidation || directReviewedParent || reviewedHeadTrailerCoversRebase,
    commitIdentity: hamCommitIdentityMatches(verifiedCommit, { trailers: verifiedTrailers }),
    nonEmptyCommit: verifiedCommitHasNonEmptyDiff(verifiedCommit),
    primaryChange: checkPrimaryChange(verifiedCommit?.primaryChange, currentHead, { strictNonBlockingRemediation }).ok,
    auditComment:
      claimedAuditBody !== ''
      && verifiedAuditBody !== ''
      && claimedAuditBody === verifiedAuditBody
      && findingMap.ok
      && hamAuditBodyCoversFindings(
        verifiedAuditBody,
        evidence?.auditComment?.findings || evidence?.addressedFindings,
      ),
    auditCommentAuthor: hamAuditCommentAuthorMatches(verifiedAuditComment),
    docCurrency: docCurrency.ok,
    closedBy: closedBy === 'hammer (adversarial-pipe-mode)',
    remediatedFindings: remediatedFindingCountsMatch && blockingCountMatches,
  };
  const activeClaimed = evidence?.enabled === true || evidence?.active === true;
  const safetyCoreOk = activeClaimed === true
    && checks.head
    && exactValidation
    && checks.primaryChange
    && checks.reviewCurrent;
  // HAMIDENT-02: identity is diagnostic; the App SHA binding supplies authority.
  // Missing identity fields are not proof that GitHub explicitly returned null.
  const loginIsNull = (identity) => identity === null
    || (typeof identity === 'object' && identity !== null && identity.login === null);
  const commitIdentity = {
    authorLoginNull: Boolean(verifiedCommit && loginIsNull(verifiedCommit.author)),
    committerLoginNull: Boolean(verifiedCommit && loginIsNull(verifiedCommit.committer)),
  };
  const identityOnlyFailure = activeClaimed === true && !exactValidation
    && checks.workerClass && checks.head && checks.parent && checks.nonEmptyCommit && checks.primaryChange
    && !checks.commitIdentity;
  const reasonCode = identityOnlyFailure
    && commitIdentity.authorLoginNull && commitIdentity.committerLoginNull
    ? 'ham-commit-identity-unlinked' : null;
  const advisoryCheckNames = [
    'ticket',
    'auditComment',
    'auditCommentAuthor',
    'docCurrency',
    'closedBy',
    'remediatedFindings',
  ];
  const advisoryShortfall = safetyCoreOk
    ? advisoryCheckNames.filter((name) => checks[name] !== true)
    : [];
  if (safetyCoreOk && advisoryShortfall.length > 0) {
    logger?.warn?.(
      `[ama] hammer head self-certified on safety-core; advisory bookkeeping incomplete: ${advisoryShortfall.join(',')}`,
    );
  }
  const activeAuthorized = safetyCoreOk;
  const ok = safetyCoreOk;
  return {
    active: activeClaimed,
    activeAuthorized,
    ok,
    safetyCoreOk,
    reasonCode,
    commitIdentity,
    advisoryShortfall,
    checks,
    reviewedParent: directReviewedParent ? verifiedParentSha : (verifiedReviewedHeadSha || parentSha || null),
    actualParent: verifiedParentSha || null,
    reviewedHeadTrailer: verifiedReviewedHeadSha || null,
    remediationHead: verifiedCommitSha || commitSha || null,
    addressedFindings: findingMap,
    remediatedFindingCounts,
    docCurrency,
    verifiedCommit: verifiedCommit
      ? {
          author: verifiedCommit.author || null,
          committer: verifiedCommit.committer || null,
          changedFiles: Array.isArray(verifiedCommit.changedFiles)
            ? verifiedCommit.changedFiles
            : [],
        }
      : null,
    auditComment: verifiedAuditComment
      ? {
          author: verifiedAuditComment.author || null,
          createdAt: verifiedAuditComment.createdAt || null,
          id: verifiedAuditComment.id || null,
        }
      : null,
    marker: safetyCoreOk ? 'ham_terminal_remediation_validated' : null,
  };
}

/**
 * Evaluate AMA eligibility per SPEC §4.2.
 *
 * Pure function. No I/O. No clocks. No randomness. Same call shape used by
 * the watcher dispatch path (AMA-03) and the closer worker's pre-merge
 * recheck (SPEC §6 AC#6). Both must call this against a fresh snapshot
 * built immediately before invocation.
 *
 * @param {ReviewState}          reviewState
 * @param {PrMetadata}           prMetadata
 * @param {AmaEligibilityConfig} cfg
 * @param {EvaluateOptions=}     options
 * @returns {EligibilityResult}
 */
export function isEligibleForAmaClosure(reviewState, prMetadata, cfg, options = {}) {
  const reasons = [];
  const env = options?.env || process.env;
  const adversarialMergeRequestedEvidence = options?.adversarialMergeRequested || null;
  const recoveryEvidence = options?.recoveryEvidence || null;
  const fastMergeState = options?.fastMergeState || null;
  // AMA-05 head-scoped evidence for `adversarial-merge-blocked`.
  // Missing or null evidence falls back to label-presence (fail-closed).
  // Only a non-null evidence object can prove the label is stale/unapplied
  // and let the hard-stop gate ignore it.
  const adversarialMergeBlockedEvidence =
    options &&
    Object.prototype.hasOwnProperty.call(options, 'adversarialMergeBlocked') &&
    options.adversarialMergeBlocked !== null
      ? options.adversarialMergeBlocked
      : undefined;

  const amaEnabled = cfg?.enabled === true;
  if (!amaEnabled) {
    reasons.push('ama-disabled');
  }

  // SPEC §4.2 #7 — open + not draft + mergeable.
  // Check first so the more interesting gates aren't masked by a closed
  // PR's stale labels.
  const mergeability = {
    isOpen: prMetadata?.isOpen === true,
    isDraft: prMetadata?.isDraft === true,
    mergeableState: String(prMetadata?.mergeableState || '').toUpperCase(),
  };
  if (!mergeability.isOpen) reasons.push('pr-not-open');
  if (mergeability.isDraft) reasons.push('pr-is-draft');
  if (mergeability.mergeableState === 'UNKNOWN') {
    reasons.push('pr-mergeability-unknown');
  } else if (mergeability.mergeableState !== 'MERGEABLE') {
    reasons.push('pr-not-mergeable');
  }

  // SPEC §4.2 #4 — head must match the review's reviewed head OR the
  // operator-approved evidence's observed head. The override branch is
  // checked inside `hasOperatorApprovedOverride()` against the current
  // head; this gate covers the review-based authority path.
  const operatorReviewState = {
    ...reviewState,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: cfg?.operatorLabelActorEnforcement,
  };
  const operatorOverride = hasOperatorApprovedOverride(operatorReviewState, prMetadata);
  const operatorMutationAudit = reviewState?.operatorApprovedEvidence
    && hasCurrentLabel(prMetadata, OPERATOR_APPROVED_LABEL)
    && hasAuditableOperatorApprovalEvidence(reviewState.operatorApprovedEvidence)
      ? classifyOperatorLabelActor(reviewState.operatorApprovedEvidence, {
        operatorLogins: cfg?.operatorLogins,
        enforcement: cfg?.operatorLabelActorEnforcement,
      })
      : null;
  if (operatorMutationAudit && operatorMutationAudit.allowed !== true) {
    options?.logger?.info?.(JSON.stringify(operatorMutationAudit));
  }
  const reviewedHead = String(reviewState?.headSha || '');
  const currentHead = String(prMetadata?.headSha || '');
  const reviewCurrency = reviewState?.reviewCurrency;
  const currencyRefused = reviewCurrency && !reviewCurrencyCovers(reviewCurrency, reviewedHead, currentHead);
  // A non-current review contributes neither findings nor dispositions. Missing
  // current review proof remains an explicit no-merge reason, never known zero.
  const blockingFindings = currencyRefused ? { known: false, count: 0 } : classifyBlockingFindings(reviewState);
  if (currencyRefused) reasons.push('review-currency-unproven');
  const nonBlockingFindings = classifyNonBlockingFindings(reviewState);
  const strictNonBlockingRemediation = cfg?.strictNonBlockingRemediation === true;
  const terminalReviewProof = options?.terminalReviewProof
    || options?.hamTerminalRemediationGroundTruth?.terminalReviewProof || null;
  if (terminalReviewProof?.ok === false) reasons.push(terminalReviewProof.reason);
  const hamTerminalRemediation = validateHamTerminalRemediationEvidence(
    options?.hamTerminalRemediation || null,
    {
      reviewedHead,
      currentHead,
      verifiedCommit: options?.hamTerminalRemediationGroundTruth?.commit || null,
      verifiedAuditComment: options?.hamTerminalRemediationGroundTruth?.auditComment || null,
      verifiedRange: options?.hamTerminalRemediationGroundTruth?.range || null,
      blockingFindings,
      strictNonBlockingRemediation,
      terminalReviewProof,
      logger: options?.logger || null,
    },
  );
  const rebaseReviewCoverage = validateRebaseReviewCoverageEvidence(
    options?.rebaseReviewCoverage || null,
    { reviewedHead, currentHead },
  );
  const nonReviewableHeadDelta = validateNonReviewableHeadDeltaEvidence(
    options?.nonReviewableHeadDelta || null,
    { reviewedHead, currentHead },
  );
  // STALECLOSER-03: the shared `closerAuthoredStaleEligible` predicate, bound to
  // this exact reviewed/current head pair, carries the reviewed verdict across
  // closer-only commits. Blockers, CI and mergeability are still gated below.
  const closerAuthoredStale = options?.closerAuthoredStale || null;
  const closerAuthoredStaleOk = closerAuthoredStale?.eligible === true
    && Boolean(reviewedHead) && closerAuthoredStale.reviewedHead === reviewedHead
    && Boolean(currentHead) && closerAuthoredStale.currentHead === currentHead;
  const guardRepairCoverage = guardRepairReviewCoverage(options?.primaryChange
    || options?.hamTerminalRemediationGroundTruth?.commit?.primaryChange, reviewedHead, currentHead);
  const headMatchOk =
    operatorOverride
    || (reviewedHead && reviewedHead === currentHead)
    || hamTerminalRemediation.ok === true
    || rebaseReviewCoverage.ok
    || nonReviewableHeadDelta.ok
    || guardRepairCoverage
    || closerAuthoredStaleOk
    || rebaseCurrencyCovers(reviewCurrency, reviewedHead, currentHead);
  if (!headMatchOk) reasons.push('stale-review-head');

  const remediationStateKnown = typeof reviewState?.remediationPending === 'boolean';
  const remediationPending = reviewState?.remediationPending === true;

  // SPEC §4.2 #1 — settled-success verdict OR operator-approved override.
  const verdictNormalized = String(reviewState?.verdict || '').toLowerCase();
  // HAMFINAL-01 — operator decision 2026-10-10 after agent-os PR 7987:
  //   "Hammers judgement is final"
  // A blocking finding the hammer withdrew on exact-head evidence for THIS
  // reviewed head is resolved. When every blocking finding of a request-changes
  // review is withdrawn, the review is settled; one standing finding still
  // blocks (and still needs validated HAM remediation evidence, below).
  const hammerAdjudication = resolveHammerAdjudication(
    { ...reviewState, ...(currencyRefused ? { blockingFindingState: 'unknown' } : {}), reviewedHead, currentHead },
    options?.hammerWithdrawnFindings ?? reviewState?.hammerWithdrawnFindings,
  );
  const hammerSettled = verdictNormalized === 'request-changes' && hammerAdjudication.allBlockingWithdrawn;
  const verdictSettles = SETTLED_SUCCESS_VERDICTS.has(verdictNormalized) || hammerSettled;
  const standingBlockingFindings = blockingFindings.known
    ? { ...blockingFindings, count: Math.max(0, blockingFindings.count - hammerAdjudication.withdrawnCount) }
    : blockingFindings;
  const settledSuccess =
    verdictSettles &&
    remediationPending === false &&
    standingBlockingFindings.known &&
    standingBlockingFindings.count === 0 &&
    (
      !strictNonBlockingRemediation ||
      (nonBlockingFindings.known && nonBlockingFindings.count === 0)
    );
  if (!settledSuccess && !operatorOverride) {
    reasons.push('verdict-not-settled-success');
  }

  // SPEC §4.2 #1 — current-head `operator-approved` preserves the
  // review/remediation escape hatch for stale or malformed remediation state.
  if (!operatorOverride && !remediationStateKnown) {
    reasons.push('remediation-state-unknown');
  } else if (!operatorOverride && remediationPending) {
    reasons.push('remediation-pending');
  }
  if (!operatorOverride && !standingBlockingFindings.known) {
    reasons.push('blocking-findings-unknown');
  } else if (!operatorOverride && standingBlockingFindings.count > 0) {
    reasons.push('blocking-findings-present');
  }
  if (
    strictNonBlockingRemediation &&
    !operatorOverride &&
    verdictSettles &&
    remediationPending === false &&
    standingBlockingFindings.known &&
    standingBlockingFindings.count === 0 &&
    !nonBlockingFindings.known
  ) {
    reasons.push('non-blocking-findings-unknown');
  }
  if (
    strictNonBlockingRemediation &&
    !operatorOverride &&
    verdictSettles &&
    remediationPending === false &&
    standingBlockingFindings.known &&
    standingBlockingFindings.count === 0 &&
    nonBlockingFindings.known &&
    nonBlockingFindings.count > 0
  ) {
    reasons.push('non-blocking-findings-present');
  }

  // SPEC §4.2 #3 — risk-class allowlist OR adversarial-merge-requested
  // override on the current head.
  const riskClass = String(reviewState?.riskClass || '').toLowerCase();
  const allowedRiskClasses = new Set(
    (cfg?.eligibility?.riskClasses || []).map((r) => String(r || '').toLowerCase()),
  );
  const riskAllowed = riskClass !== '' && allowedRiskClasses.has(riskClass);
  const adversarialMergeRequestedOverride =
    hasAdversarialMergeRequestedOverride(prMetadata, adversarialMergeRequestedEvidence);
  // By default `high`/`critical` (and always `unknown`/unclassified) require the
  // two-key override. Operators who make AMA the single authority for EVERY risk
  // class set `eligibility.high_risk_requires_two_key: false`; then `high`/
  // `critical` close on risk_classes membership alone, exactly like low/medium.
  // `unknown`/'' is NEVER waived (the risk could not be established → fail-closed).
  const highRiskRequiresTwoKey = cfg?.eligibility?.highRiskRequiresTwoKey !== false;
  const alwaysTwoKeyClass = ['unknown', ''].includes(riskClass);
  const highOrCriticalClass = ['high', 'critical'].includes(riskClass);
  const highRiskTwoKeyClass = highRiskRequiresTwoKey && highOrCriticalClass;
  const riskClassRequiresTwoKey = alwaysTwoKeyClass || highRiskTwoKeyClass;
  const riskPermitted = riskClassRequiresTwoKey
    ? adversarialMergeRequestedOverride && operatorOverride
    : riskAllowed;
  if (!riskPermitted) {
    reasons.push('risk-class-not-permitted');
  }

  // SPEC §4.2 #5 — CI green per the existing classifier.
  const ci = classifyCiGreen(prMetadata, env);
  if (!ci.green) {
    reasons.push('ci-not-green');
    for (const gate of operatorLabelGateFailures(prMetadata?.statusCheckRollup, { env, requiredContexts: prMetadata?.branchProtection?.requiredContexts })) reasons.push(gate.reason);
  }

  // SPEC §4.2 #9 — branch protection requires the configured gate, UNLESS the
  // operator has explicitly opted out on a repo whose GitHub plan offers no
  // branch protection at all (cfg.branchProtection.required === false). The
  // opt-out drops ONLY this gate; every other §4.2 hard gate above/below still
  // applies, and AMA still pins --match-head-commit <reviewedSha> at merge time
  // so a moved head cannot be closed. Default (required !== false) preserves the
  // existing fail-closed contract.
  const branchProtectionRequired = cfg?.branchProtection?.required !== false;
  const requiredContext = branchProtectionRequired
    ? resolveRequiredGateContext(env)
    : null;
  const branchProtectionWaived = branchProtectionRequired === false;
  const protectionOk =
    !branchProtectionRequired ||
    branchProtectionRequiresGate(prMetadata, requiredContext);
  if (!protectionOk) {
    reasons.push('branch-protection-missing-gate');
  }

  // SPEC §4.2 #6 — hard-stop labels (with the merge-agent-stuck recovery
  // carve-out and AMA-05 head-scoped `adversarial-merge-blocked` evidence).
  const blockingLabels = presentHardStopLabels(
    reviewState,
    prMetadata,
    recoveryEvidence,
    adversarialMergeBlockedEvidence,
  );
  for (const label of blockingLabels) {
    reasons.push(label === DUPLICATE_FAMILY_HOLD_LABEL
      ? DUPLICATE_FAMILY_UNRESOLVED_REASON
      : `label-${label}`);
  }

  // SPEC §4.2 #8 — AMA must fail closed when a PR is already in an FML
  // override state until the predicate imports FML's full contract.
  const fastMerge = classifyFastMergeState(prMetadata, cfg, fastMergeState);
  if (fastMerge.active) {
    reasons.push('fast-merge-state-unsupported');
  }

  const reviewCycleExhausted = reviewState?.reviewCycleExhausted === true;
  const riskClassFinalHammerWaivable =
    (hamTerminalRemediation.ok === true && reviewCycleExhausted) ||
    (
      adversarialMergeRequestedOverride &&
      !riskClassRequiresTwoKey &&
      !(highOrCriticalClass && !riskAllowed)
    );

  // AMA "final hammer" (operator directive 2026-07-02): once the review cycle is
  // EXHAUSTED — the remediation round budget is fully spent and the verdict still
  // has not converged — a validated strict-mode HAM terminal-remediation pass is
  // the merge authority for the adversarial verdict gate. A fresh settled-success
  // verdict and current-head `operator-approved` are not required on the
  // exhausted round. We NEVER waive the structural safety gates: the PR must
  // still be open/non-draft/mergeable, the head must still match reviewed or
  // validated HAM/rebase authority, CI must still be green, hard-stop labels
  // (incl. head-scoped adversarial-merge-blocked) still block, fast-merge state
  // still blocks, and AMA must be enabled. Risk-class policy is not a passive
  // post-exhaustion hold: validated HAM terminal remediation waives
  // `risk-class-not-permitted` for every risk class.
  const FINAL_HAMMER_WAIVABLE_REASONS = new Set([
    'verdict-not-settled-success',
    'remediation-pending',
    'remediation-state-unknown',
    'blocking-findings-present',
    'blocking-findings-unknown',
  ]);
  // Exhausted-round HAM authority waives every adversarial verdict/finding
  // reason after strict terminal remediation evidence has been validated.
  // Structural gates remain outside this set.
  const FINAL_HAMMER_VERDICT_GATE_REASONS = new Set([
    'verdict-not-settled-success',
    'blocking-findings-present',
    'blocking-findings-unknown',
    'non-blocking-findings-unknown',
    'non-blocking-findings-present',
  ]);
  const finalHammerVerdictWaiverAllowed =
    hamTerminalRemediation.ok === true;
  const waivedByFinalHammer = [];
  let effectiveReasons = reasons;
  const waivedByHamTerminalRemediation = [];
  // Tier 1 — non-blocking churn is TRUSTED to the entitled hammer agent on
  // authorized active HAM evidence (without strict `.ok` finding-count
  // provenance). A fresh adversarial review can surface new non-blocking nits on
  // each remediated head, so requiring `.ok` (whose provenance must match the
  // CURRENT review's finding counts) against an ever-changing non-blocking set
  // can deadlock terminal close. The active lane still requires trusted
  // current-head HAM commit/audit provenance; it is not a caller-controlled JSON
  // claim.
  const HAM_TERMINAL_NONBLOCKING_WAIVABLE_REASONS = new Set([
    'non-blocking-findings-present',
    'non-blocking-findings-unknown',
  ]);
  // Tier 2 — anything that could mask a REAL defect still requires the strict
  // `.ok` provenance proving the hammer actually remediated it (commit +
  // HAM-NN/closed-by trailers + audit comment covering the findings).
  const HAM_TERMINAL_STRICT_WAIVABLE_REASONS = new Set([
    'stale-review-head',
    'remediation-pending',
    'remediation-state-unknown',
    'blocking-findings-present',
    'blocking-findings-unknown',
  ]);
  // Round-3 fix (2026-06-21): the non-blocking waiver previously dropped
  // `non-blocking-findings-present`/`-unknown` on ANY `activeAuthorized` HAM
  // evidence, with NOTHING tying the HAM's addressed-findings list to the
  // CURRENT review's standing non-blocking findings. A hammer that addressed 1
  // of 2 standing non-blocking findings would still close. We now require, IN
  // ADDITION to `activeAuthorized`, that the HAM's addressed non-blocking
  // findings COVER EVERY current standing non-blocking finding BY IDENTITY
  // (normalized title). The brittle exact-COUNT match stays relaxed, but the
  // parsed identity set must be at least as complete as the known count; a
  // shorter identity list means the parser/count paths disagree and we fail
  // closed instead of checking only the subset we managed to parse. Fail closed:
  // if the current non-blocking identities are unavailable/unknown we do NOT
  // waive.
  const currentNonBlockingIdentities = Array.isArray(reviewState?.nonBlockingFindingIdentities)
    ? reviewState.nonBlockingFindingIdentities
        .map((title) => normalizeCoverageTitle(title))
        .filter(Boolean)
    : null;
  const hamAddressedNonBlockingTitles = new Set(
    Array.isArray(hamTerminalRemediation?.addressedFindings?.nonBlockingTitles)
      ? hamTerminalRemediation.addressedFindings.nonBlockingTitles
      : [],
  );
  // `nonBlockingFindings` (classified above) is the current standing
  // non-blocking finding count from the same review body.
  const currentNonBlockingCount = nonBlockingFindings.known ? nonBlockingFindings.count : null;
  const currentNonBlockingIdentityCount = currentNonBlockingIdentities === null
    ? null
    : currentNonBlockingIdentities.length;
  const currentNonBlockingIdentityCountCoversKnownCount =
    currentNonBlockingCount === null
    || currentNonBlockingCount === 0
    || (
      currentNonBlockingIdentityCount !== null
      && currentNonBlockingIdentityCount >= currentNonBlockingCount
    );
  let identityCoverageOk;
  if (currentNonBlockingCount === 0) {
    // Zero current non-blocking findings → coverage trivially satisfied.
    identityCoverageOk = true;
  } else if (
    currentNonBlockingIdentities === null
    || (currentNonBlockingCount !== null && currentNonBlockingIdentities.length === 0)
  ) {
    // Identities unavailable, or count says there ARE non-blocking findings but
    // we parsed zero identities → fail closed (no waiver).
    identityCoverageOk = false;
  } else if (!currentNonBlockingIdentityCountCoversKnownCount) {
    // Count says there are more standing non-blocking findings than the
    // identities parser could name. Do not let a subset pass `.every(...)`.
    identityCoverageOk = false;
  } else if (currentNonBlockingIdentities.length === 0) {
    // Count unknown but identities present-and-empty → nothing standing to
    // cover. (Count-unknown with non-empty identities falls through to the
    // explicit per-identity coverage check below.)
    identityCoverageOk = true;
  } else {
    identityCoverageOk = currentNonBlockingIdentities.every(
      (identity) => hamAddressedNonBlockingTitles.has(identity),
    );
  }
  // Hoisted for the audit trace; only meaningful when the HAM evidence is
  // `activeAuthorized` (set inside the block below).
  let nonBlockingCoverageOk = false;
  if (hamTerminalRemediation.activeAuthorized) {
    const strictOk = hamTerminalRemediation.ok === true;
    // Operator directive 2026-08-05 (supersedes the 2026-07-02 "exhausted round
    // only" constraint): the hammer's contract is remediate -> rebase -> MERGE. A
    // VALIDATED `.ok` terminal remediation (strict commit + HAM-NN/closed-by
    // trailer + audit-comment + finding-count + doc-currency provenance verified
    // against ground truth, and gated behind `activeAuthorized` above) is terminal
    // merge authority for the BLOCKING and verdict gates on its own — it no longer
    // additionally requires `reviewCycleExhausted`. Non-blocking findings still go
    // through identity coverage (below); structural safety gates are never waived.
    // The non-blocking waiver holds ONLY when the HAM's addressed non-blocking
    // findings cover every CURRENT standing non-blocking finding by identity.
    // `strictOk` must NOT short-circuit this (round-4 finding): `.ok` only
    // proves the addressed set matches the current review's finding COUNTS
    // (remediatedFindings) plus the HAM's own audit-coverage — it does NOT
    // prove the HAM addressed the current review's specific non-blocking
    // findings BY IDENTITY. A HAM could match the count while addressing two
    // different findings than the two currently standing. So identity coverage
    // governs the non-blocking lane outright. `strictOk` still suffices for the
    // blocking / stale-review-head / remediation-state reasons below.
    // (identityCoverageOk already fails closed when identities are unavailable
    // and is trivially true when the current non-blocking count is zero.)
    nonBlockingCoverageOk = identityCoverageOk;
    // `verdict-not-settled-success` is non-blocking-driven (Tier 1) only when
    // the settled-success verdict gate failed alongside an explicit
    // non-blocking reason. A bare verdict failure (for example Request changes
    // with known-zero structured blockers) still gates strictly.
    const hasBlockingReason =
      effectiveReasons.includes('blocking-findings-present')
      || effectiveReasons.includes('blocking-findings-unknown');
    const hasNonBlockingReason =
      effectiveReasons.includes('non-blocking-findings-present')
      || effectiveReasons.includes('non-blocking-findings-unknown');
    const inputReasons = effectiveReasons;
    effectiveReasons = [];
    for (const reason of inputReasons) {
      let waivable = false;
      if (HAM_TERMINAL_NONBLOCKING_WAIVABLE_REASONS.has(reason)) {
        // Tier 1 non-blocking waiver now ALSO requires identity coverage.
        waivable = nonBlockingCoverageOk;
      } else if (reason === 'verdict-not-settled-success') {
        // Non-blocking-driven verdict failure additionally needs coverage; a
        // blocking-driven or bare verdict failure needs a validated strict `.ok`
        // terminal remediation so a mere request-changes cannot skip remediation
        // — but that authority no longer requires the review cycle to be
        // exhausted (operator 2026-08-05: remediate -> merge).
        waivable = hasBlockingReason
          ? strictOk
          : hasNonBlockingReason ? nonBlockingCoverageOk : strictOk;
      } else if (HAM_TERMINAL_STRICT_WAIVABLE_REASONS.has(reason)) {
        waivable = strictOk;
      }
      if (waivable) {
        waivedByHamTerminalRemediation.push(reason);
      } else {
        effectiveReasons.push(reason);
      }
    }
  }
  if (reviewCycleExhausted) {
    const inputReasons = effectiveReasons;
    effectiveReasons = [];
    for (const reason of inputReasons) {
      let waivable = false;
      if (reason === 'risk-class-not-permitted' && riskClassFinalHammerWaivable) {
        waivable = true;
      } else if (FINAL_HAMMER_VERDICT_GATE_REASONS.has(reason)) {
        waivable = finalHammerVerdictWaiverAllowed;
      } else if (FINAL_HAMMER_WAIVABLE_REASONS.has(reason)) {
        waivable = true;
      }
      if (waivable) waivedByFinalHammer.push(reason);
      else effectiveReasons.push(reason);
    }
  }

  const primaryEvidence = options?.primaryChange
    || options?.hamTerminalRemediationGroundTruth?.commit?.primaryChange;
  const primaryChange = primaryEvidence || hamTerminalRemediation.active
    ? checkPrimaryChange(primaryEvidence, currentHead, { strictNonBlockingRemediation })
    : { ok: true, applicable: false };
  if (!primaryChange.ok) effectiveReasons.push(primaryChange.reason);

  const trace = {
    primaryChange,
    verdict: {
      normalized: verdictNormalized,
      settledSuccess,
      operatorOverride,
      operatorMutationAudit,
      remediationPending,
      remediationStateKnown,
      blockingFindings: standingBlockingFindings,
      originalBlockingFindings: blockingFindings,
      nonBlockingFindings,
      strictNonBlockingRemediation,
      hammerAdjudication: { ...hammerAdjudication, resolution: HAMMER_WITHDRAWN_RESOLUTION, settled: hammerSettled },
    },
    finalHammer: {
      active: reviewCycleExhausted,
      waived: waivedByFinalHammer,
    },
    hamTerminalRemediation: {
      ...hamTerminalRemediation,
      terminalReviewProof,
      waived: waivedByHamTerminalRemediation,
      nonBlockingCoverage: {
        ok: nonBlockingCoverageOk,
        identityCoverageOk,
        identityCountCoversKnownCount: currentNonBlockingIdentityCountCoversKnownCount,
        currentIdentities: currentNonBlockingIdentities,
        currentIdentityCount: currentNonBlockingIdentityCount,
        addressedNonBlockingTitles: [...hamAddressedNonBlockingTitles],
        currentNonBlockingCount,
      },
    },
    riskClass: {
      resolved: riskClass,
      allowed: riskAllowed,
      requiresTwoKey: riskClassRequiresTwoKey,
      highRiskRequiresTwoKey,
      finalHammerWaivable: riskClassFinalHammerWaivable,
      permitted: riskPermitted,
      adversarialMergeRequestedOverride,
      mergeRequestedOverride: adversarialMergeRequestedOverride,
    },
    ciGreen: ci,
    branchProtection: {
      required: branchProtectionRequired,
      requiredContext,
      ok: protectionOk,
      waived: branchProtectionWaived,
      observedReason: prMetadata?.branchProtection?.reason || null,
      requiredContexts: Array.isArray(prMetadata?.branchProtection?.requiredContexts)
        ? prMetadata.branchProtection.requiredContexts
        : [],
      auditReason: branchProtectionWaived ? 'branch_protection_requirement_waived' : null,
    },
    blockLabels: blockingLabels,
    fastMerge,
    mergeability,
    headMatch: {
      reviewCurrency: reviewCurrency || null,
      reviewed: reviewedHead,
      current: currentHead,
      ok: headMatchOk,
      hamTerminalRemediation: hamTerminalRemediation.ok === true,
      rebaseReviewCoverage,
      nonReviewableHeadDelta,
      closerAuthoredStale: closerAuthoredStaleOk,
      guardRepairCoverage,
    },
    remediation: { pending: remediationPending, known: remediationStateKnown },
    config: { enabled: amaEnabled },
  };

  return {
    eligible: effectiveReasons.length === 0,
    reasons: effectiveReasons,
    // Existing structural restrictions apply to repair admission as well as
    // merge permission. A known conflict is repair work. UNKNOWN must settle;
    // diagnostic reason strings do not grant dispatch permission.
    repairAdmission: { ok: amaEnabled && mergeability.isOpen && !mergeability.isDraft
      && mergeability.mergeableState !== 'UNKNOWN'
      && (riskPermitted || (reviewCycleExhausted && riskClassFinalHammerWaivable))
      && protectionOk && blockingLabels.length === 0 && !fastMerge.active },
    trace,
  };
}

// Exports below are intentionally minimal — the public surface is
// `isEligibleForAmaClosure`. Internal helpers are exposed for tests so
// each gate can be probed in isolation without rebuilding the full
// snapshot.
export const __testables__ = {
  HARD_STOP_LABELS,
  SETTLED_SUCCESS_VERDICTS,
  hasOperatorApprovedOverride,
  hasAdversarialMergeRequestedOverride,
  hasMergeRequestedOverride: hasAdversarialMergeRequestedOverride,
  classifyOperatorLabelActor,
  hasValidScopedOverrideEvidence,
  hasValidScopedOperatorApprovalEvidence,
  hasAuditableOperatorApprovalEvidence,
  hasCurrentLabel,
  presentHardStopLabels,
  classifyCiGreen,
  classifyBlockingFindings,
  classifyNonBlockingFindings,
  classifyFastMergeState,
  branchProtectionRequiresGate,
  resolveRequiredGateContext,
};
