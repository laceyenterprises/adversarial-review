import { redactGithubAuthRecoveryDetail } from './remediation-publication-diagnostics.mjs';
import { FACTORY_CUSTODY_HOLD, factoryCustodyHold } from './factory-custody.mjs';
import { hqRemediationWorkerClass } from './remediation-worker-class.mjs';
import { prepareClaimedRemediationAttribution } from './remediation-kb-route.mjs';
import { KB_WORKER_CLASS, kbCommitGuidance } from './kb-repository.mjs';
import { readPrTenure } from './pr-tenure.mjs';
import { readRemediationBuilderEvidence, readRemediationTaskBrief, stopRecoveredBuilderRemediator } from './remediation-builder-authorship.mjs';
import { cleanupServiceCodexAuth } from './codex-service-home.mjs';
import { withRepositoryStateCycle } from './repository-state-lock.mjs';
import { withFollowUpJobLock } from './follow-up-job-write.mjs';
import { ensureWorkerRegistryReady, resolveRemediationModel } from './adapters/agent-runtime/local/remediation.mjs';
import { prepareWorkerObservationSession } from './dispatch-read-client.mjs';
import { recoverInfrastructureChecks } from './ci-recovery.mjs';
import { holdRemediationForCiInfrastructure, resumeCiInfrastructureRound, deferCiInfrastructureProbe, clearCiInfrastructureWait } from './remediation-ci-infrastructure.mjs';
import { resolveOsgRemediatorRoute } from './osg-remediator.mjs';
import { resolveLocalRemediationMes } from './mes-shadow-hook.mjs';
import { readDispatchStatus } from './producer-contracts/launch-status.mjs';
import { findCommittedUnpublishedWork } from './remediation-unpublished.mjs';
import { remediationCloseout, closeoutRereview, refusedCloseout, buildRemediationCompletionMetadata, publishedCiRound } from './remediation-closeout.mjs';
import { canCarryAdvisoryCiSource, proveAdvisoryCiRepair } from './advisory-ci-recovery.mjs';
import { remediationReviewRequest } from './explicit-review-intent.mjs';
import { reportsCompletedPipelineWait } from './remediation-blocker-ownership.mjs';
import { guardStackedBase } from './ama/stacked-base.mjs';
import { logCodexWorkerDispatch } from './codex-account-routing.mjs';
import { resolveInitialRemediatorRouting, DEFAULT_REMEDIATION_WORKER_CLASS, defaultRemediatorWorkerClassFromEnv, resolveRoleRegistryRemediator, pickRemediationWorkerClass, resolveReconcileWorkerClass } from './remediation-worker-routing.mjs';
import { completeLiveWorkerPublishedHead, completeKnownWorkerPublish, findWorkerPublishedHead, buildRereviewResult } from './remediation-published-head.mjs';
import { filterGitHubBody } from './github-outbound-body.mjs';
import { logRoundBudgetDecision, settleInfrastructureRemediationRound, recordLocalRemediationOutcome } from './remediation-round-accounting.mjs';
import { deferForCredentialBroker, credentialBrokerReady, CREDENTIAL_REFRESH_UNAVAILABLE } from './remediation-credential-broker.mjs';
import { isPublicationHandoffCode, observePublicationRefusal, settlePublicationCustodyHold, settlePublicationHandoff } from './remediation-publication-refusal.mjs';
import { readScopeDisclosure, REMEDIATION_SCOPE_UNPROVEN } from './remediation-scope.mjs';
import { recordedInfrastructureReason, localWorkerErrorOutcome } from './remediation-infrastructure-refund.mjs';
import { preserveUnsafeWorkspaceMetadata } from './workspace-identity.mjs';
import { OWNER_AUTH_HOLD, ownerAuthHold, selectRemediationReadRoute, selectRemediationPushRoute } from './remediation-owner-auth.mjs';
import { followUpServiceTokenCoversHandoff } from './reviewer-broker-refresh.mjs';
import { isHarnessIdentityEnforcementEnabled } from './remediation-identity-policy.mjs';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { resolveDeployCheckout } from './deploy-root.mjs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadAppSdkConnect } from './app-sdk-loader.mjs';
import { withAppContractTransientRetry } from './app-contract-retry.mjs';
import {
  GEMINI_REMEDIATION_WORKER_TRAILER_CLASS,
  REMEDIATION_WORKER_IDENTITY_DEFAULTS,
  REMEDIATION_WORKER_TRAILER_CLASS,
  WORKER_PROVENANCE_HOOK_SRC,
  installWorkerProvenanceHook,
  remediationWorkerGitIdentity,
  remediationWorkerPushProvider,
  remediationWorkerTrailerClass,
} from './remediation-worker-provenance.mjs';
import { configureRemediationWorkspaceIdentityWithConfig } from './remediation-identity-config.mjs';
import {
  summarizePRRemediationLedger,
  claimNextFollowUpJob,
  getFollowUpJobDir,
  findInProgressFollowUpJobByLaunchRequestId,
  isSettledCleanStopCode,
  listInProgressFollowUpJobs,
  markFollowUpJobCompleted,
  markFollowUpJobFailed,
  markFollowUpJobStopped,
  markFollowUpJobSpawned,
  readFollowUpJob,
  readRemediationReplyArtifact,
  requeueInProgressFollowUpJobForRetry,
  remediationAttemptNumber,
  salvagePartialRemediationReply,
  resolveRoundBudgetForJob,
  writeFollowUpJob,
} from './follow-up-jobs.mjs';
import {
  cleanupReconcileClaimArtifacts,
  releaseFollowUpReconcileClaim,
  tryAcquireFollowUpReconcileClaim,
} from './remediation-reconcile-claim.mjs';
import {
  buildBackpressureLogLine,
  buildFollowUpClaimReservations,
  buildDrainSummaryLogLine,
  countPendingFollowUpJobsByRetryWindow,
  createQuotaHoldRevalidator,
  defaultQuotaHoldRevalidator,
  isDrainQueueIdle,
  readWorkerStderrLogSafe,
  resolveMaxTransientRemediationRetries,
} from './remediation-admission.mjs';
import {
  attachFollowUpTelemetryListeners,
  resolveFollowUpTelemetryTopics,
} from './remediation-telemetry.mjs';
import { collectWorkspaceDocContext } from './prompt-context.mjs';
import { resolveLivePackContextForJob } from './live-pack-cross-edit.mjs';
import {
  buildRemediationOutcomeCommentBody,
  postRemediationOutcomeComment,
} from './adapters/comms/github-pr-comments/pr-comments.mjs';
import { buildReconcileCommentDelivery, recordInitialCommentDelivery } from './adapters/comms/github-pr-comments/comment-delivery.mjs';
import { deliverAlert } from './alert-delivery.mjs';
import { captureRemediationBodyAfterPost } from './review-body-capture.mjs';
import { resolvePRLifecycle, requestReviewRereview } from './review-state.mjs';
import { resolvePendingCiCompletion, resolveCommentOnlyFinalRoundCompletion } from './comment-only-final-round-completion.mjs';
import { allBlockingDisputed } from './kernel/remediation-reply.mjs';
import { DISPUTED_COMPLETION } from './remediation-dispute-handoff.mjs';
import { requestWatcherWake } from './watcher-wake.mjs';
import { REREVIEW_WAKE_REASONS, requestRereviewWake } from './rereview-wake.mjs';
import { requestHammerWakeForSettledReviewStop } from './hammer-wake.mjs';
import { recordHqLaunchObservation } from './remediation-hq-launch-observation.mjs';
import { drainPendingNoRemediationJobs } from './no-remediation-follow-up.mjs';
import { activeRemediationStopDecision, lifecycleStopDecision, resolveJobPRLifecycleSafe } from './follow-up-lifecycle.mjs';
import { cancellationSettlesStop, sendWorkerSignal, workerCancelHandle } from './follow-up-worker-cancel.mjs';
import { findGithubAuthOperationalBlocker, classifyGithubAuthOperationalBlocker, extractCommitShaFromOperationalBlocker, preserveUnpushedCommit, recoverGithubAuthOperationalBlocker, retryGithubAuthPushOnce } from './github-auth-recovery.mjs';
import { buildRemediationPrompt } from './remediation-prompt-builder.mjs';
import {
  applyMergeAgentBrokerEnv,
  assertHarnessIdentityMatch,
  HarnessIdentityMismatchError,
  prepareClaudeCodeRemediationStartupEnv,
  prepareCodexRemediationStartupEnv,
  prepareGeminiRemediationStartupEnv,
  resolveClaudeCodeCliPath,
  resolveCodexAuthPath,
  resolveCodexCliPath,
  resolveCodexRemediationModel,
  resolveGeminiCliPath,
  resolveGeminiRemediationModel,
  spawnClaudeCodeRemediationWorker,
  spawnCodexRemediationWorker,
  spawnGeminiRemediationWorker,
  createLocalRemediationHandle,
} from './adapters/agent-runtime/local/remediation.mjs';
import { resolveConfiguredNonBlockingCodexModel } from './adapters/agent-runtime/local/non-blocking-codex-model.mjs';
import { classifyOperatorGatedFindings, holdForOperatorLabels } from './ama/operator-label-gates.mjs';
import {
  OAuthError,
  assertClaudeCodeOAuth,
  assertCodexOAuth,
  assertGeminiOAuth,
  assertRemediationWorkerOAuth,
  resetOAuthPreflightCache,
} from './remediation-oauth-preflight.mjs';
import {
  FOLLOW_UP_PROMPT_PATH,
  REMEDIATOR_PROMPT_SET,
  followUpJobRepoPrKey,
  loadFollowUpPromptTemplate,
} from './remediation-prompt.mjs';
import { OAUTH_ENV_STRIP_LIST } from './secret-source/env.mjs';
import { cloneRemediationWorkspace } from './remediation-workspace-clone.mjs';
import { drainRemediationJobs } from './remediation-parallel-drain.mjs';
import { DEFAULT_REMEDIATION_MAX_CONCURRENT_JOBS, REMEDIATION_MAX_CONCURRENT_JOBS_ENV, normalizeMaxConcurrentFollowUpJobs, resolveRemediationMaxConcurrentJobs } from './remediation-concurrency.mjs';
import { holdClaimedJobForCappedRemediator, stopClaimedJobForRefusedSubject, requeueClaimedFollowUpJobBeforeSpawn, requeueClaimedJobForConflictedBaseProbe } from './remediation-claimed-requeue.mjs';
import {
  loadRoleConfig,
  resetRoleConfigCache,
  resolveDefaultRemediator,
  validateStartupRoleConfig,
} from './role-config.mjs';
import { validateStartupRoleRegistry } from './role-registry.mjs';
import { validateStartupDeliveryIdentity } from './adapters/comms/github-pr-comments/delivery-identity.mjs';
import { applyPreSpawnLifecycleGate } from './follow-up-stuck-claim-sweep.mjs';
import { detectRemediationQuotaEvidence } from './remediation-quota-evidence.mjs';
import { settleMissingRemediationArtifact } from './remediation-missing-artifact.mjs';
import { settleQuotaExhaustedRemediation } from './remediation-quota-hold.mjs';
import { applyHqDispatchHandoffEnv, normalizeRemediationWorkerClass, remediationLaneModeRefusal, remediationLaneRuntimeMode, remediatorFallbackAudit, nextRoundReviewerModels, resolveRemediationWorkerClassWithFallback } from './remediation-worker-class-fallback.mjs';
import {
  DEFAULT_REPLIES_ROOT,
  HQ_REMEDIATION_DISPATCH_TRIGGER,
  digestWorkerFinalMessage,
  prepareHqReplyLandingPad,
  readWorkerFinalMessage,
  resolveHqReplyArtifactPath,
  resolveHqReplyPath,
  resolveHqRoot,
  resolveJobRelativePath,
  resolveLocalRepliesRoot,
  resolveRealPath,
  resolveRemediationReplyTarget,
  resolveReplyStorageKey,
  shouldUseHqIntegration,
  summarizeWorkerFinalMessage,
} from './remediation-reply-paths.mjs';
import {
  OSS_READINESS_APPLY_SCRIPT_ENV,
  OSS_READINESS_AUDIT_CHECK_NAME,
  applyOssReadinessRemediation,
  jobHasOssReadinessAuditFailure,
  pushOssReadinessRemediationCommit,
  resolveOssReadinessApplyScript,
  rollbackOssReadinessLocalCommit,
} from './remediation-oss-readiness.mjs';
import {
  assertWorkflowPushCapabilityForJob,
  extractChangedPathsFromJob,
  hasWorkflowGitHubAppPermission,
  hasWorkflowOAuthScope,
  inspectRemediationPushTokenCapability,
  isWorkflowPath,
  parseGitHubAppPermissions,
  parseOAuthScopesFromGhAuthStatus,
  parseOAuthScopesFromGhApiHeaders,
  remediationTouchesWorkflowFiles,
  resolveRemediationPushTokenIdentity,
  withGhGitCredentialEnv,
} from './remediation-workflow-push-capability.mjs';
import {
  auditWorkspaceForContamination,
  checkoutWorkspaceForRemediation,
  ensureJobBaseBranch,
  ensureJobBranchMetadata,
  fetchPRBranchMetadata,
  inspectWorkspaceState,
  inspectWorkspaceForRetry,
  preserveInvalidResumeWorkspace,
  resetWorkspaceDir,
  runWorkspaceGitWithTransientRetry,
} from './remediation-git-pr-io.mjs';
import { formatCiCheckList } from './ci-check-format.mjs';
import { inspectRemediationCiRegression } from './remediation-ci-regression.mjs';
import { requeueForWorkspaceResume, requeueRemediationCustodyHold, resumeLostRemediationWorker } from './remediation-worker-resume.mjs';
import { claimWithLivePrOwnerGate, createLivePrOwnerLookup, deferClaimedJobForLivePrOwner } from './remediation-live-pr-owner.mjs';
import {
  appendHqRemediationDispatchOptions,
  readHqRemediationDispatchContext,
  assertHqDispatchOwnerMatches,
  requireHqDispatchEnvValue,
  cancelHqDispatch,
  classifyHqDispatchFailure,
  normalizeHqWorkspaceDir,
  normalizeWorkerTerminalEvent,
  parseHqJsonObject,
  parseHqWorkerWorkspaceFromPayload,
  resolveHqBin,
  resolveHqWorkerWorkspace,
  workerTerminalEventMatches,
} from './remediation-hq-dispatch.mjs';
import {
  assessWorkerLiveness,
  assessWorkerLivenessDetailed,
  isWorkerProcessRunning,
  killDetachedWorkerProcessGroup,
} from './remediation-worker-liveness.mjs';
import {
  DEFAULT_REMEDIATOR_ENV,
  _isAgentOsRemediationMode,
  resolveAdversarialReviewAppMode,
  buildLegacyHqRemediationDispatchArgs,
  normalizeHqDispatchRepo,
  resolveRemediationDispatchPathForJob,
  resolveRemediationRuntimeMode,
  persistRemediationDispatchPath,
} from './remediation-dispatch-mode.mjs';
const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SOURCE_ROOT = dirname(dirname(resolveRealPath(fileURLToPath(import.meta.url))));
const REMEDIATION_LEGACY_UNSTAGE_COMMANDS = [
  'git rm --cached -- .adversarial-follow-up/remediation-reply.json 2>/dev/null || true',
  'git rm --cached -r -- .adversarial-follow-up/ 2>/dev/null || true',
];
const WORKSPACE_ARTIFACT_EXCLUDE_ENTRY = '.adversarial-follow-up/';
const DEFAULT_PATH_PREFIX = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const VALID_GITHUB_REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const REMEDIATION_WORKSPACE_ROOT_ENV = 'ADVERSARIAL_REMEDIATION_WORKSPACE_ROOT';
const HQ_REMEDIATION_WORKSPACE_SEGMENTS = ['adversarial-review', 'follow-up-workspaces'];

const REMEDIATION_CI_REGRESSION_RETRY_DELAY_MS = 60 * 1000;

function isoAfter(startIso, deltaMs) {
  const parsed = Date.parse(String(startIso || ''));
  const startMs = Number.isFinite(parsed) ? parsed : Date.now();
  return new Date(startMs + deltaMs).toISOString();
}

function buildCiRegressionRetryReason(job, ciGate) {
  return `Remediation for ${job.repo}#${job.prNumber} introduced or left failed CI on the current PR head: ${formatCiCheckList(ciGate.failedChecks)}. Requeueing so the next remediation worker fixes the CI regression before re-review.`;
}

class StartupContractError extends Error {
  constructor(reason, { violationType, requestedValue = null, resolvedValue = null, startupEvidence = null } = {}) {
    super(reason);
    this.name = 'StartupContractError';
    this.isPolicyViolation = true;
    this.violationType = violationType || 'conflicting-env-contract-breach';
    this.requestedValue = requestedValue;
    this.resolvedValue = resolvedValue;
    this.startupEvidence = startupEvidence;
  }
}

// ── Worker-class dispatcher ────────────────────────────────────────────────

function validateStartupRemediationConfig(env = process.env, opts = {}) {
  // Single fail-loud entry point: the loader walks the entire schema, so
  // schema errors in any section (not just the role keys) fail loud at
  // boot, including the promoted remediation concurrency knobs.
  validateStartupRoleConfig({ env, ...opts });
  // ARC-12: fail loud at boot on a malformed role registry or a workerClass
  // outside the hq-published roster (no-op while roles.registry is empty).
  validateStartupRoleRegistry({
    env,
    ...opts,
    workerClassOptions: { ...opts.workerClassOptions, readOnly: true },
  });
  // ARC-12 (review #631): comms delivery identity binding for every role.
  validateStartupDeliveryIdentity({
    env,
    ...opts,
    workerClassOptions: { ...opts.workerClassOptions, readOnly: true },
  });
  defaultRemediatorWorkerClassFromEnv(env, opts);
  resolveRemediationMaxConcurrentJobs(env);
  if (_isAgentOsRemediationMode(env)) {
    resolveHqRoot(env, { requireExists: true });
    requireHqDispatchEnvValue(
      env,
      'HQ_PARENT_SESSION',
      `HQ_PARENT_SESSION must be set when ${HQ_REMEDIATION_DISPATCH_TRIGGER}`
    );
    requireHqDispatchEnvValue(
      env,
      'HQ_PROJECT',
      `HQ_PROJECT must be set when ${HQ_REMEDIATION_DISPATCH_TRIGGER}`
    );
    assertHqDispatchOwnerMatches(env);
  }
}

// ARC-08: the remediation AgentRuntime facade. Collapses the former
// self-spawn-vs-hq fork into one port-shaped `run(request)` whose mode the
// health router selects (see `resolveRemediationRuntimeMode`). This is a
// DISPATCH-only port surface: `run()` performs the spawn/dispatch and returns a
// handle carrying the worker descriptor the rest of the pipeline persists via
// `markFollowUpJobSpawned`. Terminal observation (polling the local process
// group or the hq `dispatch_status`) stays with `reconcileFollowUpJob`, the
// subject-adapter reconcile pass — so `await`/`reattach` here fail loud rather
// than pretend to observe completion. `local` mode owns the model-specific CLI
// spawns (the former `spawnRemediationWorker` switch); `os` mode owns the
// app-contract / hq dispatch.
function createRemediationRuntime({
  // Bind the default in the factory scope: both the OS dispatch branch and the
  // local handle below receive this concrete value without caller injection.
  execFileImpl = execFileAsync,
  spawnImpl,
  execFileSyncImpl,
  env = process.env,
  now = () => new Date().toISOString(),
  processKillImpl = process.kill,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  shouldStop = () => false,
  waitForExitImpl,
  sleepImpl,
  pollMs,
  mesExecFileImpl = null,
  prepareLocalModelAuth = async () => {},
  minTokenLifetimeMs = 0,
} = {}) {
  async function run(request = {}) {
    const mode = request.mode;
    const requiresProducedAttestation = request.mesJob?.closureHandoff?.reason === 'final-fix-all';
    if (requiresProducedAttestation && mode !== 'os') {
      throw new Error('final-fix-all requires HQ launch custody; local spawn refused');
    }
    const workerClass = normalizeRemediationWorkerClass(request.role?.workerClass) || request.role?.workerClass;
    if (mode === 'os') {
      const worker = await dispatchRemediationViaHq({
        requiresProducedAttestation,
        priorLaunchRequestId: [...(request.mesJob?.remediationPlan?.retryHistory || [])]
          .reverse().find(retry => retry.worker?.launchRequestId)?.worker.launchRequestId || null,
        hqRoot: resolveHqRoot(env, { requireExists: true }),
        workerClass,
        repo: request.repo,
        prNumber: request.prNumber,
        branch: request.branch || null,
        promptPath: request.promptPath,
        replyPath: request.replyPath,
        launchRequestId: request.launchRequestId,
        jobId: request.jobId,
        modelResolution: ['codex', 'remediator-codex', 'remediator-codex-corp'].includes(workerClass)
          || request.modelResolution?.source === 'osg-remediator' ? request.modelResolution : null,
        requiresWorkflowPush: Boolean(request.requiresWorkflowPush),
        allowConflictedBase: Boolean(request.allowConflictedBase),
        kbSourceAgent: request.kbSourceAgent || null,
        execFileImpl,
        env,
        now,
      });
      const runRef = String(
        request.idempotencyKey || worker.launchRequestId || worker.processId || '',
      );
      const terminalOwnedByReconcile = () => {
        throw new Error(
          'remediation AgentRuntime is dispatch-only; reconcileFollowUpJob owns terminal observation',
        );
      };
      return {
        runRef,
        mode,
        worker,
        await: terminalOwnedByReconcile,
        reattach: terminalOwnedByReconcile,
        async cancel() {},
      };
    }
    if (mode === 'local') {
      const worker = (['codex', 'remediator-codex-corp'].includes(workerClass)
        ? spawnCodexRemediationWorker
        : ['claude-code', 'remediator-claude'].includes(workerClass)
          ? spawnClaudeCodeRemediationWorker
          : workerClass === 'gemini'
            ? spawnGeminiRemediationWorker
            : null);
      if (!worker) {
        throw new Error(`unknown remediation worker class: ${workerClass}`);
      }
      const assertHandoffLifetime = () => {
        if (minTokenLifetimeMs <= 0) return;
        const pushRoute = request.ownerPushRoute;
        const eligible = pushRoute
          ? pushRoute.expiresAtMs - Date.now() > minTokenLifetimeMs
          : followUpServiceTokenCoversHandoff({ env, minTokenLifetimeMs });
        if (!eligible) throw ownerAuthHold(request.repo, pushRoute?.capability || 'merge-agent',
          'local worker token lifetime cannot cover handoff');
      };
      assertHandoffLifetime();
      await ensureWorkerRegistryReadyImpl({env});
      if (shouldStop()) throw Object.assign(new Error('remediation stopped before local spawn'), {code: 'remediation-shutting-down'});
      // Check the worker's repository-scoped commit identity and physical
      // harness push provider before spawn. Enforcement throws on a mismatch.
      const enforceHarnessIdentity = isHarnessIdentityEnforcementEnabled(env);
      const harnessIdentityAuditSink = (record) => {
        try {
          const alert = deliverAlert(
            `[follow-up-remediation] harness identity ${record?.enforced ? 'FAIL-CLOSED' : 'WARNING'}: ${record?.message || 'mismatch'}`,
            {
              event: 'remediation-harness-identity-mismatch',
              payload: {
                workerClass: record?.workerClass || null,
                enforced: Boolean(record?.enforced),
                mismatches: record?.mismatches || [],
                checkedAt: record?.checkedAt || null,
              },
            }
          );
          if (alert && typeof alert.catch === 'function') alert.catch(() => {});
        } catch {
          // Audit delivery must never mask the enforcement decision.
        }
      };
      // Standalone calls still need one concrete pair shared by auth and spawn.
      const defaultModelClass = worker === spawnClaudeCodeRemediationWorker ? 'remediator-claude'
        : worker === spawnCodexRemediationWorker ? 'remediator-codex' : null;
      const modelResolution = request.mesJob ? await resolveLocalRemediationMes({
        job: request.mesJob, workerClass, modelResolution: request.modelResolution,
        workspaceDir: request.workspaceDir, env, execFileImpl: mesExecFileImpl,
      }) : request.modelResolution || (defaultModelClass ? resolveRemediationModel(defaultModelClass, { env }) : null);
      if (shouldStop()) throw Object.assign(new Error('remediation stopped before local auth'), {code: 'remediation-shutting-down'});
      await prepareLocalModelAuth(modelResolution);
      if (shouldStop()) throw Object.assign(new Error('remediation stopped before local spawn'), {code: 'remediation-shutting-down'});
      assertHandoffLifetime();
      const spawnedWorker = worker({
        workspaceDir: request.workspaceDir,
        repo: request.repo,
        promptPath: request.promptPath,
        outputPath: request.outputPath,
        logPath: request.logPath,
        replyPath: request.replyPath,
        hqRoot: request.hqRoot,
        launchRequestId: request.launchRequestId,
        jobId: request.jobId,
        modelResolution,
        requiresWorkflowPush: Boolean(request.requiresWorkflowPush),
        enforceHarnessIdentity,
        auditSink: harnessIdentityAuditSink,
        spawnImpl,
        execFileSyncImpl,
        sourceEnv: request.ownerPushRoute?.workerEnv(env) ?? env,
        workerClass: ['codex', 'remediator-codex-corp'].includes(workerClass) ? workerClass : undefined,
        gitIdentityWorkerClass: workerClass,
        now,
      });
      spawnedWorker.child?.once?.('error', (error) => {
        spawnedWorker.recordedOutcome = localWorkerErrorOutcome(spawnedWorker, error);
      });
      return createLocalRemediationHandle({
        runRef: String(
          request.idempotencyKey || spawnedWorker.launchRequestId || spawnedWorker.processId || '',
        ),
        worker: spawnedWorker,
        processKillImpl,
        execFileImpl,
        waitForExitImpl,
        sleepImpl,
        pollMs,
      });
    }
    throw new Error(`unknown remediation runtime mode: ${JSON.stringify(mode)}`);
  }

  return { run };
}

function resolveAdversarialReviewAppSubscribes(env = process.env, options = {}) {
  const cfg = loadRoleConfig({
    env,
    topPath: options.topPath,
    modulePaths: options.modulePaths,
    loaderImpl: options.loaderImpl,
    contextKey: 'apps.adversarial-review.subscribes',
  });
  const subscribes = cfg.get('apps.adversarial-review.subscribes', []);
  return Array.isArray(subscribes)
    ? subscribes.map((topic) => String(topic).trim()).filter(Boolean)
    : [];
}

async function dispatchRemediationViaHq({
  hqRoot,
  workerClass,
  repo,
  prNumber,
  branch = null,
  promptPath,
  replyPath,
  launchRequestId,
  jobId,
  modelResolution = null,
  requiresWorkflowPush = false,
  allowConflictedBase = false,
  requiresProducedAttestation = false,
  priorLaunchRequestId = null,
  kbSourceAgent = null,
  execFileImpl = execFileAsync,
  env = process.env,
  now = () => new Date().toISOString(),
  readPrTenureImpl = readPrTenure,
} = {}) {
  if (requiresProducedAttestation && (!jobId || !branch)) {
    throw new Error('final-fix-all HQ dispatch requires jobId and branch');
  }
  const hqOwnerUser = requiresProducedAttestation
    ? assertHqDispatchOwnerMatches({ ...env, HQ_ROOT: hqRoot }) : null;
  const { parentSession, project } = readHqRemediationDispatchContext(env);
  const ticketRef = String(jobId || launchRequestId || `PR-${prNumber}`).trim();
  const requestId = String(jobId || launchRequestId || ticketRef).trim();
  const appMode = resolveAdversarialReviewAppMode(env);
  // The App Contract endpoint currently omits model/reasoning overrides when
  // translating to hq dispatch. Use the existing direct transport only for
  // explicitly pinned non-blocking Codex rounds so the override takes effect.
  // It also forwards neither --pr/--branch nor --allow-conflicted-base, so a
  // CONFLICTING PR's round takes the direct transport too (REMCONFLICT-01).
  const prTenure = await readPrTenureImpl({ repo, prNumber, env });
  // The released app dispatch translator does not forward the PR alias.
  // Tenured stages use the existing native lane, retaining their role class.
  const useAppContract = !prTenure && appMode === 'agent-os' && !modelResolution && !allowConflictedBase
    && !requiresProducedAttestation && !kbSourceAgent;
  const hqBin = resolveHqBin(env);
  const dispatchEnv = { ...env };
  dispatchEnv.HQ_ROOT = hqRoot;
  const workflowPushBrokerEvidence = requiresWorkflowPush
    ? applyMergeAgentBrokerEnv(dispatchEnv, env, { workerClass, requiresWorkflowPush })
    : null;
  const legacyHqArgs = buildLegacyHqRemediationDispatchArgs({
    ticketRef, workerClass, repo, prNumber, branch, promptPath, parentSession, project, hqRoot, allowConflictedBase, kbSourceAgent,
  });
  appendHqRemediationDispatchOptions(legacyHqArgs, {
    requiresProducedAttestation, requestId, priorLaunchRequestId, modelResolution,
  });
  const ticket = useAppContract
    ? await (async () => {
        const connect = await loadAppSdkConnect();
        const os = await withAppContractTransientRetry(() => connect({
          app_id: 'adversarial-review',
          mode: appMode,
          hqRoot,
          subscribes: resolveAdversarialReviewAppSubscribes(env),
        }));
        return withAppContractTransientRetry(() => os.dispatch({
          request_id: requestId,
          ticket_ref: ticketRef,
          prompt: promptPath,
          worker_class: hqRemediationWorkerClass(workerClass),
          task_kind: 'coding',
          completion_shape: 'branch-push',
          required_outcome: 'push',
          ...(workflowPushBrokerEvidence?.enabled
            ? {
                credential_requirements: {
                  branch_push: {
                    provider: 'github-app-merge-agent',
                    reason: 'workflow-file-remediation',
                    permissions: { contents: 'write', workflows: 'write' },
                    broker_env: {
                      MERGE_AGENT_AUTH_VIA_BROKER: dispatchEnv.MERGE_AGENT_AUTH_VIA_BROKER || null,
                      OAUTH_BROKER_URL: dispatchEnv.OAUTH_BROKER_URL || null,
                      OAUTH_BROKER_STANDBY_URL: dispatchEnv.OAUTH_BROKER_STANDBY_URL || null,
                      OAUTH_BROKER_SHARED_SECRET_FILE: dispatchEnv.OAUTH_BROKER_SHARED_SECRET_FILE || null,
                      OAUTH_BROKER_MERGE_AGENT_PROVIDER: dispatchEnv.OAUTH_BROKER_MERGE_AGENT_PROVIDER || null,
                    },
                  },
                },
              }
            : {}),
          repo: normalizeHqDispatchRepo(repo),
          pr_number: prNumber,
          ...(workflowPushBrokerEvidence?.enabled ? {
            push_provider: 'github-app-merge-agent',
            requires_workflow_push: true,
          } : {}),
          // Omit `branch` when falsy so the agent-os wire payload matches the
          // native lane, which only appends `--branch` when truthy. `stripUndefined`
          // in the SDK client drops `undefined` but not `null`, so passing a falsy
          // branch through would serialize `branch: null` and diverge the two lanes.
          ...(branch ? { branch } : {}),
          hq_root: hqRoot,
          parent_session: parentSession,
          project,
        }));
      })()
    : parseHqJsonObject(
        (await execFileImpl(hqBin, legacyHqArgs, { env: dispatchEnv, maxBuffer: 5 * 1024 * 1024 })).stdout,
        'hq dispatch'
      );
  const launchRequestIdValue = String(ticket?.launch_request_id || ticket?.launchRequestId || ticket?.lrq || '').trim();
  const dispatchId = String(ticket?.dispatch_id || ticket?.dispatchId || '').trim();
  if (!launchRequestIdValue) {
    throw new Error('app-sdk dispatch ticket missing launch_request_id');
  }
  if (!dispatchId) {
    throw new Error('app-sdk dispatch ticket missing dispatch_id');
  }
  const actualWorkerClass = requiresProducedAttestation
    ? String(ticket.workerClass || ticket.worker_class || '').trim()
    : hqRemediationWorkerClass(workerClass);
  const validReceiptClass = kbSourceAgent
    ? actualWorkerClass === KB_WORKER_CLASS
    : Boolean(normalizeRemediationWorkerClass(actualWorkerClass));
  if (requiresProducedAttestation && !validReceiptClass) {
    throw new Error('final-fix-all HQ dispatch ticket missing valid workerClass');
  }
  const ticketWorkspaceDir = normalizeHqWorkspaceDir(ticket?.workspace_dir || ticket?.workspaceDir);
  // In agent-os mode the workspace is intentionally left unresolved at dispatch
  // (the App Contract ticket carries no workspace_dir) and is re-resolved later
  // at reconcile via `hq dispatch status <dispatchId>`. This non-obvious
  // dependency is load-bearing for branch-contamination audits.
  const workspaceDir = useAppContract || requiresProducedAttestation
    ? ticketWorkspaceDir
    : await resolveHqWorkerWorkspace({
        worker: {
          dispatchId,
          hqRoot,
        },
        execFileImpl,
        env,
      });
  return {
    model: normalizeRemediationWorkerClass(actualWorkerClass) || actualWorkerClass,
    ...(actualWorkerClass === hqRemediationWorkerClass(workerClass) ? modelResolution || {} : {}),
    workerClass: actualWorkerClass,
    ...(prTenure ? { originTenureId: prTenure.tenureId } : {}),
    state: 'spawned',
    spawnedAt: now(),
    promptPath,
    outputPath: null,
    logPath: null,
    replyPath,
    dispatchMode: 'hq',
    completionShape: 'branch-push',
    ...(requiresProducedAttestation ? { requiresProducedAttestation: true, hqOwnerUser,
      custodyRepo: normalizeHqDispatchRepo(repo), custodyBranch: branch } : {}),
    requiresWorkflowPush: Boolean(requiresWorkflowPush),
    workflowPushBroker: workflowPushBrokerEvidence,
    launchRequestId: launchRequestIdValue,
    dispatchId,
    requestId,
    workspaceDir,
    hqRoot,
    hqParentSession: parentSession,
    hqProject: project,
    ticketRef,
    watchUrl: typeof ticket?.watch_url === 'string' ? ticket.watch_url : ticket?.watchUrl,
    auditRef: typeof ticket?.audit_ref === 'string' ? ticket.audit_ref : ticket?.auditRef,
    ...(appMode === 'agent-os' ? {} : { command: [hqBin, ...legacyHqArgs] }),
  };
}

function buildInheritedPath(currentPath = process.env.PATH || '') {
  const segments = [...DEFAULT_PATH_PREFIX, ...String(currentPath).split(':').filter(Boolean)];
  return [...new Set(segments)].join(':');
}

function assertValidRepoSlug(repo) {
  const value = String(repo ?? '').trim();
  if (!VALID_GITHUB_REPO_SLUG.test(value)) {
    throw new Error(`Invalid GitHub repo slug: ${repo}`);
  }
  if (value.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`Invalid GitHub repo slug: ${repo}`);
  }
  return value;
}

function isPathInsideOrEqual(rootPath, candidatePath) {
  if (!rootPath || !candidatePath) return false;
  const root = resolveRealPath(resolve(rootPath));
  const candidate = resolveRealPath(resolve(candidatePath));
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function resolveRemediationWorkspaceRoot({
  rootDir = ROOT,
  env = process.env,
  loadConfigImpl,
} = {}) {
  const configuredRoot = String(env[REMEDIATION_WORKSPACE_ROOT_ENV] || '').trim();
  const hqRoot = String(env.HQ_ROOT || '').trim();
  const workspaceRoot = configuredRoot
    ? resolve(configuredRoot)
    : hqRoot
      ? resolve(hqRoot, ...HQ_REMEDIATION_WORKSPACE_SEGMENTS)
      : getFollowUpJobDir(rootDir, 'workspaces');

  const sourceRoot = resolve(rootDir);
  const deployCheckout = resolveDeployCheckout(env, { sourceRoots: [ROOT, SOURCE_ROOT, sourceRoot], loadConfigImpl });
  const externalRootConfigured = Boolean(configuredRoot || hqRoot);
  if (!externalRootConfigured && isPathInsideOrEqual(deployCheckout, sourceRoot)) {
    throw new Error(
      `${REMEDIATION_WORKSPACE_ROOT_ENV} or HQ_ROOT must be set before spawning remediation workers ` +
      `from the deploy checkout (${deployCheckout}); refusing to create mutable worker clones under live source`
    );
  }

  if (isPathInsideOrEqual(deployCheckout, workspaceRoot)) {
    throw new Error(
      `Invalid remediation workspace root: ${workspaceRoot} is inside deploy checkout ${deployCheckout}`
    );
  }
  if (externalRootConfigured && isPathInsideOrEqual(SOURCE_ROOT, workspaceRoot)) {
    throw new Error(`Invalid remediation workspace root: ${workspaceRoot} is inside source checkout ${SOURCE_ROOT}`);
  }

  return workspaceRoot;
}

function hasPathSuffixSegments(candidatePath, segments) {
  const parts = resolve(candidatePath).split('/').filter(Boolean);
  if (parts.length < segments.length) {
    return false;
  }
  return segments.every((segment, index) => parts[parts.length - segments.length + index] === segment);
}

function remediationWorkspaceRootCandidates(rootDir, env = process.env) {
  const candidates = new Set([
    resolve(getFollowUpJobDir(rootDir, 'workspaces')),
  ]);

  const configuredRoot = String(env[REMEDIATION_WORKSPACE_ROOT_ENV] || '').trim();
  if (configuredRoot) {
    candidates.add(resolve(configuredRoot));
  }

  const hqRoot = String(env.HQ_ROOT || '').trim();
  if (hqRoot) {
    candidates.add(resolve(hqRoot, ...HQ_REMEDIATION_WORKSPACE_SEGMENTS));
  }

  return [...candidates];
}

function isLegitimateStoredWorkspaceRoot(rootDir, absolutePath, env = process.env) {
  const allowedRoots = remediationWorkspaceRootCandidates(rootDir, env);
  if (allowedRoots.some((candidate) => isPathInsideOrEqual(candidate, absolutePath))) {
    return true;
  }
  return hasPathSuffixSegments(absolutePath, HQ_REMEDIATION_WORKSPACE_SEGMENTS);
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

function ensureWorkspaceRootDir(workspaceRootDir, env = process.env) {
  try {
    mkdirSync(workspaceRootDir, { recursive: true });
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      const hqRoot = String(env.HQ_ROOT || '').trim() || '(unset)';
      const runtimeUser = runtimeUsername(env);
      throw new Error(
        `Could not create remediation workspace root ${workspaceRootDir}: ` +
        `${err.code} while running as ${runtimeUser} with HQ_ROOT=${hqRoot}. ` +
        `Provision the HQ remediation directories with a writable ownership/mode for the runtime user before retrying.`
      );
    }
    throw err;
  }
}

function serializeWorkerPath(rootDir, absolutePath) {
  const resolvedPath = resolve(absolutePath);
  const rel = relative(rootDir, resolvedPath);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
    return rel;
  }
  return resolvedPath;
}

async function prepareWorkspaceForJob({
  rootDir = ROOT,
  workspaceRootDir: callerWorkspaceRootDir,
  job,
  workerClass = DEFAULT_REMEDIATION_WORKER_CLASS,
  env = process.env,
  execFileImpl = execFileAsync,
  log = console,
  selectReadRoute = selectRemediationReadRoute,
  ownerReadRoute,
}) {
  const repo = assertValidRepoSlug(job.repo);
  const ownerRoute = ownerReadRoute === undefined
    ? await selectReadRoute({ repo, reviewerRole: job.reviewerRole, reviewerModel: job.reviewerModel, env })
    : ownerReadRoute;
  const startedAt = Date.now();
  let checkoutStartedAt = startedAt;
  let cloneSource = 'reused';
  // An explicit caller root must not be redirected by inherited host settings.
  const workspaceRootDir = resolveRemediationWorkspaceRoot({ rootDir, env: callerWorkspaceRootDir
    ? { ...env, [REMEDIATION_WORKSPACE_ROOT_ENV]: callerWorkspaceRootDir }
    : env });
  const workspaceDir = join(workspaceRootDir, job.jobId);
  ensureWorkspaceRootDir(workspaceRootDir, env);
  const retryHistory = job?.remediationPlan?.retryHistory || [];
  let prBranchMetadataPromise = null;
  const loadPRBranchMetadata = () => {
    prBranchMetadataPromise ||= fetchPRBranchMetadata({ repo, prNumber: job.prNumber, execFileImpl, env, ownerRoute });
    return prBranchMetadataPromise;
  };
  if (ownerRoute) {
    const metadata = await loadPRBranchMetadata();
    if (!metadata.branch || metadata.headRepo?.toLowerCase() !== repo.toLowerCase()) {
      throw ownerAuthHold(repo, 'same-repository PR branch', 'fork or missing head repository');
    }
  }
  const preservedMetadataReason = await preserveUnsafeWorkspaceMetadata({
    workspaceDir, workspaceRootDir, jobId: job.jobId, repo, execFileImpl, log,
  });
  const { workspaceState, resumeEligible } = await inspectWorkspaceForRetry({
    workspaceDir, workspaceRootDir, jobId: job.jobId, expectedRepo: repo, retryHistory, execFileImpl, log,
  });
  if (preservedMetadataReason) {
    workspaceState.reset = true;
    workspaceState.reason = preservedMetadataReason;
  }

  if (!existsSync(join(workspaceDir, '.git'))) {
    // Clone with plain `git` over HTTPS rather than `gh repo clone`. `gh repo
    // clone` resolves the repo through GraphQL, which shares a token's
    // GraphQL rate-limit pool that gets exhausted first under a heavy push —
    // wedging every remediation spawn with "API rate limit already exceeded".
    // `git clone` uses the git smart-HTTP protocol (a separate, far larger
    // limit). Authentication goes through `gh auth git-credential`, scoped
    // inline via GH_GIT_CREDENTIAL_ENV, so it works from the daemon's exported
    // GITHUB_TOKEN even on a host where `gh auth setup-git` was never run; no
    // token is passed on argv or written into .git/config. Verified to succeed
    // even when the token's GraphQL budget is fully exhausted.
    const { baseBranch } = await loadPRBranchMetadata();
    cloneSource = await cloneRemediationWorkspace({
      rootDir, repo, domainId: job.domainId || 'code-pr', baseBranch, workspaceDir, resetWorkspaceDir, log,
      clone: args => runWorkspaceGitWithTransientRetry(args, {
        execFileImpl,
        repo,
        ownerRoute,
        options: { maxBuffer: 10 * 1024 * 1024, env: withGhGitCredentialEnv(env) },
      }),
    });
  }

  await configureRemediationWorkspaceIdentityWithConfig({ workspaceDir, workerClass, repo, env, execFileImpl });

  // Install the worker-provenance commit-msg hook in this workspace's
  // .git/hooks. The hook reads worker-context env vars at commit time
  // and appends Worker-Class / Worker-Job-Id / Worker-Run-At trailers
  // so each commit carries durable audit metadata in the immutable
  // commit object (no separate ledger lookup required to know what
  // pipeline produced the commit). Per-job clone = per-job hooks dir;
  // cannot leak into other repos. Idempotent: if a previous consume of
  // this job already installed the hook, we just overwrite it with the
  // current source — guaranteeing the deployed hook never drifts from
  // the version checked into this branch.
  installWorkerProvenanceHook(workspaceDir);

  const { baseBranch, branch: headRef, headRepo } = await loadPRBranchMetadata();
  const resumeRequested = resumeEligible && !workspaceState.reset && workspaceState.reason !== 'missing';
  checkoutStartedAt = Date.now();
  let checkout;
  try {
    checkout = await checkoutWorkspaceForRemediation({
      workspaceDir, workspaceRootDir, job, repo, baseBranch, headRef, headRepo, resumeRequested,
      fetchEnv: withGhGitCredentialEnv(env), ownerRoute, execFileImpl, log,
    });
  } catch (err) {
    if (!resumeRequested || !String(err?.message).startsWith('resume-impossible:')) throw err;
    preserveInvalidResumeWorkspace({ workspaceDir, workspaceRootDir, jobId: job.jobId, reason: err.message, log });
    return prepareWorkspaceForJob({
      rootDir,
      workspaceRootDir,
      job: { ...job, remediationPlan: { ...job.remediationPlan, retryHistory: retryHistory.slice(0, -1) } },
      workerClass, env, execFileImpl, log, selectReadRoute,
    });
  }
  const { resumed, resumePatchPath } = checkout;
  log.info?.(`[follow-up-remediation] workspace preparation repo=${repo} jobId=${job.jobId} source=${cloneSource} clone_fetch_ms=${checkoutStartedAt - startedAt} checkout_ms=${Date.now() - checkoutStartedAt}`);
  return {
    workspaceDir,
    workspaceState: resumed
      ? { action: 'resumed', reason: 'preserved-local-commits-and-diff', resumePatchPath }
      : workspaceState.reset
      ? { action: 'recloned', reason: workspaceState.reason }
      : { action: 'reused', reason: workspaceState.reason },
  };
}

function resolveWorkerStoredPath(rootDir, storedPath, {
  label,
  allowMissing = true,
  workspaceRootDir = null,
} = {}) {
  if (!storedPath) {
    return null;
  }

  const value = String(storedPath);
  if (!isAbsolute(value)) {
    return resolveJobRelativePath(rootDir, value, { label, allowMissing });
  }

  const absolutePath = resolve(value);
  const allowedWorkspaceRoot = workspaceRootDir
    ? resolve(workspaceRootDir)
    : resolveRemediationWorkspaceRoot({ rootDir });
  if (!isPathInsideOrEqual(allowedWorkspaceRoot, absolutePath)) {
    throw new Error(`Invalid ${label}: absolute path escapes remediation workspace root`);
  }
  if (!allowMissing && !existsSync(absolutePath)) {
    throw new Error(`Invalid ${label}: path does not exist`);
  }
  return absolutePath;
}

function resolveStoredWorkspaceRoot(rootDir, storedPath, {
  allowMissing = true,
  env = process.env,
  log = console,
} = {}) {
  if (!storedPath) {
    return null;
  }

  const value = String(storedPath);
  const absolutePath = isAbsolute(value)
    ? resolve(value)
    : resolveJobRelativePath(rootDir, value, { label: 'workspaceRoot', allowMissing });
  if (!isLegitimateStoredWorkspaceRoot(rootDir, absolutePath, env)) {
    log.warn?.(
      `[follow-up-remediation] Ignoring persisted workspaceRoot outside allowed remediation roots: ${absolutePath}`
    );
    return null;
  }
  if (!allowMissing && !existsSync(absolutePath)) {
    throw new Error('Invalid workspaceRoot: path does not exist');
  }
  return absolutePath;
}

async function ensureWorkspaceArtifactExclude(workspaceDir, {
  execFileImpl = execFileAsync,
  entry = WORKSPACE_ARTIFACT_EXCLUDE_ENTRY,
} = {}) {
  const { stdout } = await execFileImpl('git', ['rev-parse', '--git-path', 'info/exclude'], {
    cwd: workspaceDir,
  });
  const gitPath = String(stdout ?? '').trim() || '.git/info/exclude';
  const excludePath = resolve(workspaceDir, gitPath);
  const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  if (lines.includes(entry)) {
    return excludePath;
  }
  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  mkdirSync(dirname(excludePath), { recursive: true });
  writeFileSync(excludePath, `${existing}${prefix}${entry}\n`, 'utf8');
  return excludePath;
}

// Workspace containment guard for worker-written artifacts. Performs both
// a lexical check (catches `../escape` paths from a forged or stale job
// record) and a realpath check (catches in-workspace symlinks pointing
// outside the workspace). Without the realpath leg, a symlink planted
// inside `.adversarial-follow-up/` could redirect reconcile to read a
// forged remediation-reply.json from anywhere on disk and drive
// `completed`/`stopped` plus a watcher-row reset off it.
function assertContainedInWorkspace(label, workspaceDir, candidate) {
  if (!workspaceDir || !candidate) return;

  const lexicalRel = relative(workspaceDir, candidate);
  if (lexicalRel.startsWith('..') || lexicalRel === '' || isAbsolute(lexicalRel)) {
    throw new Error(`Invalid ${label}: path escapes workspaceDir`);
  }

  if (existsSync(candidate)) {
    const stat = lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      throw new Error(`Invalid ${label}: symbolic links are not allowed`);
    }
  }

  const realCandidate = resolveRealPath(candidate);
  const realWorkspace = resolveRealPath(workspaceDir);
  const realRel = relative(realWorkspace, realCandidate);
  if (realRel.startsWith('..') || realRel === '' || isAbsolute(realRel)) {
    throw new Error(`Invalid ${label}: resolved path escapes workspaceDir`);
  }
}

function buildReconciliationPaths(rootDir, job) {
  const worker = job?.remediationWorker || {};
  const replyTarget = resolveRemediationReplyTarget(process.env, { requireExists: false });
  const replyStorageKey = resolveReplyStorageKey(job);
  const { replyPath: expectedReplyPath } = replyTarget.resolvePath({
    launchRequestId: replyStorageKey,
  });
  const storedWorkspaceRoot = worker.workspaceRoot || job.workspaceRoot || null;
  const workspaceRootDir = resolveStoredWorkspaceRoot(rootDir, storedWorkspaceRoot)
    || resolveRemediationWorkspaceRoot({ rootDir });
  const workspaceDir = resolveWorkerStoredPath(rootDir, job.workspaceDir || worker.workspaceDir || null, {
    label: 'workspaceDir',
    workspaceRootDir,
  });
  const resolvedWorkspaceDir = workspaceDir || join(workspaceRootDir, job.jobId);
  const outputPath = resolveWorkerStoredPath(rootDir, worker.outputPath || null, {
    label: 'outputPath',
    workspaceRootDir,
  });
  const logPath = resolveWorkerStoredPath(rootDir, worker.logPath || null, {
    label: 'logPath',
    workspaceRootDir,
  });
  const storedReplyPath = worker.replyPath || job?.remediationReply?.path || null;
  let replyPath = expectedReplyPath;
  let legacyReplyPath = join(resolvedWorkspaceDir, '.adversarial-follow-up', 'remediation-reply.json');
  if (storedReplyPath && isAbsolute(storedReplyPath)) {
    if (replyTarget.mode === 'hq') {
      replyPath = resolveHqReplyArtifactPath(storedReplyPath, { hqRoot: replyTarget.root });
    } else {
      replyPath = resolve(storedReplyPath);
      const rel = relative(replyTarget.root, replyPath);
      if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new Error(`Invalid local remediation reply path outside replies root: ${replyPath}`);
      }
    }
  } else if (storedReplyPath) {
    legacyReplyPath = resolveJobRelativePath(rootDir, storedReplyPath, {
      label: 'replyPath',
    });
  }

  assertContainedInWorkspace('outputPath', resolvedWorkspaceDir, outputPath);
  assertContainedInWorkspace('logPath', resolvedWorkspaceDir, logPath);
  if (legacyReplyPath) {
    assertContainedInWorkspace('legacyReplyPath', resolvedWorkspaceDir, legacyReplyPath);
  }

  return {
    workspaceDir: resolvedWorkspaceDir,
    workspaceRootDir,
    outputPath,
    logPath,
    replyPath,
    legacyReplyPath,
  };
}

async function postReconcileOutcomeCommentSafe({
  rootDir,
  jobPath,
  job,
  worker,
  action,
  reply = null,
  reReview = null,
  failure = null,
  scopeDisclosure,
  postCommentImpl,
  alreadyTerminal = false,
  now = () => new Date().toISOString(),
  log = console,
}) {
  // Idempotency — when `moveTerminalJobRecord` reports the job was
  // already moved by another process (concurrent reconcile race),
  // that other process is already responsible for the comment. We
  // MUST NOT also post; doing so would produce duplicate public PR
  // comments. This is the alreadyTerminal short-circuit demanded by
  // PR #18 round 3 review (blocking #1, race A).
  if (alreadyTerminal) {
    log.error?.(`[follow-up-remediation] skipping comment post — terminal move already owned by another process (jobPath=${jobPath || 'unknown'})`);
    return;
  }

  // Best-effort: never let a post failure throw out of reconcile.
  // recordInitialCommentDelivery handles the durability-first stamp
  // (write attempting=true → call gh → write final result), the
  // claim lock (concurrent-retry idempotency, race B), and the
  // poster-throws-synthesizes-failure path. We just hand it the
  // ingredients and let it own the lifecycle.
  try {
    const workerClass = resolveReconcileWorkerClass(job, worker);
    const body = buildRemediationOutcomeCommentBody({
      workerClass,
      worker,
      action,
      job,
      reply,
      reReview,
      failure,
      scopeDisclosure,
    });
    if (jobPath) {
      await recordInitialCommentDelivery({
        rootDir,
        jobPath,
        body,
        repo: job?.repo,
        prNumber: job?.prNumber,
        workerClass,
        revisionRef: job?.revisionRef || null,
        round: job?.remediationPlan?.currentRound || null,
        kind: 'remediation-reply',
        postCommentImpl: (args) => postRemediationCommentWithCapture({
          rootDir,
          ...args,
          attemptNumber: remediationAttemptNumber(job),
          postCommentImpl,
          log,
        }),
        postCommentArgs: {
          repo: job?.repo,
          prNumber: job?.prNumber,
          workerClass,
          body,
          log,
        },
        now,
        log,
      });
    } else {
      // No jobPath (defensive — shouldn't happen on reconcile path)
      // means we can't stamp delivery state durably. Still attempt
      // the post for operator visibility, but log the gap.
      log.error?.('[follow-up-remediation] posting comment without a jobPath — no durable delivery record');
      await postRemediationCommentWithCapture({
        rootDir,
        repo: job?.repo,
        prNumber: job?.prNumber,
        attemptNumber: remediationAttemptNumber(job),
        workerClass,
        body,
        postCommentImpl,
        log,
      });
    }
  } catch (err) {
    log.error?.(`[follow-up-remediation] PR comment post threw (non-fatal): ${err.message}`);
  }
}

async function postRemediationCommentWithCapture({
  rootDir = ROOT,
  repo,
  prNumber,
  attemptNumber,
  workerClass,
  body,
  postCommentImpl = postRemediationOutcomeComment,
  captureImpl = captureRemediationBodyAfterPost,
  postedAt = null,
  log = console,
} = {}) {
  body = filterGitHubBody(body, { repo, rootDir });
  const result = await postCommentImpl({
    repo,
    prNumber,
    workerClass,
    body,
    log,
  });
  if (result?.posted) {
    // Capture postedAt AFTER the post returns so the lookup window
    // brackets the GitHub-assigned `created_at` (set by GH during post
    // handling), not the pre-post call time.
    const effectivePostedAt = postedAt || new Date().toISOString();
    await captureImpl(rootDir, {
      repo,
      prNumber,
      attemptNumber: Number(attemptNumber),
      workerClass,
      body,
      postedAt: effectivePostedAt,
      log,
    });
  }
  return result;
}

// Cancellation failure is not evidence that execution ended. Keep the same
// in-progress owner eligible for status/reply reconciliation on the next tick.
export function retainFollowUpJobAfterCancelFailure({
  rootDir, job, jobPath, worker, cancellation, action,
  now = () => new Date().toISOString(), log = console,
}) {
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    let current;
    try { current = readFollowUpJob(jobPath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { action: 'skipped', reason: 'cancellation-custody-changed', job, jobPath };
    }
    if (current.status !== 'in_progress' || current.remediationWorker?.state !== 'spawned'
      || ['dispatchMode', 'dispatchId', 'launchRequestId', 'processId', 'spawnedAt']
        .some(key => current.remediationWorker?.[key] !== worker?.[key])) {
      return { action: 'skipped', reason: 'cancellation-custody-changed', job: current, jobPath };
    }
    const reason = worker?.dispatchMode === 'hq' ? 'hq-dispatch-cancel-failed' : 'worker-cancellation-failed';
    const retained = { ...current, remediationWorker: { ...current.remediationWorker, cancellation,
      cancellationHold: { action, reason, attemptedAt: now() } } };
    writeFollowUpJob(jobPath, retained);
    log?.warn?.(`[follow-up-remediation] cancellation custody retained job=${job.jobId} reason=${reason}`);
    return { action: 'active', reason, job: retained, jobPath };
  });
}

async function reconcileFollowUpJob(args = {}) {
  return withRepositoryStateCycle(args.rootDir || ROOT, () => reconcileFollowUpJobWithinRepositoryCycle(args));
}

async function reconcileFollowUpJobWithinRepositoryCycle({
  rootDir = ROOT,
  job,
  jobPath,
  now = () => new Date().toISOString(),
  isWorkerRunning = isWorkerProcessRunning,
  postCommentImpl = postRemediationOutcomeComment,
  requestReviewRereviewImpl = requestReviewRereview,
  requestWatcherWakeImpl = requestWatcherWake,
  requestRereviewWakeImpl = requestRereviewWake,
  resolvePRLifecycleImpl = resolvePRLifecycle,
  auditWorkspaceForContaminationImpl = auditWorkspaceForContamination,
  inspectRemediationCiRegressionImpl = inspectRemediationCiRegression,
  deliverAlertImpl = deliverAlert,
  execFileImpl = execFileAsync,
  workerTerminalEvent = null,
  sendWorkerSignalImpl = sendWorkerSignal,
  log = console,
} = {}) {
  const finalFixAll = job.closureHandoff?.reason === 'final-fix-all';
  if (job.ciInfrastructureWait) {
    if (Date.parse(job.ciInfrastructureWait.nextProbeAt) > Date.parse(now())) {
      return { action: 'active', reason: 'ci-infrastructure', job, jobPath };
    }
    const lifecycle = await resolveJobPRLifecycleSafe({ rootDir, job, resolvePRLifecycleImpl, execFileImpl, log });
    if (lifecycle?.source !== 'live') {
      deferCiInfrastructureProbe({ rootDir, jobPath, now: now() });
      return { action: 'active', reason: 'ci-infrastructure-lifecycle-pending', job, jobPath };
    }
    if (lifecycle?.source === 'live' && lifecycle.prState === 'open'
      && lifecycle.headSha === job.ciInfrastructureWait.headSha) {
      const ciGate = await inspectRemediationCiRegressionImpl({ repo: job.repo, prNumber: job.prNumber, execFileImpl, log });
      if (ciGate.headSha === lifecycle.headSha) {
        if (ciGate.state === 'green') {
          const proof = findWorkerPublishedHead({ rootDir, job, headSha: lifecycle.headSha });
          if (proof) {
            job = clearCiInfrastructureWait({ rootDir, jobPath, expectedWait: job.ciInfrastructureWait });
            if (job.ciInfrastructureWait) return { action: 'active', reason: 'ci-infrastructure', job, jobPath };
            // Advisory CI scope needs the ordinary audited closeout below.
            if (!canCarryAdvisoryCiSource(job, proof.reply, proof)) {
              const completed = completeKnownWorkerPublish({ proof, rootDir, jobPath, ciGate, lifecycle,
                completedAt: now(), requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
              if (completed) return completed;
            }
          }
        }
        if (ciGate.state === 'infrastructure') {
          try {
            await recoverInfrastructureChecks({ rootDir, repo: job.repo, prNumber: job.prNumber,
              headSha: ciGate.headSha, failedChecks: ciGate.failedChecks, pendingChecks: ciGate.pendingChecks, execFileImpl });
          } catch (error) { log.warn?.(`[follow-up-remediation] Infrastructure CI recovery unavailable: ${error.message}`); }
        }
        const held = holdRemediationForCiInfrastructure({ rootDir, jobPath, ciGate, now: now() });
        if (held) return held;
        const resumed = await resumeCiInfrastructureRound({ rootDir, jobPath, ciGate, now: now(), execFileImpl });
        if (resumed?.action === 'continue') job = resumed.job;
        else if (resumed) return resumed;
      }
      if (job.ciInfrastructureWait) {
        deferCiInfrastructureProbe({ rootDir, jobPath, now: now() });
        return { action: 'active', reason: 'ci-infrastructure-evidence-pending', job, jobPath };
      }
    }
    if (lifecycle.prState !== 'open' || (lifecycle.headSha && lifecycle.headSha !== job.ciInfrastructureWait?.headSha)) {
      job = clearCiInfrastructureWait({ rootDir, jobPath, expectedWait: job.ciInfrastructureWait });
      if (job.ciInfrastructureWait) return { action: 'active', reason: 'ci-infrastructure', job, jobPath };
    }
    // Ordinary authoritative lifecycle gates still own closed/moved heads.
  }
  let worker = job?.remediationWorker;
  const isHqWorker = worker?.dispatchMode === 'hq' && typeof worker?.dispatchId === 'string' && worker.dispatchId.trim();
  if ((!isHqWorker && !worker?.processId && !recordedInfrastructureReason(worker?.recordedOutcome)) || worker?.state !== 'spawned') {
    // Restart/reclaim can lose top-level runtime metadata while the round survives.
    const lifecycle = await resolveJobPRLifecycleSafe({ rootDir, job, resolvePRLifecycleImpl, execFileImpl, log });
    const completed = completeLiveWorkerPublishedHead({ rootDir, jobPath, lifecycle, completedAt: now(), requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
    if (completed) return { action: 'completed', ...completed };
    return {
      action: 'skipped',
      reason: 'missing-worker-metadata',
      job,
      jobPath,
    };
  }

  let paths = null;
  let pathsError = null;
  const terminalEventEvidence = readDispatchStatus(workerTerminalEvent);
  if (terminalEventEvidence.terminal && terminalEventEvidence.succeeded
    && workerTerminalEventMatches(worker, workerTerminalEvent)) {
    try {
      paths = buildReconciliationPaths(rootDir, job);
    } catch (err) {
      pathsError = err;
    }
  }

  const liveness = await assessWorkerLivenessDetailed(job, {
    now,
    isWorkerRunning,
    execFileImpl,
    workerTerminalEvent,
    workerTerminalReplyPath: paths?.replyPath || null,
  });
  if (isHqWorker) {
    job = recordHqLaunchObservation({ job, jobPath, liveness, observedAt: now() });
    worker = job.remediationWorker;
  }
  if (liveness.reason === 'hq-dispatch-publication-pending') {
    // HQ still owns the publication decision, so reconciliation waits for its terminal status.
    return { action: 'active', reason: liveness.reason, job, jobPath };
  }
  if (!isHqWorker && liveness.state === 'exited') cleanupServiceCodexAuth(worker);
  const publication = await observePublicationRefusal({ rootDir, job, jobPath, worker, liveness, isHqWorker, now, log,
    resolvePaths: () => buildReconciliationPaths(rootDir, job), buildCommentDelivery: buildReconcileCommentDelivery,
    postOutcomeComment: postReconcileOutcomeCommentSafe, postCommentImpl });
  if (publication.result) return publication.result;
  const { publicationFailure, publicationReply, publicationWorkspace, publicationReplyPath,
    handoffAt, currentPublicationFailure } = publication;
  const lifecycle = await resolveJobPRLifecycleSafe({
    rootDir,
    job,
    resolvePRLifecycleImpl,
    execFileImpl,
    log,
  });
  const lifecycleStop = await activeRemediationStopDecision({
    lifecycle, liveness, job, rootDir, execFileImpl,
    buildReconciliationPathsImpl: buildReconciliationPaths,
    parseHqWorkerWorkspaceFromPayloadImpl: parseHqWorkerWorkspaceFromPayload,
  });
  if (liveness.state === 'exited' && !lifecycleStop && currentPublicationFailure
    && publicationFailure.code === FACTORY_CUSTODY_HOLD) {
    return settlePublicationCustodyHold({ rootDir, job, jobPath, worker, failure: publicationFailure,
      hqRoot: worker.hqRoot || (process.env.HQ_ROOT ? resolveHqRoot(process.env) : rootDir),
      workspaceDir: publicationWorkspace, requeuedAt: handoffAt, execFileImpl, log });
  }
  // A publisher from before scope observation can still leave this sidecar.
  const canRetryLegacyScope = liveness.state === 'exited' && currentPublicationFailure
    && publicationFailure.code === REMEDIATION_SCOPE_UNPROVEN && !lifecycleStop
    && Number(job.remediationPlan?.transientRetries || 0) < resolveMaxTransientRemediationRetries();
  if (canRetryLegacyScope && lifecycle?.source !== 'live') {
    return { action: 'active', reason: 'publication-scope-lifecycle-pending', job, jobPath };
  }
  if (canRetryLegacyScope && lifecycle?.prState === 'open'
    // The attempt matcher requires a full SHA. Keep the head check explicit here.
    && publicationFailure.expectedRemoteSha
    && lifecycle.headSha === publicationFailure.expectedRemoteSha) {
    const requeued = requeueInProgressFollowUpJobForRetry({
      rootDir, jobPath, requeuedAt: handoffAt, allowDirectWorkerRetry: true,
      retryReason: 'The previous publisher could not read required remediation scope evidence.',
      retryMetadata: { code: REMEDIATION_SCOPE_UNPROVEN },
    });
    return { action: 'requeued', reason: REMEDIATION_SCOPE_UNPROVEN, ...requeued };
  }
  if (liveness.state === 'exited' && currentPublicationFailure && isPublicationHandoffCode(publicationFailure.code)
    && !['merged', 'closed'].includes(lifecycle?.prState)) {
    // A job-bound sidecar must retain the existing credential-only refund.
    // Independent failures or changed heads still fall through to owner custody.
    const refund = publicationFailure.code === CREDENTIAL_REFRESH_UNAVAILABLE && await settleInfrastructureRemediationRound({
      rootDir, job, jobPath, worker, liveness, lifecycle, lifecycleStop, completedAt: handoffAt,
      publicationFailure, publicationReply,
      isHqWorker, resolvePathsImpl: () => buildReconciliationPaths(rootDir, job),
      postOutcomeComment: postReconcileOutcomeCommentSafe, postCommentImpl, now, log,
    });
    if (refund) return refund;
    return settlePublicationHandoff({ rootDir, job, jobPath, worker,
      hqRoot: worker.hqRoot || (process.env.HQ_ROOT ? resolveHqRoot(process.env) : rootDir),
      failure: publicationFailure, lifecycle, lifecycleStop, workspaceDir: publicationWorkspace, replyPath: publicationReplyPath,
      reply: publicationReply, stoppedAt: handoffAt, execFileImpl, log });
  }
  if (liveness.state !== 'active' && ['stale-review-head', 'stale-drift'].includes(lifecycleStop?.stopCode)) {
    const completed = completeLiveWorkerPublishedHead({ rootDir, jobPath, lifecycle, completedAt: now(),
      requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
    if (completed) return { action: 'completed', ...completed };
  }
  if (liveness.state === 'active' && !lifecycleStop) {
    return {
      action: 'active',
      reason: liveness.reason,
      job,
      jobPath,
    };
  }
  if (liveness.state === 'active') {
    const lifecycleStoppedAt = now();
    const workerState = {
      ...worker,
      state: lifecycleStop.workerState,
      reconciledAt: lifecycleStoppedAt,
    };
    if (isHqWorker) {
      const cancellation = await cancelHqDispatch({
        worker,
        execFileImpl,
      });
      if (!cancellation.cancelled) {
        return retainFollowUpJobAfterCancelFailure({
          rootDir,
          job,
          jobPath,
          worker,
          cancellation,
          action: lifecycleStop.stopCode,
          now,
          log,
        });
      }
      workerState.cancellation = cancellation;
    } else {
      const handle = workerCancelHandle(job);
      const cancellation = await sendWorkerSignalImpl({
        ...handle,
        signal: 'SIGTERM',
        execFileImpl,
      });
      if (!cancellationSettlesStop(cancellation)) {
        return retainFollowUpJobAfterCancelFailure({ rootDir, job, jobPath, worker,
          cancellation, action: lifecycleStop.stopCode, now, log }); }
      workerState.cancellation = cancellation;
    }
    if (['stale-review-head', 'stale-drift'].includes(lifecycleStop.stopCode)) {
      const completed = completeLiveWorkerPublishedHead({ rootDir, jobPath, lifecycle, completedAt: lifecycleStoppedAt, requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
      if (completed) return { action: 'completed', ...completed };
    }
    const stopped = markFollowUpJobStopped({
      commentDeliveryExemption: 'interrupted-without-reconciled-reply',
      rootDir,
      jobPath,
      stoppedAt: lifecycleStoppedAt,
      stopCode: lifecycleStop.stopCode,
      stopReason: lifecycleStop.stopReason,
      sourceStatus: 'in_progress',
      remediationWorker: workerState,
    });
    return {
      action: 'stopped',
      reason: lifecycleStop.actionReason,
      job: stopped.job,
      jobPath: stopped.jobPath,
    };
  }

  // Lifecycle gate: stop the bounded loop on any non-open PR state. If
  // the operator merged or closed the PR while the worker was running,
  // none of the downstream reconcile steps will help — the rereview
  // reset is refused because pr_state != 'open', and any PR comment
  // lands at the bottom of an already-terminal thread. The worker's
  // pushed commits stay on the remote branch; if they're already in
  // main via the merge, that's the operator's intent and we don't
  // want to undo it. resolvePRLifecycleImpl prefers a live `gh pr
  // view` lookup over the SQLite mirror so this gate closes the race
  // where the watcher's syncPRLifecycle poll lags GitHub.
  if (lifecycleStop) {
    const lifecycleStoppedAt = now();
    const stopped = markFollowUpJobStopped({
      commentDeliveryExemption: 'interrupted-without-reconciled-reply',
      rootDir,
      jobPath,
      stoppedAt: lifecycleStoppedAt,
      stopCode: lifecycleStop.stopCode,
      stopReason: lifecycleStop.stopReason,
      sourceStatus: 'in_progress',
      remediationWorker: {
        ...worker,
        state: lifecycleStop.workerState,
        reconciledAt: lifecycleStoppedAt,
      },
    });
    return {
      action: 'stopped',
      reason: lifecycleStop.actionReason,
      job: stopped.job,
      jobPath: stopped.jobPath,
    };
  }

  if (!publicationFailure?.jobId && publicationFailure?.code === OWNER_AUTH_HOLD && publicationFailure.previousHead === job.revisionRef
    && liveness.state === 'exited') {
    const stoppedAt = now();
    const { capability, owner, reason, localCommit } = publicationFailure;
    const hold = { code: OWNER_AUTH_HOLD, owner, capability, reason, recordedAt: stoppedAt };
    const stopped = markFollowUpJobStopped({ rootDir, jobPath, stoppedAt, sourceStatus: 'in_progress',
      stopCode: OWNER_AUTH_HOLD, stopReason: ownerAuthHold(job.repo, capability, reason).message,
      commentDeliveryExemption: 'interrupted-without-reconciled-reply',
      remediationWorker: { ...worker, state: 'completed', reconciledAt: stoppedAt },
      jobUpdates: { ownerAuthHold: hold, ...(/^[a-f0-9]{40}$/i.test(localCommit || '') && localCommit !== job.revisionRef
        && { unpublishedWork: { jobId: job.jobId, commitSha: localCommit, workspaceDir: publicationWorkspace,
          reported: true, liveHeadSha: lifecycle?.headSha ?? null, publicationReason: OWNER_AUTH_HOLD } }) },
    });
    return { action: 'stopped', reason: OWNER_AUTH_HOLD, job: stopped.job, jobPath: stopped.jobPath };
  }

  // Capture recovery evidence before ordinary exit accounting observes a changed head.
  const workerPublishedHead = lifecycle?.source === 'live' && lifecycle.prState === 'open' ? findWorkerPublishedHead({ rootDir, job, headSha: lifecycle.headSha }) : null;
  const completedAt = now();
  const refund = await settleInfrastructureRemediationRound({
    rootDir, job, jobPath, worker, liveness, lifecycle, lifecycleStop, completedAt,
    publicationFailure: publicationFailure?.jobId ? null : publicationFailure, publicationReply,
    isHqWorker, resolvePathsImpl: () => buildReconciliationPaths(rootDir, job),
    postOutcomeComment: postReconcileOutcomeCommentSafe, postCommentImpl, now, log,
  });
  if (refund) return refund;
  if (liveness.state === 'manual-inspection') {
    const manualInspectionFailure = { code: 'manual-inspection-required', message: liveness.reason };
    const { commentDelivery: manualInspectionDelivery } = buildReconcileCommentDelivery({
      job, worker, action: 'failed', failure: manualInspectionFailure, now,
    });
    const workerState = {
      ...worker,
      state: 'manual_inspection_required',
      reconciledAt: completedAt,
    };
    const failureMetadata = {
      manualInspectionRequired: true,
      inspectionReason: liveness.reason,
      workerRuntimeMs: liveness.ageMs,
      finalMessagePath: worker.outputPath || null,
      logPath: worker.logPath || null,
    };
    if (isHqWorker) {
      const cancellation = await cancelHqDispatch({
        worker,
        execFileImpl,
      });
      if (!cancellation.cancelled) {
        return retainFollowUpJobAfterCancelFailure({ rootDir, job, jobPath, worker, cancellation,
          action: 'manual-inspection-required', now, log });
      }
      workerState.cancellation = cancellation;
      failureMetadata.hqDispatchCancel = cancellation;
    }
    const workerHandle = isHqWorker
      ? `HQ dispatch ${worker.dispatchId}`
      : `PID ${worker.processId}`;
    const failed = markFollowUpJobFailed({
      rootDir,
      jobPath,
      failedAt: completedAt,
      failureCode: 'manual-inspection-required',
      error: new Error(
        `Remediation worker ${workerHandle} still appears active beyond the reconciliation runtime cap. Manual inspection required before trusting the worker association.`
      ),
      remediationWorker: workerState,
      failure: failureMetadata,
      commentDelivery: manualInspectionDelivery,
    });

    await postReconcileOutcomeCommentSafe({
      rootDir,
      jobPath: failed.jobPath,
      job: failed.job,
      worker,
      action: 'failed',
      failure: manualInspectionFailure,
      postCommentImpl,
      alreadyTerminal: failed.alreadyTerminal,
      now,
      log,
    });

    return {
      action: 'failed',
      reason: liveness.reason,
      job: failed.job,
      jobPath: failed.jobPath,
    };
  }

  try {
    if (!paths && !pathsError) {
      paths = buildReconciliationPaths(rootDir, job);
    }
    if (pathsError) {
      throw pathsError;
    }
  } catch (err) {
    const invalidPathFailure = { code: 'invalid-output-path', message: err.message };
    const { commentDelivery: invalidPathDelivery } = buildReconcileCommentDelivery({
      job, worker, action: 'failed', failure: invalidPathFailure, now,
    });
    const failed = markFollowUpJobFailed({
      rootDir,
      jobPath,
      failedAt: completedAt,
      failureCode: 'invalid-output-path',
      error: err,
      remediationWorker: {
        ...worker,
        state: 'failed',
        reconciledAt: completedAt,
      },
      failure: {
        invalidArtifactPaths: true,
      },
      commentDelivery: invalidPathDelivery,
    });

    await postReconcileOutcomeCommentSafe({
      rootDir,
      jobPath: failed.jobPath,
      job: failed.job,
      worker,
      action: 'failed',
      failure: invalidPathFailure,
      postCommentImpl,
      alreadyTerminal: failed.alreadyTerminal,
      now,
      log,
    });

    return {
      action: 'failed',
      reason: 'invalid-worker-paths',
      job: failed.job,
      jobPath: failed.jobPath,
    };
  }

  const finalMessage = readWorkerFinalMessage(paths.outputPath);
  const workerState = {
    ...worker,
    reconciledAt: completedAt,
  };

  // The narrative artifact (final message stdout capture) is one of two
  // independent success signals; the durable one is the validated
  // remediation-reply.json. A claude-code worker's `--print` mode can
  // legitimately produce zero stdout when its response was tool-only
  // (edits + commit + push + reply.json written via the Write tool, no
  // textual narrative back). Probe the reply up front in tri-state form
  // so we can:
  //   - route empty-stdout-but-valid-reply workers through the success
  //     branch (where reply.reReview.requested decides completed vs
  //     stopped — that is the durable signal per SPEC.md §5.1.2, NOT
  //     reply.outcome)
  //   - surface invalid replies as `invalid-remediation-reply`
  //     regardless of stdout (hiding invalid replies behind a generic
  //     empty-stdout failure loses the real failure cause and makes
  //     operator recovery harder)
  //
  // Concrete incident this guards against: PR #20's first remediation
  // round (job 2026-05-02T13-40-18-832Z). Worker pushed a real fix
  // (commit 839ed9c, 9 files / 557 lines / 4 blockers addressed),
  // wrote a valid reply.json with reReview.requested=true, but
  // produced empty stdout. Reconciler false-failed the job and posted
  // "Human intervention required" on the PR.
  let replyProbe = { state: 'missing' };
  if (paths.replyPath && existsSync(paths.replyPath)) {
    try {
      replyProbe = {
        state: 'valid',
        reply: readRemediationReplyArtifact(paths.replyPath, { expectedJob: job }),
      };
    } catch (err) {
      replyProbe = { state: 'invalid', error: err };
    }
  } else if (
    paths.legacyReplyPath
    && paths.legacyReplyPath !== paths.replyPath
    && existsSync(paths.legacyReplyPath)
  ) {
    replyProbe = {
      state: 'invalid',
      error: new Error(
        `Legacy remediation reply path is forbidden for new remediation rounds: ${paths.legacyReplyPath}`
      ),
      fallbackPath: paths.legacyReplyPath,
    };
  }
  const hasNonEmptyNarrative = finalMessage.exists && Boolean(String(finalMessage.text).trim());
  const workerLogText = readWorkerStderrLogSafe(paths.logPath);
  const { quotaLogText, quotaSignal } = detectRemediationQuotaEvidence({
    model: worker?.model, stderrText: workerLogText, finalMessageText: finalMessage.text,
  });

  // Without confirmed quota, an invalid reply fails as
  // `invalid-remediation-reply`, even when the worker wrote a narrative.
  // Salvage renderable fields for the public failure comment, without
  // persisting an invalid reply or rearming the watcher.
  // A provider cap may interrupt a reply.json write, leaving partial JSON.
  // Let that case reach the bounded quota hold below.
  if (replyProbe.state === 'invalid' && !quotaSignal.isQuotaExhausted) {
    const err = replyProbe.error;
    const invalidReplyFailure = { code: 'invalid-remediation-reply', message: err.message };
    const salvagePath = replyProbe.fallbackPath || paths.replyPath;
    const salvagedReply = salvagePath ? salvagePartialRemediationReply(salvagePath) : null;
    const { commentDelivery: invalidReplyDelivery } = buildReconcileCommentDelivery({
      job, worker, action: 'failed', reply: salvagedReply, failure: invalidReplyFailure, now,
    });
    const failed = markFollowUpJobFailed({
      rootDir,
      jobPath,
      failedAt: completedAt,
      failureCode: 'invalid-remediation-reply',
      error: err,
      remediationWorker: {
        ...workerState,
        state: 'failed',
      },
      failure: {
        remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
      },
      commentDelivery: invalidReplyDelivery,
    });

    await postReconcileOutcomeCommentSafe({
      rootDir,
      jobPath: failed.jobPath,
      job: failed.job,
      worker,
      action: 'failed',
      reply: salvagedReply,
      failure: invalidReplyFailure,
      postCommentImpl,
      alreadyTerminal: failed.alreadyTerminal,
      now,
      log,
    });

    return {
      action: 'failed',
      reason: 'invalid-remediation-reply',
      job: failed.job,
      jobPath: failed.jobPath,
    };
  }

  if (replyProbe.state === 'valid' || (hasNonEmptyNarrative && !quotaSignal.isQuotaExhausted)) {
    let remediationReply = {
      ...job?.remediationReply,
      state: job?.remediationReply?.path ? 'awaiting-worker-write' : 'not-configured',
    };
    let rereview = buildRereviewResult({ requested: false });
    let closeout = null;
    let closeoutCiGate = null;
    // Hoisted so the terminal `stopped` / `completed` branches below
    // can pass the worker's parsed reply (summary, validation,
    // blockers) into the public PR comment. When the reply path
    // is not configured for this job, this stays null and the
    // comment body falls back to the action / reReview signal alone.
    let parsedReply = null;
    let operationalBlockerRecovery = null;
    let completionLifecycle = null;
    let pendingCiCompletion = false;
    let evidenceOnlyCompletion = false;
    let completedPipelineWait = false;
    let advisoryCiRepair = null;
    let observedFinalRound;
    const resolveFinalRound = async () => observedFinalRound ??= await resolveCommentOnlyFinalRoundCompletion({
      rootDir, job, jobPath, reply: parsedReply,
      workspaceDir: paths.workspaceDir,
      auditWorkspaceForContaminationImpl, inspectRemediationCiRegressionImpl, deliverAlertImpl, execFileImpl, log,
    });
    if (replyProbe.state === 'valid') {
      ({ reply: parsedReply, job, remediationReply, completionLifecycle, pendingCiCompletion } = await resolvePendingCiCompletion({
        rootDir, job, reply: replyProbe.reply, worker, remediationReply,
        resolvePRLifecycleImpl, execFileImpl, inspectRemediationCiRegressionImpl, log,
      }));
      const reply = parsedReply;
      completedPipelineWait = !finalFixAll && reportsCompletedPipelineWait(reply)
        && !await findCommittedUnpublishedWork({ reply, job, workspaceDir: paths.workspaceDir, execFileImpl });
      remediationReply = { ...remediationReply, payload: reply };
      if (!finalFixAll && allBlockingDisputed(job, reply, job.revisionRef)) {
        completionLifecycle ||= await resolveJobPRLifecycleSafe({ rootDir, job, resolvePRLifecycleImpl, execFileImpl, log });
        evidenceOnlyCompletion = completionLifecycle?.source === 'live' && completionLifecycle.prState === 'open'
          && completionLifecycle.headSha === job.revisionRef && !completionLifecycle.newerReviewPending;
        if (evidenceOnlyCompletion) rereview = { requested: false, status: 'suppressed', reason: DISPUTED_COMPLETION };
      }

      if (!finalFixAll && (reply.reReview.requested || completedPipelineWait
          || canCarryAdvisoryCiSource(job, reply, workerPublishedHead))
        && job?.finalRound !== 'comment-only' && !evidenceOnlyCompletion) {
        // Pre-rereview branch-contamination gate. Even though the
        // remediator prompt forbids pushing patch-id duplicates of
        // upstream commits, workers can ignore the contract or run a
        // git command that bypasses the worker-side audit. If the
        // remediation workspace has commits on HEAD that are
        // patch-equivalent to commits already on `origin/<baseBranch>`,
        // the next reviewer pass will treat them as PR scope and
        // generate spurious findings. Refuse to request the rereview
        // and emit a `failed:branch-contamination` outcome instead.
        let baseBranch;
        try {
          const hydrated = await ensureJobBaseBranch({ job, jobPath, execFileImpl });
          job = hydrated.job;
          baseBranch = hydrated.baseBranch;
        } catch (err) {
          rereview = buildRereviewResult({
            requested: false,
            reason: null,
            outcome: {
              status: 'refused',
              reason: 'base-branch-resolution-failed',
              error: err.message,
            },
          });
          const baseBranchFailure = {
            code: 'base-branch-resolution-failed',
            message: [
              `Could not prove the PR base branch for ${job?.repo}#${job?.prNumber}; refused to request rereview.`,
              err.message,
              'Resolve the PR base branch and retry remediation before any rebase or branch-contamination audit.',
            ].join('\n'),
          };
          const { commentDelivery: baseBranchFailureDelivery } = buildReconcileCommentDelivery({
            job,
            worker,
            action: 'failed',
            reply: parsedReply,
            failure: baseBranchFailure,
            now,
          });
          const failed = markFollowUpJobFailed({
            rootDir,
            jobPath,
            failedAt: completedAt,
            failureCode: 'base-branch-resolution-failed',
            error: new Error(baseBranchFailure.message),
            remediationWorker: {
              ...workerState,
              state: 'failed',
            },
            failure: {
              remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
              error: err.message,
            },
            commentDelivery: baseBranchFailureDelivery,
            jobUpdates: {
              completedAt,
              remediationReply,
              completionMetadata: {
                source: 'reconcile:base-branch-resolution-failed',
                note: 'PR base branch could not be proven; refused rereview rather than defaulting to main.',
                error: err.message,
              },
              parsedReply,
              rereview,
            },
          });

          await postReconcileOutcomeCommentSafe({
            rootDir,
            jobPath: failed.jobPath,
            job: failed.job,
            worker,
            action: 'failed',
            reply: parsedReply,
            failure: baseBranchFailure,
            postCommentImpl,
            alreadyTerminal: failed.alreadyTerminal,
            now,
            log,
          });

          return {
            action: 'failed',
            reason: 'base-branch-resolution-failed',
            job: failed.job,
            jobPath: failed.jobPath,
          };
        }
        let auditWorkspaceDir = paths.workspaceDir;
        if (worker?.dispatchMode === 'hq') {
          const topicWorkspaceDir = parseHqWorkerWorkspaceFromPayload(liveness?.dispatchStatus || {});
          try {
            auditWorkspaceDir = (!worker.requiresProducedAttestation && topicWorkspaceDir) || await resolveHqWorkerWorkspace({
              worker,
              execFileImpl,
            }) || paths.workspaceDir;
          } catch (err) {
            const contaminationAudit = { suspect: [], error: `hq dispatch status failed: ${err.message}` };
            rereview = buildRereviewResult({
              requested: false,
              reason: null,
              outcome: {
                status: 'refused',
                reason: 'branch-contamination-audit-error',
                auditError: contaminationAudit.error,
              },
            });
            const auditFailure = {
              code: 'branch-contamination-audit-error',
              message: [
                `Branch cleanliness audit failed before rereview could be requested for origin/${baseBranch}.`,
                contaminationAudit.error,
                'Fix the workspace git state or upstream ref lookup, then retry remediation.',
              ].join('\n'),
            };
            const { commentDelivery: auditFailureDelivery } = buildReconcileCommentDelivery({
              job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: auditFailure,
              now,
            });
            const failed = markFollowUpJobFailed({
              rootDir,
              jobPath,
              failedAt: completedAt,
              failureCode: 'branch-contamination-audit-error',
              error: new Error(auditFailure.message),
              remediationWorker: {
                ...workerState,
                state: 'failed',
              },
              failure: {
                remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
                auditError: contaminationAudit.error,
              },
              commentDelivery: auditFailureDelivery,
              jobUpdates: {
                completedAt,
                remediationReply,
                completionMetadata: {
                  source: 'reconcile:branch-contamination-audit-error',
                  note: 'PR branch cleanliness could not be proven because the HQ worker workspace could not be resolved.',
                  auditError: contaminationAudit.error,
                },
                parsedReply,
                rereview,
              },
            });

            await postReconcileOutcomeCommentSafe({
              rootDir,
              jobPath: failed.jobPath,
              job: failed.job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: auditFailure,
              postCommentImpl,
              alreadyTerminal: failed.alreadyTerminal,
              now,
              log,
            });

            return {
              action: 'failed',
              reason: 'branch-contamination-audit-error',
              job: failed.job,
              jobPath: failed.jobPath,
            };
          }
        }
        const contaminationAudit = await auditWorkspaceForContaminationImpl({
          workspaceDir: auditWorkspaceDir,
          repo: job.repo,
          reviewerRole: job.reviewerRole,
          reviewerModel: job.reviewerModel,
          baseBranch,
          execFileImpl,
        });
          if (contaminationAudit.ownerAuthHold) {
            const stopped = markFollowUpJobStopped({ rootDir, jobPath, stoppedAt: completedAt,
              stopCode: OWNER_AUTH_HOLD, stopReason: contaminationAudit.error, sourceStatus: 'in_progress',
              commentDeliveryExemption: 'interrupted-without-reconciled-reply',
              remediationWorker: { ...workerState, state: 'completed' },
              jobUpdates: { ownerAuthHold: { ...contaminationAudit.ownerAuthHold, recordedAt: completedAt } } });
            return { action: 'stopped', reason: OWNER_AUTH_HOLD, job: stopped.job, jobPath: stopped.jobPath };
          }
          if (contaminationAudit.error) {
            rereview = buildRereviewResult({
              requested: false,
              reason: null,
              outcome: {
                status: 'refused',
                reason: 'branch-contamination-audit-error',
                auditError: contaminationAudit.error,
              },
            });
            const auditFailure = {
              code: 'branch-contamination-audit-error',
              message: [
                `Branch cleanliness audit failed before rereview could be requested for origin/${baseBranch}.`,
                contaminationAudit.error,
                'Fix the workspace git state or upstream ref lookup, then retry remediation.',
              ].join('\n'),
            };
            const { commentDelivery: auditFailureDelivery } = buildReconcileCommentDelivery({
              job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: auditFailure,
              now,
            });
            const failed = markFollowUpJobFailed({
              rootDir,
              jobPath,
              failedAt: completedAt,
              failureCode: 'branch-contamination-audit-error',
              error: new Error(auditFailure.message),
              remediationWorker: {
                ...workerState,
                state: 'failed',
              },
              failure: {
                remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
                auditError: contaminationAudit.error,
              },
              commentDelivery: auditFailureDelivery,
              jobUpdates: {
                completedAt,
                remediationReply,
                completionMetadata: {
                  source: 'reconcile:branch-contamination-audit-error',
                  note: 'PR branch cleanliness could not be proven because the server-side git fetch/cherry audit failed; refused to request rereview.',
                  auditError: contaminationAudit.error,
                },
                parsedReply,
                rereview,
              },
            });

            await postReconcileOutcomeCommentSafe({
              rootDir,
              jobPath: failed.jobPath,
              job: failed.job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: auditFailure,
              postCommentImpl,
              alreadyTerminal: failed.alreadyTerminal,
              now,
              log,
            });

            return {
              action: 'failed',
              reason: 'branch-contamination-audit-error',
              job: failed.job,
              jobPath: failed.jobPath,
            };
          }
          if (contaminationAudit.suspect && contaminationAudit.suspect.length > 0) {
            rereview = buildRereviewResult({
              requested: false,
              reason: null,
              outcome: {
                status: 'refused',
                reason: 'branch-contamination',
                suspectCommits: contaminationAudit.suspect,
              },
            });
            const contaminationFailure = {
              code: 'branch-contamination',
              message: [
                `Branch contamination detected: HEAD contains commits that are patch-equivalent to commits already on origin/${baseBranch}.`,
                ...contaminationAudit.suspect.map((entry) => `- ${((entry.sha || '').slice(0, 12) + ' ' + (entry.subject || '')).trim()}`),
                'Clean the PR branch before requesting another adversarial pass.',
              ].join('\n'),
            };
            const { commentDelivery: contaminationDelivery } = buildReconcileCommentDelivery({
              job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: contaminationFailure,
              now,
            });
            const failed = markFollowUpJobFailed({
              rootDir,
              jobPath,
              failedAt: completedAt,
              failureCode: 'branch-contamination',
              error: new Error(contaminationFailure.message),
              remediationWorker: {
                ...workerState,
                state: 'failed',
              },
              failure: {
                remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
                suspectCommits: contaminationAudit.suspect,
                auditError: contaminationAudit.error || null,
              },
              commentDelivery: contaminationDelivery,
              jobUpdates: {
                completedAt,
                remediationReply,
                completionMetadata: {
                  source: 'reconcile:branch-contamination',
                  note: 'PR branch contains patch-equivalent copies of commits already on the base branch; refused to request rereview to avoid confusing the next reviewer pass.',
                  suspectCommits: contaminationAudit.suspect,
                  auditError: contaminationAudit.error || null,
                },
                parsedReply,
                rereview,
              },
            });

            await postReconcileOutcomeCommentSafe({
              rootDir,
              jobPath: failed.jobPath,
              job: failed.job,
              worker,
              action: 'failed',
              reply: parsedReply,
              failure: contaminationFailure,
              postCommentImpl,
              alreadyTerminal: failed.alreadyTerminal,
              now,
              log,
            });

          return {
            action: 'failed',
            reason: 'branch-contamination',
            job: failed.job,
            jobPath: failed.jobPath,
          };
        }

        closeoutCiGate = await inspectRemediationCiRegressionImpl({
          repo: job.repo, prNumber: job.prNumber, execFileImpl, env: process.env, log,
        });
        if (!workerPublishedHead && closeoutCiGate.state === 'infrastructure'
          && closeoutCiGate.headSha === lifecycle?.headSha
          && !await findCommittedUnpublishedWork({ reply: parsedReply, job, workspaceDir: paths.workspaceDir, execFileImpl })) {
          const held = holdRemediationForCiInfrastructure({ rootDir, jobPath, ciGate: closeoutCiGate, now: completedAt });
          if (held) return held;
        }
        // Reuse the completion lifecycle read before any rereview mutation.
        // A moved head invalidates the earlier CI/publish generation.
        completionLifecycle = await resolveJobPRLifecycleSafe({
          rootDir, job, resolvePRLifecycleImpl, execFileImpl, log,
        });
        if (['failed', 'infrastructure'].includes(closeoutCiGate.state)
          && (!closeoutCiGate.headSha || closeoutCiGate.headSha === workerPublishedHead?.headSha)
          && (completionLifecycle?.source !== 'live' || completionLifecycle.headSha === workerPublishedHead?.headSha)) {
          const published = completeKnownWorkerPublish({ proof: workerPublishedHead, rootDir, jobPath,
            completedAt, ciGate: closeoutCiGate, lifecycle: completionLifecycle || lifecycle,
            requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
          if (published) return published;
        }
        advisoryCiRepair = await proveAdvisoryCiRepair({ job, reply, publication: workerPublishedHead,
          lifecycle: completionLifecycle, ciGate: closeoutCiGate, execFileImpl, log });
        const closeoutJob = advisoryCiRepair ? { ...job, finalRound: 'comment-only',
          reviewBody: job.advisoryCiRecovery.reviewBody } : job;
        closeout = remediationCloseout({ rootDir, job: closeoutJob, completedAt, lifecycle: completionLifecycle || lifecycle,
          headSha: (completionLifecycle?.source === 'live' ? completionLifecycle.headSha : null)
            || closeoutCiGate.headSha || lifecycle?.headSha || job.revisionRef,
          workerPushedHeadSha: workerPublishedHead?.headSha, ciGate: closeoutCiGate });
        rereview = closeoutRereview(closeout, advisoryCiRepair ? null : reply.reReview.reason);
        // Proven publications complete above and leave failed CI to watcher
        // admission. Only an unproven current head can retry inside this job.
        if (workerPublishedHead?.headSha !== closeout.decision.head
          && closeout.decision.action === 'remediate' && closeoutCiGate.state === 'failed') {
          const ciGate = closeoutCiGate;
          const maxRetries = resolveMaxTransientRemediationRetries();
          const priorRetries = Number(job?.remediationPlan?.transientRetries || 0);
          if (priorRetries < maxRetries) {
            const retryAfter = isoAfter(completedAt, REMEDIATION_CI_REGRESSION_RETRY_DELAY_MS);
            const requeued = requeueInProgressFollowUpJobForRetry({
              rootDir,
              jobPath,
              requeuedAt: completedAt,
              retryReason: buildCiRegressionRetryReason(job, ciGate),
              remediationWorker: null,
              allowDirectWorkerRetry: true,
              retryAfterOverride: retryAfter,
              retryMetadata: {
                code: 'ci-regression',
                nextAction: closeout.decision,
                recoverable: true,
                conclusion: ciGate.conclusion || null,
                headSha: ciGate.headSha || null,
                failedChecks: ciGate.failedChecks || [],
                pendingChecks: ciGate.pendingChecks || [],
                retry: priorRetries + 1,
                maxRetries,
              },
            });
            log.warn?.(
              `[follow-up-remediation] ci-regression requeued ${job.repo}#${job.prNumber}: ` +
              formatCiCheckList(ciGate.failedChecks)
            );
            return {
              action: 'requeued',
              reason: 'ci-regression',
              job: requeued.job,
              jobPath: requeued.jobPath,
            };
          }

          rereview = { ...buildRereviewResult({
            requested: false,
            reason: null,
            outcome: {
              status: 'refused',
              reason: 'ci-regression',
              failedChecks: ciGate.failedChecks || [],
            },
          }), nextAction: closeout.decision };
          const ciFailure = {
            code: 'ci-regression',
            message: [
              'Refused to request re-review because remediation left failed external CI on the current PR head.',
              `Failed checks: ${formatCiCheckList(ciGate.failedChecks)}`,
              `Exhausted CI-regression retry budget (${priorRetries}/${maxRetries}).`,
            ].join('\n'),
          };
          const { commentDelivery: ciFailureDelivery } = buildReconcileCommentDelivery({
            job,
            worker,
            action: 'failed',
            reply: parsedReply,
            failure: ciFailure,
            reReview: rereview,
            now,
          });
          const failed = markFollowUpJobFailed({
            rootDir,
            jobPath,
            failedAt: completedAt,
            failureCode: 'ci-regression',
            error: new Error(ciFailure.message),
            remediationWorker: {
              ...workerState,
              state: 'failed',
            },
            failure: {
              remediationReplyPath: worker.replyPath || job?.remediationReply?.path || null,
              ciGate,
            },
            commentDelivery: ciFailureDelivery,
            jobUpdates: {
              completedAt,
              remediationReply,
              completionMetadata: {
                source: 'reconcile:ci-regression',
                note: 'External CI failed after remediation; refused to request rereview.',
                ciGate,
              },
              parsedReply,
              reReview: rereview,
            },
          });

          await postReconcileOutcomeCommentSafe({
            rootDir,
            jobPath: failed.jobPath,
            job: failed.job,
            worker,
            action: 'failed',
            reply: parsedReply,
            failure: ciFailure,
            postCommentImpl,
            alreadyTerminal: failed.alreadyTerminal,
            now,
            log,
          });

          return {
            action: 'failed',
            reason: 'ci-regression',
            job: failed.job,
            jobPath: failed.jobPath,
          };
        }
        if (rereview.requested) {
          const outcome = requestReviewRereviewImpl({ rootDir, repo: job.repo, prNumber: job.prNumber,
            explicitReviewRequest: remediationReviewRequest(job.jobId, job.remediationPlan.currentRound),
            requestedAt: completedAt, reason: rereview.reason, targetRevisionRef: closeout.decision.head,
            ...(closeout.reviewRange ? { preserveBudgets: true } : {}) });
          rereview = { ...buildRereviewResult({ requested: true, reason: rereview.reason,
            outcome: { ...outcome, requestedAt: completedAt } }), nextAction: closeout.decision };
        }
      } else if (!evidenceOnlyCompletion) {
        rereview = buildRereviewResult({
          requested: false,
          reason: null,
          outcome: { status: 'not-requested', reason: 'reply-did-not-request-rereview' },
        });
      }

      if (!rereview.requested && findGithubAuthOperationalBlocker(parsedReply)) {
        const recovery = await recoverGithubAuthOperationalBlocker({
          reply: parsedReply,
          resolveFinalRound,
          hqRoot: resolveHqRoot(process.env),
          workspaceDir: paths.workspaceDir,
          job,
          worker,
          completedAt,
          rootDir,
          resolveWorkerClass: resolveReconcileWorkerClass,
          buildRereviewResult,
          requestReviewRereviewImpl,
          execFileImpl,
          env: process.env,
          recordRecoveryImpl: (updatedJob) => writeFollowUpJob(jobPath, updatedJob),
        });
        if (recovery.operationalBlockerRecovery) {
          operationalBlockerRecovery = recovery.operationalBlockerRecovery;
          if (recovery.rereview) rereview = recovery.rereview;
          job = recovery.job;
          if (operationalBlockerRecovery.retry?.pushed) observedFinalRound = undefined;
          if (operationalBlockerRecovery.retry?.reason === FACTORY_CUSTODY_HOLD) {
            return requeueRemediationCustodyHold({ rootDir, jobPath, requeuedAt: completedAt,
              evidence: { localCommit: operationalBlockerRecovery.rescue?.commitSha, workspaceDir: paths.workspaceDir,
                rescue: operationalBlockerRecovery.rescue, resumeWorkspace: !isHqWorker,
                factoryCustody: operationalBlockerRecovery.retry.factoryCustody } });
          }
          if (operationalBlockerRecovery.retry?.retryLater) {
            writeFollowUpJob(jobPath, job);
            return { action: 'active', reason: 'workflow-publication-verification-pending', job, jobPath };
          }
        }
      }
    }

    const finalRound = await resolveFinalRound();
    if (!workerPublishedHead && !finalRound.workerPushedHeadSha
      && finalRound.ciGate?.state === 'infrastructure' && finalRound.ciGate.headSha === lifecycle?.headSha
      && !await findCommittedUnpublishedWork({ reply: parsedReply, job, workspaceDir: paths.workspaceDir, execFileImpl })) {
      const held = holdRemediationForCiInfrastructure({ rootDir, jobPath, ciGate: finalRound.ciGate, now: completedAt });
      if (held) return held;
    }
    if (finalRound.retryLater) return { action: 'active', reason: 'final-round-proof-transient', job: finalRound.job, jobPath };
    if (finalFixAll && finalRound.completed) {
      completionLifecycle = await resolveJobPRLifecycleSafe({ rootDir, job, resolvePRLifecycleImpl, execFileImpl, log });
      if (completionLifecycle?.source !== 'live' || completionLifecycle.prState !== 'open'
        || completionLifecycle.headSha !== finalRound.workerPushedHeadSha) {
        finalRound.completed = false;
        finalRound.completionFields.finalRoundOutcome = { ...finalRound.completionFields.finalRoundOutcome,
          completed: false, reason: 'publication-head-not-current' };
      }
    }
    if (finalFixAll || job?.finalRound === 'comment-only') ({ job, completionLifecycle, pendingCiCompletion } = await resolvePendingCiCompletion({
      rootDir, job, reply: parsedReply, finalRound, completionLifecycle, pendingCiCompletion,
      resolvePRLifecycleImpl, execFileImpl, inspectRemediationCiRegressionImpl, log }));
    if (!closeout && !evidenceOnlyCompletion
      && (finalFixAll ? finalRound.completed
        : workerPublishedHead || (parsedReply && job.finalRound === 'comment-only') || pendingCiCompletion)) {
      completionLifecycle ||= lifecycle;
      closeoutCiGate = finalRound.ciGate || await inspectRemediationCiRegressionImpl({
        repo: job.repo, prNumber: job.prNumber, execFileImpl, env: process.env, log,
      });
      if (!workerPublishedHead && !finalRound.workerPushedHeadSha
        && closeoutCiGate.state === 'infrastructure' && closeoutCiGate.headSha === completionLifecycle?.headSha
        && !await findCommittedUnpublishedWork({ reply: parsedReply, job, workspaceDir: paths.workspaceDir, execFileImpl })) {
        const held = holdRemediationForCiInfrastructure({ rootDir, jobPath, ciGate: closeoutCiGate, now: completedAt });
        if (held) return held;
      }
      closeout = remediationCloseout({ rootDir, job, completedAt, lifecycle: completionLifecycle,
        headSha: finalRound.completionFields.publishedCiObservation?.headSha
          || (finalFixAll ? completionLifecycle.headSha : closeoutCiGate.headSha || completionLifecycle?.headSha || job.revisionRef),
        workerPushedHeadSha: finalFixAll || job.finalRound === 'comment-only'
          ? finalRound.workerPushedHeadSha : workerPublishedHead?.headSha, ciGate: closeoutCiGate });
      rereview = closeoutRereview(closeout, parsedReply?.reReview?.reason);
      // A withheld final-round head retains the existing audited exact-head
      // recovery path. Publish its evidence before that owner requests review.
      if (finalRound.completionFields.withheldPushHeadSha && rereview.requested) {
        rereview = { ...rereview, requested: false, status: 'suppressed', suppressed: 'shared-next-action' };
      }
      if (!rereview.requested && job.finalRound === 'comment-only') rereview.suppressed = 'comment-only-final-round';
      if (rereview.requested) {
        const outcome = requestReviewRereviewImpl({ rootDir, repo: job.repo, prNumber: job.prNumber,
          explicitReviewRequest: remediationReviewRequest(job.jobId, job.remediationPlan.currentRound),
          requestedAt: completedAt, reason: rereview.reason, targetRevisionRef: closeout.decision.head,
          ...(closeout.reviewRange ? { preserveBudgets: true } : {}) });
        rereview = { ...buildRereviewResult({ requested: true, reason: rereview.reason,
          outcome: { ...outcome, requestedAt: completedAt } }), nextAction: closeout.decision };
      }
    }
    const completionMetadata = buildRemediationCompletionMetadata({
      job, worker, parsedReply, finalRound, workerPublishedHead, closeout, finalFixAll, pendingCiCompletion,
      hasNonEmptyNarrative, finalMessage, liveness,
    });
    if (advisoryCiRepair) completionMetadata.advisoryCiRepair = advisoryCiRepair;

    // A re-review request alone does not queue another pass. Require the watcher
    // to accept the reset before marking the job completed and telling the PR.
    // Already-pending counts because a fresh pass is already scheduled.
    // Defence in depth: only ordinary remediation may project normalized
    // re-review intent; final-round replies bypass that normalization upstream.
    if (!finalFixAll && job.finalRound !== 'comment-only' && parsedReply?.reReview.normalizedFrom) {
      rereview.normalizedFrom = parsedReply.reReview.normalizedFrom;
    }
    const rereviewAccepted = rereview.requested && (
      rereview.triggered || rereview.status === 'already-pending'
    );
    const rereviewBlocked = rereview.requested && !rereviewAccepted;

    if (rereviewAccepted) {
      const wake = requestRereviewWakeImpl({
        rootDir,
        repo: job.repo,
        prNumber: job.prNumber,
        headSha:
          closeout?.decision.head ||
          rereview.reviewRow?.revisionRef ||
          rereview.reviewRow?.reviewerHeadSha ||
          job.headSha ||
          job.revisionRef ||
          null,
        reason: REREVIEW_WAKE_REASONS.REMEDIATION_CLOSEOUT,
        source: 'follow-up-remediation',
        sourceRef: job.jobId || null,
        domainId: job.domainId || null,
        subjectExternalId: job.subjectExternalId || null,
        requestedAt: completedAt,
        requestWatcherWakeImpl,
        log,
      });
      // Project the queue result down to what belongs in the job record. The
      // full result carries an absolute record path and telemetry status that
      // are queue-internal; the job file is an operator/PR-comment surface and
      // stays a stable four-field shape.
      rereview.wake = {
        requested: wake?.requested === true,
        reason: wake?.wakeReason || REREVIEW_WAKE_REASONS.REMEDIATION_CLOSEOUT,
        requestedAt: wake?.requestedAt || completedAt,
        outcome: wake?.outcome || 'failed',
        detail: wake?.reason || null,
        watcherWoken: wake?.watcherWake?.requested === true,
      };
    }

    if (!rereview.requested && !finalRound.completed && !pendingCiCompletion && !evidenceOnlyCompletion && !advisoryCiRepair
      && !(closeout && job.finalRound !== 'comment-only'
        && (parsedReply?.reReview?.requested || workerPublishedHead || completedPipelineWait))) {
      const published = operationalBlockerRecovery?.rescue?.preserved && worker.dispatchMode !== 'hq' && completeKnownWorkerPublish({ proof: workerPublishedHead, rootDir, jobPath, completedAt, requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
      if (published) return published;
      const resumed = operationalBlockerRecovery?.rescue?.preserved && worker.dispatchMode !== 'hq' && requeueForWorkspaceResume({
        rootDir, jobPath, job, requeuedAt: completedAt, retryMetadata: { rescue: operationalBlockerRecovery.rescue },
        retryReason: 'Preserved remediation commit after worker credential failure; resuming the same workspace.',
      });
      if (resumed) return resumed;
      const unpublishedWork = await findCommittedUnpublishedWork({ reply: parsedReply || { summary: finalMessage.text }, job, workspaceDir: paths.workspaceDir, execFileImpl });
      if (!unpublishedWork && lifecycle?.source === 'live' && lifecycle.prState === 'open') {
        const ciGate = closeoutCiGate || await inspectRemediationCiRegressionImpl({
          repo: job.repo, prNumber: job.prNumber, execFileImpl, log });
        if (ciGate.headSha === lifecycle.headSha) {
          const held = holdRemediationForCiInfrastructure({ rootDir, jobPath, ciGate, now: completedAt });
          if (held) return held;
        }
      }
      const currentRound = Number(job?.remediationPlan?.currentRound || 0);
      const maxRounds = Number(job?.remediationPlan?.maxRounds || 0);
      const stopCode = unpublishedWork ? 'committed-unpublished' : maxRounds > 0 && currentRound >= maxRounds
        ? 'max-rounds-reached'
        : 'no-progress';
      const stopReason = unpublishedWork
        ? `Remediation job ${job.jobId} committed work locally (${unpublishedWork.commitSha}) but publication is unproven on live head ${unpublishedWork.liveHeadSha || 'unknown'} (${unpublishedWork.publicationReason}); retained work awaits publication.`
        : finalFixAll
        ? `Final fix-all did not establish closure custody (${finalRound.completionFields.finalRoundOutcome?.reason || 'missing-reply'}).`
        : stopCode === 'max-rounds-reached'
        ? `Remediation round ${currentRound || 1} finished without a durable re-review request and reached the max remediation rounds cap (${currentRound}/${maxRounds}); stopping the bounded loop.`
        : `No durable re-review request was recorded after remediation round ${currentRound || 1}; stopping to avoid a silent no-progress loop.`;
      const projectedStopJob = {
        ...job,
        ...(unpublishedWork ? { unpublishedWork } : {}),
        ...((finalFixAll || completionMetadata.publishedCiObservation) ? { completion: completionMetadata } : {}),
        status: 'stopped',
        remediationPlan: {
          ...(job.remediationPlan || {}),
          stop: { code: stopCode, reason: stopReason },
        },
      };
      const { commentDelivery: noProgressDelivery } = buildReconcileCommentDelivery({
        job: projectedStopJob, worker, action: 'stopped',
        reply: parsedReply, reReview: rereview, now,
      });
      const stopped = markFollowUpJobStopped({
        rootDir,
        jobPath,
        stoppedAt: completedAt,
        stopCode,
        sourceStatus: 'completed',
        remediationWorker: {
          ...workerState,
          state: 'completed',
        },
        completion: completionMetadata,
        remediationReply,
        reReview: rereview,
        stopReason,
        commentDelivery: noProgressDelivery,
        passFailureClass: operationalBlockerRecovery ? 'worker-killed-no-resume' : null,
        stopMetadata: operationalBlockerRecovery ? {
          resumeImpossible: operationalBlockerRecovery.rescue?.preserved
            ? (worker.dispatchMode === 'hq' ? 'worker-pool-workspace-not-reusable' : 'retry-budget-exhausted')
            : operationalBlockerRecovery.rescue?.reason || 'commit-not-preserved',
        } : null,
        jobUpdates: { ...(operationalBlockerRecovery ? { operationalBlockerRecovery } : {}),
          ...(unpublishedWork ? { unpublishedWork } : {}) },
      });

      await postReconcileOutcomeCommentSafe({
        rootDir,
        jobPath: stopped.jobPath,
        job: stopped.job,
        worker,
        action: 'stopped',
        reply: parsedReply,
        reReview: rereview,
        postCommentImpl,
        alreadyTerminal: stopped.alreadyTerminal,
        now,
        log,
      });

      return {
        action: 'stopped',
        reason: 'no-progress-stop',
        job: stopped.job,
        jobPath: stopped.jobPath,
      };
    }

    if (rereviewBlocked) {
      if (closeout) {
        closeout = refusedCloseout(closeout, { reason: rereview.outcomeReason,
          reviewRow: { review_status: rereview.reviewRow?.reviewStatus } });
        rereview.nextAction = closeout.decision;
      }
      const blockedReason = rereview.outcomeReason || rereview.status || 'rereview-blocked';
      const stopReasonText = `Worker requested re-review but the watcher refused the reset: ${blockedReason}. The PR's existing adversarial review verdict will not be replaced; human intervention required.`;
      const projectedStopJob = {
        ...job,
        ...(completionMetadata.publishedCiObservation ? { completion: completionMetadata } : {}),
        status: 'stopped',
        remediationPlan: {
          ...(job.remediationPlan || {}),
          stop: { code: 'rereview-blocked', reason: stopReasonText },
        },
      };
      const { commentDelivery: blockedDelivery } = buildReconcileCommentDelivery({
        job: projectedStopJob, worker, action: 'stopped',
        reply: parsedReply, reReview: rereview, now,
      });
      const stopped = markFollowUpJobStopped({
        rootDir,
        jobPath,
        stoppedAt: completedAt,
        stopCode: 'rereview-blocked',
        sourceStatus: 'completed',
        remediationWorker: {
          ...workerState,
          state: 'completed',
        },
        completion: completionMetadata,
        remediationReply,
        reReview: rereview,
        stopReason: stopReasonText,
        commentDelivery: blockedDelivery,
      });

      await postReconcileOutcomeCommentSafe({
        rootDir,
        jobPath: stopped.jobPath,
        job: stopped.job,
        worker,
        action: 'stopped',
        reply: parsedReply,
        reReview: rereview,
        postCommentImpl,
        alreadyTerminal: stopped.alreadyTerminal,
        now,
        log,
      });

      return {
        action: 'stopped',
        reason: 'rereview-blocked',
        job: stopped.job,
        jobPath: stopped.jobPath,
      };
    }

    // The daemon observes the resulting head; worker replies cannot attest it.
    completionLifecycle ||= await resolveJobPRLifecycleSafe({
      rootDir, job, resolvePRLifecycleImpl, execFileImpl, log,
    });
    const resultingHeadSha = closeout?.decision.head || (completionLifecycle?.source === 'live' ? completionLifecycle.headSha || null : null);
    const scopeDisclosure = await readScopeDisclosure(paths.replyPath, job, resultingHeadSha);
    const { commentDelivery: completedDelivery } = buildReconcileCommentDelivery({
      job: { ...job, completion: completionMetadata }, worker, action: 'completed',
      reply: parsedReply, reReview: rereview, scopeDisclosure, now,
    });
    const completed = markFollowUpJobCompleted({
      rootDir,
      jobPath,
      completedAt,
      resultingHeadSha,
      publishedRound: advisoryCiRepair ? { round: job.remediationPlan.currentRound, startHeadSha: advisoryCiRepair.failedHeadSha }
        : publishedCiRound(job, completionMetadata),
      remediationWorker: {
        ...workerState,
        state: 'completed',
      },
      completion: completionMetadata,
      remediationReply,
      reReview: rereview,
      commentDelivery: completedDelivery,
      jobUpdates: {
        ...(operationalBlockerRecovery ? { operationalBlockerRecovery } : {}),
      },
    });

    if ((closeout || evidenceOnlyCompletion) && !rereview.requested && !completed.alreadyTerminal) {
      try {
        requestWatcherWakeImpl({
          rootDir,
          reason: finalFixAll || job.finalRound === 'comment-only'
            ? 'comment-only-final-round-completed' : REREVIEW_WAKE_REASONS.REMEDIATION_CLOSEOUT,
          repo: job.repo,
          prNumber: job.prNumber,
          requestedAt: completedAt,
        });
      } catch (err) {
        log.warn?.(`[follow-up-remediation] AMA closer wake failed for ${job.repo}#${job.prNumber}: ${err?.message || err}`);
      }
    }

    await postReconcileOutcomeCommentSafe({
      rootDir,
      jobPath: completed.jobPath,
      job: completed.job,
      worker,
      action: 'completed',
      reply: parsedReply,
      reReview: rereview,
      scopeDisclosure,
      postCommentImpl,
      alreadyTerminal: completed.alreadyTerminal,
      now,
      log,
    });

    return {
      action: 'completed',
      reason: 'final-message-artifact-present',
      job: completed.job,
      jobPath: completed.jobPath,
    };
  }

  const published = completeKnownWorkerPublish({ proof: workerPublishedHead, rootDir, jobPath, completedAt, requestReviewRereviewImpl, requestRereviewWakeImpl, requestWatcherWakeImpl });
  if (published) return published;
  const dispatchFailureDetail = liveness?.dispatchStatus?.failureDetail || null;
  if (worker?.dispatchMode === 'hq' && classifyHqDispatchFailure(liveness?.dispatchStatus) === 'transient') {
    const nextTransientRetry = Number(job?.remediationPlan?.transientRetries || 0) + 1;
    const maxTransientRetries = resolveMaxTransientRemediationRetries();
    const currentRound = Number(job?.remediationPlan?.currentRound || 0);
    const retryHistory = Array.isArray(job?.remediationPlan?.retryHistory)
      ? job.remediationPlan.retryHistory
      : [];
    const retryRounds = new Set(
      retryHistory
        .map((entry) => Number(entry?.round || 0))
        .filter((round) => Number.isFinite(round) && round > 0)
    );
    if (currentRound > 0) retryRounds.add(currentRound);
    const retryReason = dispatchFailureDetail
      ? `Transient HQ remediation dispatch failure: ${dispatchFailureDetail}`
      : `Transient HQ remediation dispatch failure: ${liveness?.dispatchStatus?.status || 'unknown'}`;
    if (nextTransientRetry > maxTransientRetries) {
      const failureCode = 'hq-dispatch-transient-budget-exhausted';
      const roundContext = currentRound > 0
        ? ` Current round=${currentRound}; budget is job-scoped across ${retryRounds.size || 1} round(s).`
        : ` Budget is job-scoped across ${retryRounds.size || 1} round(s).`;
      const failureMessage = `${retryReason}. Exhausted transient HQ retry budget (${nextTransientRetry - 1}/${maxTransientRetries}).${roundContext}`;
      const { commentDelivery: retryBudgetDelivery } = buildReconcileCommentDelivery({
        job,
        worker,
        action: 'failed',
        failure: { code: failureCode, message: failureMessage },
        now,
      });
      const failed = markFollowUpJobFailed({
        rootDir,
        jobPath,
        failedAt: completedAt,
        failureCode,
        error: new Error(failureMessage),
        remediationWorker: {
          ...workerState,
          state: 'failed',
        },
        failure: {
          code: failureCode,
          message: failureMessage,
          transientRetryBudget: {
            attempted: nextTransientRetry - 1,
            max: maxTransientRetries,
            currentRound,
            roundsObserved: retryRounds.size || 1,
          },
          dispatchStatus: liveness?.dispatchStatus || null,
        },
        commentDelivery: retryBudgetDelivery,
      });
      return {
        action: 'failed',
        reason: failureCode,
        job: failed.job,
        jobPath: failed.jobPath,
      };
    }
    const requeued = requeueInProgressFollowUpJobForRetry({
      rootDir,
      jobPath,
      requeuedAt: completedAt,
      retryReason,
      retryMetadata: {
        code: 'hq-dispatch-transient',
        dispatchStatus: liveness?.dispatchStatus || null,
      },
    });
    log?.log?.(
      `[follow-up-remediation] Requeued ${job.repo}#${job.prNumber} -> hq-dispatch-transient (${retryReason})`
    );
    return {
      action: 'requeued',
      reason: 'hq-dispatch-transient',
      job: requeued.job,
      jobPath: requeued.jobPath,
    };
  }

  // HRR quota hold; a reset past the hold window spends no retry budget and the
  // next claim re-resolves the remediator class (REMFALLBACK-01).
  if (quotaSignal.isQuotaExhausted) {
    return settleQuotaExhaustedRemediation({
      rootDir, job, jobPath, worker, workerState, completedAt, quotaSignal, quotaLogText,
      maxRetries: resolveMaxTransientRemediationRetries(), now, log, postCommentImpl,
      buildCommentDelivery: buildReconcileCommentDelivery,
      postOutcomeComment: postReconcileOutcomeCommentSafe,
    });
  }
  const { requeued: resumeRequeued, resumeImpossible } = await resumeLostRemediationWorker({
    rootDir, jobPath, job, worker, workspaceDir: paths?.workspaceDir, requeuedAt: completedAt, execFileImpl,
  });
  if (resumeRequeued) return resumeRequeued;
  const dispatchMeaning = readDispatchStatus(liveness?.dispatchStatus);
  return settleMissingRemediationArtifact({
    rootDir, job, jobPath, worker, workerState, completedAt, finalMessage,
    liveness, logText: workerLogText, resumeImpossible, maxRetries: resolveMaxTransientRemediationRetries(),
    hqDispatchSucceeded: dispatchMeaning.terminal && dispatchMeaning.succeeded,
    now, log, postCommentImpl,
    buildCommentDelivery: buildReconcileCommentDelivery,
    postOutcomeComment: postReconcileOutcomeCommentSafe,
  });
}

async function reconcileInProgressFollowUpJobs(args = {}) {
  return withRepositoryStateCycle(args.rootDir || ROOT, () => reconcileInProgressFollowUpJobsWithinRepositoryCycle(args));
}

async function reconcileInProgressFollowUpJobsWithinRepositoryCycle({
  rootDir = ROOT,
  now = () => new Date().toISOString(),
  isWorkerRunning = isWorkerProcessRunning,
  postCommentImpl = postRemediationOutcomeComment,
  requestReviewRereviewImpl = requestReviewRereview,
  requestWatcherWakeImpl = requestWatcherWake,
  resolvePRLifecycleImpl = resolvePRLifecycle,
  inspectRemediationCiRegressionImpl = inspectRemediationCiRegression,
  execFileImpl = execFileAsync,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  log = console,
} = {}) {
  // CFG-09: per-reconcile-pass boundary for the role-config cascade
  // cache. Symmetric with `consumeNextFollowUpJob`'s reset above —
  // `resolveReconcileWorkerClass` calls `pickRemediationWorkerClass`,
  // which goes through `loadRoleConfig`. Today's callers are one-shot
  // CLI entrypoints (cache is empty per process), so the contract held
  // by accident; this reset makes it robust against a future long-
  // running tick loop that folds reconciliation in.
  await ensureWorkerRegistryReadyImpl();
  resetRoleConfigCache();
  const cleanup = cleanupReconcileClaimArtifacts({ rootDir, log });
  if (cleanup.removedTmp || cleanup.removedLocks || cleanup.errors) {
    log.log?.(
      `[follow-up-remediation] reconcile claim cleanup scanned=${cleanup.scanned} ` +
      `removedTmp=${cleanup.removedTmp} removedLocks=${cleanup.removedLocks} errors=${cleanup.errors}`
    );
  }
  const jobs = listInProgressFollowUpJobs(rootDir);
  // Sequential, not Promise.all: each comment post is a network call to
  // GitHub, and if many jobs land on the same PR we'd rather queue a
  // tidy serialized comment stream than risk concurrent posts arriving
  // out-of-order. The volume here is tiny (one tick = a handful of
  // jobs at most), so serial is the right tradeoff.
  const results = [];
  for (const { job, jobPath } of jobs) {
    const claim = tryAcquireFollowUpReconcileClaim({ jobPath, now });
    if (!claim.acquired) {
      results.push({
        action: 'skipped',
        reason: 'reconcile-claim-held',
        job,
        jobPath,
      });
      continue;
    }
    try {
      if (!existsSync(jobPath)) {
        results.push({
          action: 'skipped',
          reason: 'follow-up-job-moved',
          job,
          jobPath,
        });
        continue;
      }
      let currentJob;
      try {
        currentJob = readFollowUpJob(jobPath);
      } catch (err) {
        const missing = err?.code === 'ENOENT';
        log.warn?.(
          `[follow-up-remediation] skipped unreadable in-progress job ${jobPath}: ${err?.message || err}`
        );
        results.push({
          action: 'skipped',
          reason: missing ? 'follow-up-job-moved' : 'follow-up-job-read-failed',
          job,
          jobPath,
        });
        continue;
      }
      const result = await reconcileFollowUpJob({
        rootDir,
        job: currentJob,
        jobPath,
        now,
        isWorkerRunning,
        postCommentImpl,
        requestReviewRereviewImpl,
        requestWatcherWakeImpl,
        resolvePRLifecycleImpl,
        inspectRemediationCiRegressionImpl,
        execFileImpl,
        log,
      });
      results.push(result);
    } finally {
      releaseFollowUpReconcileClaim(claim);
    }
  }

  return {
    scanned: jobs.length,
    active: results.filter((result) => result.action === 'active').length,
    completed: results.filter((result) => result.action === 'completed').length,
    failed: results.filter((result) => result.action === 'failed').length,
    requeued: results.filter((result) => result.action === 'requeued').length,
    stopped: results.filter((result) => result.action === 'stopped').length,
    skipped: results.filter((result) => result.action === 'skipped').length,
    results,
  };
}

async function handleRemediationTelemetryEvent(args = {}) {
  return withRepositoryStateCycle(args.rootDir || ROOT, () => handleRemediationTelemetryEventWithinRepositoryCycle(args));
}

async function handleRemediationTelemetryEventWithinRepositoryCycle({
  rootDir = ROOT,
  topic,
  event,
  now = () => new Date().toISOString(),
  isWorkerRunning = isWorkerProcessRunning,
  postCommentImpl = postRemediationOutcomeComment,
  requestReviewRereviewImpl = requestReviewRereview,
  requestWatcherWakeImpl = requestWatcherWake,
  resolvePRLifecycleImpl = resolvePRLifecycle,
  auditWorkspaceForContaminationImpl = auditWorkspaceForContamination,
  inspectRemediationCiRegressionImpl = inspectRemediationCiRegression,
  execFileImpl = execFileAsync,
  log = console,
} = {}) {
  const terminalEvent = normalizeWorkerTerminalEvent(topic, event);
  if (!terminalEvent) {
    return { action: 'ignored', reason: 'unsupported-topic-event' };
  }
  const found = findInProgressFollowUpJobByLaunchRequestId(rootDir, terminalEvent.lrq);
  if (!found) {
    return { action: 'ignored', reason: 'launch-request-not-in-progress', lrq: terminalEvent.lrq };
  }
  const claim = tryAcquireFollowUpReconcileClaim({ jobPath: found.jobPath, now });
  if (!claim.acquired) {
    return {
      action: 'skipped',
      reason: 'reconcile-claim-held',
      lrq: terminalEvent.lrq,
      job: found.job,
      jobPath: found.jobPath,
    };
  }
  try {
    if (!existsSync(found.jobPath)) {
      return { action: 'ignored', reason: 'launch-request-not-in-progress', lrq: terminalEvent.lrq };
    }
    let currentJob;
    try {
      currentJob = readFollowUpJob(found.jobPath);
    } catch (err) {
      const missing = err?.code === 'ENOENT';
      log.warn?.(
        `[follow-up-remediation] skipped telemetry reconcile for unreadable job ${found.jobPath}: ${err?.message || err}`
      );
      return {
        action: 'ignored',
        reason: missing ? 'launch-request-not-in-progress' : 'follow-up-job-read-failed',
        lrq: terminalEvent.lrq,
        jobPath: found.jobPath,
      };
    }
    if (!workerTerminalEventMatches(currentJob?.remediationWorker, terminalEvent)) {
      return { action: 'ignored', reason: 'launch-request-not-current-worker', lrq: terminalEvent.lrq };
    }
    // Topic-driven reconcile uses the same per-job claim as the periodic
    // scanner, so side effects inside reconcileFollowUpJob remain single-writer.
    return reconcileFollowUpJob({
      rootDir,
      job: currentJob,
      jobPath: found.jobPath,
      now,
      isWorkerRunning,
      postCommentImpl,
      requestReviewRereviewImpl,
      requestWatcherWakeImpl,
      resolvePRLifecycleImpl,
      auditWorkspaceForContaminationImpl,
      inspectRemediationCiRegressionImpl,
      execFileImpl,
      workerTerminalEvent: terminalEvent,
      log,
    });
  } finally {
    releaseFollowUpReconcileClaim(claim);
  }
}

async function connectFollowUpTelemetryListener({
  rootDir = ROOT,
  env = process.env,
  hqRoot = env.HQ_ROOT,
  connectAppContractImpl = null,
  log = console,
  ...listenerOptions
} = {}) {
  const subscribes = resolveAdversarialReviewAppSubscribes(env);
  const topics = resolveFollowUpTelemetryTopics(subscribes);
  if (topics.length === 0) {
    return { session: null, subscriptions: [], dispose: () => {} };
  }
  const mode = resolveAdversarialReviewAppMode(env);
  const connectImpl = connectAppContractImpl || await loadAppSdkConnect();
  const session = await withAppContractTransientRetry(() => connectImpl({
    app_id: 'adversarial-review',
    mode,
    hqRoot,
    subscribes,
  }));
  const listener = attachFollowUpTelemetryListeners({
    session,
    rootDir,
    subscribes: topics,
    // ARC-19: attachFollowUpTelemetryListeners is a leaf module and cannot
    // reference the monolith's handler; inject it here from the composition root.
    handleTelemetryEventImpl: handleRemediationTelemetryEvent,
    log,
    ...listenerOptions,
  });
  const topicList = listener.subscriptions.join(',');
  if (mode === 'agent-os') {
    log.log?.(
      `[follow-up-remediation] App Contract telemetry listener registered for ${topicList}; ` +
      'inbound topic delivery transport is pending, so periodic reconcile remains authoritative'
    );
  } else {
    log.log?.(`[follow-up-remediation] App Contract telemetry listener subscribed to ${topicList}`);
  }
  return listener;
}

async function consumeNextFollowUpJob(args = {}) {
  return withRepositoryStateCycle(args.rootDir || ROOT, () => consumeNextFollowUpJobWithinRepositoryCycle(args));
}

async function consumeNextFollowUpJobWithinRepositoryCycle({
  rootDir = ROOT,
  execFileImpl = execFileAsync,
  spawnImpl,
  execFileSyncImpl,
  now = () => new Date().toISOString(),
  promptTemplate = loadFollowUpPromptTemplate(rootDir),
  resolvePRLifecycleImpl = resolvePRLifecycle,
  postCommentImpl = postRemediationOutcomeComment,
  requestWatcherWakeImpl = requestWatcherWake,
  excludedRepoPrKeys = new Set(),
  onExcludedRepoPrKey = null,
  delayedPendingPaths = null,
  onDelayedPendingJob = null,
  onClaim = null,
  shouldStop = () => false,
  quotaHoldRevalidator = null,
  resolveRemediationWorkerClassImpl = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  resolveOsgRemediatorRouteImpl = resolveOsgRemediatorRoute,
  mintClaudeCodeRemediationTokenImpl = null,
  conflictedBaseGateImpl = null,
  guardStackedBaseImpl = guardStackedBase,
  deliverAlertImpl = deliverAlert,
  healthRouter = null,
  readBuilderEvidenceImpl = readRemediationBuilderEvidence,
  readTaskBriefImpl = readRemediationTaskBrief,
  livePrOwnerLookupImpl = null, // REMEDIATIONOWNER-01: composition roots wire the HQ lookup.
  credentialBrokerReadyImpl = credentialBrokerReady,
  minTokenLifetimeMs = 0,
  selectRemediationReadRouteImpl = selectRemediationReadRoute,
  topPath, loaderImpl,
  log = console,
} = {}) {
  // CFG-09: per-job boundary for the role-config cascade cache. Match
  // the watcher's per-tick reset so an env rotation between claims
  // propagates to `pickRemediationWorkerClass`; without this, a stale
  // cached config from a prior `loadRoleConfig` call (in this process
  // or via the role resolvers below) would mask the new env.
  // Readiness warms the cache; class-specific resolution after claim owns
  // infrastructure deferral because covered classes can use the committed seed.
  await ensureWorkerRegistryReadyImpl();
  resetRoleConfigCache();
  // Claim first so we know which worker class we're running. This lets
  // an `[claude-code]` PR (reviewerModel=codex) get its OAuth pre-flight
  // pointed at Claude Code's CLI rather than incorrectly blocking on
  // codex auth state — and vice versa.
  // onClaim reserves repo#pr synchronously with the claim; concurrent drains rely on it.
  const claim = (claimedAt, livePrOwnerDecision, pendingAfter = null) => {
    const next = claimNextFollowUpJob({ rootDir, claimedAt, returnStopped: true, excludedRepoPrKeys,
      onExcludedRepoPrKey, delayedPendingPaths, onDelayedPendingJob, quotaHoldRevalidator, livePrOwnerDecision, pendingAfter });
    if (next?.job && !next.stopped) onClaim?.(next.job);
    return next;
  };
  const claimed = livePrOwnerLookupImpl ? await claimWithLivePrOwnerGate({ claim,
    rootDir, lookupImpl: livePrOwnerLookupImpl, observedAt: now(), log }) : claim(now(), null);
  if (claimed?.ownerLookupBudget) return { consumed: false, reason: 'live-pr-owner-lookup-budget' };
  if (!claimed) return { consumed: false, reason: 'no-pending-jobs' };
  if (claimed.stopped) claimed.job.remediationPlan.publishedRoundsForPR = summarizePRRemediationLedger(rootDir, claimed.job).publishedRoundsForPR || 0;
  if (claimed.stopped) {
    const stoppedAt = now();
    if (claimed.reason === 'max-rounds-reached') {
      const persistedCap = Number(claimed.job?.remediationPlan?.maxRounds);
      logRoundBudgetDecision(log, {
        repo: claimed.job?.repo || null,
        prNumber: Number.isFinite(Number(claimed.job?.prNumber)) ? Number(claimed.job.prNumber) : null,
        riskClass: claimed.job?.riskClass || null,
        runsCompleted: Number(claimed.job?.remediationPlan?.currentRound || 0),
        cap: Number.isFinite(persistedCap) ? persistedCap : null,
        decision: 'deny',
      });
    }
    if (isSettledCleanStopCode(claimed.reason)) {
      requestHammerWakeForSettledReviewStop({
        rootDir,
        job: claimed.job,
        jobPath: claimed.jobPath,
        stoppedAt,
        requestWatcherWakeImpl,
        log,
      });
    }
    if (claimed.finalCapResult) log.warn(JSON.stringify({ event: 'remediation.final_cap_operator_action_required', ...claimed.finalCapResult }));
    return {
      consumed: false,
      reason: claimed.reason || 'max-rounds-reached',
      job: claimed.job, jobPath: claimed.jobPath,
      ...(claimed.finalCapResult ? { finalCapResult: claimed.finalCapResult } : {}),
    };
  }

  // Lifecycle gate: stop the bounded loop on any non-open PR state. If
  // the operator already merged or closed the PR there's nothing for
  // the remediation worker to do — the branch may be gone, the review
  // verdict no longer matters, and the watcher row will never accept a
  // rereview reset (`requestReviewRereview` refuses pr_state != 'open').
  // Spawning a worker would cost an OAuth pre-flight, a 1-2 minute
  // worker run, and a misleading PR comment on the closed PR. Stop the
  // job cleanly with an explicit code so operators reading stopped/
  // can see what happened. resolvePRLifecycleImpl prefers a live `gh
  // pr view` lookup over the SQLite mirror so this gate closes the
  // race where the watcher's syncPRLifecycle poll lags GitHub.
  //
  // Errors / missing data from both live + mirror fall through to the
  // existing path — the gate is a positive opt-in, not default-deny;
  // we'd rather spawn a worker that quickly notices the dead branch
  // than silently halt the queue when the lifecycle source is down.
  const lifecycle = await resolveJobPRLifecycleSafe({
    rootDir,
    job: claimed.job,
    resolvePRLifecycleImpl,
    execFileImpl,
    log,
  });
  const lifecycleStop = lifecycleStopDecision(lifecycle, {
    repo: claimed.job.repo,
    prNumber: claimed.job.prNumber,
    site: 'consume',
    job: claimed.job,
  });
  if (lifecycle?.source === 'live' && ['stale-review-head', 'stale-drift'].includes(lifecycleStop?.stopCode)) {
    const completed = completeLiveWorkerPublishedHead({ rootDir, jobPath: claimed.jobPath, lifecycle, completedAt: now(), requestWatcherWakeImpl });
    if (completed) return { consumed: false, reason: 'completed', ...completed };
  }
  if (lifecycleStop) {
    if (lifecycleStop.logMessage) {
      log.log?.(lifecycleStop.logMessage);
    }
    const stoppedAt = now();
    let stopped;
    if (lifecycleStop.stopCode === 'stale-drift' || lifecycleStop.stopCode === 'stale-review-head') {
      stopped = await markFollowUpJobStopped({
        commentDeliveryExemption: 'interrupted-without-reconciled-reply',
        rootDir,
        jobPath: claimed.jobPath,
        stoppedAt,
        stopCode: lifecycleStop.stopCode,
        stopReason: lifecycleStop.stopReason,
        sourceStatus: 'in_progress',
        remediationWorker: {
          state: 'never-spawned',
          reconciledAt: stoppedAt,
        },
      });
    } else {
      stopped = await stopConsumedJobWithComment({
        rootDir,
        job: claimed.job,
        jobPath: claimed.jobPath,
        stoppedAt,
        stopCode: lifecycleStop.stopCode,
        stopReason: lifecycleStop.stopReason,
        sourceStatus: 'in_progress',
        remediationWorker: {
          state: 'never-spawned',
          reconciledAt: stoppedAt,
        },
        postCommentImpl,
        now,
        log,
      });
    }
    return {
      consumed: false,
      reason: lifecycleStop.actionReason,
      job: stopped.job,
      jobPath: stopped.jobPath,
    };
  }

  const operatorFindings = classifyOperatorGatedFindings(claimed.job.reviewBody);
  if (operatorFindings.allGated) {
    const gates = operatorFindings.gated.map(({ check, label, reason }) => ({ check, label, reason }));
    const reason = `Operator-gated findings require ${[...new Set(gates.map(gate => gate.label))].join(', ')}. `
      + 'Remediation was not dispatched. Keep the PR changes in place; an operator must inspect the finding and apply the appropriate label, then rerun review.';
    const stopped = markFollowUpJobStopped({ rootDir, jobPath: claimed.jobPath,
      stoppedAt: now(), stopCode: gates[0].reason, stopReason: reason, sourceStatus: 'in_progress',
      commentDeliveryExemption: 'no-remediation-started',
      remediationWorker: { state: 'never-spawned', reconciledAt: now() } });
    await holdForOperatorLabels({ rootDir, repo: claimed.job.repo, prNumber: claimed.job.prNumber,
      headSha: claimed.job.revisionRef, gates, deliverAlertImpl, logger: log, now: now(),
      postCommentImpl: args => postCommentImpl({ ...args, rootDir, execFileImpl, log,
        // No remediator is admitted. Use the existing reviewer's comment
        // identity without consulting remediation routing or provider config.
        workerClass: remediationWorkerTrailerClass(claimed.job.reviewerModel === 'claude'
          ? 'claude-code' : claimed.job.reviewerModel).replace(/-remediation$/, '') }) });
    return { consumed: false, reason: gates[0].reason, job: stopped.job, jobPath: stopped.jobPath };
  }

  // A pre-spawn failure burns no remediation round.
  let workerClass = null;
  let spawnAttempted = false;
  let spawnedWorker = null;
  let workflowPushPreflight = null;
  let codexModelResolution = null;
  const jobEnv = { ...process.env };
  const preparationStartedMs = Date.now(); let envPreparationMs = 0; let workspacePreparationMs = 0;
  const heldPublication = claimed.job.remediationPlan?.retryHistory?.at(-1)?.retryMetadata;

  try {
    if (heldPublication?.code === FACTORY_CUSTODY_HOLD && !heldPublication.dirtyMergeResolution) {
      const hold = await factoryCustodyHold(claimed.job.repo, 'remediation-publication-resume');
      if (hold) {
        const requeued = requeueRemediationCustodyHold({ rootDir, jobPath: claimed.jobPath, requeuedAt: now(),
          evidence: { ...heldPublication, factoryCustody: JSON.parse(hold) } });
        delayedPendingPaths?.add?.(requeued.jobPath);
        return { consumed: false, ...requeued };
      }
    }
    const brokerDeferral = await deferForCredentialBroker({ rootDir, claimed, env: jobEnv, now,
      delayedPendingPaths, probeImpl: credentialBrokerReadyImpl });
    if (brokerDeferral) return brokerDeferral;
    const attribution = await prepareClaimedRemediationAttribution({ rootDir, claimed, env: jobEnv, execFileImpl,
      now, log, delayedPendingPaths, readEvidenceImpl: readBuilderEvidenceImpl });
    if (attribution.result) return attribution.result;
    const { kbSourceAgent, job } = attribution;
    claimed.job = job;
    const { runtimeMode, routing } = kbSourceAgent ? attribution : await resolveInitialRemediatorRouting({ job: claimed.job,
      healthRouter, env: jobEnv, topPath, loaderImpl, ensureWorkerRegistryReadyImpl,
      resolveImpl: resolveRemediationWorkerClassImpl, log });
    let remediatorRouting = routing;
    workerClass = remediatorRouting.workerClass;
    const ownBuilderStop = kbSourceAgent ? null : stopRecoveredBuilderRemediator({
      rootDir, job: claimed.job, jobPath: claimed.jobPath, workerClass, now, log });
    if (ownBuilderStop) return ownBuilderStop;
    const initialSubjectStop = kbSourceAgent ? null : stopClaimedJobForRefusedSubject({ rootDir, claimed, routing: remediatorRouting, env: jobEnv, topPath, loaderImpl, now, log });
    if (initialSubjectStop) return initialSubjectStop;
    if (!remediatorRouting.pooled) {
      jobEnv.CODEX_BROKER_PROVIDER = workerClass === 'remediator-codex-corp' ? 'codex-corp' : 'codex';
    }
    if (remediatorRouting.hold) {
      return holdClaimedJobForCappedRemediator({
        rootDir, jobPath: claimed.jobPath, heldAt: claimed.job.claimedAt,
        routing: remediatorRouting, delayedPendingPaths, log,
      });
    }
    if (claimed.job.nonBlockingOnly === true && ['codex', 'remediator-codex', 'remediator-codex-corp'].includes(workerClass)) {
      await ensureWorkerRegistryReadyImpl({env: jobEnv});
      codexModelResolution = resolveConfiguredNonBlockingCodexModel(jobEnv);
    }
    // Pooled accounts require dispatcher-owned selection, binding and leases.
    // A successful proposal selects that path even when local mode was chosen
    // by config or health routing; it must never become a repeating quota hold.
    // REMLANEACCOUNT-01: native mode hands an account-bound lane to HQ dispatch,
    // which binds the account, instead of refusing it; bookkeeping is the 'hq' path.
    const laneRuntimeMode = remediationLaneRuntimeMode(workerClass, runtimeMode, { env: jobEnv });
    const accountBoundHandoff = !remediatorRouting.pooled && laneRuntimeMode !== runtimeMode;
    const remediationMode = remediatorRouting.pooled ? 'os' : laneRuntimeMode;
    if (claimed.job.closureHandoff?.reason === 'final-fix-all') {
      assertHqDispatchOwnerMatches(jobEnv);
      jobEnv.HQ_PARENT_SESSION ||= 'session:adversarial-review:watcher';
      jobEnv.HQ_PROJECT ||= 'pr-merge-orchestration';
    }
    if (accountBoundHandoff) applyHqDispatchHandoffEnv(jobEnv, { workerClass, runtimeMode, log });
    const remediationDispatchPath = remediationMode === 'os' ? 'hq' : 'bare';
    if (remediationMode === 'os' && !kbSourceAgent) {
      remediatorRouting = await resolveOsgRemediatorRouteImpl({ current: remediatorRouting,
        kind: 'remediator', rootDir, repo: claimed.job.repo, prNumber: claimed.job.prNumber,
        reviewerModels: nextRoundReviewerModels(claimed.job, { env: jobEnv }), env: jobEnv, log });
      workerClass = remediatorRouting.workerClass;
      const ownBuilderStop = stopRecoveredBuilderRemediator({
        rootDir, job: claimed.job, jobPath: claimed.jobPath, workerClass, now, log });
      if (ownBuilderStop) return ownBuilderStop;
    }
    const subjectStop = kbSourceAgent ? null : stopClaimedJobForRefusedSubject({ rootDir, claimed, routing: remediatorRouting, env: jobEnv, topPath, loaderImpl, now, log });
    if (subjectStop) return subjectStop;
    if (remediatorRouting.pooled || !['codex', 'remediator-codex', 'remediator-codex-corp'].includes(workerClass)) {
      delete jobEnv.CODEX_BROKER_PROVIDER;
    }
    claimed.job = persistRemediationDispatchPath({
      job: claimed.job,
      jobPath: claimed.jobPath,
      dispatchPath: remediationDispatchPath,
    });
    const hqDispatchEnabled = remediationMode === 'os';
    const ownerReadRoute = await selectRemediationReadRouteImpl({ repo: claimed.job.repo,
      reviewerRole: claimed.job.reviewerRole, reviewerModel: claimed.job.reviewerModel, env: jobEnv,
      minValidityMs: minTokenLifetimeMs > 0 ? Math.floor(minTokenLifetimeMs) + 1 : 0 });
    const branchReadyJob = await ensureJobBranchMetadata({
      job: claimed.job,
      jobPath: claimed.jobPath,
      requireBranch: true,
      execFileImpl,
      ownerRoute: ownerReadRoute,
    });
    claimed.job = branchReadyJob.job;
    const baseHold = await guardStackedBaseImpl({ rootDir, repo: claimed.job.repo,
      prNumber: claimed.job.prNumber, baseBranch: branchReadyJob.liveBaseBranch,
      defaultBranch: branchReadyJob.defaultBranch, execFileImpl, logger: log });
    if (baseHold?.reason === 'stacked-base-read-failed') {
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({ rootDir, jobPath: claimed.jobPath,
        requeuedAt: now() });
      requeued.job.remediationPlan.retryAfter = new Date(Date.parse(now()) + baseHold.retryAfterMs).toISOString();
      writeFollowUpJob(requeued.jobPath, requeued.job);
      delayedPendingPaths?.add?.(requeued.jobPath);
      return { consumed: false, reason: baseHold.reason, job: requeued.job, jobPath: requeued.jobPath };
    }
    if (baseHold) {
      const stopped = markFollowUpJobStopped({ rootDir, jobPath: claimed.jobPath,
        stoppedAt: now(), stopCode: baseHold.reason, stopReason: 'Rebase onto the default branch and retarget before remediation.',
        sourceStatus: 'in_progress', commentDeliveryExemption: 'interrupted-without-reconciled-reply',
        remediationWorker: { state: 'never-spawned' } });
      return { consumed: false, reason: baseHold.reason, job: stopped.job, jobPath: stopped.jobPath };
    }
    // Round-budget check first (cheap, short-circuits before any
    // OAuth/work). The pr-merge-orchestration spec's risk-tiered
    // budget enforces "stop the remediation loop when the PR has
    // exhausted its riskClass-derived rounds" at the substrate, not
    // in worker prompts. Resolves the budget from the job's linked
    // spec/plan; persists the riskClass back onto the job so the
    // next round agrees on the same tier.
    const roundBudgetResolution = resolveRoundBudgetForJob(claimed.job, { rootDir });
    if (claimed.job?.riskClass !== roundBudgetResolution.riskClass) {
      claimed.job = {
        ...claimed.job,
        riskClass: roundBudgetResolution.riskClass,
      };
      writeFollowUpJob(claimed.jobPath, claimed.job);
    }
    const currentRound = Number(claimed.job?.remediationPlan?.currentRound || 0);
    if (currentRound > roundBudgetResolution.roundBudget) {
      logRoundBudgetDecision(log, {
        repo: claimed.job?.repo || null,
        prNumber: Number.isFinite(Number(claimed.job?.prNumber)) ? Number(claimed.job.prNumber) : null,
        riskClass: roundBudgetResolution.riskClass,
        runsCompleted: currentRound,
        cap: roundBudgetResolution.roundBudget,
        decision: 'deny',
      });
      const stoppedAt = now();
      const stopped = await stopConsumedJobWithComment({
        rootDir,
        job: claimed.job,
        jobPath: claimed.jobPath,
        stoppedAt,
        stopCode: 'round-budget-exhausted',
        sourceStatus: claimed.job.status,
        stopReason: `Remediation round ${currentRound} exceeds the ${roundBudgetResolution.riskClass} risk-class budget (${roundBudgetResolution.roundBudget}); refusing to spawn another remediation worker.`,
        remediationWorker: {
          state: 'never-spawned',
          reconciledAt: stoppedAt,
        },
        postCommentImpl,
        now,
        log,
      });
      return {
        consumed: false,
        reason: 'round-budget-exhausted',
        job: stopped.job,
        jobPath: stopped.jobPath,
      };
    }
    workflowPushPreflight = await assertWorkflowPushCapabilityForJob({
      job: claimed.job,
      execFileImpl,
      env: jobEnv,
      deliverAlertImpl,
      log,
      workerClass,
      ownerReadRoute,
      minPushTokenValidityMs: hqDispatchEnabled ? 0 : minTokenLifetimeMs,
    });

    // OAuth pre-flight runs inside the try so an expired/missing OAuth
    // session moves the already-claimed job to `failed/` via the catch
    // below, rather than exiting with a still-`in_progress` ledger row.
    // HQ provisions credentials for its broker-backed classes and for the
    // verified KB source agent. Code-worker OAuth applies to the other lanes.
    // Backstop only: the selection above already skips a lane the mode refuses.
    const laneModeRefusal = remediationLaneModeRefusal(workerClass, remediationMode, { env: jobEnv });
    if (laneModeRefusal) {
      throw new Error(`account-bound remediation lane ${workerClass} requires HQ dispatch `
        + `(mode ${remediationMode}: ${laneModeRefusal})`);
    }
    if (!(hqDispatchEnabled && (kbSourceAgent || ['gemini', 'remediator-claude-corp', 'remediator-grok'].includes(workerClass)))) {
      await assertRemediationWorkerOAuth(workerClass, { execFileImpl,
        delegatedPool: hqDispatchEnabled && remediatorRouting.pooled });
    }

    const shouldApplyOssReadinessBeforeSpawn = jobHasOssReadinessAuditFailure(claimed.job);
    // Overlap the best-effort brief lookup with workspace/pre-spawn reads.
    const taskBriefRead = Promise.resolve().then(() =>
      readTaskBriefImpl({ rootDir, job: claimed.job, env: jobEnv, log })).catch(() => null);
    envPreparationMs = Date.now() - preparationStartedMs;
    const workspaceRootDir = resolveRemediationWorkspaceRoot({ rootDir, env: jobEnv });
    const artifactWorkspaceDir = join(workspaceRootDir, claimed.job.jobId);
    let workspaceDir = artifactWorkspaceDir;
    let workspaceState = {
      action: hqDispatchEnabled ? 'hq-dispatch' : 'reused',
      reason: hqDispatchEnabled ? 'worker-pool-managed' : 'missing',
    };
    if (!hqDispatchEnabled || shouldApplyOssReadinessBeforeSpawn) {
      const workspaceStartedMs = Date.now();
      const prepared = await prepareWorkspaceForJob({
        rootDir,
        job: claimed.job,
        execFileImpl,
        log,
        workerClass,
        env: jobEnv,
        ownerReadRoute,
      });
      workspaceDir = prepared.workspaceDir;
      workspaceState = hqDispatchEnabled
        ? { action: 'hq-dispatch-prepared', reason: 'oss-readiness-preflight', prepared: prepared.workspaceState }
        : prepared.workspaceState;
      await ensureWorkspaceArtifactExclude(workspaceDir, { execFileImpl });
      workspacePreparationMs = Date.now() - workspaceStartedMs;
    }

    const artifactDir = join(workspaceDir, '.adversarial-follow-up');
    resetWorkspaceDir(artifactDir);
    mkdirSync(artifactDir, { recursive: true });
    let ossReadinessApply = { attempted: false, reason: 'no-oss-readiness-audit-failure' };
    const ossReadinessApplyEvidencePath = join(artifactDir, 'oss-readiness-apply.json');
    const writeOssReadinessApplyEvidence = () => {
      if (!ossReadinessApply.attempted) return;
      writeFileSync(
        ossReadinessApplyEvidencePath,
        `${JSON.stringify(ossReadinessApply, null, 2)}\n`,
        'utf8'
      );
    };
    if (!hqDispatchEnabled || shouldApplyOssReadinessBeforeSpawn) {
      const retainedOss = heldPublication?.ossReadiness;
      const retainedTip = retainedOss && workspaceState.action === 'resumed'
        ? (await execFileImpl('git', ['-C', workspaceDir, 'rev-parse', '--verify', 'HEAD^{commit}'])).stdout.trim()
        : null;
      ossReadinessApply = retainedOss && retainedTip === retainedOss.commitSha
        ? { attempted: true, ok: true, ...retainedOss }
        : await applyOssReadinessRemediation({
          rootDir,
          job: claimed.job,
          workspaceDir,
          workerClass,
          workerTrailerClass: remediationWorkerTrailerClass(workerClass),
          env: jobEnv,
          execFileImpl,
          now,
        });
      writeOssReadinessApplyEvidence();
      if (hqDispatchEnabled && ossReadinessApply.commitSha) {
        try {
          const ownerRoute = workflowPushPreflight.ownerPushRoute && ossReadinessApply.changedFiles.some(isWorkflowPath)
            ? await selectRemediationPushRoute({ repo: claimed.job.repo, workerClass, requiresWorkflowPush: true, env: jobEnv, execFileImpl })
            : workflowPushPreflight.ownerPushRoute;
          const push = await pushOssReadinessRemediationCommit({
            workspaceDir,
            commitSha: ossReadinessApply.commitSha,
            repo: claimed.job.repo,
            branch: claimed.job.branch,
            env: jobEnv,
            execFileImpl,
            ownerRoute,
          });
          ossReadinessApply.push = push;
          writeOssReadinessApplyEvidence();
        } catch (err) {
          if (err.code === FACTORY_CUSTODY_HOLD) {
            const { commitSha, changedFiles } = ossReadinessApply;
            ossReadinessApply.push = { ok: false, reason: err.code, factoryCustody: err.factoryCustody };
            writeOssReadinessApplyEvidence();
            const requeued = requeueRemediationCustodyHold({ rootDir, jobPath: claimed.jobPath, requeuedAt: now(),
              evidence: { localCommit: commitSha, workspaceDir, resumeWorkspace: true,
                factoryCustody: err.factoryCustody, ossReadiness: { commitSha, changedFiles } } });
            delayedPendingPaths?.add?.(requeued.jobPath);
            return { consumed: false, ...requeued };
          }
          if (err.code === OWNER_AUTH_HOLD) {
            err.unpublishedWork = { jobId: claimed.job.jobId, commitSha: ossReadinessApply.commitSha, workspaceDir,
              liveHeadSha: claimed.job.revisionRef, publicationReason: OWNER_AUTH_HOLD };
            throw err;
          }
          const rollback = await rollbackOssReadinessLocalCommit({
            workspaceDir,
            commitSha: ossReadinessApply.commitSha,
            execFileImpl,
          });
          ossReadinessApply = {
            ...ossReadinessApply,
            ok: false,
            push: {
              ok: false,
              error: redactGithubAuthRecoveryDetail(err?.message || String(err)),
            },
            pushRollback: rollback,
            needsOperatorApproval: false,
          };
          writeOssReadinessApplyEvidence();
          err.code = 'oss-readiness-push-failed';
          err.isOssReadinessApplyError = true;
          err.ossReadinessApply = ossReadinessApply;
          throw err;
        }
      }
    }
    const replyTarget = resolveRemediationReplyTarget(jobEnv, { requireExists: true });
    const hqRoot = replyTarget.mode === 'hq' ? replyTarget.root : null;
    const replyStorageKey = resolveReplyStorageKey(claimed.job);
    if (claimed.job.replyStorageKey !== replyStorageKey) {
      claimed.job = {
        ...claimed.job,
        replyStorageKey,
      };
      writeFollowUpJob(claimed.jobPath, claimed.job);
    }
    const { replyDir, replyPath } = replyTarget.resolvePath({
      launchRequestId: replyStorageKey,
    });
    mkdirSync(replyDir, { recursive: true });

    const promptPath = join(artifactDir, 'prompt.md');
    // Output / log filenames are kept generic across worker classes so
    // operator runbooks and the reconcile path don't need per-class
    // branches. The "codex-" prefix is historical; what matters is
    // these are the per-job artifact filenames the prompt and the
    // reconciler agree on.
    const outputPath = join(artifactDir, 'codex-last-message.md');
    const logPath = join(artifactDir, 'codex-worker.log');
    const governingDocContext = collectWorkspaceDocContext(workspaceDir);
    const prompt = buildRemediationPrompt(claimed.job, {
      template: promptTemplate,
      remediationReplyPath: replyPath,
      hqRoot,
      launchRequestId: replyStorageKey,
      governingDocContext,
      livePackContext: await resolveLivePackContextForJob({ job: claimed.job, execFileImpl }),
      taskBrief: await taskBriefRead,
      // In hq-dispatch mode the worker-pool spawns the worker, so the prompt
      // (not our spawn env) carries the provenance trailer the commit-msg hook
      // stamps. Thread the resolved class through so a gemini / claude-code
      // remediation is attributed correctly instead of defaulting to codex.
      workerTrailerClass: kbSourceAgent ? KB_WORKER_CLASS : remediationWorkerTrailerClass(workerClass),
      ...(ownerReadRoute && { publicationWorkerClass: workerClass,
        requiresWorkflowPush: workflowPushPreflight.workflowTouch.touches }),
    });
    const resumeInstruction = workspaceState.action === 'resumed'
      ? `\n\n## Resume preserved work\nContinue from the existing local commits and uncommitted changes in this workspace. Do not reset the branch. The tracked diff was backed up at ${workspaceState.resumePatchPath || '(no tracked diff)'}.\n`
      : '';
    writeFileSync(promptPath, `${prompt}${kbCommitGuidance(kbSourceAgent)}${resumeInstruction}\n`, 'utf8');

    // Rerun the canonical consume-time lifecycle gate just
    // before spawn. The first gate ran before OAuth pre-flight +
    // workspace prep (~10-20s), which leaves a race for merged/closed
    // PRs, stale-drift labels, or stale-review-head changes to appear
    // after claim but before spawn.
    const prTerminalCheck = await applyPreSpawnLifecycleGate({
      rootDir,
      job: claimed.job,
      jobPath: claimed.jobPath,
      workspaceDir,
      promptPath,
      baseBranch: claimed.job.baseBranch,
      resolvePRLifecycleImpl,
      execFileImpl,
      stopConsumedJobWithCommentImpl: stopConsumedJobWithComment,
      postCommentImpl,
      now,
      log,
    });
    if (prTerminalCheck.action !== 'continue') {
      return {
        consumed: false,
        reason: prTerminalCheck.reason,
        job: prTerminalCheck.job,
        jobPath: prTerminalCheck.jobPath,
      };
    }
    if (prTerminalCheck.job) {
      claimed.job = prTerminalCheck.job;
    }

    // A stop may arrive during OAuth or workspace preparation. Return the
    // claimed job to pending before a worker is dispatched.
    if (shouldStop()) {
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({
        rootDir, jobPath: claimed.jobPath, requeuedAt: now(),
      });
      return { consumed: false, reason: 'shutting-down', job: requeued.job, jobPath: requeued.jobPath };
    }
    // REMCONFLICT-01: read live mergeability at dispatch time (src/remediation-conflicted-base.mjs).
    const conflictedBase = hqDispatchEnabled && conflictedBaseGateImpl ? await conflictedBaseGateImpl({ rootDir, job: claimed.job, jobPath: claimed.jobPath, env: jobEnv, execFileImpl, now, log, stopJobImpl: (stop) => stopConsumedJobWithComment({ ...stop, postCommentImpl, now, log }) }) : null;
    if (conflictedBase?.result) return conflictedBase.result;
    const brokerAtSpawn = await deferForCredentialBroker({ rootDir, claimed, env: jobEnv, now,
      delayedPendingPaths, probeImpl: credentialBrokerReadyImpl });
    if (brokerAtSpawn) return brokerAtSpawn;
    const ownerAtSpawn = await deferClaimedJobForLivePrOwner({ rootDir, claimed, lookupImpl: livePrOwnerLookupImpl, now, delayedPendingPaths, log }); // REMEDIATIONOWNER-01: re-ask HQ at spawn
    if (ownerAtSpawn) return ownerAtSpawn;
    if (claimed.job.credentialBrokerDeferral) {
      delete claimed.job.credentialBrokerDeferral;
      writeFollowUpJob(claimed.jobPath, claimed.job);
    }

    // ARC-08: the health-routed AgentRuntime handles OS or local dispatch and
    // returns the worker descriptor. The subject adapter owns git workspace prep.
    const remediationRuntime = createRemediationRuntime({
      minTokenLifetimeMs,
      // MES-09: mint against the final pair after policy selection, before spawn.
      prepareLocalModelAuth: async (resolution) => {
        if (!['claude-code', 'remediator-claude'].includes(workerClass) || !mintClaudeCodeRemediationTokenImpl) return;
        const brokerToken = await mintClaudeCodeRemediationTokenImpl({
          env: jobEnv, model: resolution?.resolvedModel, log,
        });
        if (brokerToken?.injected && brokerToken.token) {
          jobEnv.ANTHROPIC_AUTH_TOKEN = brokerToken.token;
          log.info?.('[follow-up-remediation] claude-code bare remediation: injected broker-vended auth for selected model');
        }
      },
      ensureWorkerRegistryReadyImpl,
      shouldStop,
      execFileImpl,
      spawnImpl,
      execFileSyncImpl,
      env: jobEnv,
      now,
    });
    const runtimeStartedMs = Date.now();
    logCodexWorkerDispatch(log, workerClass, remediatorRouting, 'follow-up-remediation');
    const runHandle = await remediationRuntime.run({
      mode: remediationMode,
      role: { kind: 'remediator', workerClass },
      idempotencyKey: replyStorageKey,
      repo: claimed.job.repo,
      prNumber: claimed.job.prNumber,
      branch: claimed.job.branch || null,
      workspaceDir,
      promptPath,
      outputPath,
      logPath,
      replyPath,
      hqRoot,
      launchRequestId: replyStorageKey,
      jobId: claimed.job.jobId, mesJob: claimed.job, // MES-09 decision input, local mode only
      modelResolution: remediatorRouting.modelResolution || codexModelResolution,
      requiresWorkflowPush: Boolean(workflowPushPreflight?.workflowTouch?.touches),
      ownerPushRoute: workflowPushPreflight.ownerPushRoute,
      allowConflictedBase: conflictedBase?.allowConflictedBase === true,
      kbSourceAgent,
    });
    const worker = runHandle.worker;
    log.info?.(`[follow-up-remediation] spawn-preparation jobId=${claimed.job.jobId} env_ms=${envPreparationMs} workspace_ms=${workspacePreparationMs} pre_spawn_total_ms=${runtimeStartedMs - preparationStartedMs} runtime_spawn_ms=${Date.now() - runtimeStartedMs} CODEX_HOME=${worker.codexHome || 'n/a'} config_sha256=${worker.configDigest || 'n/a'}`);
    spawnedWorker = worker;

    const updated = markFollowUpJobSpawned({
      rootDir,
      jobPath: claimed.jobPath,
      spawnedAt: now(),
      worker: {
        ...worker,
        ...remediatorFallbackAudit(remediatorRouting),
        ...(accountBoundHandoff ? { hqDispatchHandoff: { workerClass, from: runtimeMode, to: remediationMode } } : {}),
        ...(remediatorRouting.osg ? { osgRemediator: remediatorRouting.osg } : {}),
        dirtyMergeResolution: claimed.job?.remediationWorker?.dirtyMergeResolution || null,
        pushTokenCapability: workflowPushPreflight?.capability
          ? {
              source: workflowPushPreflight.capability.source,
              envName: workflowPushPreflight.capability.envName,
              identity: workflowPushPreflight.capability.identity,
              tokenType: workflowPushPreflight.capability.tokenType,
              detection: workflowPushPreflight.capability.detection,
              hasWorkflowCapability: workflowPushPreflight.capability.hasWorkflowCapability,
              workflowTouch: workflowPushPreflight.workflowTouch
                ? {
                    touches: workflowPushPreflight.workflowTouch.touches,
                    source: workflowPushPreflight.workflowTouch.source,
                    paths: workflowPushPreflight.workflowTouch.paths || [],
                  }
                : null,
            }
          : null,
        workspaceState,
        workspaceRoot: worker.workspaceDir ? serializeWorkerPath(rootDir, dirname(worker.workspaceDir)) : (hqDispatchEnabled ? null : serializeWorkerPath(rootDir, workspaceRootDir)),
        workspaceDir: worker.workspaceDir ? serializeWorkerPath(rootDir, worker.workspaceDir) : (hqDispatchEnabled ? null : serializeWorkerPath(rootDir, workspaceDir)),
        promptPath: serializeWorkerPath(rootDir, worker.promptPath),
        outputPath: worker.outputPath ? serializeWorkerPath(rootDir, worker.outputPath) : null,
        logPath: worker.logPath ? serializeWorkerPath(rootDir, worker.logPath) : null,
        replyPath,
        ossReadinessApply: ossReadinessApply.attempted
          ? {
              ok: ossReadinessApply.ok,
              scriptPath: ossReadinessApply.scriptPath,
              startedAt: ossReadinessApply.startedAt,
              finishedAt: ossReadinessApply.finishedAt,
              changedFiles: ossReadinessApply.changedFiles || [],
              commitSha: ossReadinessApply.commitSha || null,
              evidencePath: serializeWorkerPath(rootDir, join(artifactDir, 'oss-readiness-apply.json')),
            }
          : null,
      },
    });
    spawnAttempted = true;
    recordLocalRemediationOutcome({ rootDir, jobPath: updated.jobPath, worker, log });

    return {
      consumed: true,
      job: updated.job,
      jobPath: updated.jobPath,
    };
  } catch (err) {
    if (err.code === OWNER_AUTH_HOLD && !spawnAttempted && !spawnedWorker) {
      const requeuedAt = now();
      const hold = { code: err.code, owner: err.owner, capability: err.capability,
        reason: err.reason, recordedAt: requeuedAt };
      if (err.unpublishedWork) {
        const stopped = markFollowUpJobStopped({ rootDir, jobPath: claimed.jobPath, stoppedAt: requeuedAt,
          stopCode: err.code, stopReason: err.message, sourceStatus: 'in_progress',
          commentDeliveryExemption: 'no-remediation-started', remediationWorker: { state: 'never-spawned' },
          jobUpdates: { ownerAuthHold: hold, unpublishedWork: err.unpublishedWork } });
        return { consumed: false, reason: err.code, ...stopped };
      }
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({
        rootDir, jobPath: claimed.jobPath, requeuedAt, ownerAuthHold: hold,
      });
      delayedPendingPaths?.add?.(requeued.jobPath);
      log.warn?.(`[follow-up-remediation] ${err.message} Pending job retains custody.`);
      return { consumed: false, reason: err.code, ...requeued };
    }
    if (err.code === 'remediation-shutting-down' && !spawnAttempted && !spawnedWorker) {
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({
        rootDir, jobPath: claimed.jobPath, requeuedAt: now(),
      });
      return { consumed: false, reason: 'shutting-down', ...requeued };
    }
    if (err.code === 'registry-unavailable' && !spawnAttempted && !spawnedWorker) {
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({
        rootDir, jobPath: claimed.jobPath, requeuedAt: now(),
      });
      log.warn?.(`[follow-up-remediation] requeued ${claimed.job?.repo}#${claimed.job?.prNumber} after worker registry loss: ${err.message}`);
      return { consumed: false, reason: 'registry-unavailable', ...requeued };
    }
    const probeRetry = requeueClaimedJobForConflictedBaseProbe({ rootDir, job: claimed.job, jobPath: claimed.jobPath, error: err, maxRetries: resolveMaxTransientRemediationRetries(), now, log });
    if (probeRetry) return probeRetry;
    if (err.isWorkflowPushPreflightTransientError) {
      const requeuedAt = now();
      const requeuedAtMs = Date.parse(requeuedAt);
      const retryAfter = new Date((Number.isFinite(requeuedAtMs) ? requeuedAtMs : Date.now()) + 60_000).toISOString();
      const requeued = requeueInProgressFollowUpJobForRetry({
        rootDir,
        jobPath: claimed.jobPath,
        requeuedAt,
        retryReason: err.message,
        retryMetadata: {
          code: err.code || 'workflow-push-preflight-transient',
          recoverable: true,
        },
        allowDirectWorkerRetry: true,
        retryAfterOverride: retryAfter,
      });
      requeued.job.lastWorkflowPushPreflightFailure = {
        code: err.code || 'workflow-push-preflight-transient',
        message: err.message,
        recoverable: true,
        recordedAt: requeuedAt,
      };
      writeFollowUpJob(requeued.jobPath, requeued.job);
      log.warn?.(
        `[follow-up-remediation] workflow-push preflight transient for ${claimed.job?.repo}#${claimed.job?.prNumber}; ` +
        `requeued pending job: ${err.message}`
      );
      return {
        consumed: false,
        reason: err.code || 'workflow-push-preflight-transient',
        job: requeued.job,
        jobPath: requeued.jobPath,
      };
    }

    if (err.isRemediationConfigError) {
      const requeued = requeueClaimedFollowUpJobBeforeSpawn({
        rootDir,
        jobPath: claimed.jobPath,
        error: err,
        requeuedAt: now(),
      });
      err.followUpJobId = claimed.job?.jobId || null;
      err.followUpJobPath = requeued.jobPath;
      err.followUpJobRequeued = true;
      throw err;
    }

    let failure = {};
    let failureCode = err.isConflictedBaseProbeTransientError ? 'hq-conflicted-base-probe-retries-exhausted' : 'worker-failure';

    if (err.isOAuthError) {
      failureCode = 'oauth-preflight-failure';
      failure = {
        oauthError: {
          model: err.model || workerClass,
          reason: err.message,
        },
      };
    } else if (err.isWorkflowPushCapabilityError) {
      failureCode = 'workflow-push-capability-missing';
      failure = {
        needsOperator: true,
        workflowPushCapability: {
          reason: err.message,
          operatorAction: err.operatorAction,
          workflowTouch: err.workflowTouch || null,
          pushToken: err.capability
            ? {
                source: err.capability.source,
                envName: err.capability.envName,
                identity: err.capability.identity,
                tokenType: err.capability.tokenType,
                detection: err.capability.detection,
                hasWorkflowCapability: err.capability.hasWorkflowCapability,
                scopes: err.capability.scopes || [],
                permissions: err.capability.permissions || null,
              }
            : null,
        },
      };
    } else if (err.isBaseBranchResolutionError) {
      failureCode = 'base-branch-resolution-failed';
      failure = {
        baseBranchResolution: {
          repo: claimed.job?.repo || null,
          prNumber: claimed.job?.prNumber || null,
          reason: err.message,
        },
      };
    } else if (err.isOssReadinessApplyError) {
      failureCode = err.code || 'oss-readiness-apply-failed';
      failure = {
        needsOperator: Boolean(err.ossReadinessApply?.needsOperatorApproval),
        ossReadinessApply: err.ossReadinessApply || {
          attempted: true,
          ok: false,
          error: err.message,
        },
      };
    } else if (err.isPolicyViolation) {
      failureCode = 'startup-contract-violation';
      failure = {
        policyViolation: {
          type: err.violationType,
          requestedValue: err.requestedValue,
          resolvedValue: err.resolvedValue,
        },
        startupEvidence: err.startupEvidence || null,
      };
    }

    let remediationWorker;
    if (spawnAttempted) {
      remediationWorker = undefined;
    } else if (spawnedWorker) {
      const cleanupAt = now();
      remediationWorker = {
        ...spawnedWorker,
        // The worker was killed before we durably recorded a spawned
        // round, so this path must stay budget-neutral in the PR-wide
        // remediation ledger.
        state: 'never-spawned',
        cleanupAttemptedAt: cleanupAt,
        cleanupSignal: 'SIGKILL',
        cleanupResult: killDetachedWorkerProcessGroup(spawnedWorker.processId) ? 'killed' : 'not-found',
      };
    } else {
      // If we never made it to the spawn call, this round burned no
      // remediation budget — tag the failed record with `never-spawned`
      // so summarizePRRemediationLedger excludes it from the PR-wide
      // count.
      remediationWorker = { state: 'never-spawned', reconciledAt: now() };
    }

    const failed = markFollowUpJobFailed({
      commentDeliveryExemption: 'worker-start-failed',
      rootDir,
      jobPath: claimed.jobPath,
      error: err,
      failedAt: now(),
      failureCode,
      failure,
      remediationWorker,
    });
    err.followUpJobId = claimed.job?.jobId || null;
    err.followUpJobPath = failed.jobPath;
    throw err;
  }
}

async function consumeFollowUpJobsUntilCapacity(args = {}) {
  return withRepositoryStateCycle(args.rootDir || ROOT, () => consumeFollowUpJobsUntilCapacityWithinRepositoryCycle(args));
}

async function consumeFollowUpJobsUntilCapacityWithinRepositoryCycle({
  rootDir = ROOT,
  maxConcurrent = resolveRemediationMaxConcurrentJobs(),
  execFileImpl = execFileAsync,
  spawnImpl,
  execFileSyncImpl,
  now = () => new Date().toISOString(),
  promptTemplate = loadFollowUpPromptTemplate(rootDir),
  readTaskBriefImpl,
  resolvePRLifecycleImpl = resolvePRLifecycle,
  postCommentImpl = postRemediationOutcomeComment,
  requestWatcherWakeImpl = requestWatcherWake,
  shouldStop = () => false,
  quotaHoldRevalidator = defaultQuotaHoldRevalidator,
  resolveRemediationWorkerClassImpl = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  mintClaudeCodeRemediationTokenImpl = null,
  conflictedBaseGateImpl = null,
  guardStackedBaseImpl = guardStackedBase,
  deliverAlertImpl = deliverAlert,
  healthRouter = null, livePrOwnerLookupImpl = null,
  credentialBrokerReadyImpl = credentialBrokerReady,
  minTokenLifetimeMs = 0,
  selectRemediationReadRouteImpl = selectRemediationReadRoute,
  log = console,
} = {}) {
  const concurrencyCap = normalizeMaxConcurrentFollowUpJobs(maxConcurrent);
  const { activeJobs, blockedRepoPrKeys } = buildFollowUpClaimReservations({ rootDir, now: now(), log });
  const deferredSamePRPaths = new Set();
  const delayedPendingPaths = new Set();
  const pendingCountsAtStart = countPendingFollowUpJobsByRetryWindow(rootDir, now());
  if (typeof quotaHoldRevalidator?.prefetch === 'function') {
    const prefetchNow = now();
    await quotaHoldRevalidator.prefetch({
      rootDir,
      now: prefetchNow,
      nowMs: Date.parse(prefetchNow),
    });
  }
  const noRemediationResults = [];
  const noRemediationStopped = shouldStop() ? 0 : drainPendingNoRemediationJobs({
    rootDir, now, requestWatcherWakeImpl, log,
    results: noRemediationResults,
    excludedRepoPrKeys: blockedRepoPrKeys,
    shouldStop,
  });
  const drained = await drainRemediationJobs({
    capacity: concurrencyCap,
    activeAtStart: activeJobs.length,
    shouldStop,
    log,
    run: () => consumeNextFollowUpJob({
        rootDir,
        execFileImpl,
        spawnImpl,
        execFileSyncImpl,
        now,
        promptTemplate,
        readTaskBriefImpl,
        resolvePRLifecycleImpl,
        postCommentImpl,
        requestWatcherWakeImpl,
        healthRouter,
        excludedRepoPrKeys: blockedRepoPrKeys,
        onExcludedRepoPrKey: (pendingPath) => {
          deferredSamePRPaths.add(String(pendingPath));
        },
        onClaim: (job) => blockedRepoPrKeys.add(followUpJobRepoPrKey(job)),
        shouldStop,
        delayedPendingPaths,
        onDelayedPendingJob: () => {
        },
        quotaHoldRevalidator,
        resolveRemediationWorkerClassImpl,
        ensureWorkerRegistryReadyImpl,
        credentialBrokerReadyImpl,
        minTokenLifetimeMs,
        selectRemediationReadRouteImpl,
        mintClaudeCodeRemediationTokenImpl,
        conflictedBaseGateImpl,
        guardStackedBaseImpl,
        deliverAlertImpl, livePrOwnerLookupImpl,
        log,
      }),
    onError: (err) => {
      if (!err?.followUpJobPath) {
        throw err;
      }
      try {
        const failedJob = JSON.parse(readFileSync(err.followUpJobPath, 'utf8'));
        blockedRepoPrKeys.add(followUpJobRepoPrKey(failedJob));
      } catch {
        // Best-effort: keep draining even if the failed record can't be re-read.
      }
      const jobIdTag = err.followUpJobId ? ` jobId=${err.followUpJobId}` : '';
      const jobPathTag = err.followUpJobPath ? ` jobPath=${err.followUpJobPath}` : '';
      const detail = err?.message || String(err);
      log.warn?.(
        `[follow-up-remediation] continuing drain after failed spawn preparation${jobIdTag}${jobPathTag}: ${detail}`
      );
    },
  });
  const results = [...noRemediationResults, ...drained.results];
  const { spawned } = drained;
  const stopped = noRemediationStopped + drained.stopped;

  return {
    maxConcurrent: concurrencyCap,
    activeAtStart: activeJobs.length,
    availableAtStart: Math.max(0, concurrencyCap - activeJobs.length),
    spawned,
    stopped,
    deferredSamePR: deferredSamePRPaths.size,
    capacityRemaining: Math.max(0, concurrencyCap - activeJobs.length - spawned),
    pendingRetryDelayed: pendingCountsAtStart.delayed,
    pendingClaimable: pendingCountsAtStart.claimable,
    results,
  };
}

// Stamp a comment-delivery record onto a consume-time terminal job
// before publishing the public PR comment. Mirrors the reconcile-side
// flow (`buildReconcileCommentDelivery` → `markFollowUpJob*` →
// `recordInitialCommentDelivery`) so consume-time stops land in
// stopped/ with a `commentDelivery` field and a retry-index pointer.
// Without this stamp, the retry-index sentinel (`.initialized`) makes
// the post-init retry walker scan only the index — consume-side
// stopped records that bypass the initial post would be invisible to
// the retry path forever, breaking the contract that every terminal
// transition is operator-visible on the PR.
async function stopConsumedJobWithComment({
  rootDir,
  job,
  jobPath,
  stoppedAt,
  stopCode,
  stopReason,
  sourceStatus,
  remediationWorker,
  postCommentImpl,
  now,
  log,
}) {
  // Build the comment body and an owed-delivery stub from the same
  // shape reconcile uses, so the terminal record lands with
  // commentDelivery already present (closes the crash window between
  // the atomic terminal move and any post-move stamping).
  const { commentDelivery: owedDelivery } = buildReconcileCommentDelivery({
    job,
    worker: remediationWorker,
    action: 'stopped',
    now,
  });

  const stopped = markFollowUpJobStopped({
    rootDir,
    jobPath,
    stoppedAt,
    stopCode,
    stopReason,
    sourceStatus,
    remediationWorker,
    commentDelivery: owedDelivery,
  });

  // Hand off to recordInitialCommentDelivery so the post + retry-index
  // pointer + claim lock all run through the same path the reconcile
  // site uses. Failures inside the post path stay non-fatal — the
  // owed-delivery stamp + retry pointer already make the comment
  // recoverable on the next retry tick.
  await postReconcileOutcomeCommentSafe({
    rootDir,
    jobPath: stopped.jobPath,
    job: stopped.job,
    worker: remediationWorker,
    action: 'stopped',
    postCommentImpl,
    now,
    log,
  });

  return stopped;
}

async function main() {
  await ensureWorkerRegistryReady();
  if (process.argv.includes('--with-hq-integration')) {
    process.env.ADV_WITH_HQ_INTEGRATION = '1';
  }
  if (process.env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED === '1') {
    const ready = await prepareWorkerObservationSession({env: process.env});
    if (!ready.ok) console.warn('[public-observations] startup session unavailable; authoritative reads remain held');
  }
  validateStartupRemediationConfig(process.env);
  const mode = process.argv.includes('reconcile') ? 'reconcile' : 'consume';

  try {
    if (mode === 'reconcile') {
      const result = await reconcileInProgressFollowUpJobs();
      console.log(
        `[follow-up-remediation] Reconciliation scanned=${result.scanned} active=${result.active} completed=${result.completed} failed=${result.failed} requeued=${result.requeued} stopped=${result.stopped} skipped=${result.skipped}`
      );
      result.results
        .filter((entry) => ['completed', 'failed', 'requeued', 'stopped'].includes(entry.action))
        .forEach((entry) => {
          const reasonTag = entry.reason ? ` reason=${entry.reason}` : '';
          console.log(`[follow-up-remediation] ${entry.action}${reasonTag}: ${entry.job.repo}#${entry.job.prNumber} -> ${entry.jobPath}`);
        });
      return;
    }

    const drain = await consumeFollowUpJobsUntilCapacity({
      resolveRemediationWorkerClassImpl: resolveRemediationWorkerClassWithFallback,
      livePrOwnerLookupImpl: createLivePrOwnerLookup({ env: process.env }),
    });
    if (isDrainQueueIdle(drain)) {
      console.log('[follow-up-remediation] No pending follow-up jobs to consume.');
      console.log(buildDrainSummaryLogLine(drain));
      return;
    }

    if (drain.availableAtStart === 0 && drain.activeAtStart > 0) {
      if (drain.pendingClaimable > 0) {
        console.log(buildBackpressureLogLine({ activeAtStart: drain.activeAtStart, pendingCount: drain.pendingClaimable }));
      }
    }

    console.log(buildDrainSummaryLogLine(drain));

    if (drain.results.length === 0 && drain.spawned === 0 && drain.stopped === 0 && drain.deferredSamePR === 0) {
      return;
    }

    for (const result of drain.results) {
      if (result.reason === 'no-pending-jobs') {
        continue;
      }
      if (result.consumed) {
        const workerModel = result.job.remediationWorker?.model || 'codex';
        const dispatchTag = result.job.remediationWorker?.dispatchMode === 'hq'
          ? ` lrq=${result.job.remediationWorker.launchRequestId}`
          : ` pid=${result.job.remediationWorker.processId}`;
        console.log(
          `[follow-up-remediation] Spawned ${workerModel} remediation worker${dispatchTag} for ${result.job.repo}#${result.job.prNumber}`
        );
        console.log(`[follow-up-remediation] Queue record: ${result.jobPath}`);
        continue;
      }

      if (!result.job) {
        const reasonTag = result.reason ? ` reason=${result.reason}` : '';
        console.log(`[follow-up-remediation] Unhandled drain result${reasonTag} consumed=${Boolean(result.consumed)}`);
        continue;
      }

      const stopRepoTag = result.job.repo && result.job.prNumber
        ? `${result.job.repo}#${result.job.prNumber} `
        : '';
      const stopCode = result.job?.remediationPlan?.stop?.code || result.reason || 'stopped';
      console.log(
        `[follow-up-remediation] Stopped pending ${stopRepoTag}-> ${stopCode} (${result.reason || 'stopped'})`
      );
      if (result.jobPath) {
        console.log(`[follow-up-remediation] Queue record: ${result.jobPath}`);
      }
    }
  } catch (err) {
    if (err.isOAuthError) {
      console.error(`[follow-up-remediation] Stopped: ${err.message}`);
      process.exit(2);
    }

    console.error('[follow-up-remediation] Failed to consume follow-up job:', err.message);
    if (err.followUpJobPath) {
      console.error(`[follow-up-remediation] Failed job record moved to ${err.followUpJobPath}`);
    }
    process.exit(1);
  }
}

export {
  REMEDIATOR_PROMPT_SET,
  FOLLOW_UP_PROMPT_PATH,
  DEFAULT_REMEDIATOR_ENV,
  REMEDIATION_WORKER_TRAILER_CLASS,
  DEFAULT_REPLIES_ROOT,
  DEFAULT_REMEDIATION_MAX_CONCURRENT_JOBS,
  OAUTH_ENV_STRIP_LIST,
  REMEDIATION_MAX_CONCURRENT_JOBS_ENV,
  WORKER_PROVENANCE_HOOK_SRC,
  OSS_READINESS_APPLY_SCRIPT_ENV,
  OSS_READINESS_AUDIT_CHECK_NAME,
  installWorkerProvenanceHook,
  auditWorkspaceForContamination,
  applyOssReadinessRemediation,
  jobHasOssReadinessAuditFailure,
  resolveOssReadinessApplyScript,
  OAuthError,
  StartupContractError,
  assertCodexOAuth,
  resetOAuthPreflightCache,
  assertValidRepoSlug,
  buildRemediationPrompt,
  buildInheritedPath,
  buildFollowUpClaimReservations,
  consumeFollowUpJobsUntilCapacity,
  consumeNextFollowUpJob,
  attachFollowUpTelemetryListeners,
  cleanupReconcileClaimArtifacts,
  connectFollowUpTelemetryListener,
  handleRemediationTelemetryEvent,
  inspectWorkspaceState,
  digestWorkerFinalMessage,
  isWorkerProcessRunning,
  killDetachedWorkerProcessGroup,
  loadFollowUpPromptTemplate,
  prepareCodexRemediationStartupEnv,
  prepareWorkspaceForJob,
  remediationWorkerGitIdentity,
  REMEDIATION_WORKER_IDENTITY_DEFAULTS,
  reconcileFollowUpJob,
  reconcileInProgressFollowUpJobs,
  releaseFollowUpReconcileClaim,
  tryAcquireFollowUpReconcileClaim,
  lifecycleStopDecision,
  dispatchRemediationViaHq,
  resolveCodexCliPath,
  resolveCodexAuthPath,
  resolveHqReplyPath,
  prepareHqReplyLandingPad,
  resolveHqRoot,
  resolveAdversarialReviewAppSubscribes,
  resolveLocalRepliesRoot,
  resolveRemediationReplyTarget,
  resolveRemediationWorkspaceRoot,
  resolveRemediationDispatchPathForJob,
  resolveRemediationRuntimeMode,
  createRemediationRuntime,
  resolveAdversarialReviewAppMode,
  shouldUseHqIntegration,
  resolveJobRelativePath,
  resolveStoredWorkspaceRoot,
  resolveWorkerStoredPath,
  resolveReplyStorageKey,
  resolveRemediationMaxConcurrentJobs,
  summarizeWorkerFinalMessage,
  assessWorkerLiveness,
  applyMergeAgentBrokerEnv,
  assertHarnessIdentityMatch,
  HarnessIdentityMismatchError,
  isHarnessIdentityEnforcementEnabled,
  remediationWorkerPushProvider,
  spawnCodexRemediationWorker,
  spawnClaudeCodeRemediationWorker,
  spawnGeminiRemediationWorker,
  assertClaudeCodeOAuth,
  assertGeminiOAuth,
  assertRemediationWorkerOAuth,
  prepareGeminiRemediationStartupEnv,
  resolveGeminiCliPath,
  resolveGeminiRemediationModel,
  resolveCodexRemediationModel,
  remediationWorkerTrailerClass,
  GEMINI_REMEDIATION_WORKER_TRAILER_CLASS,
  defaultRemediatorWorkerClassFromEnv,
  resolveDefaultRemediator,
  validateStartupRemediationConfig,
  normalizeMaxConcurrentFollowUpJobs,
  normalizeRemediationWorkerClass,
  pickRemediationWorkerClass,
  resolveRoleRegistryRemediator,
  assertWorkflowPushCapabilityForJob,
  extractChangedPathsFromJob,
  hasWorkflowGitHubAppPermission,
  hasWorkflowOAuthScope,
  inspectRemediationPushTokenCapability,
  isWorkflowPath,
  parseGitHubAppPermissions,
  parseOAuthScopesFromGhAuthStatus,
  parseOAuthScopesFromGhApiHeaders,
  remediationTouchesWorkflowFiles,
  resolveRemediationPushTokenIdentity,
  prepareClaudeCodeRemediationStartupEnv,
  resolveClaudeCodeCliPath,
  buildBackpressureLogLine,
  buildDrainSummaryLogLine,
  isDrainQueueIdle,
  classifyGithubAuthOperationalBlocker,
  classifyHqDispatchFailure,
  extractCommitShaFromOperationalBlocker,
  createQuotaHoldRevalidator,
  countPendingFollowUpJobsByRetryWindow,
  preserveUnpushedCommit,
  retryGithubAuthPushOnce,
  REMEDIATION_LEGACY_UNSTAGE_COMMANDS,
  WORKSPACE_ARTIFACT_EXCLUDE_ENTRY,
  postRemediationCommentWithCapture,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
