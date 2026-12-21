import { checkCiCost } from './ci-cost.mjs';
import { docsReviewRequested } from '../docs-only.mjs';
/**
 * MSM-02 — shared merge-eligibility predicate over already-fetched GitHub state.
 *
 * The merge-authority state machine (see
 * `projects/adversarial-merge-authority/SPEC.md`) decides "may this PR merge
 * right now?" in several places: the hammer's inline pre-merge gate (MSM-01)
 * and, later, the merge daemon (MSM-03). Historically each site re-derived the
 * same handful of preconditions inline — green required checks, a mergeable PR,
 * a head that still matches the validated head, a settled verdict, and a held
 * merge lease — under ad-hoc reason strings. This module collapses those checks
 * into ONE pure predicate so the hammer and the daemon cannot drift apart.
 *
 * Design constraints (mirrors `src/ama/eligibility.mjs`):
 *
 * - No network I/O. The caller fetches GitHub state (`statusCheckRollup`,
 *   `mergeable`, `mergeStateStatus`, head SHAs) and passes it in.
 * - No local CI run. The old merge-agent state machine died because "it could
 *   never verify local CI" — the wrong goal. GitHub already ran CI; this gate is
 *   a field read of the fetched `requiredChecks`, never a venv or a subprocess.
 * - No filesystem reads, no `Date.now()`, no randomness. Fully deterministic in
 *   its `state` argument so it is trivially unit-testable and cache-safe.
 *
 * @module ama/merge-eligibility
 */
import { classifyCheckRollup } from '../checks-summary.mjs';
import { labelsContainDuplicateFamilyHold, DUPLICATE_FAMILY_UNRESOLVED_REASON } from '../duplicate-family-gate.mjs';
import { hasOperatorApprovedOverride } from './eligibility.mjs';

/**
 * Verdict tokens that clear the verdict gate. `settled-success` is the direct
 * settled-review authority (SPEC §4.2); `ham_terminal_remediation_validated`
 * is the exhausted-round HAM terminal-remediation marker (SPEC §1.1.1) that the
 * closer records only after it verifies the HAM commit + audit provenance.
 * Anything else fails the gate with `verdict-not-eligible`.
 * CEILINGPUSH-01: a stale request-changes verdict can admit a ceiling-routed
 * hammer wake/dispatch, but never a merge. Keep this list restricted: the
 * hammer must remediate and verify the live head before terminal validation.
 */
export const ELIGIBLE_MERGE_VERDICTS = Object.freeze([
  'settled-success',
  'ham_terminal_remediation_validated',
]);

/**
 * Stable, ordered reason vocabulary. `evaluateMergeEligibility` emits reasons in
 * exactly this order so operator audit JSON groups consistently and callers can
 * do a stable `reasons[0]` "primary blocker" read.
 */
export const MERGE_ELIGIBILITY_REASONS = Object.freeze([
  'external-contribution',
  'external-author-unverified',
  'external-contribution-config-unavailable',
  'operator-review-changes-requested',
  'review-changed-since-validation',
  'terminal-review-evidence-unavailable',
  'terminal-review-issuer-unverifiable',
  'ci-cost-read-failed',
  'ci-cost-check-failed',
  'ci-cost-unauthorized',
  'history-read-failed',
  'stale-review-head',
  'verdict-not-eligible',
  'ci-not-green',
  'pr-mergeability-unknown',
  'pr-not-mergeable',
  'branch-protection-missing-gate',
  'stale-head',
  'lease-not-held',
  'labels-unavailable',
  DUPLICATE_FAMILY_UNRESOLVED_REASON,
]);

/**
 * @typedef {Object} MergeEligibilityState
 *
 * Plain snapshot of already-fetched values. No field triggers I/O.
 *
 * @property {{ok: boolean, reason?: string}=} terminalReviewProof Live applicability of the terminal audit's review evidence.
 * @property {string=}  verdict         Normalized verdict token. Eligible when it is
 *                                      one of {@link ELIGIBLE_MERGE_VERDICTS}; else
 *                                      `verdict-not-eligible`.
 * @property {(Array|boolean)=} requiredChecks
 *                                      Required-check state derived from GitHub
 *                                      `statusCheckRollup`. Either the raw rollup
 *                                      array (classified here by the shared
 *                                      latest-run-per-check `classifyCheckRollup`)
 *                                      or a pre-derived boolean (`true` = all green).
 *                                      An empty array is NOT green (fail closed —
 *                                      required checks must have reported).
 * @property {(string|boolean)=} mergeable
 *                                      GitHub `mergeable` enum (`MERGEABLE`) or a
 *                                      boolean. `UNKNOWN` (GitHub still computing
 *                                      mergeability) → `pr-mergeability-unknown`,
 *                                      a transient read callers must retry rather
 *                                      than treat as a conflict; any other
 *                                      non-`MERGEABLE`/false → `pr-not-mergeable`.
 * @property {string=}  mergeStateStatus GitHub `mergeStateStatus`. `BEHIND` (branch not
 *                                      rebased onto base) → `pr-not-mergeable`
 *                                      ONLY when `requiresUpToDateBranch` is not
 *                                      resolved to `false` (see that field).
 * @property {boolean=} requiresUpToDateBranch
 *                                      Whether the target branch's protection
 *                                      requires the PR to be up to date before
 *                                      merge (GitHub
 *                                      `required_status_checks.strict`). Fail
 *                                      closed: `undefined`/`true` treats a
 *                                      `BEHIND` head as a merge blocker (the
 *                                      branch must be rebased). Only when the
 *                                      caller has resolved branch protection and
 *                                      found NO strict up-to-date rule may it
 *                                      pass `false` — then a `BEHIND`-but-
 *                                      `MERGEABLE` PR is not blocked here, since
 *                                      GitHub merges it with a merge commit and
 *                                      repeatedly rebasing to chase a moving
 *                                      base just re-runs required CI on identical
 *                                      code.
 * @property {string=}  prState         GitHub PR `state`. When supplied it must be
 *                                      `OPEN`; a closed/merged PR → `pr-not-mergeable`.
 *                                      Omit to skip the open check.
 * @property {boolean=} branchProtectionRequired
 *                                      Whether the domain policy requires branch
 *                                      protection to enforce the adversarial-gate
 *                                      context. Defaults to `true`.
 * @property {string=}  requiredGateContext
 *                                      The resolved adversarial-gate status
 *                                      context that branch protection must require
 *                                      when `branchProtectionRequired !== false`.
 * @property {string[]=} branchProtectionRequiredContexts
 *                                      Observed required status-check contexts from
 *                                      GitHub branch protection for the target
 *                                      branch. Missing/empty fails closed when the
 *                                      policy requires branch protection.
 * @property {('external-contribution'|'external-author-unverified'|'external-contribution-config-unavailable'|null)=} externalContributionBlock External route refusal.
 * @property {string=}  candidateHead   The live PR head SHA being considered.
 * @property {string=}  reviewedHead    SHA of the posted verdict for a code PR.
 * @property {{reviewedHead: string, headSha: string}=} terminalHeadAuthority
 *                                      Head binding from the in-lease HAM predicate.
 * @property {Object=}  ciCost          Exact-head CI-cost evidence.
 * @property {'blocking'|'advisory'=} ciCostMode Mode selected by the caller.
 * @property {string=}  validatedHead   The head SHA that was validated (reviewed /
 *                                      post-remediation). Mismatch → `stale-head`.
 * @property {boolean=} leaseHeld       True iff the caller holds the `(repo, base)`
 *                                      merge lease. Else `lease-not-held`.
 * @property {Array<string|{name:string}>=} labels Current live PR labels.
 */

/**
 * @typedef {Object} MergeEligibilityResult
 * @property {boolean}  eligible  True iff `reasons` is empty.
 * @property {string[]} reasons   Stable, ordered subset of
 *                                {@link MERGE_ELIGIBILITY_REASONS}. Empty when eligible.
 */

function verdictEligible(verdict) {
  return ELIGIBLE_MERGE_VERDICTS.includes(String(verdict ?? '').trim().toLowerCase());
}

/**
 * Classify required checks as green. Runs the SAME `classifyCheckRollup`
 * (`src/checks-summary.mjs`) the AMA closer reads through
 * `summarizeChecksConclusion()`, so the closer never routes a PR to a daemon that
 * reads the same rollup as red (CIDEDUPE-01). Each check identity resolves to
 * its latest run first: a run cancelled and re-run green on the same head is
 * green; a green run followed by a cancelled one is not. A StatusContext must be
 * `SUCCESS`; a check-run must be `COMPLETED` with a `SUCCESS`/`NEUTRAL`/`SKIPPED`
 * conclusion. A boolean short-circuits to itself for callers that already
 * derived greenness.
 *
 * INVARIANT — fail closed. An empty rollup, a required context that has not
 * reported, and a pending latest run are all NOT green. At the point of an actual
 * merge decision, "no checks have reported on this head" must read NOT green: a
 * rollup fetched before GitHub registers the head's checks would otherwise
 * authorize a premature merge.
 *
 * Scope difference from the closer, kept on purpose: this predicate does NOT
 * exclude the pipeline's own adversarial-gate status context. Anything that
 * still makes the two disagree is caught by the route-disagreement backstop in
 * `src/daemon-route-disagreement.mjs`.
 *
 * @param {Array|boolean|undefined} requiredChecks
 * @param {string[]=} requiredCheckContexts
 * @returns {boolean}
 */
function requiredChecksGreen(requiredChecks, requiredCheckContexts = []) {
  if (typeof requiredChecks === 'boolean') return requiredChecks;
  return classifyCheckRollup(requiredChecks, { requiredContexts: requiredCheckContexts || [] }) === 'SUCCESS';
}

/**
 * PR is in a mergeable shape: open (when `prState` is supplied), GitHub reports
 * it MERGEABLE, and the branch is not BEHIND its base.
 *
 * @param {MergeEligibilityState} state
 * @returns {boolean}
 */
function prMergeable(state) {
  const prState = state?.prState;
  if (prState != null && String(prState).toUpperCase() !== 'OPEN') return false;
  const mergeable = state?.mergeable;
  const mergeableOk = typeof mergeable === 'boolean'
    ? mergeable
    : String(mergeable ?? '').toUpperCase() === 'MERGEABLE';
  if (!mergeableOk) return false;
  // A missing/unknown mergeStateStatus is permitted (the MERGEABLE flag already
  // cleared). An explicit BEHIND (the base advanced under the PR) blocks ONLY
  // when the target branch's protection requires the PR to be up to date first
  // (`required_status_checks.strict`). Absent that rule GitHub merges a
  // BEHIND-but-MERGEABLE PR with a merge commit, so chasing a moving base with
  // repeated rebases just re-runs required CI on identical code. Fail closed: an
  // unresolved flag (undefined) is treated as "required", preserving the
  // historical block; only an explicit `false` (caller checked branch
  // protection and found no strict rule) lets a BEHIND head through.
  const requiresUpToDate = state?.requiresUpToDateBranch !== false;
  const mergeState = String(state?.mergeStateStatus ?? '').toUpperCase();
  return mergeState !== 'DIRTY' && !(requiresUpToDate && mergeState === 'BEHIND');
}

function branchProtectionRequiresGate(state) {
  if (state?.branchProtectionRequired === false) return true;
  const requiredContext = String(state?.requiredGateContext ?? '').trim().toLowerCase();
  if (!requiredContext) return false;
  const requiredContexts = Array.isArray(state?.branchProtectionRequiredContexts)
    ? state.branchProtectionRequiredContexts
    : [];
  const normalized = new Set(
    requiredContexts
      .map((context) => String(context ?? '').trim().toLowerCase())
      .filter(Boolean),
  );
  return normalized.has(requiredContext);
}

/**
 * The validated head still matches the live candidate head. Fails closed on any
 * empty/missing SHA so a caller that forgot to populate one cannot merge a head
 * it never validated.
 *
 * @param {MergeEligibilityState} state
 * @returns {boolean}
 */
function headMatches(state) {
  const candidate = String(state?.candidateHead ?? '').trim();
  const validated = String(state?.validatedHead ?? '').trim();
  return candidate !== '' && validated !== '' && candidate === validated;
}

/**
 * Pure merge-eligibility predicate over already-fetched GitHub state.
 *
 * Reads only the passed `state`: no `gh`/network call, no local CI run, no
 * clock, no randomness. Both the hammer inline gate (MSM-01) and the merge
 * daemon (MSM-03) call this so the two paths share one definition of "may this
 * PR merge right now?".
 *
 * @param {MergeEligibilityState} [state]
 * @returns {MergeEligibilityResult}
 */
export function evaluateMergeEligibility(state = {}) {
  const reasons = [];
  if (state.externalContributionBlock) reasons.push(state.externalContributionBlock);
  if (state.terminalReviewProof?.ok === false) reasons.push(state.terminalReviewProof.reason);
  const operatorOverride = hasOperatorApprovedOverride({
    operatorApprovedEvidence: state.operatorApprovedEvidence,
    operatorLogins: state.operatorLogins,
    operatorLabelActorEnforcement: state.operatorLabelActorEnforcement,
  }, { headSha: state.candidateHead, labels: state.labels });

  const ciGreen = requiredChecksGreen(state.requiredChecks, state.requiredCheckContexts);
  if (ciGreen || Object.hasOwn(state, 'ciCost')) {
    const cost = checkCiCost(state.ciCost, state.candidateHead, { mode: state.ciCostMode });
    if (!cost.ok) reasons.push(cost.reason);
  }
  const docsAuthority = state.verdict === 'docs-fast-path'
    && state.docsFastPath?.headSha === state.candidateHead
    && Boolean(state.docsFastPath?.baseSha) && state.docsFastPath.reviewRequested !== true
    && !docsReviewRequested(state);
  const terminalAuthority = state.verdict === 'ham_terminal_remediation_validated'
    && state.terminalReviewProof?.ok === true && Boolean(state.reviewedHead) && Boolean(state.candidateHead)
    && state.terminalHeadAuthority?.reviewedHead === state.reviewedHead
    && state.terminalHeadAuthority.headSha === state.candidateHead
    && state.terminalHeadAuthority.headSha === state.validatedHead;
  if (!docsAuthority && !terminalAuthority && Object.hasOwn(state, 'reviewedHead')
      && state.reviewedHead !== state.candidateHead) reasons.push('stale-review-head');
  if (!verdictEligible(state?.verdict) && !operatorOverride && !docsAuthority) reasons.push('verdict-not-eligible');
  if (!ciGreen) reasons.push('ci-not-green');
  // A closed/merged PR is a definite `pr-not-mergeable` even while GitHub still
  // reports `UNKNOWN`; only an open PR's UNKNOWN is the transient read.
  const prOpen = state?.prState == null || String(state.prState).toUpperCase() === 'OPEN';
  if (prOpen && String(state?.mergeable ?? '').toUpperCase() === 'UNKNOWN'
    && String(state?.mergeStateStatus ?? '').toUpperCase() !== 'DIRTY') {
    reasons.push('pr-mergeability-unknown');
  } else if (!prMergeable(state)) {
    reasons.push('pr-not-mergeable');
  }
  if (!branchProtectionRequiresGate(state)) reasons.push('branch-protection-missing-gate');
  if (!headMatches(state)) reasons.push('stale-head');
  if (state?.leaseHeld !== true) reasons.push('lease-not-held');
  if (!Array.isArray(state?.labels)) {
    reasons.push('labels-unavailable');
  } else if (labelsContainDuplicateFamilyHold(state.labels)) {
    reasons.push(DUPLICATE_FAMILY_UNRESOLVED_REASON);
  }

  return { eligible: reasons.length === 0, reasons };
}

// Internal helpers exposed for unit tests so each gate can be probed in
// isolation without rebuilding the full snapshot.
export const __testables__ = Object.freeze({
  verdictEligible,
  requiredChecksGreen,
  prMergeable,
  branchProtectionRequiresGate,
  headMatches,
});
