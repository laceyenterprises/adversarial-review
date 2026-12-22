import { isDeepStrictEqual } from 'node:util';
import { FACTORY_CUSTODY_HOLD } from './factory-custody.mjs';
import { KB_SOURCE_HOLD } from './finding-batch-kb-source.mjs';
import { enqueueRemediationCloser } from './remediation-closer-queue.mjs';
import { legacyFollowUpReviewerRole } from './follow-up-reviewer-identity.mjs';
import { addCiRegressionFinding, captureAdvisoryCiSource } from './ci-regression-finding.mjs';
import { isEndedRemediationRound } from './remediation-round-recovery.mjs';
import { infrastructureOnlyFailures, recordedCiFailures, CI_INFRASTRUCTURE_STOP_REASONS } from './ci-infrastructure.mjs';
import { MAX_BRANCH_RESOLUTION_ATTEMPTS, resolveFollowUpBranch } from './follow-up-branch.mjs';
import { requiredFollowUpOperatorLabel, readFollowUpOperatorLabel, operatorLabelSatisfiesStop } from './follow-up-operator-label.mjs';
import { captureFindingRemediationSafe } from './finding-remediation-capture.mjs';
import { writeFollowUpJob, withFollowUpJobLock } from './follow-up-job-write.mjs';
import { followUpJobFileFilter, sanitizeRepo } from './follow-up-job-names.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';
import {
  CHARGED_TO, followUpRoundId, followUpRoundKind, formatPrRoundLedgerSummary, isFollowUpRoundKind,
  recordPrRound, summarizePrRoundLedger, voidPrRound,
} from './pr-round-ledger.mjs';
import { findLiveAmaCloserLease, isHeldAmaCloserLease } from './ama/closer-lease.mjs';
import { isDaemonMergeReviewAllowed } from './ama/daemon-merge.mjs';
import {
  isMergeDisabledForJobRepository,
  readMergeAuthorityDomain,
  resolveMergeAuthorityStrictMode,
} from './ama/effective-policy.mjs';
import { isActiveAmaCloserDispatchRecord, readAmaCloserDispatchRecord, reconcileAmaCloserLease } from './ama/dispatch-closer.mjs';
import { ensureWorkspaceTrashDir, launchWorkspaceTrashDeleter, workspaceTrashDir } from './follow-up-workspace-trash.mjs';
import { getConfig } from './config-loader.mjs';
import { loadRoleConfig } from './role-config.mjs';
import { MAX_QUOTA_HOLD_WINDOW_MS, quotaHoldTarget } from './remediation-quota-evidence.mjs';
import { claimFollowUpForReview } from './follow-up-review-claim.mjs';
import { recoveryDigest, withCommentOnlyRecovery } from './comment-only-recovery-record.mjs';
import { FINAL_ROUND_REPLAY_PROOF, isCompletedFinalRemediationJob, scanArchivedStoppedFollowUpJobs } from './comment-only-final-round.mjs';
import {
  DEFAULT_RISK_CLASS,
  DEFAULT_ROUND_BUDGET_BY_RISK,
} from './kernel/convergence-budget.mjs';
import { buildCodePrSubjectIdentity, buildDeliveryKey } from './identity-shapes.mjs';
import {
  beginReviewerPass,
  completeReviewerPass,
  nextReviewerPassAttemptNumber,
  readBestReviewerEvidenceTokenUsage,
} from './reviewer-pass-tokens.mjs';
import {
  PUBLIC_REPLY_MAX_CHARS,
  REMEDIATION_REPLY_KIND,
  REMEDIATION_REPLY_SCHEMA_VERSION,
  detectPublicReplyNoiseSignal,
  validateRemediationReply as validateKernelRemediationReply,
} from './kernel/remediation-reply.mjs';
import {
  extractReviewVerdict,
  extractSimplicityNote,
  normalizeEffectiveReviewVerdict,
  normalizeReviewVerdict,
  sanitizeReviewPayloadBestEffort,
} from './kernel/verdict.mjs';
import {
  classifyBlockingFindings,
  classifyNonBlockingFindings,
} from './merge-agent-review-classification.mjs';

const MAX_CREATE_ATTEMPTS = 100;

const FOLLOW_UP_JOB_SCHEMA_VERSION = 2;
// Bounded remediation cap. This was uniformly 6 in PR #18's era,
// dropped to a uniform 3 after observing diminishing returns past
// round 3, then became risk-tiered. Post-2026-08-21 defaults are
// low=1, medium=3, high=3, critical=4. Pairs with a lenient final-round
// verdict threshold in the
// reviewer prompt (the final-round review only blocks on data
// corruption / secret leakage / security regression / broken
// external contract; everything else becomes a non-blocking note for
// human review). See prompts/code-pr/reviewer.last.md.
//
// Legacy jobs persisted with the old 3- or 6-round caps keep their
// persisted value via the per-job `remediationPlan.maxRounds` field;
// only NEW jobs derive their budget from this table.
const LEGACY_DEFAULT_MAX_REMEDIATION_ROUNDS = 6;
// Convergence loop budgets, post-2026-08-21:
// Higher-risk PRs get more bot rounds before operator escalation,
// because that's where you most want the bot to converge before
// pulling the operator in. Default (medium) = 3: the initial
// remediation triggered by the first `Request changes`, plus two
// auto-queued follow-ups if rereviews are still `Request changes`.
// Below that, low = 1 (simpler PRs aren't worth multiple rounds).
// Above that, high = 3 and critical = 4 (more iterations to absorb
// tougher reviewer feedback before halting).
//
// Each round is one remediation + one rereview. After the cap is
// consumed, `claimNextFollowUpJob` refuses to start another round —
// the PR halts and waits for operator review (or the
// `operator-approved` label). The watcher ALWAYS fires the rereview
// after each remediation regardless of how close to the cap we are;
// the cap lives entirely on the remediation-enqueue side.
//
// Operator override (`operator-approved` label) is the escape valve
// when the operator has decided the current PR head is mergeable now,
// even if review/remediation state is still pending or noisy.
// The v1 alias for the shared convergence budget. This table used to be
// declared here AND mirrored in `kernel/pipeline.mjs`; both now read the single
// definition in `./kernel/convergence-budget.mjs` so raising a risk class moves the
// remediation rounds, the AMA retain-loop cap, the hammer lifetime ceiling, and
// the subject remediation ceiling together.
const ROUND_BUDGET_BY_RISK_CLASS = DEFAULT_ROUND_BUDGET_BY_RISK;
const DEFAULT_MAX_REMEDIATION_ROUNDS = ROUND_BUDGET_BY_RISK_CLASS[DEFAULT_RISK_CLASS];
const DEFAULT_MAX_TRANSIENT_RETRIES = 3;
const DEFAULT_TRANSIENT_RETRY_BACKOFF_MS = 5 * 60 * 1000;
const MAX_TRANSIENT_RETRY_BACKOFF_MS = 60 * 60 * 1000;
const FOLLOW_UP_JOB_DIRS = Object.freeze({
  pending: ['data', 'follow-up-jobs', 'pending'],
  inProgress: ['data', 'follow-up-jobs', 'in-progress'],
  completed: ['data', 'follow-up-jobs', 'completed'],
  failed: ['data', 'follow-up-jobs', 'failed'],
  stopped: ['data', 'follow-up-jobs', 'stopped'],
  stoppedArchived: ['data', 'follow-up-jobs', 'stopped-archived'],
  workspaces: ['data', 'follow-up-jobs', 'workspaces'],
});
const ARCHIVE_ANOMALY_DIR = ['data', 'archive-anomalies'];
const RETRIGGERABLE_STOP_CODES = Object.freeze([
  'missing-builder-authorship',
  'conflicting-builder-authorship',
  'builder-cannot-remediate-own-pr',
  'subject-refused',
  'branch-unresolved',
  'max-rounds-reached',
  'round-budget-exhausted',
  'daemon-bounce-safety',
  // A settled review stops the automatic loop, but an explicit operator
  // retrigger label/CLI call means "address the remaining non-blocking flags."
  'review-settled',
  'no-remediation-required',
  // The watcher's pre-defer release of a settled pending job (STRICTSETTLED-01):
  // the same "settled" shape, so the same operator retrigger and the closer's
  // once-per-head remediation-job-missing recovery may requeue it.
  'settled-clean',
  'settled-clean-head-moved',
  // The silent-no-progress guard auto-stops when a remediation round
  // completes without setting `reReview.requested = true`. The guard
  // prevents an automatic loop where remediation keeps "completing"
  // without forward signal. An explicit operator retrigger gesture means
  // "I see the no-progress signal — try anyway, I'll evaluate."
  // (PR laceyenterprises/agent-os#1086 hit this: `no-progress` was
  // missing from the allowlist and the watcher reported `job-active`
  // on every tick for hours without progress.)
  'no-progress',
  // The remediation was stopped because the head had moved out from
  // under a review created for an older SHA. By the time the operator
  // applies the retrigger label, the head IS the current head, so the
  // operator's gesture ("re-review the current head") races nothing.
  // The requeue path clears or refreshes `revisionRef` so the
  // consume-time `lifecycleStopDecision` check does not re-fire the
  // same stop on the next tick (round-1 review B1).
  'stale-review-head',
  // The pending job was released before spawn because a newer PR head already
  // superseded the reviewed revision. This is the same operator-retriggerable
  // stale-head recovery shape as `stale-review-head`; the requeue path refreshes
  // or clears `revisionRef` before the next consume tick.
  'revision-superseded',
  // A job without a revisionRef whose PR already has a newer review pending.
  // Same stale-verdict shape as `stale-review-head`, so an operator retrigger
  // against the current head races nothing.
  'newer-review-pending',
  // The stuck-claim sweep reclaims orphaned in-progress jobs into a
  // durable stop state. That reclamation is a transient recovery path,
  // so the normal operator retrigger surfaces must be able to requeue it.
  'stale-heartbeat',
  // REMCONFLICT-01: a CONFLICTING PR whose installed hq dispatch lacks
  // --allow-conflicted-base. Nothing was spawned; once hq is upgraded the
  // operator's retrigger dispatches with the flag.
  'hq-conflicted-base-unsupported',
  //
  // Intentionally NOT retriggerable — listed exhaustively per round-1
  // review N3 so a future contributor doesn't misread the asymmetry as
  // oversight:
  //   * `operator-stop` — explicit operator-applied stop; a new
  //     operator gesture should explicitly un-stop, not paper over.
  //   * `rereview-blocked` — encodes "blocked re-review state"; the
  //     reviewer who refused the reset would refuse it again until
  //     the in-flight review clears or is operator-bumped via a
  //     different lever. Separate decision if we ever want override.
  //   * `stale-drift` — operator-applied `no-merge-hold` / drift
  //     suppression label; semantically a sibling of `operator-stop`
  //     emitted from `lifecycleStopDecision` against the same
  //     "operator says do not remediate" intent.
  //   * `operator-merged-pr` / `operator-closed-pr` — terminal
  //     lifecycle states; the PR is gone, retriggering has no target.
]);
const RETRIGGERABLE_STOP_CODE_SET = new Set(RETRIGGERABLE_STOP_CODES);
const SETTLED_CLEAN_STOP_CODES = Object.freeze([
  'review-settled',
  'no-remediation-required',
]);
const SETTLED_CLEAN_STOP_REASON_TO_CODE = new Map([
  [
    'Latest adversarial review verdict is non-blocking; no remediation worker required.',
    'review-settled',
  ],
  [
    'Latest adversarial review is settled cleanly; no remediation worker required.',
    'no-remediation-required',
  ],
]);

// Canonical set of follow-up job `status` field values that indicate
// the job is still being worked. A second invocation that intends to
// re-trigger / re-bump / re-spawn should refuse against any of these.
//
// All four spellings have to be accepted because the codebase has drifted:
// - `'pending'` and `'in_progress'` are what the writers in this file
//   produce today (`createFollowUpJob`, `claimNextFollowUpJob`,
//   `markFollowUpJobSpawned`).
// - `'inProgress'` / `'in-progress'` appear in older callers and
//   directory-key forms (`FOLLOW_UP_JOB_DIRS.inProgress`, the
//   `'in-progress'` filesystem path).
//
// Older readers hand-rolled `status === 'pending' || status ===
// 'inProgress'` checks, which silently missed the underscore form the
// writers actually produce — see the 2026-05-31 watcher
// `isActiveFollowUpJob` bug for the same shape on a different reader.
// Use this set instead of open-coding the literals.
const ACTIVE_FOLLOW_UP_JOB_STATUSES = Object.freeze(
  new Set(['pending', 'inProgress', 'in-progress', 'in_progress'])
);

function isActiveFollowUpJobStatus(status) {
  return ACTIVE_FOLLOW_UP_JOB_STATUSES.has(status);
}

function getFollowUpJobDir(rootDir, key) {
  const parts = FOLLOW_UP_JOB_DIRS[key];
  if (!parts) {
    throw new Error(`Unknown follow-up job directory key: ${key}`);
  }

  return join(rootDir, ...parts);
}

function ensureFollowUpJobDirs(rootDir) {
  Object.keys(FOLLOW_UP_JOB_DIRS).forEach((key) => {
    mkdirSync(getFollowUpJobDir(rootDir, key), { recursive: true });
  });
}

function normalizeMaxRounds(maxRounds, { fallback = LEGACY_DEFAULT_MAX_REMEDIATION_ROUNDS } = {}) {
  return Number.isInteger(maxRounds) && maxRounds > 0
    ? maxRounds
    : fallback;
}

function normalizeRiskClass(riskClass, { fallback = null } = {}) {
  const normalized = String(riskClass ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ROUND_BUDGET_BY_RISK_CLASS, normalized)
    ? normalized
    : fallback;
}

function normalizeFollowUpJobRepoPrKey(repo, prNumber) {
  return `${String(repo || '').toLowerCase()}#${prNumber || ''}`;
}

function followUpJobRepoPrKey(job) {
  return normalizeFollowUpJobRepoPrKey(job?.repo, job?.prNumber);
}

function buildRoundBudgetResolution({
  riskClass = DEFAULT_RISK_CLASS,
  roundBudget = ROUND_BUDGET_BY_RISK_CLASS[DEFAULT_RISK_CLASS],
  source = 'default-medium',
} = {}) {
  const normalizedRiskClass = normalizeRiskClass(riskClass, { fallback: DEFAULT_RISK_CLASS });
  const normalizedRoundBudget = normalizeMaxRounds(
    roundBudget,
    { fallback: ROUND_BUDGET_BY_RISK_CLASS[normalizedRiskClass] }
  );

  return {
    riskClass: normalizedRiskClass,
    roundBudget: normalizedRoundBudget,
    source,
  };
}

function shouldLiftPersistedBudgetToPolicyFloor({ riskClass, persistedRoundBudget, policyRoundBudget }) {
  return riskClass === 'medium'
    && persistedRoundBudget === 2
    && policyRoundBudget > persistedRoundBudget;
}

function getProjectsDir(rootDir) {
  const candidates = [
    join(rootDir, 'projects'),
    resolve(rootDir, '..', '..', 'projects'),
  ];

  return candidates.find((candidate) => existsSync(candidate)) || candidates[0];
}

function listLinearMappingPaths(dirPath) {
  if (!existsSync(dirPath)) {
    return [];
  }

  const results = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listLinearMappingPaths(entryPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.linear-mapping.json')) {
      results.push(entryPath);
    }
  }
  return results.sort();
}

function readJsonFileIfPresent(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }

  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function resolveRiskClassForLinearTicket(linearTicketId, { rootDir }) {
  const normalizedTicketId = String(linearTicketId ?? '').trim().toUpperCase();
  if (!normalizedTicketId) {
    return buildRoundBudgetResolution({ source: 'default-medium' });
  }

  const projectsDir = getProjectsDir(rootDir);
  for (const mappingPath of listLinearMappingPaths(projectsDir)) {
    try {
      const mapping = readJsonFileIfPresent(mappingPath);
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
        continue;
      }

      const ticketEntry = Object.entries(mapping).find(([, ticketId]) => (
        String(ticketId ?? '').trim().toUpperCase() === normalizedTicketId
      ));
      if (!ticketEntry) {
        continue;
      }

      const [planTicketId] = ticketEntry;
      const planPath = mappingPath.replace(/\.linear-mapping\.json$/u, '');
      const plan = readJsonFileIfPresent(planPath);
      const planTicket = Array.isArray(plan?.tickets)
        ? plan.tickets.find((ticket) => String(ticket?.id ?? '').trim() === String(planTicketId).trim())
        : null;
      const riskClass = normalizeRiskClass(planTicket?.riskClass);

      if (!riskClass) {
        continue;
      }

      return buildRoundBudgetResolution({
        riskClass,
        roundBudget: ROUND_BUDGET_BY_RISK_CLASS[riskClass],
        source: `plan:${planPath}`,
      });
    } catch {}
  }

  return buildRoundBudgetResolution({ source: normalizedTicketId ? 'default-medium' : 'default-medium' });
}

function resolveRoundBudgetForJob(job, { rootDir, preferPersisted = true } = {}) {
  if (job?.closureHandoff?.reason === 'final-fix-all') {
    return buildRoundBudgetResolution({ riskClass: normalizeRiskClass(job.riskClass) || DEFAULT_RISK_CLASS,
      roundBudget: 1, source: 'final-fix-all' });
  }
  const persistedRiskClass = normalizeRiskClass(job?.riskClass);
  const persistedRoundBudget = Number(
    job?.remediationPlan?.maxRounds
      || job?.recommendedFollowUpAction?.maxRounds
  );
  const riskClass = persistedRiskClass || DEFAULT_RISK_CLASS;
  const policyRoundBudget = ROUND_BUDGET_BY_RISK_CLASS[riskClass];

  // Persisted state is authoritative within a single follow-up job.
  // Fresh jobs normally re-derive the cap from the PR's current
  // riskClass; callers may intentionally pass an elevated prior cap
  // when preserving an in-flight legacy/operator budget is required.
  if (preferPersisted && Number.isInteger(persistedRoundBudget) && persistedRoundBudget > 0) {
    const liftToPolicyFloor = shouldLiftPersistedBudgetToPolicyFloor({
      riskClass,
      persistedRoundBudget,
      policyRoundBudget,
    });
    return buildRoundBudgetResolution({
      riskClass,
      roundBudget: liftToPolicyFloor ? policyRoundBudget : persistedRoundBudget,
      source: liftToPolicyFloor ? 'job-persisted-maxRounds-policy-floor' : 'job-persisted-maxRounds',
    });
  }

  if (persistedRiskClass) {
    return buildRoundBudgetResolution({
      riskClass: persistedRiskClass,
      roundBudget: ROUND_BUDGET_BY_RISK_CLASS[persistedRiskClass],
      source: 'job-risk-class',
    });
  }

  return resolveRiskClassForLinearTicket(job?.linearTicketId, { rootDir });
}

function buildRemediationRoundPlan(maxRounds = DEFAULT_MAX_REMEDIATION_ROUNDS) {
  const normalizedMaxRounds = normalizeMaxRounds(maxRounds);

  return {
    mode: 'bounded-manual-rounds',
    maxRounds: normalizedMaxRounds,
    currentRound: 0,
    rounds: [],
    transientRetries: 0,
    retryHistory: [],
    retryAfter: null,
    stopReason: null,
    stop: null,
    nextAction: {
      type: 'consume-pending-round',
      round: 1,
      operatorVisibility: 'explicit',
    },
  };
}

function buildRecommendedFollowUpAction({ critical, settledClean = false }) {
  return {
    type: 'address-adversarial-review',
    priority: critical ? 'high' : 'normal',
    summary: settledClean
      ? 'Latest adversarial review is settled cleanly; no remediation coding session is required unless an operator explicitly retriggers review.'
      : critical
      ? 'Start a follow-up coding session for this PR immediately and address the blocking review findings first.'
      : 'Start a follow-up coding session for this PR and address the adversarial review findings.',
    executionModel: 'bounded-manual-rounds',
    maxRounds: DEFAULT_MAX_REMEDIATION_ROUNDS,
    futureArchitectureNote: 'Long term this should resume the original build session and preserve original build intent/context instead of spawning a fresh session from a file handoff.',
  };
}

function classifyFollowUpCriticality(reviewBody) {
  const canonicalReviewBody = sanitizeReviewPayloadBestEffort(reviewBody);
  const verdict = normalizeEffectiveReviewVerdict(canonicalReviewBody);
  const statedVerdict = normalizeReviewVerdict(extractReviewVerdict(canonicalReviewBody));
  const blocking = classifyBlockingFindings(canonicalReviewBody, { lastVerdict: verdict });
  const nonBlocking = classifyNonBlockingFindings(canonicalReviewBody, { lastVerdict: verdict });
  const criticalityReason = statedVerdict === 'request-changes'
    ? 'request-changes-verdict'
    : blocking.state !== 'known'
    ? 'blocking-section-unparseable'
    : blocking.count > 0
    ? 'blocking-findings'
    : null;
  return {
    critical: criticalityReason !== null,
    criticalityReason,
    blockingFindingCount: blocking.count,
    blockingFindingState: blocking.state,
    nonBlockingFindingCount: nonBlocking.count,
    nonBlockingFindingState: nonBlocking.state,
    statedVerdict,
    verdict,
  };
}

/**
 * STRICTSETTLED-01: share the daemon findings predicate so a follow-up job
 * only settles when merge authority accepts the same findings. Unknown
 * findings require remediation. Known advisories follow the domain policy.
 *
 * @param {{critical: boolean, verdict: string|null, blockingFindingCount: number,
 *          blockingFindingState: string, nonBlockingFindingCount: number,
 *          nonBlockingFindingState: string}} classification
 * @param {{strictMode?: boolean, strictNonBlockingRemediation?: boolean}} [options]
 */
function isSettledCleanClassification(classification, options = {}) {
  if (classification?.critical !== false) return false;
  if (classification?.verdict !== 'comment-only' && classification?.verdict !== 'approved') {
    return false;
  }
  return isDaemonMergeReviewAllowed(classification, options);
}

function resolveDurableFollowUpClassification(reviewBody, _fallbackCritical, options = {}) {
  if (!String(reviewBody || '').trim()) {
    return {
      critical: true,
      criticalityReason: 'blocking-section-unparseable',
      blockingFindingCount: 0,
      blockingFindingState: 'unknown',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'unknown',
      statedVerdict: null,
      verdict: null,
      settledClean: false,
    };
  }
  const classification = classifyFollowUpCriticality(reviewBody);
  return {
    ...classification,
    settledClean: isSettledCleanClassification(classification, options),
  };
}

function isSettledReviewJob(job, { rootDir, loadPolicyImpl, ...policy } = {}) {
  const nextAction = job?.remediationPlan?.nextAction;
  // An explicit operator retrigger requeues a settled job back to pending
  // with a durable one-shot override. Allow exactly that next claim to
  // proceed even if the stored review body is still Comment-only.
  if (nextAction?.operatorOverride === true) return false;

  // A legacy job can carry the default code-pr ID even when its PR domain is unknown.
  const domainId = job?.domainId === 'code-pr' ? undefined : job?.domainId ?? undefined;
  const classification = classifyFollowUpCriticality(job?.reviewBody);
  return !job?.closureHandoff && isSettledCleanClassification(classification, {
    strictNonBlockingRemediation: policy.strictNonBlockingRemediation
      ?? (rootDir ? resolveMergeAuthorityStrictMode({ rootDir, repo: job?.repo,
        prNumber: job?.prNumber, domainId, loadPolicyImpl }) : false),
  });
}

function isSettledCleanStopCode(code) {
  return SETTLED_CLEAN_STOP_CODES.includes(code);
}

function resolveSettledCleanStopCode(job) {
  const stop = job?.remediationPlan?.stop;
  for (const code of [stop?.code, job?.stopCode]) {
    if (isSettledCleanStopCode(code)) return code;
  }
  for (const reason of [stop?.reason, job?.remediationPlan?.stopReason, job?.stopReason]) {
    const code = SETTLED_CLEAN_STOP_REASON_TO_CODE.get(reason);
    if (code) return code;
  }
  return null;
}

function handleClaimedStopFailure({ pendingPath, inProgressPath, stopCode, err }) {
  console.error(`[follow-up] failed to mark ${stopCode} job stopped`, err);
  if (!existsSync(inProgressPath) || existsSync(pendingPath)) return;

  try {
    renameSync(inProgressPath, pendingPath);
  } catch (restoreErr) {
    console.error(`[follow-up] failed to restore ${stopCode} job to pending`, restoreErr);
  }
}

function buildRemediationReplyArtifact(outputPath) {
  return {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    state: 'awaiting-worker-write',
    path: outputPath ?? null,
  };
}

function buildRemediationReply({
  job,
  outcome = 'completed',
  summary,
  validation = [],
  blockers = [],
  operationalBlockers = [],
  // Per-finding accountability fields. Both default to [] for backward
  // compatibility — older worker replies that predate this schema
  // simply omit them, and the renderer treats an empty array as "no
  // section to print." Workers that DO report per-finding state get
  // structured rendering in the public PR comment so the reader can
  // see, for each blocking issue from the adversarial review, whether
  // it was fixed (`addressed`), deliberately disagreed with
  // (`pushback`), or hard-exited on (`blockers`). All three carry a
  // per-entry `finding` so the next human can map each entry back to
  // the originating review item without guessing.
  addressed = [],
  pushback = [],
  reReviewRequested = false,
  reReviewReason = null,
}) {
  if (!job?.jobId) {
    throw new Error('Cannot build remediation reply without a job record');
  }

  return {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome,
    summary,
    validation,
    addressed,
    pushback,
    blockers,
    operationalBlockers,
    ...((job.simplicityNote ?? extractSimplicityNote(job.reviewBody)) ? { simplicityNoteApplied: false } : {}),
    reReview: {
      requested: Boolean(reReviewRequested),
      reason: reReviewRequested
        ? (reReviewReason || 'Remediation applied and ready for another adversarial review pass.')
        : null,
    },
  };
}

function validateRemediationReply(reply, { expectedJob = null } = {}) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new Error('Remediation reply must be a JSON object');
  }

  if (reply.kind !== REMEDIATION_REPLY_KIND) {
    throw new Error(`Remediation reply kind must be ${REMEDIATION_REPLY_KIND}`);
  }

  if (reply.schemaVersion !== REMEDIATION_REPLY_SCHEMA_VERSION) {
    throw new Error(`Unsupported remediation reply schemaVersion: ${reply.schemaVersion}`);
  }

  if (typeof reply.jobId !== 'string' || !reply.jobId.trim()) {
    throw new Error('Remediation reply jobId is required');
  }

  if (typeof reply.repo !== 'string' || !reply.repo.trim()) {
    throw new Error('Remediation reply repo is required');
  }

  if (!Number.isInteger(reply.prNumber) || reply.prNumber <= 0) {
    throw new Error('Remediation reply prNumber must be a positive integer');
  }

  const validated = validateKernelRemediationReply(reply, {
    expectedJob,
    publicCommentLabel: 'public P' + 'R comment',
  });

  if (expectedJob) {
    if (validated.repo !== expectedJob.repo) {
      throw new Error(`Remediation reply repo mismatch: expected ${expectedJob.repo}, got ${validated.repo}`);
    }

    if (validated.prNumber !== expectedJob.prNumber) {
      throw new Error(`Remediation reply prNumber mismatch: expected ${expectedJob.prNumber}, got ${validated.prNumber}`);
    }
  }

  return validated;
}

function readRemediationReplyArtifact(replyPath, { expectedJob = null } = {}) {
  try {
    return validateRemediationReply(
      JSON.parse(readFileSync(replyPath, 'utf8')),
      { expectedJob }
    );
  } catch (err) {
    const jobContext = expectedJob
      ? ` for job ${expectedJob.jobId} (${expectedJob.repo}#${expectedJob.prNumber})`
      : '';
    throw new Error(
      `Failed to read remediation reply artifact at ${replyPath}${jobContext}: ${err.message}`,
      { cause: err }
    );
  }
}

// Best-effort recovery of renderable fields from a remediation reply
// that did NOT pass strict validation. Returns null when the file
// cannot even be parsed as JSON. When the file IS valid JSON, returns
// only the fields the PR-comment renderer can use, with conservative
// type checks so we don't pass garbage into the comment body. Strict
// validation still gates the state machine — this helper is only for
// salvaging the worker's prose for the operator-facing failure comment
// so a single contract violation doesn't throw away the worker's
// point-by-point response.
function salvagePartialRemediationReply(replyPath) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(replyPath, 'utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
  const partial = {};

  if (isStr(raw.summary)) {
    partial.summary = raw.summary;
  }

  if (Array.isArray(raw.validation)) {
    const v = raw.validation.filter(isStr);
    if (v.length) partial.validation = v;
  }

  if (Array.isArray(raw.addressed)) {
    const a = raw.addressed.filter(
      (e) => e && typeof e === 'object' && !Array.isArray(e) && isStr(e.finding) && isStr(e.action)
    );
    if (a.length) partial.addressed = a;
  }

  if (Array.isArray(raw.pushback)) {
    const p = raw.pushback.filter(
      (e) => e && typeof e === 'object' && !Array.isArray(e) && isStr(e.finding) && isStr(e.reasoning)
    );
    if (p.length) partial.pushback = p;
  }

  if (Array.isArray(raw.nonBlocking)) {
    const nb = raw.nonBlocking.filter(
      (e) => e && typeof e === 'object' && !Array.isArray(e) && isStr(e.finding) && isStr(e.action)
    );
    if (nb.length) partial.nonBlocking = nb;
  }

  if (Array.isArray(raw.blockers)) {
    const b = raw.blockers.filter((e) => {
      if (typeof e === 'string') return e.trim().length > 0;
      if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
      return isStr(e.finding);
    });
    if (b.length) partial.blockers = b;
  }

  if (Array.isArray(raw.operationalBlockers)) {
    const o = raw.operationalBlockers.filter((e) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
      return isStr(e.finding);
    });
    if (o.length) partial.operationalBlockers = o;
  }

  return Object.keys(partial).length ? partial : null;
}

function buildLegacyRemediationPlan(job) {
  const maxRounds = normalizeMaxRounds(
    Number(job?.remediationPlan?.maxRounds)
      || Number(job?.recommendedFollowUpAction?.maxRounds),
    { fallback: LEGACY_DEFAULT_MAX_REMEDIATION_ROUNDS }
  );
  const basePlan = buildRemediationRoundPlan(maxRounds);
  const status = String(job?.status || 'pending');

  if (status === 'pending') {
    return basePlan;
  }

  const round = {
    round: 1,
    state: 'claimed',
  };

  if (job?.claimedAt) {
    round.claimedAt = job.claimedAt;
  }
  if (job?.claimedBy) {
    round.claimedBy = job.claimedBy;
  }
  if (job?.remediationWorker) {
    round.worker = job.remediationWorker;
  }
  if (job?.remediationWorker?.spawnedAt) {
    round.spawnedAt = job.remediationWorker.spawnedAt;
  }

  if (status === 'in_progress') {
    round.state = job?.remediationWorker?.state === 'spawned' ? 'spawned' : 'claimed';
    return {
      ...basePlan,
      currentRound: 1,
      rounds: [round],
      nextAction: {
        type: round.state === 'spawned' ? 'reconcile-worker' : 'worker-spawn',
        round: 1,
        operatorVisibility: 'explicit',
      },
    };
  }

  if (status === 'completed') {
    round.state = 'completed';
    round.finishedAt = job?.completedAt || null;
    round.completion = job?.completion || null;
  } else if (status === 'failed') {
    round.state = 'failed';
    round.finishedAt = job?.failedAt || null;
    round.failure = job?.failure || null;
  } else if (status === 'stopped') {
    round.state = 'stopped';
    round.finishedAt = job?.stoppedAt || null;
  }

  return {
    ...basePlan,
    currentRound: 1,
    rounds: [round],
    stopReason: status === 'stopped' ? job?.remediationPlan?.stopReason || job?.stopReason || null : null,
    stop: status === 'stopped'
      ? buildStopMetadata({
          code: job?.remediationPlan?.stop?.code || 'stopped',
          reason: job?.remediationPlan?.stopReason || job?.stopReason || null,
          stoppedAt: job?.stoppedAt || null,
          sourceStatus: job?.remediationPlan?.stop?.sourceStatus || status,
          currentRound: 1,
          maxRounds,
        })
      : null,
    nextAction: null,
  };
}

function normalizeRound(round, index, fallbackState = 'claimed') {
  const roundNumber = Number(round?.round ?? index + 1);
  return {
    ...round,
    round: roundNumber > 0 ? roundNumber : index + 1,
    state: round?.state || fallbackState,
  };
}

function normalizeRetryHistoryEntry(entry, index) {
  const roundNumber = Number(entry?.round ?? 0);
  return {
    ...entry,
    round: roundNumber > 0 ? roundNumber : index + 1,
    transientRetry: Number.isInteger(Number(entry?.transientRetry)) && Number(entry.transientRetry) > 0
      ? Number(entry.transientRetry)
      : index + 1,
  };
}

function buildStopMetadata({
  code,
  reason,
  stoppedAt,
  stoppedBy = null,
  sourceStatus = null,
  currentRound = null,
  maxRounds = null,
  metadata = null,
}) {
  return {
    ...(metadata && typeof metadata === 'object' ? metadata : {}),
    code: typeof code === 'string' && code.trim() ? code : 'stopped',
    reason: typeof reason === 'string' && reason.trim() ? reason : 'Follow-up remediation stopped.',
    stoppedAt: stoppedAt || null,
    stoppedBy: stoppedBy || null,
    sourceStatus: sourceStatus || null,
    currentRound: Number.isInteger(currentRound) && currentRound > 0 ? currentRound : null,
    maxRounds: Number.isInteger(maxRounds) && maxRounds > 0 ? maxRounds : null,
  };
}

function selectStopCode({ currentRound, maxRounds, requestedStopCode }) {
  if (currentRound >= maxRounds && requestedStopCode !== 'operator-stop') {
    return 'max-rounds-reached';
  }

  return requestedStopCode || 'stopped';
}

function normalizeRemediationPlan(job) {
  if (job?.schemaVersion === FOLLOW_UP_JOB_SCHEMA_VERSION && job?.remediationPlan) {
    const currentRound = Math.max(0, Number(job.remediationPlan.currentRound || 0));
    const maxRounds = normalizeMaxRounds(
      Number(job.remediationPlan.maxRounds || job?.recommendedFollowUpAction?.maxRounds),
      { fallback: LEGACY_DEFAULT_MAX_REMEDIATION_ROUNDS }
    );
    const persistedStopReason = typeof job.remediationPlan.stop?.reason === 'string'
      && job.remediationPlan.stop.reason.trim()
      ? job.remediationPlan.stop.reason
      : job.remediationPlan.stopReason;
    const rounds = Array.isArray(job.remediationPlan.rounds)
      ? job.remediationPlan.rounds.map((round, index) => normalizeRound(round, index))
      : [];
    const retryHistory = Array.isArray(job.remediationPlan.retryHistory)
      ? job.remediationPlan.retryHistory.map((entry, index) => normalizeRetryHistoryEntry(entry, index))
      : [];
    const transientRetries = Number.isInteger(Number(job.remediationPlan.transientRetries))
      && Number(job.remediationPlan.transientRetries) >= 0
      ? Number(job.remediationPlan.transientRetries)
      : retryHistory.length;
    const retryAfter = typeof job.remediationPlan.retryAfter === 'string' && job.remediationPlan.retryAfter.trim()
      ? job.remediationPlan.retryAfter
      : null;

    return {
      ...buildRemediationRoundPlan(
        maxRounds
      ),
      ...job.remediationPlan,
      mode: 'bounded-manual-rounds',
      maxRounds,
      currentRound,
      rounds,
      transientRetries,
      retryHistory,
      retryAfter,
      stop: job.remediationPlan.stop && typeof job.remediationPlan.stop === 'object'
        ? buildStopMetadata({
            code: job.remediationPlan.stop.code,
            reason: persistedStopReason,
            stoppedAt: job.remediationPlan.stop.stoppedAt,
            stoppedBy: job.remediationPlan.stop.stoppedBy,
            sourceStatus: job.remediationPlan.stop.sourceStatus,
            currentRound,
            maxRounds,
          })
        : null,
    };
  }

  return buildLegacyRemediationPlan(job);
}

function normalizeFollowUpJob(job) {
  if (!job || typeof job !== 'object') {
    return job;
  }

  const remediationPlan = normalizeRemediationPlan(job);
  const persistedRemediationReply = job?.remediationReply;
  const normalizedRemediationReplyPath = typeof persistedRemediationReply?.path === 'string'
    && persistedRemediationReply.path.trim()
    ? persistedRemediationReply.path
    : null;
  const normalizedRiskClass = normalizeRiskClass(job?.riskClass);
  const classification = resolveDurableFollowUpClassification(job?.reviewBody, job?.critical);
  const recommendedFollowUpAction = buildRecommendedFollowUpAction({
    critical: classification.critical,
    settledClean: classification.settledClean,
  });
  const subjectIdentity = buildCodePrSubjectIdentity({
    repo: job?.repo,
    prNumber: job?.prNumber,
    revisionRef: job?.revisionRef || null,
  });
  return {
    ...job,
    schemaVersion: FOLLOW_UP_JOB_SCHEMA_VERSION,
    domainId: job?.domainId || subjectIdentity.domainId,
    subjectExternalId: job?.subjectExternalId || subjectIdentity.subjectExternalId,
    revisionRef: job?.revisionRef || subjectIdentity.revisionRef,
    riskClass: normalizedRiskClass,
    critical: classification.critical,
    simplicityNote: job?.simplicityNote ?? extractSimplicityNote(job?.reviewBody),
    recommendedFollowUpAction: {
      ...recommendedFollowUpAction,
      ...(job.recommendedFollowUpAction || {}),
      priority: recommendedFollowUpAction.priority,
      summary: recommendedFollowUpAction.summary,
      executionModel: 'bounded-manual-rounds',
      maxRounds: remediationPlan.maxRounds,
    },
    remediationReply: {
      ...buildRemediationReplyArtifact(null),
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      state: typeof persistedRemediationReply?.state === 'string' && persistedRemediationReply.state.trim()
        ? persistedRemediationReply.state
        : 'awaiting-worker-write',
      path: normalizedRemediationReplyPath,
    },
    remediationPlan,
  };
}

function readFollowUpJob(jobPath) {
  return normalizeFollowUpJob(JSON.parse(readFileSync(jobPath, 'utf8')));
}

function readFollowUpJobIfPresent(jobPath) {
  try {
    return readFollowUpJob(jobPath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function movePendingFollowUpJobForClaim(rootDir, pendingPath, inProgressPath, pendingJob) {
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    const current = readFollowUpJobIfPresent(pendingPath);
    if (!isDeepStrictEqual(current, pendingJob) || existsSync(inProgressPath)) return false;
    // Give each handoff a fresh inode and stale-sweep deadline. The pending
    // payload stays intact so a crash here does not charge a round.
    delete pendingJob.preparedFallbackRequeue;
    writeFollowUpJob(pendingPath, pendingJob);
    try {
      renameSync(pendingPath, inProgressPath);
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    return statSync(inProgressPath, { bigint: true });
  });
}

function mutatePendingClaim(rootDir, jobPath, claim, action) {
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    const current = statSync(jobPath, { bigint: true, throwIfNoEntry: false });
    if (!current || current.dev !== claim.dev || current.ino !== claim.ino
      || current.ctimeNs !== claim.ctimeNs) return null;
    if (removeClaimWithTerminalReceipt(rootDir, jobPath, readFollowUpJob(jobPath))) return null;
    return action();
  });
}

function sameFollowUpGeneration(left, right) {
  if (!left || !right || left.jobId !== right.jobId || left.repo !== right.repo
    || left.prNumber !== right.prNumber) return false;
  if (left.generationId || right.generationId) {
    return Boolean(left.generationId) && left.generationId === right.generationId;
  }
  // Legacy filenames were derived from timestamps, which reviews can share.
  return left.revisionRef === right.revisionRef && left.reviewBody === right.reviewBody;
}

// Call under the queue lock before restoring or updating an active copy.
function removeClaimWithTerminalReceipt(rootDir, jobPath, job) {
  if (!job?.jobId) return false;
  const name = basename(jobPath);
  const live = ['completed', 'failed', 'stopped'].map(status =>
    [status, join(getFollowUpJobDir(rootDir, status), name)]);
  const matches = ([status, path]) => {
    const receipt = readFollowUpJobIfPresent(path);
    return receipt?.status === status && sameFollowUpGeneration(receipt, job);
  };
  if (!live.some(matches)
    && !listArchivedStoppedJobPathsForId(rootDir, job.jobId).some(path => matches(['stopped', path]))) return false;
  rmSync(jobPath, { force: true });
  return true;
}

function recoverInterruptedPendingClaim({ rootDir, jobPath, nowMs, thresholdMs }) {
  const pendingPath = join(getFollowUpJobDir(rootDir, 'pending'), basename(jobPath));
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    const job = readFollowUpJobIfPresent(jobPath);
    if (job?.status !== 'pending' || removeClaimWithTerminalReceipt(rootDir, jobPath, job)
      || existsSync(pendingPath)) return false;
    // A marked hold was persisted after giving up the claim. All other
    // pending records may still be undergoing claim finalization.
    if (job.preparedFallbackRequeue !== true && nowMs - statSync(jobPath).mtimeMs <= thresholdMs) return false;
    renameSync(jobPath, pendingPath);
    return true;
  });
}

function listPendingFollowUpJobPaths(rootDir) {
  const pendingDir = getFollowUpJobDir(rootDir, 'pending');
  if (!existsSync(pendingDir)) return [];

  return readdirSync(pendingDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(pendingDir, name));
}

function parseIsoTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function computeTransientRetryBackoffMs(transientRetryCount) {
  const exponent = Math.max(0, Number(transientRetryCount || 1) - 1);
  return Math.min(
    DEFAULT_TRANSIENT_RETRY_BACKOFF_MS * (2 ** exponent),
    MAX_TRANSIENT_RETRY_BACKOFF_MS
  );
}

function listInProgressFollowUpJobPaths(rootDir) {
  const inProgressDir = getFollowUpJobDir(rootDir, 'inProgress');
  if (!existsSync(inProgressDir)) return [];

  return readdirSync(inProgressDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(inProgressDir, name));
}

function listPendingFollowUpJobs(rootDir) {
  return listPendingFollowUpJobPaths(rootDir).map((jobPath) => ({
    job: readFollowUpJob(jobPath),
    jobPath,
  }));
}

function listInProgressFollowUpJobs(rootDir) {
  return listInProgressFollowUpJobPaths(rootDir).map((jobPath) => ({
    job: readFollowUpJob(jobPath),
    jobPath,
  }));
}

function findInProgressFollowUpJobByLaunchRequestId(rootDir, launchRequestId) {
  const lrq = String(launchRequestId || '').trim();
  if (!lrq) return null;
  for (const entry of listInProgressFollowUpJobs(rootDir)) {
    const workerLrq = String(entry.job?.remediationWorker?.launchRequestId || '').trim();
    if (workerLrq === lrq) return entry;
  }
  return null;
}

// Filename narrowing requires both repo and prNumber; partial or omitted filters
// read the whole bucket. Callers must still check each parsed job's identity.
function listFollowUpJobsInDir(rootDir, key, { repo, prNumber, caseInsensitiveRepo = false } = {}) {
  const dir = getFollowUpJobDir(rootDir, key);
  if (!existsSync(dir)) return [];
  const matches = followUpJobFileFilter({ rootDir, repo, prNumber, caseInsensitiveRepo });

  const jobs = [];
  for (const name of readdirSync(dir)
    .filter(matches)
    .sort()) {
    const jobPath = join(dir, name);
    try {
      jobs.push({
        job: readFollowUpJob(jobPath),
        jobPath,
      });
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return jobs;
}

function relatedJobEntryNames(entryNames, jobFileName) {
  return entryNames
    .filter((entry) => entry === jobFileName || entry.startsWith(`${jobFileName}.`))
    .sort();
}

function archiveAnomalyPath(rootDir, nowMs, sourceName, attempt = 0) {
  const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
  const safeName = sourceName.replace(/[^A-Za-z0-9_.-]/gu, '_');
  return join(
    rootDir,
    ...ARCHIVE_ANOMALY_DIR,
    `${new Date(nowMs).toISOString().replace(/[:.]/gu, '-')}-${safeName}${suffix}.json`
  );
}

function writeArchiveAnomaly(rootDir, nowMs, anomaly) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const targetPath = archiveAnomalyPath(rootDir, nowMs, anomaly.name, attempt);
    mkdirSync(dirname(targetPath), { recursive: true });
    try {
      writeFileAtomic(targetPath, `${JSON.stringify(anomaly, null, 2)}\n`, {
        mode: 0o640,
        overwrite: false,
      });
      return targetPath;
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error(`could not allocate archive anomaly path for ${anomaly.name}`);
}

function sameFileBytes(leftPath, rightPath) {
  return readFileSync(leftPath).equals(readFileSync(rightPath));
}

function stoppedAgeMs(job, st, nowMs) {
  const stoppedAtMs = typeof job?.stoppedAt === 'string' ? Date.parse(job.stoppedAt) : NaN;
  return Number.isFinite(stoppedAtMs) ? nowMs - stoppedAtMs : nowMs - st.mtimeMs;
}

function archiveStoppedFollowUpJobs(options = {}) {
  return withFollowUpJobLock(join(options.rootDir, 'data', 'follow-up-jobs'), () => archiveStoppedFollowUpJobsLocked(options));
}

function archiveStoppedFollowUpJobsLocked({
  rootDir,
  nowMs = Date.now(),
  ttlMs = 24 * 60 * 60 * 1000,
} = {}) {
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  if (!existsSync(stoppedDir)) {
    return { scanned: 0, archived: 0, skipped: 0, collisions: 0, archivedPaths: [], anomalyPaths: [] };
  }

  let scanned = 0;
  let archived = 0;
  let skipped = 0;
  let collisions = 0;
  const archivedPaths = [];
  const anomalyPaths = [];

  const stoppedEntries = readdirSync(stoppedDir).sort();
  for (const name of stoppedEntries.filter((entry) => entry.endsWith('.json'))) {
    scanned += 1;
    const sourcePath = join(stoppedDir, name);
    if (!existsSync(sourcePath)) {
      skipped += 1;
      continue;
    }
    const st = statSync(sourcePath);

    let job = null;
    try {
      job = readFollowUpJob(sourcePath);
    } catch {}
    if (stoppedAgeMs(job, st, nowMs) < ttlMs) {
      skipped += 1;
      continue;
    }
    const archiveTimestamp = job?.stoppedAt || new Date(st.mtimeMs).toISOString();
    const archiveMonth = (
      typeof archiveTimestamp === 'string'
        && /^\d{4}-(0[1-9]|1[0-2])-\d{2}T/u.test(archiveTimestamp)
        && Number.isFinite(Date.parse(archiveTimestamp))
    )
      ? archiveTimestamp.slice(0, 7)
      : new Date(nowMs).toISOString().slice(0, 7);
    const archiveDir = join(getFollowUpJobDir(rootDir, 'stoppedArchived'), archiveMonth);
    mkdirSync(archiveDir, { recursive: true });

    const targetPath = join(archiveDir, name);
    const relatedNames = relatedJobEntryNames(stoppedEntries, name);
    if (existsSync(targetPath)) {
      const related = [];
      let hasDivergentCollision = false;
      for (const entryName of relatedNames) {
        const entrySourcePath = join(stoppedDir, entryName);
        const entryTargetPath = join(archiveDir, entryName);
        if (!existsSync(entrySourcePath)) continue;
        if (existsSync(entryTargetPath)) {
          const bytesMatch = sameFileBytes(entrySourcePath, entryTargetPath);
          hasDivergentCollision ||= !bytesMatch;
          related.push({
            sourcePath: entrySourcePath,
            targetPath: entryTargetPath,
            action: bytesMatch ? 'duplicate-target' : 'left-in-stopped',
            bytesMatch,
          });
        } else {
          related.push({
            sourcePath: entrySourcePath,
            targetPath: entryTargetPath,
            action: 'move-sidecar',
            bytesMatch: null,
          });
        }
      }

      if (!hasDivergentCollision) {
        for (const item of related) {
          if (item.action === 'duplicate-target') {
            rmSync(item.sourcePath, { force: true });
            item.action = 'removed-identical-source';
          } else if (item.action === 'move-sidecar') {
            mkdirSync(dirname(item.targetPath), { recursive: true });
            renameSync(item.sourcePath, item.targetPath);
            item.action = 'moved';
          }
        }
      }

      collisions += 1;
      anomalyPaths.push(writeArchiveAnomaly(rootDir, nowMs, {
        ts: new Date(nowMs).toISOString(),
        type: hasDivergentCollision ? 'stopped-archive-collision' : 'stopped-archive-duplicate',
        name,
        sourcePath,
        targetPath,
        archiveDir,
        action: hasDivergentCollision ? 'left-source-in-stopped' : 'deduplicated-identical-source',
        related,
      }));
      continue;
    }

    for (const entryName of relatedNames) {
      const sourceEntryPath = join(stoppedDir, entryName);
      if (!existsSync(sourceEntryPath)) {
        continue;
      }
      const targetEntryPath = join(archiveDir, entryName);
      if (existsSync(targetEntryPath)) {
        const bytesMatch = sameFileBytes(sourceEntryPath, targetEntryPath);
        if (bytesMatch) {
          rmSync(sourceEntryPath, { force: true });
          collisions += 1;
          anomalyPaths.push(writeArchiveAnomaly(rootDir, nowMs, {
            ts: new Date(nowMs).toISOString(),
            type: 'stopped-archive-duplicate',
            name: entryName,
            sourcePath: sourceEntryPath,
            targetPath: targetEntryPath,
            archiveDir,
            action: 'removed-identical-source',
            related: [{
              sourcePath: sourceEntryPath,
              targetPath: targetEntryPath,
              action: 'removed-identical-source',
              bytesMatch: true,
            }],
          }));
          continue;
        }
        collisions += 1;
        anomalyPaths.push(writeArchiveAnomaly(rootDir, nowMs, {
          ts: new Date(nowMs).toISOString(),
          type: 'stopped-archive-collision',
          name: entryName,
          sourcePath: sourceEntryPath,
          targetPath: targetEntryPath,
          archiveDir,
          action: 'left-source-in-stopped',
          related: [{
            sourcePath: sourceEntryPath,
            targetPath: targetEntryPath,
            action: 'left-in-stopped',
            bytesMatch: false,
          }],
        }));
      } else {
        renameSync(sourceEntryPath, targetEntryPath);
      }
    }
    if (relatedNames.every((entryName) => !existsSync(join(stoppedDir, entryName)))) {
      archived += 1;
      archivedPaths.push(targetPath);
    }
  }

  return { scanned, archived, skipped, collisions, archivedPaths, anomalyPaths };
}

function terminalFollowUpJobTimestamp(job) {
  let latestTimestamp = null;
  let latestTimestampMs = NaN;
  for (const timestamp of [job?.completedAt, job?.failedAt, job?.stoppedAt]) {
    if (!timestamp) continue;
    const timestampMs = Date.parse(timestamp);
    if (
      Number.isFinite(timestampMs)
      && (!Number.isFinite(latestTimestampMs) || timestampMs > latestTimestampMs)
    ) {
      latestTimestamp = timestamp;
      latestTimestampMs = timestampMs;
    }
  }
  return latestTimestamp;
}

function listArchivedStoppedJobPathsForId(rootDir, jobId) {
  const archivedRoot = getFollowUpJobDir(rootDir, 'stoppedArchived');
  if (!existsSync(archivedRoot)) return [];

  const relativeJobName = `${jobId}.json`;
  const jobPaths = [];
  for (const entry of readdirSync(archivedRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidatePath = join(archivedRoot, entry.name, relativeJobName);
    if (existsSync(candidatePath)) {
      jobPaths.push(candidatePath);
    }
  }
  return jobPaths.sort();
}

function readTerminalWorkspaceJobForId(
  rootDir,
  jobId,
  {
    readFollowUpJobImpl = readFollowUpJob,
    logErrorImpl = console.error,
  } = {},
) {
  // Active ledger ownership wins over stale terminal duplicates.
  for (const key of ['pending', 'inProgress']) {
    if (existsSync(join(getFollowUpJobDir(rootDir, key), `${jobId}.json`))) {
      return { terminalJob: null, unreadableJobRecords: 0, activeJob: true };
    }
  }
  const candidatePaths = [];
  for (const key of ['completed', 'failed', 'stopped']) {
    const candidatePath = join(getFollowUpJobDir(rootDir, key), `${jobId}.json`);
    if (existsSync(candidatePath)) {
      candidatePaths.push(candidatePath);
    }
  }
  candidatePaths.push(...listArchivedStoppedJobPathsForId(rootDir, jobId));
  const seenCandidatePaths = new Set();
  const orderedCandidatePaths = [];
  for (const candidatePath of candidatePaths) {
    if (seenCandidatePaths.has(candidatePath)) continue;
    seenCandidatePaths.add(candidatePath);
    orderedCandidatePaths.push(candidatePath);
  }

  let unreadableJobRecords = 0;
  let terminalJob = null;
  for (const jobPath of orderedCandidatePaths) {
    let job;
    try {
      job = readFollowUpJobImpl(jobPath);
    } catch (err) {
      unreadableJobRecords += 1;
      logErrorImpl(
        `[follow-up-jobs] Skipping unreadable terminal workspace job record ${jobPath}: ` +
          `${err?.message || err}`,
      );
      continue;
    }
    if (!job?.jobId || !['completed', 'failed', 'stopped'].includes(job.status)) {
      continue;
    }

    const terminalTimestamp = terminalFollowUpJobTimestamp(job);
    const terminalTimestampMs = terminalTimestamp ? Date.parse(terminalTimestamp) : NaN;
    const existingTimestamp = terminalFollowUpJobTimestamp(terminalJob);
    const existingTimestampMs = existingTimestamp ? Date.parse(existingTimestamp) : NaN;
    if (
      !terminalJob ||
      (
        Number.isFinite(terminalTimestampMs) &&
        (!Number.isFinite(existingTimestampMs) || terminalTimestampMs > existingTimestampMs)
      )
    ) {
      terminalJob = job;
    }
  }

  return { terminalJob, unreadableJobRecords, activeJob: false };
}

function runtimeUsername(env = process.env) {
  const envUser = String(env.LOGNAME || env.USER || '').trim();
  if (envUser) return envUser;
  try {
    return userInfo().username;
  } catch {
    return 'unknown';
  }
}

function workspaceReapStatSnapshot(workspacePath) {
  try {
    return { stat: statSync(workspacePath), error: null };
  } catch (err) {
    return { stat: null, error: err };
  }
}

function workspaceReapErrorDetails(workspacePath, err, env = process.env, workspaceSnapshot = null) {
  if (err?.code !== 'EACCES' && err?.code !== 'EPERM') {
    return `${err?.code ? `${err.code}: ` : ''}${err?.message || err}`;
  }

  const hqRoot = String(env.HQ_ROOT || '').trim() || '(unset)';
  const runtimeUser = runtimeUsername(env);
  let ownershipHint = '';
  const workspaceStat = workspaceSnapshot?.stat || null;
  if (workspaceStat) {
    if (typeof process.getuid === 'function') {
      const runtimeUid = process.getuid();
      if (Number.isInteger(workspaceStat.uid) && workspaceStat.uid !== runtimeUid) {
        ownershipHint = ` workspace uid=${workspaceStat.uid} differs from runtime uid=${runtimeUid}.`;
      }
    }
  }

  return (
    `${err.code}: ${err?.message || err}. ` +
    `While running as ${runtimeUser} with HQ_ROOT=${hqRoot}, the daemon could not reap ${workspacePath}.` +
    `${ownershipHint}`
  );
}

function workspaceReapPermissionAnomaly(
  rootDir,
  nowMs,
  workspacePath,
  err,
  env = process.env,
  workspaceSnapshot = null,
) {
  const runtimeUid = typeof process.getuid === 'function' ? process.getuid() : null;
  const hqRoot = String(env.HQ_ROOT || '').trim() || '(unset)';
  const runtimeUser = runtimeUsername(env);
  const anomaly = {
    ts: new Date(nowMs).toISOString(),
    type: 'terminal-workspace-reap-permission-denied',
    name: basename(workspacePath),
    workspacePath,
    hqRoot,
    runtime: {
      user: runtimeUser,
      uid: runtimeUid,
    },
    error: {
      code: err?.code || null,
      message: err?.message || String(err),
    },
    action: 'left-workspace-in-place',
  };

  if (workspaceSnapshot?.stat) {
    const workspaceStat = workspaceSnapshot.stat;
    anomaly.workspace = {
      uid: workspaceStat.uid,
      gid: workspaceStat.gid,
      mode: `0${(workspaceStat.mode & 0o777).toString(8)}`,
      runtimeUidMatchesOwner: (
        Number.isInteger(runtimeUid)
          && Number.isInteger(workspaceStat.uid)
          ? workspaceStat.uid === runtimeUid
          : null
      ),
    };
  } else if (workspaceSnapshot?.error) {
    const statErr = workspaceSnapshot.error;
    anomaly.workspace = {
      statError: {
        code: statErr?.code || null,
        message: statErr?.message || String(statErr),
      },
    };
  } else {
    anomaly.workspace = null;
  }

  return anomaly;
}

// A synchronous `rmSync` of a follow-up workspace (a full checkout, often with
// node_modules) took ~4 min each on a loaded host on 2026-09-27, and this step
// runs inside the follow-up daemon tick: `reap-workspaces` held ticks for
// 10-16 min, so remediation slots freed mid-tick sat idle until the next
// `consume`. Removal renames the workspace into a sibling trash directory;
// a detached deleter handles recursive removal off the daemon tick.
const DEFAULT_WORKSPACE_REAP_BUDGET_MS = 30_000;
const WORKSPACE_REAP_BUDGET_MS_ENV = 'ADVERSARIAL_FOLLOW_UP_WORKSPACE_REAP_BUDGET_MS';

function resolveWorkspaceReapBudgetMs(env = process.env) {
  const parsed = Number(env?.[WORKSPACE_REAP_BUDGET_MS_ENV]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_WORKSPACE_REAP_BUDGET_MS;
}

function reapTerminalFollowUpWorkspaces({
  rootDir,
  workspaceRootDir,
  nowMs = Date.now(),
  ttlMs = getConfig('retention.ephemeral.follow_up_workspaces_keep_hours', 72) * 60 * 60 * 1000,
  readFollowUpJobImpl = readFollowUpJob,
  rmSyncImpl = rmSync,
  renameSyncImpl = renameSync,
  launchTrashDeleterImpl = launchWorkspaceTrashDeleter,
  clockImpl = Date.now,
  logErrorImpl = console.error,
  env = process.env,
  budgetMs = resolveWorkspaceReapBudgetMs(env),
  workspaceDecisionImpl = null,
} = {}) {
  if (!workspaceRootDir || !existsSync(workspaceRootDir)) {
    return {
      scanned: 0,
      reaped: 0,
      skipped: 0,
      errors: 0,
      missingTerminalJob: 0,
      missingTerminalTimestamp: 0,
      recentTerminalJob: 0,
      unreadableJobRecords: 0,
      deferredForBudget: 0,
      deferredForLock: 0,
      missingTerminalTimestampPaths: [],
      reapedPaths: [],
      anomalyPaths: [],
    };
  }

  let scanned = 0;
  let reaped = 0;
  let skipped = 0;
  let errors = 0;
  let missingTerminalJob = 0;
  let missingTerminalTimestamp = 0;
  let recentTerminalJob = 0;
  let unreadableJobRecords = 0;
  const missingTerminalTimestampPaths = [];
  const reapedPaths = [];
  const anomalyPaths = [];
  let deferredForBudget = 0;
  let deferredForLock = 0;
  let trashDir = null;
  const inRootTrashDir = join(workspaceRootDir, '.reap-trash');
  let loggedInRootFallback = false;
  const logInRootFallback = (reason) => {
    if (loggedInRootFallback) return;
    loggedInRootFallback = true;
    logErrorImpl(`[follow-up-jobs] Using in-root trash ${inRootTrashDir}: ${reason}`);
  };
  const startedMs = clockImpl();

  for (const entry of readdirSync(workspaceRootDir, { withFileTypes: true })) {
    // The in-root trash is an active fallback and may contain pending batches.
    if (!entry.isDirectory() || entry.name === '.reap-trash') continue;
    scanned += 1;
    const workspacePath = join(workspaceRootDir, entry.name);
    let lockAcquired = false;
    try {
      // Lock each ownership check + rename, not the full pass or trash launch.
      withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
        lockAcquired = true;
        const lookup = readTerminalWorkspaceJobForId(rootDir, entry.name.replace(/\.resume-backup-\d+-\d+$/, ''), {
          readFollowUpJobImpl,
          logErrorImpl,
        });
        unreadableJobRecords += lookup.unreadableJobRecords;
        if (lookup.activeJob) {
          skipped += 1;
          return;
        }
        // Lifecycle/orphan decisions widen eligibility; failures must never
        // disable the established offline terminal-record + TTL path.
        let decision;
        try { decision = workspaceDecisionImpl?.(workspacePath, lookup); }
        catch (err) {
          logErrorImpl(`[follow-up-jobs] Workspace eligibility probe failed ${workspacePath}: ${err?.message || err}; using terminal TTL rule`);
        }
        if (decision?.veto) { skipped += 1; return; }
        const { terminalJob } = lookup;
        if (terminalJob?.unpublishedWork?.commitSha) { skipped += 1; return; }
        if (!terminalJob && !decision?.reap) {
          skipped += 1;
          missingTerminalJob += 1;
          return;
        }

        const terminalAt = terminalFollowUpJobTimestamp(terminalJob);
        const terminalAtMs = terminalAt ? Date.parse(terminalAt) : NaN;
        if (!Number.isFinite(terminalAtMs) && !decision?.reap) {
          skipped += 1;
          missingTerminalTimestamp += 1;
          if (missingTerminalTimestampPaths.length < 5) {
            missingTerminalTimestampPaths.push(workspacePath);
          }
          logErrorImpl(
            `[follow-up-jobs] Skipping terminal workspace ${workspacePath}: ` +
              `job ${terminalJob.jobId} is terminal but has no parseable completedAt/failedAt/stoppedAt timestamp`,
          );
          return;
        }

        if ((nowMs - terminalAtMs) < ttlMs && !decision?.reap) {
          skipped += 1;
          recentTerminalJob += 1;
          return;
        }

        if (clockImpl() - startedMs > budgetMs) {
          skipped += 1;
          deferredForBudget += 1;
          return;
        }
        if (rmSyncImpl !== rmSync) {
          rmSyncImpl(workspacePath, { recursive: true, force: true });
        } else {
          let destination = trashDir;
          if (!destination) {
            try { destination = ensureWorkspaceTrashDir(workspaceRootDir); }
            catch (trashErr) {
              logInRootFallback(`sibling trash creation failed (${trashErr?.code || trashErr?.message || trashErr})`);
              destination = inRootTrashDir;
              mkdirSync(destination, { recursive: true });
            }
          }
          try {
            renameSyncImpl(workspacePath, join(destination, `${entry.name}-${randomUUID()}`));
          } catch (renameErr) {
            if (renameErr?.code !== 'EXDEV') throw renameErr;
            logInRootFallback('sibling trash rename failed (EXDEV)');
            destination = inRootTrashDir;
            mkdirSync(destination, { recursive: true });
            renameSyncImpl(workspacePath, join(destination, `${entry.name}-${randomUUID()}`));
          }
          trashDir = destination;
        }
        reaped += 1;
        reapedPaths.push(workspacePath);
      });
    } catch (err) {
      if (!lockAcquired && (err?.code === 'EAGAIN' || err?.code === 'EWOULDBLOCK')) {
        skipped += 1;
        deferredForLock += 1;
        logErrorImpl(`[follow-up-jobs] Deferring workspace ${workspacePath}: writer lock busy`);
        continue;
      }
      errors += 1;
      const permissionError = err?.code === 'EACCES' || err?.code === 'EPERM';
      const workspaceSnapshot = permissionError ? workspaceReapStatSnapshot(workspacePath) : null;
      logErrorImpl(
        `[follow-up-jobs] Failed to reap terminal workspace ${workspacePath}: ` +
          `${workspaceReapErrorDetails(workspacePath, err, env, workspaceSnapshot)}`,
      );
      if (permissionError) {
        try {
          anomalyPaths.push(writeArchiveAnomaly(
            rootDir,
            nowMs,
            workspaceReapPermissionAnomaly(rootDir, nowMs, workspacePath, err, env, workspaceSnapshot),
          ));
        } catch (anomalyErr) {
          logErrorImpl(
            `[follow-up-jobs] Failed to record terminal workspace reap anomaly ${workspacePath}: ` +
              `${anomalyErr?.message || anomalyErr}`,
          );
        }
      }
      continue;
    }
  }

  for (const pendingTrashDir of new Set([trashDir, workspaceTrashDir(workspaceRootDir), inRootTrashDir])) {
    if (!pendingTrashDir || !existsSync(pendingTrashDir)) continue;
    try { launchTrashDeleterImpl({ trashDir: pendingTrashDir, rootDir, workspaceRootDir }); }
    catch (err) { logErrorImpl(`[follow-up-jobs] Failed to launch workspace trash deleter: ${err?.message || err}`); }
  }

  return {
    scanned,
    reaped,
    skipped,
    errors,
    missingTerminalJob,
    missingTerminalTimestamp,
    recentTerminalJob,
    unreadableJobRecords,
    deferredForBudget,
    deferredForLock,
    missingTerminalTimestampPaths,
    reapedPaths,
    anomalyPaths,
  };
}

// Per-PR remediation ledger summary. The bounded loop's "round number"
// must be derived from the durable follow-up-jobs ledger (the only
// counter that actually advances when remediation work completes), not
// from `reviewed_prs.review_attempts` (which also increments on
// transient post / OAuth / reviewer-crash failures and would silently
// trip the lenient final-round threshold on infrastructure flakiness).
//
// `currentRound` on terminal jobs is *cumulative* for the PR: each new
// follow-up job is seeded from the PR's prior accumulated count
// (`buildFollowUpJob` -> `priorCompletedRounds`), and `claimNext...`
// then increments it by exactly one. The PR-wide consumed-round count
// is therefore `max(currentRound)` across terminal jobs, NOT the sum.
// Summing would double-count: 3 sequential remediation cycles produce
// terminal `currentRound` stamps of 1, 2, 3 — a sum of 6 would
// prematurely trip `max-rounds-reached` at round 2 on a 3-round cap,
// and at round 3 on the legacy 6-round cap.
//
// `latestMaxRounds` is read from the most-recent job (by terminal /
// claim / create timestamp). Jobs created with the legacy 6-round cap
// must continue to use 6 as their bound — this is what the reviewer's
// blocking issue #2 calls out: do not substitute the global default.
//
// Pending and in-progress jobs are intentionally excluded from
// `completedRoundsForPR`: pending hasn't consumed a round yet, and
// in-progress is mid-flight (the round it's running has not yet
// produced a terminal outcome the gate can react to).
//
// Resilience: a single corrupt or unreadable JSON file in any of the
// scanned directories must NOT silently zero out the directory's
// contribution to the ledger for unrelated PRs. Errors are caught
// per-file (logged + skipped), not per-directory.
function summarizePRRemediationLedger(rootDir, { domainId = 'code-pr', repo, prNumber }, { refundsOnly = false, hqRoot } = {}) {
  const targetDomainId = String(domainId || 'code-pr');
  const targetRepo = String(repo ?? '');
  const targetPr = Number(prNumber);
  if (!targetRepo || !Number.isFinite(targetPr)) {
    return { completedRoundsForPR: 0, consecutiveNonBlockingRounds: 0, latestMaxRounds: null, latestJobId: null };
  }
  const matches = followUpJobFileFilter({ rootDir, repo: targetRepo, prNumber: targetPr });
  // REVIEWROUNDLEDGER-01: follow-up rounds of a job still queued or running
  // are not settled yet; the round ledger excludes them like the legacy scan.
  const activeJobIds = new Set();

  let completedRoundsForPR = 0;
  const infrastructureRefunds = new Set();
  const publishedRounds = new Set();
  const completedRoundTimestamps = [];
  const completedRoundTriggers = [];
  const completedRemediationRevisionRefs = new Set();
  const commentOnlyFinalRoundRevisionRefs = new Set();
  const commentOnlyFinalRoundPushedHeads = [];
  const recordInfrastructureHistory = (job) => {
    for (const retry of job.remediationPlan?.retryHistory || []) {
      if (retry.retryMetadata?.code === 'infrastructure-refund') {
        infrastructureRefunds.add(`${job.jobId}:${retry.requeuedAt}:${retry.round}`);
      }
    }
    if (refundsOnly) return;
    for (const round of job.remediationPlan?.rounds || []) {
      if (round.publishedHeadSha && round.publishedHeadSha !== round.startHeadSha) {
        publishedRounds.add(`${job.jobId}:${round.round}`);
      }
    }
  };
  let latestJob = null;
  let latestTimestamp = '';
  // SINGLEREVIEW-01: single-review stops created at or before the PR's latest
  // void no longer spend budget (see `voidSingleReviewCredit`).
  const singleReviewVoidedAt = refundsOnly ? null : readSingleReviewVoid(rootDir, {
    domainId: targetDomainId, repo: targetRepo, prNumber: targetPr,
  })?.voidedAt || null;
  const singleReviewStopJobIds = [];
  // A single-review stop is counted from stopped/ and, after the 24h archive
  // sweep, from stopped-archived/ — the sweep must not hand an open PR its
  // spent budget back. Keyed by jobId so a mid-move copy counts once.
  const countedSingleReviewStops = new Set();
  const countSingleReviewStop = (job) => {
    if (!isSingleReviewStop(job)) return;
    // A stop created at or before a recorded void counts for nothing: a later
    // head outgrew the super-small lane and got its budget back.
    if (singleReviewVoidedAt && String(job?.createdAt || '') <= singleReviewVoidedAt) return;
    const key = job?.jobId || null;
    if (key && countedSingleReviewStops.has(key)) return;
    if (key) {
      countedSingleReviewStops.add(key);
      singleReviewStopJobIds.push(key);
    }
    const cur = Number(job?.remediationPlan?.currentRound || 0);
    const terminalAt = job?.stoppedAt || null;
    if (Number.isFinite(cur) && cur > 0 && terminalAt) completedRoundTimestamps.push({ round: cur, terminalAt });
    if (Number.isFinite(cur) && cur > completedRoundsForPR) completedRoundsForPR = cur;
  };
  // COMMENTCLOSE-01: a final round is final whatever directory it lands in.
  // A stopped final round that pushed still owns its pushed head, so the
  // re-review suppression and the closer hand-off read it from every terminal
  // directory, not only `completed/`, and from the stopped-job archive.
  const recordCommentOnlyFinalRound = (job, status) => {
    job = withCommentOnlyRecovery(rootDir, job);
    if (job.finalRound !== 'comment-only' || job.reReview?.suppressed !== 'comment-only-final-round' ||
        !String(job.revisionRef || '').trim()) return;
    commentOnlyFinalRoundRevisionRefs.add(String(job.revisionRef).trim());
    if (/^[0-9a-f]{40}$/iu.test(String(job.completion?.workerPushedHeadSha || ''))) {
      commentOnlyFinalRoundPushedHeads.push({
        reviewedHead: String(job.revisionRef).trim(),
        workerPushedHeadSha: job.completion.workerPushedHeadSha,
        completedAt: job.completedAt || job.stoppedAt || job.failedAt || null,
        status,
        pushProof: job.completion?.workerPushProof?.method || null,
      });
    }
  };

  const allKeys = ['pending', 'inProgress', 'completed', 'failed', 'stopped'];
  const terminalKeys = new Set(['completed', 'failed', 'stopped']);

  for (const key of allKeys) {
    const dir = getFollowUpJobDir(rootDir, key);
    if (!existsSync(dir)) continue;

    let names;
    try {
      names = readdirSync(dir).filter((name) => name.endsWith('.json')
        && matches(name));
    } catch (err) {
      console.error(
        `[follow-up-jobs] Failed to list ${key} directory while summarizing ` +
          `PR ledger for ${targetRepo}#${targetPr}: ${err?.message || err}`,
      );
      continue;
    }

    for (const name of names) {
      const jobPath = join(dir, name);
      let job;
      let rawJob;
      try {
        rawJob = JSON.parse(readFileSync(jobPath, 'utf8'));
        job = normalizeFollowUpJob(rawJob);
      } catch (err) {
        // Per-file fail-soft: a single bad JSON record cannot remove
        // history for unrelated PRs in the same directory. Logging
        // the bad path keeps the failure visible to operators.
        console.error(
          `[follow-up-jobs] Skipping unreadable ledger record ${jobPath} ` +
            `while summarizing PR ledger for ${targetRepo}#${targetPr}: ` +
            `${err?.message || err}`,
        );
        continue;
      }
      if (!job) continue;
      if (String(job.domainId || 'code-pr') !== targetDomainId) continue;
      if (job.repo !== targetRepo) continue;
      if (Number(job.prNumber) !== targetPr) continue;

      recordInfrastructureHistory(job);
      if (refundsOnly) continue;
      if (!terminalKeys.has(key) && job.jobId) activeJobIds.add(job.jobId);
      if (terminalKeys.has(key)) recordCommentOnlyFinalRound(rawJob, key);

      if (terminalKeys.has(key)) {
        // `claimNextFollowUpJob` increments `currentRound` on claim,
        // before consume-time pre-spawn gates (lifecycle, round-budget,
        // OAuth pre-flight, workspace prep) run. When one of those gates
        // refuses, the terminal record carries the bumped count even
        // though no remediation worker ever started. The intended tag for
        // that path is `remediationWorker.state === 'never-spawned'`, but
        // we also treat missing/null/malformed `remediationWorker` payloads
        // as never-spawned here so a pre-spawn stop that forgot to stamp
        // the tag does not permanently burn PR-wide budget. The tradeoff is
        // that a corrupted real worker payload can overstate remaining
        // budget, so unexpected non-object shapes are logged for operators.
        const remediationWorker = job?.remediationWorker;
        const hasObjectWorkerShape = (
          remediationWorker != null
          && typeof remediationWorker === 'object'
          && !Array.isArray(remediationWorker)
        );
        if (remediationWorker != null && !hasObjectWorkerShape) {
          console.warn(
            `[follow-up-jobs] Treating malformed remediationWorker as never-spawned ` +
              `while summarizing PR ledger for ${targetRepo}#${targetPr} from ${jobPath}`,
          );
        }
        const neverSpawned = (
          remediationWorker == null
          || !hasObjectWorkerShape
          || remediationWorker.state === 'never-spawned'
        );
        // SINGLEREVIEW-01: a super-small PR's one review spent the whole tier
        // budget without spawning a worker, so its stop counts as the seeded
        // `currentRound` (= maxRounds) completed rounds. Without this the
        // terminal Hammer's "remediator had a turn" check reads 0 and parks
        // the PR, and a later author push re-arms a full budget. It is not a
        // remediation of the reviewed head, so no trigger or revision ref.
        if (neverSpawned) countSingleReviewStop(job);
        if (!neverSpawned) {
          const cur = Number(job?.remediationPlan?.currentRound || 0);
          const terminalAt = job?.completedAt || job?.failedAt || job?.stoppedAt || null;
          if (Number.isFinite(cur) && cur >= 0 && terminalAt) {
            completedRoundTimestamps.push({ round: cur, terminalAt });
            if (cur > 0) {
              completedRoundTriggers.push({ round: cur, terminalAt, nonBlockingOnly: job.nonBlockingOnly === true,
                jobId: job.jobId || jobPath });
            }
            const revisionRef = String(job?.revisionRef || '').trim();
            if (revisionRef) completedRemediationRevisionRefs.add(revisionRef);
          }
          if (Number.isFinite(cur) && cur > completedRoundsForPR) {
            completedRoundsForPR = cur;
          }
        }
      }

      const ts = job?.completedAt
        || job?.failedAt
        || job?.stoppedAt
        || job?.claimedAt
        || job?.createdAt
        || '';
      if (ts > latestTimestamp) {
        latestTimestamp = ts;
        latestJob = job;
      }
    }
  }

  // The archive sweep moves a job's bytes unchanged; round counting never read
  // the archive, so only the final-round authority and single-review stops
  // (SINGLEREVIEW-01, which spend the tier budget) are taken from it.
  for (const job of scanArchivedStoppedFollowUpJobs(rootDir, targetRepo, targetPr)) {
    if (String(job.domainId || 'code-pr') !== targetDomainId) continue;
    recordInfrastructureHistory(job);
    if (refundsOnly) continue;
    recordCommentOnlyFinalRound(job, 'stopped-archived');
    const worker = job?.remediationWorker;
    const neverSpawned = worker == null || typeof worker !== 'object' || Array.isArray(worker)
      || worker.state === 'never-spawned';
    if (neverSpawned) countSingleReviewStop(job);
  }

  const latestMaxRoundsRaw = Number(latestJob?.remediationPlan?.maxRounds);
  // REVIEWROUNDLEDGER-01: one entry per (job, round). Keying by the round
  // number alone collapsed separate jobs that carried the same number.
  const latestTriggerByRound = new Map();
  for (const entry of completedRoundTriggers) {
    const key = `${entry.jobId}:${entry.round}`;
    const prior = latestTriggerByRound.get(key);
    if (!prior || entry.terminalAt > prior.terminalAt) latestTriggerByRound.set(key, entry);
  }
  const orderedTriggers = [...latestTriggerByRound.values()]
    .sort((a, b) => String(a.terminalAt).localeCompare(String(b.terminalAt)) || a.round - b.round);
  let consecutiveNonBlockingRounds = 0;
  for (const entry of orderedTriggers) {
    consecutiveNonBlockingRounds = entry.nonBlockingOnly ? consecutiveNonBlockingRounds + 1 : 0;
  }
  const latestMaxRounds = Number.isFinite(latestMaxRoundsRaw) && latestMaxRoundsRaw > 0
    ? latestMaxRoundsRaw
    : null;

  // PMO-A1 / Track A: callers (watcher's pre-spawn rereview gate)
  // need to know the PR's last-recorded riskClass to decide whether
  // the round budget has been exhausted at the riskClass tier.
  // `latestRiskClass` falls back to DEFAULT_RISK_CLASS when no job
  // records a riskClass (legacy or spec-less PRs).
  const latestRiskClass = normalizeRiskClass(latestJob?.riskClass) || DEFAULT_RISK_CLASS;

  // REVIEWROUNDLEDGER-01: the per-PR round ledger is written by every producer
  // (follow-up spawns, hammer dispatches, HQ PR-updates, operator retriggers).
  // The job-derived count stays a floor, so a PR whose rounds predate the
  // ledger keeps its spent budget; the ledger can only raise the count.
  const prRoundLedger = refundsOnly ? null : summarizePrRoundLedger(rootDir, {
    domainId: targetDomainId, repo: targetRepo, prNumber: targetPr,
  }, { excludeJobIds: activeJobIds, budget: ROUND_BUDGET_BY_RISK_CLASS[latestRiskClass] ?? null, hqRoot });
  if (prRoundLedger) {
    // Follow-up rounds already carry their terminal timestamps above; only
    // rounds from other producers add a budget-reached timestamp.
    for (const stamp of prRoundLedger.remediationRoundTimestamps) {
      if (!isFollowUpRoundKind(stamp.kind) && stamp.recordedAt) {
        completedRoundTimestamps.push({ round: stamp.round, terminalAt: stamp.recordedAt });
      }
    }
    completedRoundsForPR = Math.max(completedRoundsForPR, prRoundLedger.remediationRoundsUsed);
  }

  return {
    completedRoundsForPR,
    unpublishedCloserTerminals: prRoundLedger?.unpublishedCloserTerminals || 0,
    infrastructureRefundsForPR: infrastructureRefunds.size,
    publishedRoundsForPR: publishedRounds.size,
    consecutiveNonBlockingRounds,
    latestMaxRounds,
    latestRiskClass,
    latestJobId: latestJob?.jobId || null,
    // Consumers can identify events relative to budget exhaustion without
    // comparing reviewer counts to author-remediation counts.
    completedRoundTimestamps,
    // Terminal Hammer may only become first-class owner of reviewer findings
    // after a remediation worker completed against the exact reviewed head.
    completedRemediationRevisionRefs: Array.from(completedRemediationRevisionRefs).sort(),
    commentOnlyFinalRoundRevisionRefs: Array.from(commentOnlyFinalRoundRevisionRefs).sort(),
    commentOnlyFinalRoundPushedHeads,
    // SINGLEREVIEW-01: unvoided single-review stops still spending budget.
    singleReviewStopJobIds,
    singleReviewVoidedAt,
    // REVIEWROUNDLEDGER-01: present only once a producer has written the PR's ledger.
    ...(prRoundLedger && (prRoundLedger.remediationRoundsUsed || prRoundLedger.reviewPasses
      || Object.keys(prRoundLedger.byKind).length) ? { prRoundLedger } : {}),
  };
}

// SINGLEREVIEW-01 — the per-PR single-review void marker.
//
// The super-small classifier only sees the PR's first diff. A later push that
// grows the PR into a never-qualifies surface (gate-keeper, auth, migrations,
// workflows, …) must not inherit the spent budget, or splitting a change —
// open small, push the sensitive part — would bypass the operator's list. A
// separate marker, rather than rewriting the stopped job, keeps this off the
// claim's pending→in-progress rename path; the ledger compares it against each
// single-review stop's `createdAt`, so a later single-review job still counts.
function singleReviewVoidPath(rootDir, { domainId = 'code-pr', repo, prNumber }) {
  return join(
    rootDir, 'data', 'follow-up-jobs', 'single-review-voids',
    `${sanitizeRepo(String(domainId || 'code-pr'))}--${sanitizeRepo(repo)}-pr-${Number(prNumber)}.json`,
  );
}

function readSingleReviewVoid(rootDir, { domainId = 'code-pr', repo, prNumber }) {
  const path = singleReviewVoidPath(rootDir, { domainId, repo, prNumber });
  if (!existsSync(path)) return null;
  try {
    const record = JSON.parse(readFileSync(path, 'utf8'));
    return typeof record?.voidedAt === 'string' && record.voidedAt ? record : null;
  } catch (err) {
    console.warn(`[follow-up-jobs] Ignoring unreadable single-review void ${path}: ${err?.message || err}`);
    return null;
  }
}

/**
 * Give a PR its tier budget back when a later head no longer qualifies as
 * super-small. No-op (`voided: false`) when the ledger holds no unvoided
 * single-review stop. Returns the post-void completed-round count so the
 * caller can re-stage the review it is about to run.
 */
function voidSingleReviewCredit({
  rootDir,
  domainId = 'code-pr',
  repo,
  prNumber,
  headSha = null,
  reasons = [],
  voidedAt = new Date().toISOString(),
} = {}) {
  const before = summarizePRRemediationLedger(rootDir, { domainId, repo, prNumber });
  if (!before.singleReviewStopJobIds?.length) {
    return { voided: false, completedRoundsForPR: before.completedRoundsForPR };
  }
  const path = singleReviewVoidPath(rootDir, { domainId, repo, prNumber });
  const prior = readSingleReviewVoid(rootDir, { domainId, repo, prNumber });
  const entry = {
    voidedAt,
    headSha: headSha || null,
    reasons: (reasons || []).map((reason) => reason?.code).filter(Boolean),
    jobIds: before.singleReviewStopJobIds,
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify({
    domainId: String(domainId || 'code-pr'),
    repo,
    prNumber: Number(prNumber),
    voidedAt,
    history: [...(Array.isArray(prior?.history) ? prior.history : []), entry].slice(-10),
  }, null, 2)}\n`);
  const after = summarizePRRemediationLedger(rootDir, { domainId, repo, prNumber });
  return {
    voided: true,
    jobIds: entry.jobIds,
    previousCompletedRounds: before.completedRoundsForPR,
    completedRoundsForPR: after.completedRoundsForPR,
  };
}

function sanitizeTimestamp(timestamp) {
  return String(timestamp ?? '').replace(/[:.]/g, '-');
}

function extractReviewSummary(reviewBody) {
  const text = String(reviewBody ?? '').trim();
  if (!text) return 'No review summary captured.';

  const match = text.match(/(?:^|\n)##\s+Summary\s*\n([\s\S]*?)(?=\n##\s+|$)/i);
  if (match?.[1]?.trim()) {
    return match[1].trim();
  }

  return text.slice(0, 1000);
}

function getCurrentRound(job) {
  const roundNumber = Number(job?.remediationPlan?.currentRound || 0);
  if (roundNumber <= 0) return null;
  return job?.remediationPlan?.rounds?.find((round) => round.round === roundNumber) || null;
}

function updateCurrentRound(job, updater) {
  const currentRound = getCurrentRound(job);
  if (!currentRound) {
    throw new Error(`Follow-up job ${job?.jobId || '<unknown>'} has no active remediation round`);
  }

  return {
    ...job,
    remediationPlan: {
      ...job.remediationPlan,
      rounds: job.remediationPlan.rounds.map((round) => (
        round.round === currentRound.round ? updater(round) : round
      )),
    },
  };
}

function moveFollowUpJob(rootDir, jobPath, targetKey, nextJob) {
  ensureFollowUpJobDirs(rootDir);
  const targetPath = join(getFollowUpJobDir(rootDir, targetKey), basename(jobPath));
  writeFollowUpJob(jobPath, nextJob);
  if (targetPath !== jobPath) {
    renameSync(jobPath, targetPath);
  }
  return { job: nextJob, jobPath: targetPath };
}

function moveTerminalJobRecord({
  rootDir,
  jobPath,
  destinationKey,
  buildNextJob,
}) {
  ensureFollowUpJobDirs(rootDir);

  const terminalPath = join(getFollowUpJobDir(rootDir, destinationKey), basename(jobPath));
  const readDestination = (source) => {
    const existing = readFollowUpJob(terminalPath);
    if (existing.status !== destinationKey || (source && (existing.jobId !== source.jobId
      || existing.repo !== source.repo || existing.prNumber !== source.prNumber))) {
      throw new Error(`Conflicting follow-up job at terminal destination ${terminalPath}`);
    }
    return { job: existing, jobPath: terminalPath, alreadyTerminal: true };
  };

  let currentJob;
  try {
    currentJob = readFollowUpJob(jobPath);
  } catch (err) {
    if (err?.code === 'ENOENT' && existsSync(terminalPath)) {
      return readDestination();
    }
    throw err;
  }

  if (resolve(terminalPath) === resolve(jobPath)) {
    return { job: currentJob, jobPath: terminalPath, alreadyTerminal: true };
  }
  if (existsSync(terminalPath)) {
    const completed = readDestination(currentJob);
    rmSync(jobPath, { force: true });
    return completed;
  }

  const nextJob = buildNextJob(currentJob);

  try {
    writeFileAtomic(terminalPath, `${JSON.stringify(nextJob, null, 2)}\n`, { overwrite: false });
  } catch (err) {
    if (err?.code === 'EEXIST' && existsSync(terminalPath)) {
      const completed = readDestination(currentJob);
      rmSync(jobPath, { force: true });
      return completed;
    }
    throw err;
  }

  try {
    rmSync(jobPath, { force: true });
  } catch (err) {
    rmSync(terminalPath, { force: true });
    throw err;
  }

  return { job: nextJob, jobPath: terminalPath, alreadyTerminal: false };
}

function buildFollowUpJob({
  repo,
  prNumber,
  domainId,
  baseBranch = 'main',
  branch = null,
  revisionRef = null,
  reviewerModel,
  reviewerRole = legacyFollowUpReviewerRole(reviewerModel),
  builderTag = null,
  linearTicketId = null,
  reviewBody,
  reviewPostedAt,
  verdictMode = 'enforce',
  critical,
  maxRemediationRounds = DEFAULT_MAX_REMEDIATION_ROUNDS,
  // Number of remediation rounds this PR has already completed across
  // earlier follow-up jobs. The auto-flow creates one new follow-up job
  // per adversarial review pass, so the bounded cap must be enforced
  // PR-wide, not per-job. Seeding `currentRound` with the PR's prior
  // count means `claimNextFollowUpJob`'s `currentRound >= maxRounds`
  // guard naturally stops the job after the PR exhausts its budget,
  // even though each individual job is freshly created.
  priorCompletedRounds = 0,
  // riskClass tier (low/medium/high/critical) carried from the linked
  // spec/plan. `createFollowUpJob` calls `resolveRoundBudgetForJob`
  // with this value to derive `remediationPlan.maxRounds` — the
  // pr-merge-orchestration spec's risk-tiered budget. Null for jobs
  // built without a spec linkage; falls back to DEFAULT_RISK_CLASS.
  riskClass = null,
  closureHandoff = null,
}) {
  if (String(verdictMode || 'enforce') !== 'enforce') {
    throw new Error('advisory-only reviews must not create follow-up remediation jobs');
  }

  const createdAt = reviewPostedAt || new Date().toISOString();
  const jobId = `${sanitizeRepo(repo)}-pr-${prNumber}-${sanitizeTimestamp(createdAt)}`;
  const subjectIdentity = buildCodePrSubjectIdentity({ repo, prNumber, revisionRef, domainId });
  const basePlan = buildRemediationRoundPlan(maxRemediationRounds);
  const seededRounds = Number.isFinite(Number(priorCompletedRounds)) && priorCompletedRounds > 0
    ? Math.floor(Number(priorCompletedRounds))
    : 0;
  const remediationPlan = {
    ...basePlan,
    currentRound: seededRounds,
    nextAction: {
      ...basePlan.nextAction,
      round: seededRounds + 1,
    },
  };
  const classification = resolveDurableFollowUpClassification(reviewBody, critical);
  const nonBlockingOnly = classification.blockingFindingState === 'known'
    && classification.blockingFindingCount === 0
    && classification.nonBlockingFindingState === 'known'
    && classification.nonBlockingFindingCount > 0
    && classification.critical === false;

  return {
    schemaVersion: FOLLOW_UP_JOB_SCHEMA_VERSION,
    kind: 'adversarial-review-follow-up',
    status: 'pending',
    jobId,
    createdAt,
    trigger: {
      type: closureHandoff?.reason === 'final-fix-all' ? 'final-round-review'
        : closureHandoff ? 'closer-terminal-audit' : 'github-review-posted',
      postedAt: createdAt,
    },
    repo,
    prNumber,
    baseBranch: String(baseBranch || 'main'),
    branch: branch || null,
    domainId: subjectIdentity.domainId,
    subjectExternalId: subjectIdentity.subjectExternalId,
    revisionRef: subjectIdentity.revisionRef,
    linearTicketId,
    riskClass: normalizeRiskClass(riskClass),
    reviewerModel,
    ...(reviewerRole !== undefined && { reviewerRole }),
    // Durable record of the original PR title tag so remediation routing
    // does not have to reverse-map from reviewerModel. Reverse-mapping is
    // ambiguous because both [claude-code] and [clio-agent] PRs carry
    // reviewerModel='codex'. Persisting the tag at creation time keeps the
    // builder→remediator routing deterministic.
    builderTag: builderTag || null,
    ...(closureHandoff ? { closureHandoff } : {}),
    critical: classification.critical,
    nonBlockingOnly,
    reviewSummary: extractReviewSummary(reviewBody),
    simplicityNote: extractSimplicityNote(reviewBody),
    reviewBody,
    // Advisory-only reviews short-circuit before job creation; persisted jobs
    // are always enforcement carriers. Keep the field explicit for consumers
    // that read historical schemas, but do not imply advisory jobs exist.
    verdict_mode: 'enforce',
    recommendedFollowUpAction: {
      ...buildRecommendedFollowUpAction({
        critical: classification.critical,
        settledClean: classification.settledClean,
      }),
      maxRounds: remediationPlan.maxRounds,
    },
    remediationReply: buildRemediationReplyArtifact(null),
    remediationPlan,
    sessionHandoff: {
      originalBuildSessionId: null,
      resumePreferred: true,
      resumeAvailable: false,
    },
  };
}

// SINGLEREVIEW-01: only an applied decision marks a job; anything else is a
// normal-rounds job and carries no record.
const SINGLE_REVIEW_STOP_REASON = 'single-review: super-small PR; the first review was the final round';

function normalizeSingleReviewRecord(singleReview) {
  if (!singleReview || singleReview.applied !== true) return null;
  return {
    applied: true,
    basis: typeof singleReview.basis === 'string' ? singleReview.basis : null,
    stats: singleReview.stats && typeof singleReview.stats === 'object' ? singleReview.stats : null,
    reason: SINGLE_REVIEW_STOP_REASON,
  };
}

function isSingleReviewJob(job) {
  return job?.singleReview?.applied === true;
}

function isSingleReviewStop(job) {
  const stop = job?.remediationPlan?.stop;
  return isSingleReviewJob(job)
    && job?.status === 'stopped'
    && stop?.code === 'max-rounds-reached'
    && typeof stop.reason === 'string'
    && stop.reason.startsWith('single-review:');
}

function createFollowUpJob({ rootDir, readPRHeadImpl, loadPolicyImpl, skipSettledAdvisories = false, ...jobInput }) {
  const domainId = readMergeAuthorityDomain({ rootDir, repo: jobInput.repo, prNumber: jobInput.prNumber });
  const baseJob = buildFollowUpJob({ ...jobInput, domainId: jobInput.domainId ?? domainId });
  const settledClean = isSettledReviewJob(baseJob, { rootDir, loadPolicyImpl });
  // COMMENTCLOSE-01: the reviewer and the reviewer-pass reaper can both queue a
  // follow-up for the same posted review; only the first creates a job. A
  // caller that meets an in-flight creation waits for it (see the claim module).
  const reviewClaim = claimFollowUpForReview(rootDir, baseJob);
  if (reviewClaim.duplicateOf) {
    console.warn(
      `[follow-up-jobs] Follow-up for ${baseJob.repo}#${baseJob.prNumber}@${String(baseJob.revisionRef).slice(0, 12)} ` +
        `already queued for this review (${reviewClaim.duplicateOf.jobId}, ${reviewClaim.duplicateOf.status}); not creating a duplicate`,
    );
    return { job: null, jobPath: null, duplicateOf: reviewClaim.duplicateOf };
  }
  try {
    if (skipSettledAdvisories && baseJob.nonBlockingOnly && settledClean) {
      recordReviewPassRound(rootDir, baseJob);
      return { settledClean };
    }
    // Clean reviews never publish remediation, so branch evidence cannot hold settlement.
    const job = settledClean ? baseJob : resolveFollowUpBranch(baseJob, { readPRHeadImpl });
    const created = writeNewFollowUpJob(rootDir, job, jobInput, { loadPolicyImpl });
    recordReviewPassRound(rootDir, created.job);
    return created;
  } finally {
    reviewClaim.release();
  }
}

function writeNewFollowUpJob(rootDir, baseJob, jobInput, { loadPolicyImpl } = {}) {
  const priorNonBlockingRounds = baseJob.nonBlockingOnly && baseJob.closureHandoff?.reason !== 'final-fix-all'
    ? summarizePRRemediationLedger(rootDir, baseJob).consecutiveNonBlockingRounds
    : 0;
  const configuredNonBlockingMax = baseJob.nonBlockingOnly
    ? loadRoleConfig({ contextKey: 'roles.adversarial.remediation.non_blocking.max_rounds' })
      .get('roles.adversarial.remediation.non_blocking.max_rounds', 1)
    : 1;
  const nonBlockingMaxRounds = Number.isInteger(configuredNonBlockingMax) && configuredNonBlockingMax > 0
    ? configuredNonBlockingMax : 1;
  const { riskClass, roundBudget } = resolveRoundBudgetForJob(baseJob, {
    rootDir,
    preferPersisted: Number.isInteger(jobInput.maxRemediationRounds) && jobInput.maxRemediationRounds > 0,
  });
  // Preserve the `currentRound` seeded from `priorCompletedRounds` in
  // `buildFollowUpJob` — that's how the PR-wide bounded cap is
  // enforced across multiple follow-up jobs. Only `maxRounds` is
  // overridden by the riskClass-derived budget; the seeded round
  // count and the empty `rounds` history stay as `buildFollowUpJob`
  // wrote them.
  //
  // SINGLEREVIEW-01: a super-small PR's one review was its final round, so the
  // job is born with the tier budget spent — `currentRound = maxRounds`. The
  // claim guard then stops it `max-rounds-reached`, the same state every
  // budget-exhausted PR reaches, and the ROUNDCAP hammer handoff takes it from
  // there. No second counter: the bound is still the tier budget.
  //
  // RDXCOMMENTONLY-02: not where merge authority is disabled for the repository:
  // no hammer follows, so the job keeps its seeded round and takes the normal
  // automatic remediation round (still one review pass, no re-review).
  const singleReview = normalizeSingleReviewRecord(jobInput.singleReview);
  const bornExhausted = singleReview && !isMergeDisabledForJobRepository({
    rootDir, repo: baseJob.repo, prNumber: baseJob.prNumber,
    domainId: baseJob.domainId ?? undefined, loadPolicyImpl,
  });
  const seededRound = Number(baseJob.remediationPlan?.currentRound || 0);
  const currentRound = bornExhausted ? Math.max(seededRound, roundBudget) : seededRound;
  const resolvedJob = {
    ...baseJob,
    generationId: randomUUID(),
    ...(baseJob.nonBlockingOnly ? {
      nonBlockingRoundsBefore: priorNonBlockingRounds,
      nonBlockingMaxRounds,
    } : {}),
    ...(singleReview ? { singleReview } : {}),
    riskClass,
    recommendedFollowUpAction: {
      ...baseJob.recommendedFollowUpAction,
      maxRounds: roundBudget,
    },
    remediationPlan: {
      ...baseJob.remediationPlan,
      maxRounds: roundBudget,
      ...(bornExhausted ? {
        currentRound,
        nextAction: { ...baseJob.remediationPlan?.nextAction, round: currentRound + 1 },
      } : {}),
    },
  };
  const queueDir = getFollowUpJobDir(rootDir, 'pending');

  mkdirSync(queueDir, { recursive: true });

  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
      const job = attempt === 0
        ? resolvedJob
        : {
            ...resolvedJob,
            jobId: `${resolvedJob.jobId}-${attempt + 1}`,
          };
      const name = `${job.jobId}.json`;
      if (['pending', 'inProgress', 'completed', 'failed', 'stopped'].some(status =>
        existsSync(join(getFollowUpJobDir(rootDir, status), name)))
        || listArchivedStoppedJobPathsForId(rootDir, job.jobId).length) continue;
      const jobPath = join(queueDir, name);

      try {
        writeFileAtomic(jobPath, `${JSON.stringify(job, null, 2)}\n`, { overwrite: false });
        return { job, jobPath };
      } catch (err) {
        if (err?.code === 'EEXIST') continue;
        throw err;
      }
    }

    throw new Error(`Unable to create unique follow-up job file for ${resolvedJob.jobId} after ${MAX_CREATE_ATTEMPTS} attempts`);
  });
}

function latestRetryHistoryEntry(job) {
  const history = Array.isArray(job?.remediationPlan?.retryHistory)
    ? job.remediationPlan.retryHistory
    : [];
  return history.length ? history[history.length - 1] : null;
}

function isQuotaExhaustedRetryHold(job) {
  const latestRetry = latestRetryHistoryEntry(job);
  if (latestRetry) {
    return latestRetry?.retryMetadata?.code === 'quota-exhausted';
  }
  return job?.remediationPlan?.lastRetryMetadata?.code === 'quota-exhausted';
}

function quotaHoldHarness(job) {
  return quotaHoldTarget(job).harness;
}

function clampQuotaRetryAfter({ retryAfterMs, requeuedAtMs }) {
  if (!Number.isFinite(retryAfterMs)) return null;
  const ceilingBaseMs = Number.isFinite(requeuedAtMs) ? requeuedAtMs : Date.now();
  return Math.min(retryAfterMs, ceilingBaseMs + MAX_QUOTA_HOLD_WINDOW_MS);
}

function recordQuotaHoldRevalidationError({
  pendingPath,
  pendingJob,
  claimedAt,
  error,
}) {
  const updatedJob = {
    ...pendingJob,
    remediationPlan: {
      ...(pendingJob?.remediationPlan || buildRemediationRoundPlan()),
      quotaHoldRevalidatedErroredAt: claimedAt,
      quotaHoldRevalidationError: error?.message || String(error),
    },
  };
  writeFollowUpJob(pendingPath, updatedJob);
  return { cleared: false, job: updatedJob };
}

function maybeRevalidateQuotaHold({
  rootDir,
  pendingPath,
  pendingJob,
  claimedAt,
  claimedAtMs,
  quotaHoldRevalidator,
} = {}) {
  if (!isQuotaExhaustedRetryHold(pendingJob) || typeof quotaHoldRevalidator !== 'function') {
    return { cleared: false, job: pendingJob };
  }
  const holdTarget = quotaHoldTarget(pendingJob);
  let decision;
  try {
    decision = quotaHoldRevalidator({
      job: pendingJob,
      jobPath: pendingPath,
      harness: holdTarget.harness,
      model: holdTarget.model,
      now: claimedAt,
      nowMs: claimedAtMs,
    });
  } catch (error) {
    decision = { state: 'error', error };
  }
  // The probe can outlive cancellation, a claim, or replacement of the hold.
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    if (!isDeepStrictEqual(readFollowUpJobIfPresent(pendingPath), pendingJob)) return { stale: true };
    return applyQuotaHoldRevalidation({ pendingPath, pendingJob, claimedAt, claimedAtMs, holdTarget, decision });
  });
}

function applyQuotaHoldRevalidation({ pendingPath, pendingJob, claimedAt, claimedAtMs, holdTarget, decision }) {
  if (decision?.state === 'error') {
    return recordQuotaHoldRevalidationError({
      pendingPath,
      pendingJob,
      claimedAt,
      error: decision.error || 'quota revalidation failed',
    });
  }
  if (decision?.available !== true) {
    return { cleared: false, job: pendingJob };
  }
  // REMFALLBACK-01: a no-respawn hold (the claim already found the class capped
  // with no fallback) clears early only on a good probe newer than the hold.
  // Otherwise the next claim would re-resolve to the same hold, every tick.
  const goodAtMs = parseIsoTimestamp(decision.lastGoodAt);
  const heldAtMs = parseIsoTimestamp(holdTarget.requeuedAt);
  if (holdTarget.noRespawn && !(goodAtMs !== null && heldAtMs !== null && goodAtMs > heldAtMs)) {
    return { cleared: false, job: pendingJob };
  }
  const updatedJob = {
    ...pendingJob,
    remediationPlan: {
      ...(pendingJob?.remediationPlan || buildRemediationRoundPlan()),
      retryAfter: new Date(claimedAtMs).toISOString(),
      quotaHoldRevalidatedClearedAt: claimedAt,
      quotaHoldRevalidation: {
        harness: quotaHoldHarness(pendingJob),
        source: decision.source || 'live-quota',
        state: decision.state || 'available',
        checkedAt: decision.checkedAt || claimedAt,
      },
    },
  };
  writeFollowUpJob(pendingPath, updatedJob);
  return { cleared: true, job: updatedJob };
}

function heldCloserForJob(rootDir, job, now, reconciliation = { probed: new Set(), options: {} }) {
  if (!job?.repo || !Number.isInteger(Number(job?.prNumber))) return false;
  let held;
  try { held = findLiveAmaCloserLease(rootDir, { repo: job.repo, prNumber: job.prNumber }); }
  catch (err) {
    console.warn(`[follow-up] unreadable closer lease for ${job.repo}#${job.prNumber}: ${err?.message || err}`);
    return false;
  }
  if (!held) return false;
  // Ownership is per PR. A rekeyed closer can legitimately have a different
  // head from the remediation job it blocks.
  if (held.lease.status === 'dispatched') {
    const probeKey = `${job.repo}#${job.prNumber}:${held.lease.lrqId}`;
    if (!reconciliation.probed.has(probeKey)) {
      reconciliation.probed.add(probeKey);
      if (reconcileAmaCloserLease({ ...reconciliation.options, rootDir,
        repo: job.repo, prNumber: Number(job.prNumber), now })) return false;
    }
    const dispatch = readAmaCloserDispatchRecord(rootDir, {
      repo: job.repo, prNumber: job.prNumber, headSha: held.lease.rekeyedFromHeadSha || held.headSha,
    });
    if (dispatch && isActiveAmaCloserDispatchRecord(dispatch, { now })) return true;
  }
  return isHeldAmaCloserLease(rootDir, {
    repo: job.repo, prNumber: job.prNumber, headSha: held.headSha,
  }, { now });
}

function claimNextFollowUpJob({
  rootDir,
  loadPolicyImpl,
  workerType = 'codex-remediation',
  claimedAt = new Date().toISOString(),
  launcherPid = process.pid,
  markStoppedImpl = markFollowUpJobStopped,
  returnStopped = false,
  excludedRepoPrKeys = new Set(),
  onExcludedRepoPrKey = null,
  delayedPendingPaths = null,
  onDelayedPendingJob = null,
  quotaHoldRevalidator = null,
  closerReconciliationOptions = {},
  readPRHeadImpl,
  // REMEDIATIONOWNER-01: sync claim-time decision built by the consumer from
  // HQ live-owner lookups. `lookup` returns without claiming so the caller can
  // read HQ asynchronously and retry; `defer` skips this pending job.
  livePrOwnerDecision = null,
  pendingAfter = null,
} = {}) {
  const reconciliation = { probed: new Set(), options: closerReconciliationOptions };
  ensureFollowUpJobDirs(rootDir);
  const normalizedExcludedRepoPrKeys = new Set(
    Array.from(excludedRepoPrKeys || [], (key) => String(key || '').toLowerCase())
  );

  const pendingPaths = listPendingFollowUpJobPaths(rootDir);
  const start = pendingAfter ? pendingPaths.findIndex(p => basename(p) > pendingAfter) : -1;
  const orderedPaths = start > 0 ? [...pendingPaths.slice(start), ...pendingPaths.slice(0, start)] : pendingPaths;
  for (const pendingPath of orderedPaths) {
    if (delayedPendingPaths?.has?.(pendingPath)) continue;

    let pendingJob = null;
    try {
      pendingJob = readFollowUpJob(pendingPath);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }

    const retryAfterMs = parseIsoTimestamp(pendingJob?.remediationPlan?.retryAfter);
    const claimedAtMs = parseIsoTimestamp(claimedAt);
    if (retryAfterMs !== null && claimedAtMs !== null && retryAfterMs > claimedAtMs) {
      const revalidation = maybeRevalidateQuotaHold({
        rootDir,
        pendingPath,
        pendingJob,
        claimedAt,
        claimedAtMs,
        quotaHoldRevalidator,
      });
      if (revalidation.stale) continue;
      if (revalidation.cleared) {
        pendingJob = revalidation.job;
      } else {
        delayedPendingPaths?.add?.(pendingPath);
        onDelayedPendingJob?.(pendingPath, revalidation.job || pendingJob);
        continue;
      }
    }

    if (normalizedExcludedRepoPrKeys.size) {
      const repoPrKey = followUpJobRepoPrKey(pendingJob);
      if (normalizedExcludedRepoPrKeys.has(repoPrKey)) {
        onExcludedRepoPrKey?.(pendingPath, repoPrKey, pendingJob);
        continue;
      }
    }

    if (heldCloserForJob(rootDir, pendingJob, claimedAt, reconciliation)) {
      delayedPendingPaths?.add?.(pendingPath);
      console.log(`[follow-up] deferred ${pendingJob.repo}#${pendingJob.prNumber}: closer lease held (job head ${pendingJob.revisionRef || 'unknown'})`);
      continue;
    }

    const settled = isSettledReviewJob(pendingJob, { rootDir, loadPolicyImpl });
    const branchBlocked = pendingJob.branchResolution?.state === 'blocked' && !settled;
    if (branchBlocked
      && Date.parse(pendingJob.branchResolution.retryAfter) > Date.parse(claimedAt)) continue;

    // An observed live HQ launch, or an unreadable owner, holds
    // this job pending before the claim, so no retrigger override is consumed.
    const ownerDecision = livePrOwnerDecision?.(pendingJob, pendingPath);
    if (ownerDecision?.action === 'lookup') return { ownerLookup: ownerDecision.lookup };
    if (ownerDecision?.action === 'defer') {
      delayedPendingPaths?.add?.(pendingPath);
      onDelayedPendingJob?.(pendingPath, pendingJob);
      continue;
    }

    const inProgressPath = join(getFollowUpJobDir(rootDir, 'inProgress'), basename(pendingPath));

    let claim = movePendingFollowUpJobForClaim(rootDir, pendingPath, inProgressPath, pendingJob);
    if (!claim) continue;
    const updateClaim = action => mutatePendingClaim(rootDir, inProgressPath, claim, action);

    // The closer can acquire between the pre-check and our atomic claim.
    if (heldCloserForJob(rootDir, pendingJob, claimedAt, reconciliation)) {
      updateClaim(() => renameSync(inProgressPath, pendingPath));
      delayedPendingPaths?.add?.(pendingPath);
      console.log(`[follow-up] deferred ${pendingJob.repo}#${pendingJob.prNumber}: closer lease acquired during claim`);
      continue;
    }

    // Resolve under the atomic queue claim, before charging any remediation round.
    if (branchBlocked) {
      pendingJob = resolveFollowUpBranch(pendingJob, { readPRHeadImpl, now: claimedAt });
      claim = updateClaim(() => {
        writeFollowUpJob(inProgressPath, pendingJob);
        return statSync(inProgressPath, { bigint: true });
      });
      if (!claim) continue;
      if (pendingJob.branchResolution?.state === 'blocked') {
        if (pendingJob.branchResolution.attempts >= MAX_BRANCH_RESOLUTION_ATTEMPTS) {
          let stopped = null;
          try {
            stopped = updateClaim(() => markStoppedImpl({ rootDir, jobPath: inProgressPath, stoppedAt: claimedAt,
              commentDeliveryExemption: 'no-remediation-started', sourceStatus: pendingJob.status,
              stopCode: 'branch-unresolved',
              stopReason: 'PR head branch could not be resolved after three attempts; operator must verify PR metadata and requeue.',
            }));
          } catch (err) {
            updateClaim(() => handleClaimedStopFailure({ pendingPath, inProgressPath, stopCode: 'branch-unresolved', err }));
          }
          if (returnStopped && stopped) return { job: stopped.job, jobPath: stopped.jobPath,
            stopped: true, reason: 'branch-unresolved' };
          continue;
        }
        updateClaim(() => renameSync(inProgressPath, pendingPath));
        continue;
      }
    }
    const job = pendingJob;
    const budgetResolution = resolveRoundBudgetForJob(job, { rootDir, preferPersisted: true });
    if (Number(job?.remediationPlan?.maxRounds) < budgetResolution.roundBudget) {
      job.riskClass = budgetResolution.riskClass;
      job.recommendedFollowUpAction = {
        ...job.recommendedFollowUpAction,
        maxRounds: budgetResolution.roundBudget,
      };
      job.remediationPlan = {
        ...job.remediationPlan,
        maxRounds: budgetResolution.roundBudget,
      };
    }

    if (settled) {
      let stopped = null;
      try {
        stopped = updateClaim(() => markStoppedImpl({
          commentDeliveryExemption: 'no-remediation-started',
          rootDir,
          jobPath: inProgressPath,
          stoppedAt: claimedAt,
          stopCode: 'no-remediation-required',
          sourceStatus: job.status,
          stopReason: 'Latest adversarial review is settled cleanly; no remediation worker required.',
          completion: {
            preview: 'Latest adversarial review is settled cleanly; no remediation worker required.',
          },
        }));
      } catch (err) {
        updateClaim(() => handleClaimedStopFailure({
          pendingPath,
          inProgressPath,
          stopCode: 'no-remediation-required',
          err,
        }));
      }
      if (returnStopped && stopped) {
        return {
          job: stopped.job,
          jobPath: stopped.jobPath,
          stopped: true,
          reason: 'no-remediation-required',
        };
      }
      continue;
    }

    // REVIEWROUNDLEDGER-01: rounds spent by other producers since this job
    // was created (hammer, HQ PR-update, another job) lift its PR-wide round
    // count, so the cap below binds on every source.
    const prRound = resolvePrRoundAtClaim(rootDir, job);
    if (prRound?.liftTo) job.remediationPlan = { ...job.remediationPlan, currentRound: prRound.liftTo };
    const currentRound = Number(job?.remediationPlan?.currentRound || 0);
    const maxRounds = Number(job?.remediationPlan?.maxRounds || DEFAULT_MAX_REMEDIATION_ROUNDS);
    const nonBlockingCapReached = job.nonBlockingOnly === true
      && job?.remediationPlan?.nextAction?.operatorOverride !== true
      && Number(job.nonBlockingRoundsBefore || 0) >= Number(job.nonBlockingMaxRounds || 1);
    // SINGLEREVIEW-01: born exhausted; this also holds if a claim-time budget
    // raise above lifted `maxRounds` past the seeded round.
    // RDXCOMMENTONLY-02: not where merge authority is disabled for the repository.
    const singleReviewFinal = isSingleReviewJob(job)
      && job?.remediationPlan?.nextAction?.operatorOverride !== true
      && !isMergeDisabledForJobRepository({
        rootDir, repo: job.repo, prNumber: job.prNumber,
        domainId: job.domainId ?? undefined, loadPolicyImpl,
      });
    if (currentRound >= maxRounds || nonBlockingCapReached || singleReviewFinal) {
      let stopped = null;
      try {
        stopped = updateClaim(() => markStoppedImpl({
          commentDeliveryExemption: 'no-remediation-started',
          rootDir,
          jobPath: inProgressPath,
          stoppedAt: claimedAt,
          stopCode: 'max-rounds-reached',
          sourceStatus: job.status,
          stopReason: singleReviewFinal
            ? `${SINGLE_REVIEW_STOP_REASON} (${job.singleReview.basis || 'super-small'}); handing to the hammer without remediation.`
            : nonBlockingCapReached
            ? `Reached non-blocking remediation rounds (${job.nonBlockingRoundsBefore}/${job.nonBlockingMaxRounds}) before claim.`
            : `Reached max remediation rounds (${currentRound}/${maxRounds}) before claim.${prRound?.liftTo
              ? ` PR round ledger: ${formatPrRoundLedgerSummary(prRound.summary)}.` : ''}`,
          jobUpdates: { finalCapResult: null },
        }));
      } catch (err) {
        updateClaim(() => handleClaimedStopFailure({
          pendingPath,
          inProgressPath,
          stopCode: 'max-rounds-reached',
          err,
        }));
      }
      if (returnStopped && stopped) {
        return {
          job: stopped.job,
          jobPath: stopped.jobPath,
          stopped: true,
          reason: 'max-rounds-reached',
        };
      }
      continue;
    }

    const nextRoundNumber = currentRound + 1;
    const claimedJob = {
      ...job,
      status: 'in_progress',
      claimedAt,
      claimedBy: {
        workerType,
        launcherPid,
      },
      remediationPlan: {
        ...(job.remediationPlan || buildRemediationRoundPlan()),
        currentRound: nextRoundNumber,
        ...(prRound ? { prRound: prRoundStamp(prRound, job, nextRoundNumber) } : {}),
        retryAfter: null,
        stopReason: null,
        // A claimed job is live; a stop record left by an older requeue would
        // make lifecycle checks cancel the worker as max-rounds-reached.
        stop: null,
        nextAction: {
          type: 'worker-spawn',
          round: nextRoundNumber,
          operatorVisibility: 'explicit',
          ...(job.remediationPlan?.nextAction?.operatorOverride === true ? { operatorOverride: true } : {}),
        },
        rounds: [
          ...(job?.remediationPlan?.rounds || []).filter(round => Number(round.round) !== nextRoundNumber),
          {
            ...(job?.remediationPlan?.rounds || []).find(round => Number(round.round) === nextRoundNumber),
            round: nextRoundNumber,
            ...buildDeliveryKey({
              repo: job?.repo,
              prNumber: job?.prNumber,
              revisionRef: job?.revisionRef || null,
              round: nextRoundNumber,
              kind: 'remediation',
            }),
            startHeadSha: job.revisionRef || null,
            state: 'claimed',
            claimedAt,
            claimedBy: {
              workerType,
              launcherPid,
            },
          },
        ],
      },
    };

    delete claimedJob.finalCapResult;
    const finalized = updateClaim(() => {
      writeFollowUpJob(inProgressPath, claimedJob);
      return { job: claimedJob, jobPath: inProgressPath };
    });
    if (finalized) return finalized;
  }

  return null;
}

// REVIEWROUNDLEDGER-01 — the PR-wide round count at claim time.
//
// `settled` is every settled round on the PR from every producer, excluding
// this job (it is in progress during the claim). `own` is the rounds this job
// already spawned. A normal job's `currentRound` was seeded from the settled
// count when it was created, so the lift is `max(currentRound, settled + own)`.
// Closure hand-off jobs (final-fix-all, conflict-primary) keep their own
// one-round cap: they are the closure path the budget hands to. An operator
// override is never lifted; its round is charged to the operator instead.
function resolvePrRoundAtClaim(rootDir, job) {
  try {
    const ledger = summarizePRRemediationLedger(rootDir, job);
    const plan = job?.remediationPlan || {};
    const currentRound = Number(plan.currentRound || 0);
    const own = (plan.rounds || []).filter(round => round?.spawnedAt && Number(round.round) <= currentRound).length;
    const closure = Boolean(job?.closureHandoff?.reason);
    const settled = Number(ledger.completedRoundsForPR || 0);
    const used = Math.max(settled + own, closure ? 0 : currentRound);
    const operatorOverride = plan.nextAction?.operatorOverride === true;
    const riskClass = normalizeRiskClass(job?.riskClass) || ledger.latestRiskClass || DEFAULT_RISK_CLASS;
    const tierBudget = ROUND_BUDGET_BY_RISK_CLASS[riskClass] ?? DEFAULT_MAX_REMEDIATION_ROUNDS;
    return {
      used,
      tierBudget,
      closure,
      operatorOverride,
      summary: ledger.prRoundLedger ? { ...ledger.prRoundLedger, budget: tierBudget } : null,
      liftTo: !closure && !operatorOverride && used > currentRound ? used : null,
    };
  } catch (err) {
    console.warn(`[follow-up-jobs] pr_round_ledger_claim_read_failed job=${job?.jobId}: ${err?.message || err}`);
    return null;
  }
}

function prRoundStamp(prRound, job, jobRound) {
  const number = prRound.used + 1;
  const budget = prRound.closure ? prRound.tierBudget
    : Number(job?.remediationPlan?.maxRounds) || prRound.tierBudget;
  const kind = followUpRoundKind(job);
  const chargedTo = prRound.operatorOverride || (!prRound.closure && number > budget)
    ? CHARGED_TO.OPERATOR : CHARGED_TO.PIPELINE;
  const byKind = { ...(prRound.summary?.byKind || {}) };
  byKind[kind] = (byKind[kind] || 0) + 1;
  return {
    jobRound,
    number,
    budget,
    tierBudget: prRound.tierBudget,
    kind,
    // Past the budget only the closure path or an operator may run a round;
    // an operator's round is never free.
    chargedTo,
    summary: {
      remediationRoundsUsed: number,
      reviewPasses: prRound.summary?.reviewPasses || 0,
      operatorCharged: (prRound.summary?.operatorCharged || 0) + (chargedTo === CHARGED_TO.OPERATOR ? 1 : 0),
      byKind,
      budget: prRound.tierBudget,
    },
  };
}

// A posted review considered for follow-up is one review pass on the PR round
// ledger (visibility only; review passes do not spend the remediation budget).
// Closure hand-off jobs re-use an earlier review, so they are not a new pass.
function recordReviewPassRound(rootDir, job) {
  if (!rootDir || !job?.jobId || job.closureHandoff?.reason) return;
  try {
    recordPrRound(rootDir, {
      domainId: job.domainId || 'code-pr',
      repo: job.repo,
      prNumber: job.prNumber,
      roundId: `review:${job.revisionRef || 'unknown'}:${job.createdAt || job.jobId}`,
      kind: 'review-pass',
      headSha: job.revisionRef || null,
      jobId: job.jobId,
      actor: job.reviewerModel || null,
      source: 'follow-up-create',
    });
  } catch (err) {
    console.warn(`[follow-up-jobs] pr_round_ledger_review_record_failed job=${job.jobId}: ${err?.message || err}`);
  }
}

// Record a spawned follow-up round. Best-effort: the worker is already live,
// and the job-derived count still charges the round if this write fails.
function recordFollowUpRoundSpawned(rootDir, job) {
  const round = Number(job?.remediationPlan?.currentRound || 0);
  if (!rootDir || !job?.jobId || round <= 0) return;
  const stamp = job.remediationPlan?.prRound?.jobRound === round ? job.remediationPlan.prRound : null;
  try {
    recordPrRound(rootDir, {
      domainId: job.domainId || 'code-pr',
      repo: job.repo,
      prNumber: job.prNumber,
      roundId: followUpRoundId(job.jobId, round),
      kind: followUpRoundKind(job),
      chargedTo: stamp?.chargedTo || (job.remediationPlan?.nextAction?.operatorOverride === true
        ? CHARGED_TO.OPERATOR : CHARGED_TO.PIPELINE),
      headSha: job.revisionRef || null,
      jobId: job.jobId,
      source: 'follow-up-daemon',
    });
  } catch (err) {
    console.warn(`[follow-up-jobs] pr_round_ledger_record_failed job=${job.jobId}: ${err?.message || err}`);
  }
}

function voidFollowUpRound(rootDir, job, round, reason) {
  if (!rootDir || !job?.jobId || !(Number(round) > 0)) return;
  try {
    voidPrRound(rootDir, { domainId: job.domainId || 'code-pr', repo: job.repo, prNumber: job.prNumber,
      roundId: followUpRoundId(job.jobId, round), reason });
  } catch (err) {
    console.warn(`[follow-up-jobs] pr_round_ledger_void_failed job=${job.jobId}: ${err?.message || err}`);
  }
}

function stopPendingNoRemediationJobs({
  rootDir,
  stoppedAt = new Date().toISOString(),
  markStoppedImpl = markFollowUpJobStopped,
  excludedRepoPrKeys = new Set(),
  shouldStop = () => false,
} = {}) {
  ensureFollowUpJobDirs(rootDir);
  const stoppedJobs = [];
  const excluded = new Set(
    Array.from(excludedRepoPrKeys || [], (key) => String(key || '').toLowerCase())
  );

  for (const pendingPath of listPendingFollowUpJobPaths(rootDir)) {
    if (shouldStop()) break;
    let job;
    try {
      job = readFollowUpJob(pendingPath);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }

    if (excluded.has(followUpJobRepoPrKey(job)) || !isSettledReviewJob(job, { rootDir })) continue;

    const inProgressPath = join(getFollowUpJobDir(rootDir, 'inProgress'), basename(pendingPath));
    const claim = movePendingFollowUpJobForClaim(rootDir, pendingPath, inProgressPath, job);
    if (!claim) continue;
    const updateClaim = action => mutatePendingClaim(rootDir, inProgressPath, claim, action);

    try {
      const stopped = updateClaim(() => markStoppedImpl({
        commentDeliveryExemption: 'no-remediation-started',
        rootDir,
        jobPath: inProgressPath,
        stoppedAt,
        stopCode: 'no-remediation-required',
        sourceStatus: job.status,
        stopReason: 'Latest adversarial review is settled cleanly; no remediation worker required.',
        completion: {
          preview: 'Latest adversarial review is settled cleanly; no remediation worker required.',
        },
      }));
      if (!stopped) continue;
      stoppedJobs.push({
        job: stopped.job,
        jobPath: stopped.jobPath,
        stopped: true,
        reason: 'no-remediation-required',
      });
    } catch (err) {
      updateClaim(() => handleClaimedStopFailure({
        pendingPath,
        inProgressPath,
        stopCode: 'no-remediation-required',
        err,
      }));
    }
  }

  return stoppedJobs;
}

function markFollowUpJobSpawned({
  rootDir = null,
  jobPath,
  worker,
  spawnedAt = new Date().toISOString(),
}) {
  const effectiveSpawnedAt = worker?.spawnedAt || spawnedAt;
  const currentJob = readFollowUpJob(jobPath);
  const passRootDir = rootDir || inferRootDirFromFollowUpJobPath(jobPath);
  let passAttemptNumber = remediationAttemptNumber(currentJob);
  if (shouldRecordRemediationPass(currentJob, worker)) {
    try {
      passAttemptNumber = nextReviewerPassAttemptNumber(passRootDir, {
        repo: currentJob.repo,
        prNumber: Number(currentJob.prNumber),
        passKind: 'remediation',
        fallbackReviewAttempts: passAttemptNumber - 1,
      });
    } catch (err) {
      console.warn(`[follow-up-jobs] reviewer_pass_attempt_lookup_failed job=${currentJob.jobId}: ${err?.message || err}`);
    }
  }
  const recordedWorker = { ...worker, passAttemptNumber };
  let nextJob = {
    ...currentJob,
    status: 'in_progress',
    // Seed lastHeartbeatAt so the stale-claim sweep sees a
    // fresh timestamp on the very next tick. Without seeding, jobs
    // spawned just before a tick boundary could read as "no heartbeat
    // yet" and fall back to mtime — usually fine, but a spawn that
    // immediately stalls before the daemon's first heartbeat pass
    // would only be reclaimable via mtime, which lags real activity.
    lastHeartbeatAt: effectiveSpawnedAt,
    remediationWorker: {
      model: 'codex',
      state: 'spawned',
      spawnedAt: effectiveSpawnedAt,
      ...recordedWorker,
    },
    remediationReply: buildRemediationReplyArtifact(worker?.replyPath ?? null),
    remediationPlan: {
      ...currentJob.remediationPlan,
      nextAction: {
        type: 'reconcile-worker',
        round: currentJob?.remediationPlan?.currentRound || 1,
        operatorVisibility: 'explicit',
      },
    },
  };

  nextJob = updateCurrentRound(nextJob, (round) => ({
    ...round,
    state: 'spawned',
    spawnedAt: effectiveSpawnedAt,
    worker: {
      model: 'codex',
      ...recordedWorker,
    },
  }));

  if (worker?.workspaceDir) {
    nextJob.workspaceDir = worker.workspaceDir;
  }
  delete nextJob.ownerAuthHold;

  writeFollowUpJob(jobPath, nextJob);
  recordFollowUpRoundSpawned(passRootDir, nextJob);
  recordRemediationPassStartedSafe({
    rootDir: passRootDir,
    job: nextJob,
    worker: recordedWorker,
    spawnedAt,
  });
  return { job: nextJob, jobPath };
}

function requeueInProgressFollowUpJobForRetry({
  rootDir,
  jobPath,
  requeuedAt = new Date().toISOString(),
  retryReason = 'Transient remediation worker failure; retrying on a future tick.',
  remediationWorker = null,
  retryMetadata = null,
  // HRR quota graceful degradation: the direct-CLI remediation worker (the
  // default path when ADV_WITH_HQ_INTEGRATION is unset) spawns the codex/claude
  // CLI outside the dispatch daemon, so a hard provider usage cap bypasses HRR
  // exactly like the reviewer. When `allowDirectWorkerRetry` is set the hq-only
  // guard is relaxed so a quota-hit direct worker can be held-until-reset on a
  // future tick. `retryAfterOverride` (an ISO timestamp) pins the hold window to
  // the provider-reported reset instead of the default exponential backoff; the
  // consume gate (`claimNextFollowUpJob`) already skips pending jobs whose
  // `remediationPlan.retryAfter` is still in the future.
  allowDirectWorkerRetry = false,
  retryAfterOverride = null,
  // REMFALLBACK-01: false for a hold that cannot respawn the capped provider
  // (its reset is past the hold window, so the next claim re-resolves the class).
  chargeRetryBudget = true,
  custodyRecheck = false,
}) {
  const currentJob = readFollowUpJob(jobPath);
  if (currentJob?.status !== 'in_progress') {
    throw new Error(`Cannot retry follow-up job ${currentJob?.jobId || '<unknown>'} from status ${currentJob?.status || 'unknown'}`);
  }
  const effectiveWorker = remediationWorker || currentJob.remediationWorker || null;
  if (effectiveWorker?.dispatchMode !== 'hq' && !allowDirectWorkerRetry) {
    throw new Error(`Cannot retry follow-up job ${currentJob?.jobId || '<unknown>'}: transient retry requeue is only valid for HQ remediation workers`);
  }

  const currentRoundNumber = Number(currentJob?.remediationPlan?.currentRound || 0);
  const priorTransientRetries = Number(currentJob?.remediationPlan?.transientRetries || 0);
  const nextTransientRetries = priorTransientRetries + (chargeRetryBudget ? 1 : 0);
  const requeuedAtMs = parseIsoTimestamp(requeuedAt) ?? Date.now();
  const retryHistory = currentJob.remediationPlan?.retryHistory || [];
  const custodyHold = retryMetadata?.code === FACTORY_CUSTODY_HOLD;
  const dirtyHold = retryMetadata?.dirtyMergeResolution?.outcome === 'held';
  const lastRetry = retryHistory.at(-1);
  const repeatedHold = custodyHold && custodyRecheck && !effectiveWorker
    && lastRetry?.round === currentRoundNumber
    && lastRetry?.retryMetadata?.code === FACTORY_CUSTODY_HOLD
    && (dirtyHold ? lastRetry.retryMetadata.dirtyMergeResolution?.outcome === 'held'
      : !lastRetry.retryMetadata.dirtyMergeResolution);
  // The previous delay survives restarts in the existing retry timestamps.
  const priorDelay = repeatedHold
    ? Date.parse(lastRetry.retryAfter) - Date.parse(lastRetry.requeuedAt)
    : 0;
  const custodyDelay = Math.min(30 * 60_000, Math.max(60_000, Number.isFinite(priorDelay) ? 2 * priorDelay : 0));
  const overrideRetryAfterMs = custodyHold
    ? requeuedAtMs + custodyDelay
    : retryAfterOverride ? parseIsoTimestamp(retryAfterOverride) : null;
  const effectiveOverrideRetryAfterMs = retryMetadata?.code === 'quota-exhausted'
    ? clampQuotaRetryAfter({ retryAfterMs: overrideRetryAfterMs, requeuedAtMs })
    : overrideRetryAfterMs;
  const retryAfter = effectiveOverrideRetryAfterMs !== null
    ? new Date(effectiveOverrideRetryAfterMs).toISOString()
    : new Date(requeuedAtMs + computeTransientRetryBackoffMs(nextTransientRetries)).toISOString();
  const activeRound = currentRoundNumber > 0 ? getCurrentRound(currentJob) : null;
  const nextCurrentRound = Math.max(0, currentRoundNumber - 1);
  let nextJob = {
    ...currentJob,
    status: 'pending',
    pendingAt: requeuedAt,
    claimedAt: null,
    claimedBy: null,
    remediationWorker: remediationWorker || null,
    failure: null,
    completedAt: null,
    stoppedAt: null,
    completion: null,
    remediationPlan: {
      ...(currentJob.remediationPlan || buildRemediationRoundPlan()),
      currentRound: nextCurrentRound,
      transientRetries: nextTransientRetries,
      retryAfter,
      stopReason: null,
      stop: null,
      nextAction: {
        type: 'consume-pending-round',
        // After requeue, currentRound is decremented so the next claim reuses
        // the same round number without creating duplicate live round entries.
        round: nextCurrentRound + 1,
        operatorVisibility: 'explicit',
        requestedAt: requeuedAt,
        requestedBy: 'system',
        reason: retryReason,
      },
      retryHistory: [
        ...(repeatedHold ? retryHistory.slice(0, -1) : retryHistory),
        {
          round: repeatedHold ? lastRetry.round : currentRoundNumber,
          transientRetry: nextTransientRetries,
          requeuedAt,
          retryAfter,
          retryReason,
          retryMetadata: repeatedHold ? { ...lastRetry.retryMetadata, ...retryMetadata } : retryMetadata,
          worker: repeatedHold ? lastRetry.worker : effectiveWorker || activeRound?.worker || null,
        },
      ],
    },
  };

  if (currentRoundNumber > 0) {
    nextJob.remediationPlan = {
      ...nextJob.remediationPlan,
      rounds: (nextJob.remediationPlan?.rounds || []).map((round) => Number(round.round) === currentRoundNumber
        ? { ...round, worker: effectiveWorker || round.worker || null } : round),
    };
  }

  const moved = moveFollowUpJob(rootDir, jobPath, 'pending', nextJob);
  // A policy recheck never spawned a worker or recorded a charged round.
  if (repeatedHold) return moved;
  // The round is not charged: the next claim reuses its number and re-records it.
  voidFollowUpRound(rootDir, currentJob, currentRoundNumber, retryMetadata?.code || 'transient-retry');
  // Close the lost attempt while its log and session evidence still exist.
  // The next spawn replaces the per-job artifact directory.
  recordRemediationPassTerminalSafe({
    rootDir,
    job: currentJob,
    worker: effectiveWorker || {},
    status: 'cancelled',
    endedAt: requeuedAt,
    failureClass: retryMetadata?.code || 'worker-lost',
  });
  return moved;
}

function inferRootDirFromFollowUpJobPath(jobPath) {
  const marker = `${join('data', 'follow-up-jobs')}`;
  const normalized = resolve(jobPath);
  const idx = normalized.indexOf(`${marker}`);
  if (idx < 0) {
    throw new Error(`Cannot infer rootDir from follow-up job path outside ${marker}: ${jobPath}`);
  }
  return normalized.slice(0, idx - 1);
}

function remediationAttemptNumber(job) {
  const passAttempt = Number(job?.remediationWorker?.passAttemptNumber);
  if (Number.isInteger(passAttempt) && passAttempt > 0) return passAttempt;
  const parsed = Number(job?.remediationPlan?.currentRound || job?.currentRound || 1);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 1;
}

function workerLaunchRequestId(job, worker = {}) {
  return worker.launchRequestId || worker.launchRequestID || worker.lrq || job?.replyStorageKey || null;
}

function shouldRecordRemediationPass(job, worker = {}) {
  const prNumber = Number(job?.prNumber);
  if (!job?.repo || !Number.isInteger(prNumber)) return false;
  if (worker?.state === 'never-spawned') return false;
  return Boolean(worker?.workspaceDir || job?.workspaceDir || worker?.processId || worker?.workerRunId
    || worker?.runId || worker?.dispatchId || worker?.launchRequestId || worker?.launchRequestID || worker?.lrq);
}

function recordRemediationPassStartedSafe({ rootDir, job, worker = {}, spawnedAt }) {
  if (!rootDir || !shouldRecordRemediationPass(job, worker)) return;
  try {
    beginReviewerPass(rootDir, {
      repo: job.repo,
      prNumber: Number(job.prNumber),
      attemptNumber: remediationAttemptNumber(job),
      reviewerClass: worker.workerClass || worker.model || 'codex',
      reviewerModel: worker.resolvedModel || worker.model || worker.workerClass || 'codex',
      reasoningEffort: worker.resolvedReasoningLevel || null,
      passKind: 'remediation',
      workerRunId: worker.workerRunId || worker.runId || null,
      workspacePath: worker.workspaceDir || job.workspaceDir || null,
      startedAt: spawnedAt,
      headSha: job.revisionRef || null,
      metadata: {
        jobId: job.jobId || null,
        launchRequestId: workerLaunchRequestId(job, worker),
        nonBlockingOnly: job.nonBlockingOnly === true,
        model: worker.resolvedModel || worker.model || null,
        reasoningEffort: worker.resolvedReasoningLevel || null,
        roundNumber: job?.remediationPlan?.currentRound || null,
      },
    });
  } catch (err) {
    console.warn(`[follow-up-jobs] reviewer_pass_start_failed job=${job?.jobId || '<unknown>'}: ${err?.message || err}`);
  }
}

function recordRemediationPassTerminalSafe({ rootDir, job, worker = {}, status, endedAt, failureClass = null }) {
  if (!rootDir || !shouldRecordRemediationPass(job, worker)) return;
  try {
    const launchRequestId = workerLaunchRequestId(job, worker);
    const usage = readBestReviewerEvidenceTokenUsage({
      workerRunId: worker.workerRunId || worker.runId || null,
      launchRequestId,
      workspacePath: worker.workspaceDir || job.workspaceDir || null,
      startedAt: worker.spawnedAt || job.claimedAt || job.createdAt || null,
      endedAt,
      reviewerModel: worker.resolvedModel || worker.model || worker.workerClass || job.reviewerModel || 'codex',
      workerLogPath: worker.logPath || null,
      codexSessionRoots: worker.codexSessionRoot ? [worker.codexSessionRoot] : null,
      rootDir,
    });
    completeReviewerPass(rootDir, {
      repo: job.repo,
      prNumber: Number(job.prNumber),
      attemptNumber: remediationAttemptNumber(job),
      passKind: 'remediation',
      status,
      endedAt,
      workerRunId: usage?.workerRunId || worker.workerRunId || worker.runId || null,
      tokenUsage: usage,
      tokenSource: usage?.source || (usage ? 'session-ledger' : 'unknown'),
      metadata: {
        jobId: job.jobId || null,
        launchRequestId,
        nonBlockingOnly: job.nonBlockingOnly === true,
        model: worker.resolvedModel || worker.model || null,
        reasoningEffort: worker.resolvedReasoningLevel || null,
        roundNumber: job?.remediationPlan?.currentRound || null,
        failureClass: failureClass || job?.failure?.code || job?.remediationPlan?.stop?.code || null,
        transcriptPath: usage?.transcriptPath || null,
        transcriptSessionId: usage?.adapterSessionKey || null,
        workerLogPath: usage?.source === 'codex-worker-log' ? usage.transcriptPath : null,
      },
    });
  } catch (err) {
    console.warn(`[follow-up-jobs] reviewer_pass_finish_failed job=${job?.jobId || '<unknown>'}: ${err?.message || err}`);
  }
}

function markFollowUpJobFailed({
  rootDir,
  jobPath,
  error,
  failedAt = new Date().toISOString(),
  failureCode = 'worker-failure',
  remediationWorker,
  failure = {},
  // Optional pre-built commentDelivery shape. When the reconcile path
  // passes this, the terminal record lands in failed/ with the field
  // already present — closing the crash window between the atomic
  // terminal move and the post-move pre-stamp in
  // `recordInitialCommentDelivery`. Reviewer R5 blocking #1 fix.
  commentDelivery = null,
  commentDeliveryExemption = null,
  jobUpdates = null,
}) {
  return moveTerminalJobRecord({
    rootDir,
    jobPath,
    destinationKey: 'failed',
    buildNextJob: (currentJob) => {
      const failureDetails = {
        ...failure,
        code: failureCode,
        message: error?.message || failure.message || String(error),
      };

      let nextJob = {
        ...currentJob,
        status: 'failed',
        failedAt,
        remediationWorker: remediationWorker || currentJob.remediationWorker,
        failure: failureDetails,
        remediationPlan: {
          ...(currentJob.remediationPlan || buildRemediationRoundPlan()),
          nextAction: null,
        },
      };

      // `currentRound` may be > 0 either because a worker has been
      // claimed/spawned for this job (a `rounds[]` entry exists) OR
      // because the job was created with a seeded count from the
      // PR-wide ledger (no `rounds[]` entry yet). Only update the
      // round entry when one actually exists; otherwise the top-level
      // failure metadata is the only place to record the outcome.
      if (currentJob?.remediationPlan?.currentRound > 0 && getCurrentRound(nextJob)) {
        nextJob = updateCurrentRound(nextJob, (round) => ({
          ...round,
          state: 'failed',
          finishedAt: failedAt,
          worker: remediationWorker || round.worker || currentJob.remediationWorker || null,
          failure: failureDetails,
        }));
      }

      if (commentDelivery) {
        nextJob.commentDelivery = commentDelivery;
        delete nextJob.commentDeliveryExemption;
      }
      if (!nextJob.commentDelivery && commentDeliveryExemption) {
        nextJob.commentDeliveryExemption = commentDeliveryExemption;
      }

      if (jobUpdates && typeof jobUpdates === 'object') {
        nextJob = {
          ...nextJob,
          ...jobUpdates,
        };
      }

      recordRemediationPassTerminalSafe({
        rootDir,
        job: nextJob,
        worker: nextJob.remediationWorker || {},
        status: 'failed',
        endedAt: failedAt,
      });
      return nextJob;
    },
  });
}

function markFollowUpJobCompleted({
  resultingHeadSha = null,
  rootDir,
  jobPath,
  completion,
  completedAt,
  remediationWorker,
  remediationReply,
  reReview,
  finishedAt = new Date().toISOString(),
  completionPreview = null,
  commentDelivery = null,
  jobUpdates = null,
  publishedRound = null,
}) {
  const normalizedCompletedAt = completedAt ?? finishedAt;
  const normalizedCompletion = completion || {
    preview: completionPreview,
  };

  const completed = moveTerminalJobRecord({
    rootDir,
    jobPath,
    destinationKey: 'completed',
    buildNextJob: (currentJob) => {
      let nextJob = {
        ...currentJob,
        status: 'completed',
        completedAt: normalizedCompletedAt,
        remediationWorker: remediationWorker || currentJob.remediationWorker,
        completion: normalizedCompletion,
        remediationReply: remediationReply || currentJob.remediationReply,
        reReview: reReview || currentJob.reReview,
        remediationPlan: {
          ...(currentJob.remediationPlan || buildRemediationRoundPlan()),
          ...(publishedRound ? { currentRound: publishedRound.round } : {}),
          nextAction: null,
          stop: null,
          stopReason: null,
        },
      };

      if (getCurrentRound(nextJob)) {
        nextJob = updateCurrentRound(nextJob, (round) => ({
          ...round,
          ...(publishedRound ? { startHeadSha: publishedRound.startHeadSha, publishedHeadSha: resultingHeadSha } : {}),
          state: 'completed',
          stop: null,
          resultingHeadSha,
          finishedAt: normalizedCompletedAt,
          worker: remediationWorker || round.worker || currentJob.remediationWorker || null,
          completion: normalizedCompletion,
          remediationReply: remediationReply || round.remediationReply || currentJob.remediationReply || null,
          reReview: reReview || round.reReview || currentJob.reReview || null,
        }));
      }

      if (commentDelivery) {
        nextJob.commentDelivery = commentDelivery;
        delete nextJob.commentDeliveryExemption;
      }
      if (jobUpdates && typeof jobUpdates === 'object') {
        nextJob = {
          ...nextJob,
          ...jobUpdates,
        };
      }

      recordRemediationPassTerminalSafe({
        rootDir,
        job: nextJob,
        worker: nextJob.remediationWorker || {},
        status: 'completed',
        endedAt: normalizedCompletedAt,
      });
      return nextJob;
    },
  });
  captureFindingRemediationSafe({ rootDir, job: completed.job });
  if (!completed.alreadyTerminal) {
    try { enqueueRemediationCloser(rootDir, completed.job, resultingHeadSha); }
    catch (error) { console.warn(`[follow-up] closer priority enqueue failed (${error.code || 'write-error'})`); }
  }
  return completed;
}

function computeFollowUpJobStoppedState({
  currentJob,
  stoppedAt = new Date().toISOString(),
  stopReason,
  stopCode = 'stopped',
  stoppedBy = null,
  sourceStatus = null,
  remediationWorker,
  remediationReply,
  reReview,
  completion,
  failure,
  commentDelivery = null,
  commentDeliveryExemption = null,
  passFailureClass = null,
  stopMetadata = null,
  jobUpdates = null,
}) {
  const plan = currentJob.remediationPlan || buildRemediationRoundPlan();
  const claimedRound = getCurrentRound(currentJob);
  const refundKbClaim = stopCode === KB_SOURCE_HOLD && remediationWorker?.state === 'never-spawned'
    && claimedRound?.state === 'claimed' && !claimedRound.spawnedAt && !claimedRound.publishedHeadSha;
  const currentRound = Number(plan.currentRound || 0) - Number(refundKbClaim);
  const maxRounds = Number(currentJob?.remediationPlan?.maxRounds || DEFAULT_MAX_REMEDIATION_ROUNDS);
  const stop = buildStopMetadata({
    code: stopCode,
    reason: stopReason,
    stoppedAt,
    stoppedBy,
    sourceStatus: sourceStatus || currentJob.status || null,
    currentRound,
    maxRounds,
    metadata: stopMetadata,
  });

  let nextJob = {
    ...currentJob,
    status: 'stopped',
    stoppedAt,
    remediationWorker: remediationWorker ?? currentJob.remediationWorker ?? null,
    remediationReply: remediationReply ?? currentJob.remediationReply,
    reReview: reReview ?? currentJob.reReview ?? null,
    completion: completion ?? currentJob.completion ?? null,
    failure: failure ?? currentJob.failure ?? null,
    remediationPlan: {
      ...plan,
      ...(refundKbClaim ? { currentRound, rounds: plan.rounds.filter(round => round !== claimedRound) } : {}),
      stopReason: stop.reason,
      stop,
      nextAction: null,
    },
  };

  // Cap evidence belongs only to the stop that explicitly supplies it.
  delete nextJob.finalCapResult;

  if (!refundKbClaim && currentRound > 0 && getCurrentRound(nextJob)) {
    nextJob = updateCurrentRound(nextJob, (round) => ({
      ...round,
      state: 'stopped',
      finishedAt: stoppedAt,
      worker: remediationWorker ?? round.worker ?? currentJob.remediationWorker ?? null,
      remediationReply: remediationReply ?? round.remediationReply ?? currentJob.remediationReply ?? null,
      reReview: reReview ?? round.reReview ?? currentJob.reReview ?? null,
      completion: completion ?? round.completion ?? currentJob.completion ?? null,
      failure: failure ?? round.failure ?? currentJob.failure ?? null,
      stop,
    }));
  }

  if (commentDelivery) {
    nextJob.commentDelivery = commentDelivery;
    delete nextJob.commentDeliveryExemption;
  }
  if (!nextJob.commentDelivery && commentDeliveryExemption) {
    nextJob.commentDeliveryExemption = commentDeliveryExemption;
  }
  if (jobUpdates && typeof jobUpdates === 'object') {
    nextJob = {
      ...nextJob,
      ...jobUpdates,
    };
  }

  return nextJob;
}

// Intentionally synchronous today: stopped/ failed/ completed queue
// transitions use rename + writeFileSync so callers can treat the on-disk
// terminal record as durable immediately after return.
function markFollowUpJobStopped({
  rootDir,
  jobPath,
  stoppedAt = new Date().toISOString(),
  stopReason,
  stopCode = 'stopped',
  stoppedBy = null,
  sourceStatus = null,
  remediationWorker,
  remediationReply,
  reReview,
  completion,
  failure,
  commentDelivery = null,
  commentDeliveryExemption = null,
  passFailureClass = null,
  stopMetadata = null,
  jobUpdates = null,
}) {
  return moveTerminalJobRecord({
    rootDir,
    jobPath,
    destinationKey: 'stopped',
    buildNextJob: (currentJob) => {
      currentJob.remediationPlan.publishedRoundsForPR = summarizePRRemediationLedger(rootDir, currentJob).publishedRoundsForPR || 0;
      const nextJob = computeFollowUpJobStoppedState({
        currentJob,
        stoppedAt,
        stopReason,
        stopCode,
        stoppedBy,
        sourceStatus,
        remediationWorker,
        remediationReply,
        reReview,
        completion,
        failure,
        commentDelivery,
        commentDeliveryExemption,
        passFailureClass,
        stopMetadata,
        jobUpdates,
      });

      recordRemediationPassTerminalSafe({
        rootDir,
        job: nextJob,
        worker: nextJob.remediationWorker || {},
        status: 'cancelled',
        endedAt: stoppedAt,
        failureClass: passFailureClass,
      });
      return nextJob;
    },
  });
}

function requeueFollowUpJobForNextRound(options) {
  return withFollowUpJobLock(join(options.rootDir, 'data', 'follow-up-jobs'),
    () => requeueFollowUpJobForNextRoundLocked(options));
}

function requeueFollowUpJobForNextRoundLocked({
  rootDir,
  jobPath,
  requestedAt = new Date().toISOString(),
  requestedBy = 'operator',
  reason = 'Additional remediation round requested.',
  // PR #186 round-1 review B1: when the job was stopped with
  // `stale-review-head`, the consume-time check at
  // `lifecycleStopDecision` (`src/follow-up-remediation.mjs:2370-2381`)
  // re-fires `jobRevisionRef !== currentHeadSha` on the next tick
  // unless we either (a) write the fresh head into `nextJob.revisionRef`
  // or (b) clear it so the guard short-circuits. Callers that know the
  // current head (the label handler reads it from
  // `labelEvent.headSha`) pass it via `revisionRef`; callers that don't
  // (the CLI) get the safe fallback below.
  revisionRef = null,
  stopMetadata = null,
  readOperatorLabelImpl = readFollowUpOperatorLabel,
  ciRegressionFinding = null,
  publicationRecovery = null,
  automaticRoundRecovery = null,
}) {
  const currentJob = readFollowUpJob(jobPath);
  const automatic = automaticRoundRecovery?.sourceDigest === recoveryDigest(currentJob)
    && isEndedRemediationRound(currentJob)
    && (currentJob.revisionRef === revisionRef
      || (publicationRecovery?.headSha === revisionRef
        && publicationRecovery.sourceDigest === recoveryDigest(currentJob)
        && publicationRecovery.proof?.method === FINAL_ROUND_REPLAY_PROOF));
  if (automaticRoundRecovery && !automatic) throw new Error('Automatic round recovery evidence changed');
  // This terminal handoff is progress. Keep its completed provenance even at
  // the round cap; callers already handle a refused requeue through this error.
  if (isCompletedFinalRemediationJob(currentJob)) {
    throw new Error(`Cannot requeue follow-up job ${currentJob.jobId} from completed:comment-only-final-round; ownership belongs to the hammer`);
  }
  const refundKbClaim = !automatic && isUnspawnedKbSourceHold(currentJob);
  const currentRound = Number(currentJob?.remediationPlan?.currentRound || 0) - Number(refundKbClaim);
  const maxRounds = Number(currentJob?.remediationPlan?.maxRounds || DEFAULT_MAX_REMEDIATION_ROUNDS);
  // A pushed round waiting only on CI made progress without needing re-review.
  const completedWithoutProgress = currentJob.status === 'completed'
    && currentJob?.reReview?.requested !== true && currentJob.completion?.pendingCiOnly !== true
    && !currentJob.reReview?.nextAction;
  const stopCode = selectStopCode({
    currentRound,
    maxRounds,
    requestedStopCode: completedWithoutProgress
      ? 'no-progress'
      : 'max-rounds-reached',
  });

  if (isActiveFollowUpJobStatus(currentJob.status)) {
    throw new Error(`Cannot requeue follow-up job ${currentJob.jobId} from status ${currentJob.status}`);
  }
  if (!['completed', 'failed', 'stopped'].includes(currentJob.status)) {
    throw new Error(`Cannot requeue follow-up job ${currentJob.jobId} from status ${currentJob.status}`);
  }
  const requiredLabel = requiredFollowUpOperatorLabel(currentJob);
  const operatorLabelSatisfaction = requiredLabel
    ? readOperatorLabelImpl({ repo: currentJob.repo, prNumber: currentJob.prNumber, label: requiredLabel }) : null;
  if (operatorLabelSatisfaction && revisionRef && operatorLabelSatisfaction.headSha !== revisionRef) {
    throw new Error(`Cannot requeue follow-up job ${currentJob.jobId}: operator-label observation head moved`);
  }
  const recoveredPublication = currentJob.status === 'stopped'
    && currentJob.remediationPlan?.stop?.code === 'committed-unpublished'
    && publicationRecovery?.sourceDigest === recoveryDigest(currentJob)
    && publicationRecovery?.headSha === revisionRef
    && publicationRecovery?.proof?.method === FINAL_ROUND_REPLAY_PROOF;
  if (recoveredPublication && publicationRecovery.completedFinalRound
    && currentJob.finalRound === 'comment-only' && currentJob.reReview?.suppressed === 'comment-only-final-round') {
    return markFollowUpJobCompleted({ rootDir, jobPath, completedAt: requestedAt,
      resultingHeadSha: revisionRef,
      commentDelivery: publicationRecovery.commentDelivery,
      completion: { ...currentJob.completion, ...publicationRecovery.completionFields,
        withheldPushHeadSha: null, publicationRecovery: { recoveredAt: requestedAt,
          previousStop: currentJob.remediationPlan.stop } },
      reReview: { ...currentJob.reReview, requested: false, suppressed: 'comment-only-final-round' },
      jobUpdates: { unpublishedWork: null, stoppedAt: null },
    });
  }
  if (currentJob.status === 'stopped' && !automatic && !recoveredPublication && !isRetriggerableStoppedFollowUpJob(currentJob, { operatorLabelSatisfaction })) {
    const code = currentJob?.remediationPlan?.stop?.code || 'unknown';
    throw new Error(`Cannot requeue follow-up job ${currentJob.jobId} from stopped:${code}`);
  }

  if (currentRound >= maxRounds) {
    if (recoveredPublication) {
      // The terminal mover deliberately leaves same-directory records alone.
      // Reclassify this proven debt in place while holding the queue lock.
      const nextJob = computeFollowUpJobStoppedState({ currentJob,
        stoppedAt: requestedAt, stopCode, sourceStatus: currentJob.status,
        stoppedBy: { type: 'system', requestedBy }, stopMetadata,
        stopReason: `Reached max remediation rounds (${currentRound}/${maxRounds}). ${reason}`,
        jobUpdates: { unpublishedWork: null, publicationRecovery: {
          recoveredAt: requestedAt, headSha: revisionRef, proof: publicationRecovery.proof,
          previousStop: currentJob.remediationPlan.stop,
        } },
      });
      writeFollowUpJob(jobPath, nextJob);
      return { job: nextJob, jobPath };
    }
    return markFollowUpJobStopped({
      commentDeliveryExemption: 'round-requeue-refused',
      rootDir,
      jobPath,
      stoppedAt: requestedAt,
      stopCode,
      stoppedBy: {
        type: 'system',
        requestedBy,
      },
      sourceStatus: currentJob.status,
      stopReason: `Reached max remediation rounds (${currentRound}/${maxRounds}). ${reason}`,
      stopMetadata,
    });
  }

  if (completedWithoutProgress) {
    return markFollowUpJobStopped({
      commentDeliveryExemption: 'round-requeue-refused',
      rootDir,
      jobPath,
      stoppedAt: requestedAt,
      stopCode,
      stoppedBy: {
        type: 'system',
        requestedBy,
      },
      sourceStatus: currentJob.status,
      stopReason: `No durable re-review request was recorded for remediation round ${currentRound || 1}; stopping to avoid a silent no-progress loop. ${reason}`,
    });
  }

  // Resolve the revisionRef the requeued job should carry.
  //   - Caller-supplied head (label handler) → write that. The operator
  //     gesture is "remediate against this head" so it's authoritative.
  //   - Caller didn't supply a head AND the job was stopped with
  //     `stale-review-head` / `revision-superseded` → clear `revisionRef` so
  //     the consume-time stale-head check short-circuits on the next tick.
  //     Otherwise the operator gesture is silently inert: the job flips to
  //     `pending`, then the
  //     next consume tick re-fires the same stale-head stop within ≤120s.
  //   - Otherwise → preserve the existing revisionRef unchanged.
  const previousStopCode = currentJob?.remediationPlan?.stop?.code || null;
  let nextRevisionRef;
  if (typeof revisionRef === 'string' && revisionRef.trim()) {
    nextRevisionRef = revisionRef.trim();
  } else if (
    previousStopCode === 'stale-review-head' ||
    previousStopCode === 'revision-superseded'
  ) {
    nextRevisionRef = null;
  } else if (operatorLabelSatisfaction?.headSha) {
    nextRevisionRef = operatorLabelSatisfaction.headSha;
  } else {
    nextRevisionRef = currentJob?.revisionRef ?? null;
  }

  const nextJob = {
    ...currentJob,
    advisoryCiRecovery: ciRegressionFinding && requestedBy === 'watcher-ci-admission'
      ? captureAdvisoryCiSource(currentJob, nextRevisionRef) : null,
    ...(ciRegressionFinding ? {
      reviewBody: addCiRegressionFinding(currentJob.reviewBody, ciRegressionFinding),
      critical: true,
      nonBlockingOnly: false,
      finalRound: null,
    } : {}),
    revisionRef: nextRevisionRef,
    ...(recoveredPublication ? { unpublishedWork: null, publicationRecovery: {
      recoveredAt: requestedAt, headSha: revisionRef, proof: publicationRecovery.proof,
      previousStop: currentJob.remediationPlan.stop,
    } } : {}),
    ...(previousStopCode === 'branch-unresolved' ? {
      branchResolution: { ...currentJob.branchResolution, attempts: 0, retryAfter: requestedAt },
    } : {}),
    status: 'pending',
    pendingAt: requestedAt,
    claimedAt: null,
    claimedBy: null,
    remediationWorker: null,
    failure: null,
    completedAt: null,
    stoppedAt: null,
    completion: null,
    remediationPlan: {
      ...(currentJob.remediationPlan || buildRemediationRoundPlan(maxRounds)),
      ...(refundKbClaim ? { currentRound, rounds: currentJob.remediationPlan.rounds.slice(0, -1),
        retryAfter: null } : {}),
      stopReason: null,
      stop: null,
      ...(operatorLabelSatisfaction ? { operatorLabelSatisfactions: [
        ...(currentJob.remediationPlan?.operatorLabelSatisfactions || []), operatorLabelSatisfaction,
      ] } : {}),
      nextAction: {
        type: 'consume-pending-round',
        round: currentRound + 1,
        operatorVisibility: 'explicit',
        operatorOverride: !automatic && requestedBy !== 'watcher-conflict-rebase',
        requestedAt,
        requestedBy,
        reason,
      },
      ...(automatic ? { retryAfter: new Date(Math.max(
        Date.parse(currentJob.remediationPlan?.retryAfter || '') || 0,
        Date.parse(currentJob.stoppedAt || currentJob.failedAt || requestedAt)
          + computeTransientRetryBackoffMs(currentRound),
      )).toISOString() } : {}),
    },
  };

  delete nextJob.finalCapResult;
  if (!nextJob.advisoryCiRecovery) delete nextJob.advisoryCiRecovery;
  return moveFollowUpJob(rootDir, jobPath, 'pending', nextJob);
}

// CIBLOCKINFRA-01: proof is revalidated under the queue writer lock.
export function releaseInfrastructureCiStop({ rootDir, jobPath, repo, prNumber, headSha, now, recordedFailures, failedChecks }) {
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    if (['pending', 'inProgress'].some(key => listFollowUpJobsInDir(rootDir, key,
      { repo, prNumber, caseInsensitiveRepo: true }).some(({ job }) =>
      String(job.repo || '').toLowerCase() === String(repo || '').toLowerCase()
      && Number(job.prNumber) === Number(prNumber)))) return null;
    if (!existsSync(jobPath)) return null;
    const job = readFollowUpJob(jobPath);
    const code = job.remediationPlan?.stop?.code || job.failure?.code;
    const recordedHead = job.failure?.ciGate?.headSha || job.failure?.ciRegression?.headSha || job.ciGate?.headSha
      || job.completion?.workerPushedHeadSha || job.revisionRef;
    if (String(job.repo || '').toLowerCase() !== String(repo || '').toLowerCase()
      || Number(job.prNumber) !== Number(prNumber)
      || !['stopped', 'failed'].includes(job.status) || recordedHead !== headSha
      || !CI_INFRASTRUCTURE_STOP_REASONS.has(code)
      || (job.failure?.code && !CI_INFRASTRUCTURE_STOP_REASONS.has(job.failure.code))
      || JSON.stringify(recordedFailures) !== JSON.stringify(recordedCiFailures(job))
      || !infrastructureOnlyFailures(failedChecks)) return null;
    const round = Number(job.remediationPlan?.currentRound || 0);
    const pendingJob = {
      ...job, status: 'pending', revisionRef: headSha, pendingAt: now, claimedAt: null, claimedBy: null,
      failure: null, stoppedAt: null, failedAt: null, completedAt: null, completion: null,
      remediationWorker: null, reReview: null,
      remediationPlan: { ...job.remediationPlan, currentRound: Math.max(0, round - 1),
        stop: null, stopReason: null, retryAfter: now,
        retryHistory: [...(job.remediationPlan.retryHistory || []), {
          round, requeuedAt: now, retryAfter: now, retryReason: 'Infrastructure-only CI stop released after checks executed green.',
          retryMetadata: { code: 'ci-infrastructure-refund', reason: 'checks-executed-again', headSha,
            failure: job.failure, stop: job.remediationPlan.stop, failedChecks },
        }],
        nextAction: { type: 'consume-pending-round', round: Math.max(1, round), requestedAt: now,
          requestedBy: 'ci-infrastructure-recovery', reason: 'Infrastructure-only CI stop released.' },
      },
    };
    delete pendingJob.finalCapResult;
    return moveFollowUpJob(rootDir, jobPath, 'pending', pendingJob);
  });
}

function stopFollowUpJob(options) {
  return withFollowUpJobLock(join(options.rootDir, 'data', 'follow-up-jobs'),
    () => stopFollowUpJobLocked(options));
}

function stopFollowUpJobLocked({
  rootDir,
  jobPath,
  requestedAt = new Date().toISOString(),
  requestedBy = 'operator',
  reason = 'Operator requested stop.',
}) {
  const currentJob = readFollowUpJob(jobPath);

  if (currentJob.status === 'stopped') {
    return { job: currentJob, jobPath };
  }

  if (!['pending', 'in_progress', 'completed', 'failed'].includes(currentJob.status)) {
    throw new Error(`Cannot stop follow-up job ${currentJob.jobId} from status ${currentJob.status}`);
  }

  return markFollowUpJobStopped({
    commentDeliveryExemption: 'operator-stop',
    rootDir,
    jobPath,
    stoppedAt: requestedAt,
    stopCode: 'operator-stop',
    stoppedBy: {
      type: 'operator',
      requestedBy,
    },
    sourceStatus: currentJob.status,
    stopReason: reason,
  });
}

function isUnspawnedKbSourceHold(job) {
  const rounds = job?.remediationPlan?.rounds;
  const round = Array.isArray(rounds) ? rounds.at(-1) : null;
  return job?.status === 'stopped' && job.remediationPlan?.stop?.code === KB_SOURCE_HOLD
    && job.remediationWorker?.state === 'never-spawned' && round?.state === 'stopped'
    && round.round > 0 && round.round === job.remediationPlan.currentRound && round.stop?.code === KB_SOURCE_HOLD
    && !round.spawnedAt && !round.publishedHeadSha;
}

function isRetriggerableStoppedFollowUpJob(job, { operatorLabelSatisfaction = null } = {}) {
  if (job?.status !== 'stopped') return false;
  return RETRIGGERABLE_STOP_CODE_SET.has(job?.remediationPlan?.stop?.code)
    || (job.remediationPlan?.stop?.code === KB_SOURCE_HOLD
      && job.remediationWorker?.state === 'never-spawned')
    || operatorLabelSatisfiesStop(job, operatorLabelSatisfaction);
}

export {
  DEFAULT_MAX_REMEDIATION_ROUNDS,
  DEFAULT_MAX_TRANSIENT_RETRIES,
  MAX_QUOTA_HOLD_WINDOW_MS,
  FOLLOW_UP_JOB_DIRS,
  FOLLOW_UP_JOB_SCHEMA_VERSION,
  LEGACY_DEFAULT_MAX_REMEDIATION_ROUNDS,
  PUBLIC_REPLY_MAX_CHARS,
  RETRIGGERABLE_STOP_CODES,
  ROUND_BUDGET_BY_RISK_CLASS,
  REMEDIATION_REPLY_KIND,
  REMEDIATION_REPLY_SCHEMA_VERSION,
  buildFollowUpJob,
  classifyFollowUpCriticality,
  buildStopMetadata,
  computeFollowUpJobStoppedState,
  buildRemediationReply,
  buildRemediationReplyArtifact,
  archiveStoppedFollowUpJobs,
  reapTerminalFollowUpWorkspaces,
  readTerminalWorkspaceJobForId,
  resolveWorkspaceReapBudgetMs,
  claimNextFollowUpJob,
  createFollowUpJob,
  detectPublicReplyNoiseSignal,
  ensureFollowUpJobDirs,
  extractReviewSummary,
  getCurrentRound,
  getFollowUpJobDir,
  isActiveFollowUpJobStatus,
  isRetriggerableStoppedFollowUpJob,
  isSettledCleanStopCode,
  isSettledCleanClassification,
  isSettledReviewJob,
  isSingleReviewJob,
  isSingleReviewStop,
  readSingleReviewVoid,
  voidSingleReviewCredit,
  listFollowUpJobsInDir,
  listInProgressFollowUpJobPaths,
  listInProgressFollowUpJobs,
  findInProgressFollowUpJobByLaunchRequestId,
  listPendingFollowUpJobPaths,
  listPendingFollowUpJobs,
  markFollowUpJobCompleted,
  markFollowUpJobFailed,
  requeueInProgressFollowUpJobForRetry,
  markFollowUpJobSpawned,
  markFollowUpJobStopped,
  readRemediationReplyArtifact,
  salvagePartialRemediationReply,
  readFollowUpJob,
  recoverInterruptedPendingClaim,
  removeClaimWithTerminalReceipt,
  remediationAttemptNumber,
  resolveRoundBudgetForJob,
  resolveSettledCleanStopCode,
  requeueFollowUpJobForNextRound,
  stopFollowUpJob,
  summarizePRRemediationLedger,
  stopPendingNoRemediationJobs,
  validateRemediationReply,
  writeFollowUpJob,
};
