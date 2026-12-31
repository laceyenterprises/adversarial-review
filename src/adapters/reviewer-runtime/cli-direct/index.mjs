import { CLI_RESOLUTION_TRANSIENT_FAILURE_CLASS, isReviewCliResolutionFailure } from '../../../review-cli-resolver.mjs';
import { buildReviewerAttribution, validateReviewerAttribution } from '../../../reviewer-attribution.mjs';
import { loadAwareTimeoutMs } from '../../../load-aware-timeout.mjs';
import { prepareCorporateCodexReviewerAuth } from '../../../codex-per-worker-auth.mjs';
import { reviewerBrokerProviders } from '../../../reviewer-token-pool.mjs';
import { execFile } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveReviewerTimeoutMs, resolveGeminiReviewerProcessTimeoutMs, resolveAgyChunkTimeoutCapMs } from '../../../reviewer-timeout.mjs';
import { resolveReviewerAbsoluteCeilingMs, resolveReviewerCeilingSeconds, usesStreamedReviewerCeiling } from '../../../reviewer-timeout-model.mjs';
import { spawnCapturedProcessGroup } from '../../../process-group-spawn.mjs';
import { FACTORY_CUSTODY_HOLD_EXIT_CODE, FACTORY_CUSTODY_HOLD_FAILURE_CLASS, PUBLIC_HYGIENE_HOLD_EXIT_CODE,
  PUBLIC_HYGIENE_HOLD_FAILURE_CLASS, REVIEWER_STALLED_EXIT_CODE } from '../../../reviewer-outcomes.mjs';
import {
  parseReviewerBudgetDeferral, REVIEWER_GITHUB_BUDGET_DEFERRED, REVIEWER_GITHUB_BUDGET_DEFERRED_EXIT_CODE,
} from '../../../reviewer-github-budget.mjs';
import { resolveNodeBin } from '../../../node-interpreter.mjs';
import { isPgidAlive, verifyPgidIdentity } from '../../../process-group-identity.mjs';
import { directReviewerIdentity, verifyDirectReviewerIdentity } from '../../../reviewer-process-identity.mjs';
import { domainRequiresMcpOAuth } from '../domain-mcp-oauth.mjs';
import { AGY_IDENTITY_REVIEW_ID_ENV, AGY_IDENTITY_USER_ENV } from '../../../agy-reviewer-identities.mjs';
import {
  parseCodexJsonTokenUsage,
  parseCodexJsonTokenUsageFromFailureStdout,
  isCodexModel,
  isGeminiModel,
} from '../../../reviewer-model-detection.mjs';

const execFileAsync = promisify(execFile);
import {
  ACTIVE_RUN_STATES,
  TERMINAL_RUN_STATES,
  claimReviewerRunRecord,
  hasReviewerCancellation,
  readReviewerRunRecord,
  recordReviewerCancellation,
  reviewerRunSideChannelPaths,
  updateReviewerRunRecord,
} from '../run-state.mjs';
import {
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  classifyReviewerFailure,
  classifyReviewerStall,
  hasProviderOverloadedSignal,
  isReviewerSubprocessTimeout,
} from './classification.mjs';
import {
  detectQuotaExhaustion,
  QUOTA_EXHAUSTED_FAILURE_CLASS,
} from '../../../quota-exhaustion.mjs';
import {
  CliDirectPreflightError,
  probeReviewerCliOAuth,
} from './discovery.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REVIEWER_PATH = join(__dirname, '..', '..', '..', 'reviewer.mjs');
const DEFAULT_TAIL_BYTES = 8 * 1024;
const DEFAULT_CLASSIFICATION_FIELD_BYTES = 2 * 1024;
const DEFAULT_CANCEL_GRACE_MS = 10_000;
const DEFAULT_CANCEL_POLL_MS = 250;
const DEFAULT_REATTACH_POLL_MS = 1_000;
const DEFAULT_FORBIDDEN_FALLBACKS = ['api-key', 'anthropic-api-key'];
const FORBIDDEN_FALLBACK_ENV_ALIASES = new Map([
  ['OPENAI_API_KEY', ['api-key', 'openai-api-key']],
  ['ANTHROPIC_API_KEY', ['api-key', 'anthropic-api-key']],
  ['ANTHROPIC_BASE_URL', ['anthropic-base-url', 'bedrock', 'vertex']],
  ['CLAUDE_CODE_USE_BEDROCK', ['bedrock', 'claude-code-use-bedrock']],
  ['CLAUDE_CODE_USE_VERTEX', ['vertex', 'claude-code-use-vertex']],
  ['AWS_BEARER_TOKEN_BEDROCK', ['bedrock', 'aws-bearer-token-bedrock']],
  ['GOOGLE_API_KEY', ['api-key', 'google-api-key', 'vertex']],
  ['GEMINI_API_KEY', ['api-key', 'gemini-api-key', 'vertex']],
]);

function tailText(value, maxBytes = DEFAULT_TAIL_BYTES) {
  const text = String(value || '');
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.byteLength <= maxBytes) return text;
  let start = buffer.byteLength - maxBytes;
  while (start < buffer.byteLength && (buffer[start] & 0xC0) === 0x80) {
    start += 1;
  }
  return buffer.subarray(start).toString('utf8');
}

function stdoutLooksLikeFailureSignal(value) {
  return (
    /resource[_ -]?exhausted|quota|rate[_ -]?limit|too many requests|\b429\b|\b529\b|overloaded|capacity/i.test(value) ||
    /oauth|login required|not logged in|token|credentials unavailable|api error|litellm/i.test(value)
  );
}

function reviewerSignalAwareFailureClass(err, classificationText, exitCode, details = {}) {
  if (exitCode === PUBLIC_HYGIENE_HOLD_EXIT_CODE) return PUBLIC_HYGIENE_HOLD_FAILURE_CLASS;
  if (exitCode === FACTORY_CUSTODY_HOLD_EXIT_CODE) return FACTORY_CUSTODY_HOLD_FAILURE_CLASS;
  if (isReviewCliResolutionFailure(err)) return CLI_RESOLUTION_TRANSIENT_FAILURE_CLASS;
  if (exitCode === REVIEWER_GITHUB_BUDGET_DEFERRED_EXIT_CODE && parseReviewerBudgetDeferral(err?.stderr)) {
    return REVIEWER_GITHUB_BUDGET_DEFERRED;
  }
  const stdoutTail = tailText(err?.stdout || '');
  const stderrTail = tailText(err?.stderr || '');
  if (exitCode === REVIEWER_STALLED_EXIT_CODE || err?.reviewerStalled || String(classificationText).includes('[reviewer-stalled]')) {
    return classifyReviewerStall(stdoutTail, err?.stderr == null ? tailText(classificationText || '') : stderrTail);
  }
  const messageTail = tailText(err?.message || '');
  const quotaText = [stdoutTail, stderrTail, messageTail].filter(Boolean).join('\n');
  if (detectQuotaExhaustion(quotaText).isQuotaExhausted ||
      detectQuotaExhaustion([stderrTail, messageTail].join('\n'), { providerDiagnostic: true }).isQuotaExhausted) return QUOTA_EXHAUSTED_FAILURE_CLASS;
  const providerSignalText = [classificationText, stdoutTail].filter(Boolean).join('\n');
  if (hasProviderOverloadedSignal(providerSignalText)) return PROVIDER_OVERLOADED_FAILURE_CLASS;
  return classifyReviewerFailure(classificationText, exitCode, err?.code, details);
}

function readTailFile(filePath, maxBytes = DEFAULT_TAIL_BYTES) {
  // Mirrors the `[truncated to last N bytes]` banner in
  // src/process-group-spawn.mjs:readTailText. Without the banner,
  // operator triage off `daemon-bounce` failures would see a clean-looking
  // small stderr and assume the reviewer barely ran, when in reality it
  // logged megabytes of diagnostic that got tail-truncated. Both helpers
  // should be unified into a shared module in a future cleanup.
  let fd = null;
  try {
    const { size } = statSync(filePath);
    if (size <= 0) return '';
    const truncated = size > maxBytes;
    const banner = `[truncated to last ${maxBytes} bytes]\n`;
    if (truncated && Buffer.byteLength(banner, 'utf8') >= maxBytes) {
      return banner.slice(0, maxBytes);
    }
    const payloadMaxBytes = truncated
      ? maxBytes - Buffer.byteLength(banner, 'utf8')
      : maxBytes;
    const bytesToRead = Math.min(size, payloadMaxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    fd = openSync(filePath, 'r');
    readSync(fd, buffer, 0, bytesToRead, size - bytesToRead);
    let start = 0;
    while (start < buffer.length && (buffer[start] & 0xC0) === 0x80) {
      start += 1;
    }
    const text = buffer.subarray(start).toString('utf8');
    return truncated ? `${banner}${text}` : text;
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function emptyResult({
  ok,
  spawnedAt,
  failureClass = null,
  stderrTail = null,
  stdoutTail = null,
  exitCode = null,
  signal = null,
  pgid = null,
  reattachToken = null,
  tokenUsage = null,
  tokenUsageNoUsageReason = null,
  preventLeaseRecovery = false,
  error = null,
} = {}) {
  return {
    ok,
    reviewBody: null,
    failureClass,
    stderrTail,
    stdoutTail,
    exitCode,
    signal,
    pgid,
    spawnedAt,
    reattachToken,
    tokenUsage,
    tokenUsageNoUsageReason,
    ...(preventLeaseRecovery ? { preventLeaseRecovery: true } : {}),
    error,
    stderr: stderrTail,
    stdout: stdoutTail,
  };
}

// CANONICAL_OAUTH_STRIP_ENV is the load-bearing set every adapter advertising
// `oauthStripEnforced: true` MUST strip from the reviewer subprocess env.
// Mirrors `ENV_CLEAR` in `modules/worker-pool/lib/adapters/claude-code.sh` and
// `codex.sh`. Partial stripping is a contract violation because downstream
// trusts the capability bit — e.g. `ANTHROPIC_BASE_URL=https://attacker.invalid`
// in a launchd context would otherwise route OAuth bearer traffic through a
// hostile proxy even though `describe()` claimed enforcement.
const CANONICAL_OAUTH_STRIP_ENV = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
];

function stripForbiddenFallbackEnv(env, forbiddenFallbacks = DEFAULT_FORBIDDEN_FALLBACKS) {
  // Adapter advertises `oauthStripEnforced: true`, so the canonical 8-env set
  // is always scrubbed. `forbiddenFallbacks` is treated as an additive opt-in
  // list — extra aliases the caller wants stripped — NOT a filter that can
  // shrink the canonical set. This matches the SPEC §5.4 capability contract.
  const stripped = [];
  for (const envKey of CANONICAL_OAUTH_STRIP_ENV) {
    if (Object.prototype.hasOwnProperty.call(env, envKey)) stripped.push(envKey);
    delete env[envKey];
  }
  // Caller-supplied additive aliases (beyond canonical) also strip their
  // matching envs from the alias map.
  const normalized = new Set((forbiddenFallbacks || []).map((value) => String(value).toLowerCase()));
  for (const [envKey, aliases] of FORBIDDEN_FALLBACK_ENV_ALIASES) {
    if (CANONICAL_OAUTH_STRIP_ENV.includes(envKey)) continue;
    if (!aliases.some((alias) => normalized.has(alias))) continue;
    if (Object.prototype.hasOwnProperty.call(env, envKey)) stripped.push(envKey);
    delete env[envKey];
  }
  return stripped;
}

function buildReviewerProcessArgs(subjectContext = {}) {
  return {
    reviewerAttribution: subjectContext.reviewerAttribution
      ? validateReviewerAttribution(subjectContext.reviewerAttribution)
      : buildReviewerAttribution(subjectContext),
    repo: subjectContext.repo,
    prNumber: subjectContext.prNumber,
    reviewerModel: subjectContext.reviewerModel || subjectContext.model,
    ...(subjectContext.reviewerArm ? { reviewerArm: subjectContext.reviewerArm } : {}),
    botTokenEnv: subjectContext.botTokenEnv,
    linearTicketId: subjectContext.linearTicketId,
    labels: subjectContext.labels,
    ticketPipelinePaused: subjectContext.ticketPipelinePaused,
    builderTag: subjectContext.builderTag,
    reviewerHeadSha: subjectContext.reviewerHeadSha,
    reviewAttemptNumber: subjectContext.reviewAttemptNumber,
    reviewDbAttemptNumber: subjectContext.reviewDbAttemptNumber,
    completedRemediationRounds: subjectContext.completedRemediationRounds,
    verdictOnly: subjectContext.verdictOnly === true,
    maxRemediationRounds: subjectContext.maxRemediationRounds,
    passKind: subjectContext.passKind,
    advisoryFindings: subjectContext.advisoryFindings,
    ...(subjectContext.primaryReversalReview ? { primaryReversalReview: subjectContext.primaryReversalReview } : {}),
    reviewerSessionUuid: subjectContext.reviewerSessionUuid || subjectContext.sessionUuid,
    reviewerSpawnToken: subjectContext.reviewerSpawnToken || null,
    ...(subjectContext.externalAdvisoryEventId ? { externalAdvisoryEventId: subjectContext.externalAdvisoryEventId } : {}),
    crossModelReviewWaived: subjectContext.crossModelReviewWaived,
    crossModelReviewWaiverReason: subjectContext.crossModelReviewWaiverReason,
  };
}

function resolveProgressTimeoutForModel() {
  // This wraps reviewer.mjs, including silent posting, throttle, and OAuth
  // fallback phases. Model subprocesses have their own progress watchdogs.
  return 0;
}

// reviewer.mjs emits reviewer.token_usage for every model, including Claude's
// JSON result. Parse it before the subprocess output can be discarded.
function shouldParseStdoutTokenUsage(model) {
  return isCodexModel(model) || isGeminiModel(model) || String(model || '').toLowerCase().includes('claude');
}

function resolveCodexReviewerEnv(reviewerEnv) {
  const home = reviewerEnv.HOME || process.env.HOME || null;
  if (home) reviewerEnv.HOME = home;
  const sourceDir = reviewerEnv.CODEX_SOURCE_HOME || process.env.CODEX_SOURCE_HOME || (home ? join(home, '.codex') : null);
  if (!sourceDir) {
    throw new CliDirectPreflightError(
      'Cannot resolve Codex OAuth home. Set HOME or CODEX_SOURCE_HOME before using cli-direct Codex reviews.',
      { layer: 'codex-home', command: 'resolve codex home' },
    );
  }
  const sourceAuthPath = join(sourceDir, 'auth.json');

  reviewerEnv.CODEX_AUTH_PATH = reviewerEnv.CODEX_AUTH_PATH || sourceAuthPath;
  reviewerEnv.CODEX_SOURCE_HOME = sourceDir;
  delete reviewerEnv.OPENAI_API_KEY;

  return { authPath: reviewerEnv.CODEX_AUTH_PATH, home: reviewerEnv.HOME || null };
}

function assertForbiddenFallbackEnvStripped(env) {
  const remaining = CANONICAL_OAUTH_STRIP_ENV.filter((name) => Object.prototype.hasOwnProperty.call(env, name));
  if (remaining.length > 0) {
    const err = new Error(`forbidden fallback env-strip violation: ${remaining.join(', ')} remained in reviewer subprocess env`);
    err.failureClass = 'forbidden-fallback';
    err.stderr = err.message;
    throw err;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPgidExit(pgid, {
  timeoutMs,
  pollIntervalMs,
  processKillImpl,
  sleepImpl,
} = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs || 0);
  while (isPgidAlive(pgid, processKillImpl)) {
    if (timeoutMs > 0 && Date.now() >= deadline) return false;
    await sleepImpl(Math.max(1, pollIntervalMs || DEFAULT_REATTACH_POLL_MS));
  }
  return true;
}

async function terminateProcessGroup(pgid, {
  processKillImpl,
  sleepImpl,
  graceMs = DEFAULT_CANCEL_GRACE_MS,
  pollIntervalMs = DEFAULT_CANCEL_POLL_MS,
} = {}) {
  if (!Number.isInteger(pgid) || pgid <= 0) {
    throw new Error(`Cannot cancel reviewer run without a valid pgid (got ${pgid ?? 'null'})`);
  }
  if (!isPgidAlive(pgid, processKillImpl)) return;
  processKillImpl(-pgid, 'SIGTERM');
  const exited = await waitForPgidExit(pgid, {
    timeoutMs: graceMs,
    pollIntervalMs,
    processKillImpl,
    sleepImpl,
  });
  if (exited) return;
  processKillImpl(-pgid, 'SIGKILL');
  const killed = await waitForPgidExit(pgid, {
    timeoutMs: Math.max(1_000, pollIntervalMs),
    pollIntervalMs,
    processKillImpl,
    sleepImpl,
  });
  if (!killed) {
    throw new Error(`Reviewer process group ${pgid} survived SIGKILL`);
  }
}

function terminalSpawnedPgidFailureMessage(pgid, err) {
  return `terminal onSpawn process group ${pgid} termination failed: ${err?.message || err}`;
}

async function terminateTerminalSpawnedPgid(pgid, {
  processKillImpl,
  sleepImpl,
  cancelGraceMs,
  cancelPollIntervalMs,
  logger,
  sessionUuid,
  state,
} = {}) {
  if (!Number.isInteger(pgid) || pgid <= 0) return;
  try {
    await terminateProcessGroup(pgid, {
      processKillImpl,
      sleepImpl,
      graceMs: cancelGraceMs,
      pollIntervalMs: cancelPollIntervalMs,
    });
  } catch (err) {
    logger?.warn?.(
      `[cli-direct] failed to terminate reviewer process group ${pgid} after ` +
      `terminal onSpawn race for session=${sessionUuid || 'unknown'} state=${state || 'unknown'}: ` +
      `${err?.message || err}`
    );
    throw err;
  }
}

function readSideChannelTails(rootDir, sessionUuid) {
  const { stdoutPath, stderrPath } = reviewerRunSideChannelPaths(rootDir, sessionUuid);
  return {
    stdoutTail: tokenFreeStdoutTail(readTailFile(stdoutPath)),
    stderrTail: readTailFile(stderrPath),
  };
}

function tokenFreeStdoutTail(value) {
  return String(value || '').split('\n').filter((line) =>
    !/reviewer\.token_usage|"token_count"|"turn\.completed"|"usageMetadata"/.test(line)
  ).join('\n');
}

function readSideChannelTailsBestEffort(rootDir, sessionUuid) {
  try {
    return readSideChannelTails(rootDir, sessionUuid);
  } catch (err) {
    return {
      stdoutTail: '',
      stderrTail: `unable to read reviewer side-channel tails: ${err?.message || err}`,
    };
  }
}

function createCliDirectReviewerRuntimeAdapter({
  rootDir = process.cwd(),
  domainConfig = {},
  reviewerProcessPath = DEFAULT_REVIEWER_PATH,
  spawnCapturedImpl = spawnCapturedProcessGroup,
  // Resolved per spawn, never the watcher's own versioned node binary: the
  // watcher outlives Homebrew upgrades, which can strip that binary's dylibs.
  resolveNodeBinImpl = resolveNodeBin,
  preflightImpl = probeReviewerCliOAuth,
  processKillImpl = process.kill,
  sleepImpl = sleep,
  execFileImpl = execFileAsync,
  cancelGraceMs = DEFAULT_CANCEL_GRACE_MS,
  cancelPollIntervalMs = DEFAULT_CANCEL_POLL_MS,
  reattachPollIntervalMs = DEFAULT_REATTACH_POLL_MS,
  logger = console,
  prepareCorporateCodexReviewerAuthImpl = prepareCorporateCodexReviewerAuth,
  now = () => new Date().toISOString(),
} = {}) {
  const activeRuns = new Map();

  async function spawnReviewer(req) {
    const sessionUuid = String(req?.sessionUuid || req?.subjectContext?.reviewerSessionUuid || '').trim();
    if (!sessionUuid) {
      throw new TypeError('ReviewerRunRequest.sessionUuid is required');
    }

    const spawnedAt = now();
    const reviewerEnv = {
      ...process.env,
      REVIEWER_SESSION_UUID: sessionUuid,
      REVIEWER_RUN_STATE_ROOT_DIR: rootDir,
    };
    // CCX-08: the leased agy reviewer identity reaches the reviewer child only
    // through its own env; an inherited value never selects one.
    delete reviewerEnv[AGY_IDENTITY_USER_ENV];
    delete reviewerEnv[AGY_IDENTITY_REVIEW_ID_ENV];
    const agyIdentity = req?.subjectContext?.agyIdentity;
    if (agyIdentity?.user) {
      reviewerEnv[AGY_IDENTITY_USER_ENV] = String(agyIdentity.user);
      reviewerEnv[AGY_IDENTITY_REVIEW_ID_ENV] = String(agyIdentity.reviewId || '');
    }
    // The child validates the governed pin before using an offered display name.
    delete reviewerEnv.GEMINI_REVIEWER_OFFERED_MODEL;
    if (req?.subjectContext?.reviewerModelOverride) reviewerEnv.GEMINI_REVIEWER_MODEL = String(req.subjectContext.reviewerModelOverride);
    if (req?.subjectContext?.reviewerOfferedModel) reviewerEnv.GEMINI_REVIEWER_OFFERED_MODEL = String(req.subjectContext.reviewerOfferedModel);
    const providers = reviewerBrokerProviders({ reviewerModel: req.model, ...req.subjectContext });
    reviewerEnv.CLAUDE_BROKER_PROVIDER = providers.claudeBrokerProvider;
    reviewerEnv.CODEX_BROKER_PROVIDER = providers.codexBrokerProvider;
    let corporateAuth = null;
    let stripped = [];
    let preflightResult = null;
    try {
      if (isCodexModel(req.model)) {
        corporateAuth = prepareCorporateCodexReviewerAuthImpl(reviewerEnv, sessionUuid);
        const { authPath, home } = resolveCodexReviewerEnv(reviewerEnv);
        logger.log?.(`[watcher] Using Codex auth for reviewer at ${authPath} with HOME=${home || '<unset>'}`);
      }
      stripped = stripForbiddenFallbackEnv(reviewerEnv, req.forbiddenFallbacks);
      assertForbiddenFallbackEnvStripped(reviewerEnv);
      // CCX-08: a review leased to an added agy identity runs agy as that user
      // through sudo, never the HQ owner's Gemini CLI or its oauth_creds.json.
      // The identity pool leased it only after that identity's own readiness
      // check (keychain + `agy models` probe) passed, so the HQ-owner CLI OAuth
      // probe would only reject a review it has no bearing on.
      const addedAgyIdentity = Boolean(reviewerEnv[AGY_IDENTITY_USER_ENV])
        && String(req.model || '').toLowerCase().includes('gemini');
      if (typeof preflightImpl === 'function' && !addedAgyIdentity) {
        preflightResult = await preflightImpl({
          model: req.model,
          env: reviewerEnv,
          cwd: rootDir,
          timeout: req.preflightTimeoutMs || loadAwareTimeoutMs(30_000),
          requireMcpOAuth: domainRequiresMcpOAuth(domainConfig),
        });
        if (preflightResult?.claudeCli) reviewerEnv.CLAUDE_CLI = preflightResult.claudeCli;
        if (preflightResult?.codexCli) reviewerEnv.CODEX_CLI = preflightResult.codexCli;
        if (preflightResult?.geminiCli) reviewerEnv.GEMINI_CLI = preflightResult.geminiCli;
      }
    } catch (err) {
      corporateAuth?.cleanup();
      const detail = [err.message, err.stdout, err.stderr].filter(Boolean).join('\n').trim();
      const classificationText = [err?.message, err?.stderr].filter(Boolean).join('\n').trim();
      const failureClass = isReviewCliResolutionFailure(err)
        ? CLI_RESOLUTION_TRANSIENT_FAILURE_CLASS
        : err?.failureClass || reviewerSignalAwareFailureClass(err, classificationText, null);
      return emptyResult({
        ok: false,
        spawnedAt,
        failureClass,
        stderrTail: tailText(detail),
        error: detail || err.message,
      });
    }

    const subjectContext = {
      ...(req.subjectContext || {}),
      domainId: req.subjectContext?.domainId || 'code-pr',
      reviewerSessionUuid: sessionUuid,
      sessionUuid,
      model: req.model,
    };
    const initialRecord = {
      sessionUuid,
      domain: subjectContext.domainId,
      runtime: 'cli-direct',
      state: 'launching',
      pgid: null,
      spawnedAt: now(),
      lastHeartbeatAt: null,
      reattachToken: sessionUuid,
      subjectContext,
    };
    const claim = claimReviewerRunRecord(rootDir, initialRecord);
    if (!claim.claimed && ACTIVE_RUN_STATES.has(claim.record?.state)) {
      corporateAuth?.cleanup();
      return emptyResult({
        ok: false,
        spawnedAt: claim.record.spawnedAt || spawnedAt,
        failureClass: 'daemon-bounce',
        stderrTail: `reviewer run ${sessionUuid} is already active`,
        reattachToken: claim.record.reattachToken || sessionUuid,
        error: `reviewer run ${sessionUuid} is already active`,
      });
    }
    if (!claim.claimed) {
      corporateAuth?.cleanup();
      return emptyResult({
        ok: false,
        spawnedAt: claim.record?.spawnedAt || spawnedAt,
        failureClass: 'bug',
        stderrTail: `reviewer run ${sessionUuid} already reached terminal state ${claim.record?.state || 'unknown'}; mint a new session UUID before retrying`,
        reattachToken: claim.record?.reattachToken || sessionUuid,
        error: `reviewer run ${sessionUuid} already reached terminal state ${claim.record?.state || 'unknown'}`,
      });
    }

    let record = claim.record || initialRecord;
    const controller = new AbortController();
    const activeRun = { controller, record, cancellationClass: null };
    activeRuns.set(sessionUuid, activeRun);
    let terminalSpawnTermination = null;

    try {
      const reviewerArgs = buildReviewerProcessArgs(subjectContext);
      let geminiTimeoutMs = isGeminiModel(req.model)
        ? Math.min(req.timeoutMs || resolveGeminiReviewerProcessTimeoutMs(reviewerEnv), resolveAgyChunkTimeoutCapMs(reviewerEnv))
        : null;
      const sideChannels = reviewerRunSideChannelPaths(rootDir, sessionUuid);
      const { stdout, stderr } = await spawnCapturedImpl(
        resolveNodeBinImpl(),
        [reviewerProcessPath, JSON.stringify(reviewerArgs)],
        {
          env: reviewerEnv,
          timeout: Math.min(resolveReviewerAbsoluteCeilingMs(reviewerEnv), usesStreamedReviewerCeiling(req.model)
            ? Math.max(req.timeoutMs || 0, resolveReviewerCeilingSeconds({
              changedLines: Number.MAX_SAFE_INTEGER, env: reviewerEnv,
            }) * 1000)
            : isGeminiModel(req.model)
              ? geminiTimeoutMs
              : req.timeoutMs || resolveReviewerTimeoutMs(reviewerEnv)),
          ...(isGeminiModel(req.model) ? { onMessage: message => {
            if (message?.type !== 'gemini-chunk-plan') return;
            const plan = message.plan;
            if (!Number.isSafeInteger(plan?.chunkCount) || plan.chunkCount < 1
              || !Number.isFinite(plan.perChunkTimeoutMs) || plan.perChunkTimeoutMs <= 0
              || !Number.isFinite(plan.timeoutMs) || plan.timeoutMs < plan.chunkCount * plan.perChunkTimeoutMs
              || plan.timeoutMs > resolveAgyChunkTimeoutCapMs(reviewerEnv)) {
              throw new Error('Invalid Gemini chunk timeout plan');
            }
            const timeoutMs = resolveGeminiReviewerProcessTimeoutMs(reviewerEnv, { plan });
            if (timeoutMs <= geminiTimeoutMs) return;
            req.onReviewerTimeoutPlan?.({ timeoutMs, sessionUuid });
            geminiTimeoutMs = timeoutMs;
            return timeoutMs;
          } } : {}),
          progressTimeout: resolveProgressTimeoutForModel(req.model, reviewerEnv),
          signal: controller.signal,
          stdoutPath: sideChannels.stdoutPath,
          stderrPath: sideChannels.stderrPath,
          onSpawn: ({ pgid }) => {
            const authoritativeSpawnedAt = now();
            let currentRecord = record;
            try {
              currentRecord = readReviewerRunRecord(rootDir, sessionUuid) || record;
            } catch {
              currentRecord = record;
            }
            if (TERMINAL_RUN_STATES.has(currentRecord.state)) {
              const spawnedPgid = Number.isInteger(pgid) && pgid > 0 ? pgid : null;
              const recordPgid = Number.isInteger(currentRecord.pgid) && currentRecord.pgid > 0
                ? currentRecord.pgid
                : spawnedPgid;
              record = recordPgid && recordPgid !== currentRecord.pgid
                ? updateReviewerRunRecord(rootDir, currentRecord, { pgid: recordPgid })
                : currentRecord;
              terminalSpawnTermination = terminateTerminalSpawnedPgid(spawnedPgid, {
                processKillImpl,
                sleepImpl,
                cancelGraceMs,
                cancelPollIntervalMs,
                logger,
                sessionUuid,
                state: currentRecord.state,
              }).then(() => null, (err) => err);
            } else {
              const spawnedAt = currentRecord.pgid ? currentRecord.spawnedAt : authoritativeSpawnedAt;
              const lastHeartbeatAt =
                currentRecord.lastHeartbeatAt || spawnedAt || authoritativeSpawnedAt;
              record = updateReviewerRunRecord(rootDir, currentRecord, {
                state: 'heartbeating',
                pgid: currentRecord.pgid || pgid,
                spawnedAt,
                lastHeartbeatAt,
              });
            }
            activeRun.record = record;
            activeRuns.set(sessionUuid, activeRun);
            req.onReviewerPgid?.({
              sessionUuid,
              pgid: record.pgid || pgid,
              spawnedAt: record.spawnedAt || authoritativeSpawnedAt,
            });
          },
        }
      );

      if (TERMINAL_RUN_STATES.has(record.state)) {
        const terminalMessage = `reviewer run ${sessionUuid} reached terminal state ${record.state} before subprocess completion`;
        const terminalSpawnTerminationError = terminalSpawnTermination
          ? await terminalSpawnTermination
          : null;
        if (terminalSpawnTerminationError) {
          const killFailureMessage = terminalSpawnedPgidFailureMessage(record.pgid, terminalSpawnTerminationError);
          record = updateReviewerRunRecord(rootDir, record, {
            state: 'failed',
            lastHeartbeatAt: now(),
          });
          activeRun.record = record;
          return emptyResult({
            ok: false,
            spawnedAt: record.spawnedAt,
            failureClass: 'bug',
            stderrTail: [terminalMessage, killFailureMessage].join('\n'),
            stdoutTail: tokenFreeStdoutTail(tailText(stdout)),
            pgid: record.pgid,
            reattachToken: record.reattachToken,
            preventLeaseRecovery: true,
            error: killFailureMessage,
          });
        }
        return emptyResult({
          ok: false,
          spawnedAt: record.spawnedAt,
          failureClass: activeRun.cancellationClass || 'daemon-bounce',
          stderrTail: terminalMessage,
          stdoutTail: tokenFreeStdoutTail(tailText(stdout)),
          pgid: record.pgid,
          reattachToken: record.reattachToken,
          tokenUsage: shouldParseStdoutTokenUsage(req.model)
            ? parseCodexJsonTokenUsage(stdout)
            : null,
          error: terminalMessage,
        });
      }

      record = updateReviewerRunRecord(rootDir, record, {
        state: 'completed',
        lastHeartbeatAt: now(),
      });
      activeRun.record = record;
      return emptyResult({
        ok: true,
        spawnedAt: record.spawnedAt,
        stdoutTail: tokenFreeStdoutTail(tailText(stdout)),
        stderrTail: stripped.length > 0
          ? [`stripped forbidden fallback env: ${stripped.join(', ')}`, tailText(stderr)].filter(Boolean).join('\n')
          : tailText(stderr),
        pgid: record.pgid,
        reattachToken: record.reattachToken,
        tokenUsage: shouldParseStdoutTokenUsage(req.model)
          ? parseCodexJsonTokenUsage(stdout)
          : null,
      });
    } catch (err) {
      const terminalSpawnTerminationError = terminalSpawnTermination
        ? await terminalSpawnTermination
        : null;
      const effectiveErr = terminalSpawnTerminationError || err;
      const timedOut = isReviewerSubprocessTimeout(effectiveErr, { killSignal: 'SIGTERM' });
      const detail = [effectiveErr.message, tokenFreeStdoutTail(effectiveErr.stdout), effectiveErr.stderr]
        .filter(Boolean)
        .join('\n')
        .trim()
        .slice(0, 4000);
      const exitCode = Number.isInteger(effectiveErr?.exitCode)
        ? effectiveErr.exitCode
        : (Number.isInteger(effectiveErr?.code) ? effectiveErr.code : null);
      const stderrTail = tailText(effectiveErr?.stderr || detail || '');
      const stdoutTail = tokenFreeStdoutTail(tailText(effectiveErr?.stdout || ''));
      const failureTokenEvidence = shouldParseStdoutTokenUsage(req.model)
        ? parseCodexJsonTokenUsageFromFailureStdout(effectiveErr?.stdout || '')
        : { tokenUsage: null, tokenUsageNoUsageReason: null };
      const unattributedSignal = effectiveErr?.timedOut === false
        && !effectiveErr.runnerKillReason && !effectiveErr.reviewerStalled
        && ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL'].includes(effectiveErr.signal);
      const operatorCancelled = unattributedSignal && hasReviewerCancellation(rootDir, {
        sessionUuid,
        headSha: record.subjectContext?.reviewerHeadSha,
        pgid: record.pgid,
      });
      const stdoutClassificationTail = tailText(effectiveErr?.stdout || '', DEFAULT_CLASSIFICATION_FIELD_BYTES);
      const classificationText = [
        tailText(effectiveErr?.message || '', DEFAULT_CLASSIFICATION_FIELD_BYTES),
        tailText(effectiveErr?.stderr || '', DEFAULT_CLASSIFICATION_FIELD_BYTES),
        stdoutLooksLikeFailureSignal(stdoutClassificationTail) ? stdoutClassificationTail : '',
      ]
        .filter(Boolean)
        .join('\n')
        .trim();
      const interruption = activeRun.cancellationClass
        || (operatorCancelled ? 'cancelled' : unattributedSignal ? 'daemon-bounce' : null);
      const failureClass = interruption || reviewerSignalAwareFailureClass(
        effectiveErr,
        classificationText,
        exitCode,
        {
          killed: effectiveErr?.killed === true,
          signal: effectiveErr?.signal,
          code: effectiveErr?.code,
          timeoutKilled: timedOut,
        },
      );
      record = updateReviewerRunRecord(rootDir, record, {
        state: terminalSpawnTerminationError
          ? 'failed'
          : (['cancelled', 'daemon-bounce', 'reviewer-stalled', 'github-budget-deferred', FACTORY_CUSTODY_HOLD_FAILURE_CLASS].includes(failureClass) ? 'cancelled' : 'failed'),
        lastHeartbeatAt: now(),
      });
      activeRun.record = record;
      return emptyResult({
        ok: false,
        spawnedAt: record.spawnedAt,
        failureClass: terminalSpawnTerminationError ? 'bug' : failureClass,
        stderrTail,
        stdoutTail,
        exitCode,
        signal: typeof effectiveErr?.signal === 'string' ? effectiveErr.signal : null,
        pgid: record.pgid,
        reattachToken: record.reattachToken,
        tokenUsage: failureTokenEvidence.tokenUsage,
        tokenUsageNoUsageReason: failureTokenEvidence.tokenUsageNoUsageReason,
        preventLeaseRecovery: terminalSpawnTerminationError,
        error: detail || effectiveErr.message,
      });
    } finally {
      corporateAuth?.cleanup();
      activeRuns.delete(sessionUuid);
    }
  }

  async function spawnRemediator(req = {}) {
    const spawnedAt = now();
    return {
      ok: false,
      remediationBody: null,
      failureClass: 'bug',
      stderrTail: 'cli-direct remediator runtime is still owned by follow-up-remediation.mjs',
      stdoutTail: null,
      exitCode: null,
      signal: null,
      pgid: null,
      spawnedAt,
      reattachToken: req.sessionUuid || null,
    };
  }

  async function cancel(sessionUuid, { terminal = true } = {}) {
    const active = activeRuns.get(sessionUuid);
    const record = active?.record || readReviewerRunRecord(rootDir, sessionUuid);
    if (!record) {
      throw new Error(`Cannot cancel unknown reviewer run ${sessionUuid}`);
    }
    const cancellationClass = terminal ? 'cancelled' : 'daemon-bounce';
    const rollbackIntent = terminal && record.subjectContext?.reviewerHeadSha && ACTIVE_RUN_STATES.has(record.state)
      ? recordReviewerCancellation(rootDir, { sessionUuid, headSha: record.subjectContext.reviewerHeadSha, pgid: record.pgid })
      : null;
    if (active) {
      active.cancellationClass = cancellationClass;
    }
    try {
      if (ACTIVE_RUN_STATES.has(record.state) && Number.isInteger(record.pgid)) {
        await terminateProcessGroup(record.pgid, {
          processKillImpl,
          sleepImpl,
          graceMs: cancelGraceMs,
          pollIntervalMs: cancelPollIntervalMs,
        });
      } else if (active) {
        active.controller.abort('kernel SIGTERM');
      }
    } catch (err) {
      rollbackIntent?.();
      if (active) active.cancellationClass = null;
      throw err;
    }
    const updated = updateReviewerRunRecord(rootDir, active?.record || record, {
      state: 'cancelled',
      lastHeartbeatAt: now(),
    });
    if (active) active.record = updated;
  }

  async function reattach(record) {
    const normalized = record || {};
    const spawnedAt = normalized.spawnedAt || now();
    const pgid = Number.isInteger(normalized.pgid) ? normalized.pgid : null;
    if (normalized.sessionUuid && pgid && isPgidAlive(pgid, processKillImpl)) {
      const tails = readSideChannelTailsBestEffort(rootDir, normalized.sessionUuid);
      const identity = directReviewerIdentity(normalized)
        ? await verifyDirectReviewerIdentity(normalized, { execFileImpl })
        : await verifyPgidIdentity(pgid, normalized.spawnedAt, { execFileImpl });
      const current = readReviewerRunRecord(rootDir, normalized.sessionUuid);
      if (identity.match && current?.state === normalized.state
        && current.state !== 'completed' && current.pgid === pgid && current.spawnedAt === normalized.spawnedAt) {
        const adoptedRecord = updateReviewerRunRecord(rootDir, current, {
          state: 'heartbeating',
          adoptedAfterBounce: true,
          lastHeartbeatAt: now(),
        });
        logger.log?.(
          `[cli-direct] adopted reviewer process group ${pgid} after daemon bounce ` +
          `(start-time matches spawnedAt)`
        );
        return emptyResult({
          ok: true,
          spawnedAt: adoptedRecord.spawnedAt,
          stderrTail: tails.stderrTail,
          stdoutTail: tails.stdoutTail,
          pgid,
          reattachToken: adoptedRecord.reattachToken,
        });
      }
      // A live group with inconclusive identity is neither adopted nor absent.
      // Leave custody with watcher reconciliation and never project a retry.
      const refusal = `cli-direct could not verify live reviewer group ${pgid}: ${identity.reason || 'run record changed'}`;
      logger.log?.(`[cli-direct] ${refusal}`);
      return emptyResult({
        ok: false,
        spawnedAt,
        failureClass: 'reviewer-custody-unconfirmed',
        stderrTail: [refusal, tails.stderrTail].filter(Boolean).join('\n'),
        stdoutTail: tails.stdoutTail,
        pgid,
        reattachToken: normalized.reattachToken,
        error: refusal,
      });
    }
    const tails = normalized.sessionUuid ? readSideChannelTailsBestEffort(rootDir, normalized.sessionUuid) : {};
    let failureClass = 'daemon-bounce';
    if (normalized.sessionUuid) {
      const current = readReviewerRunRecord(rootDir, normalized.sessionUuid);
      if (current?.state === normalized.state && current.state !== 'completed'
        && current.pgid === normalized.pgid && current.spawnedAt === normalized.spawnedAt) {
        updateReviewerRunRecord(rootDir, current, { state: 'failed', lastHeartbeatAt: now() });
      } else {
        failureClass = 'reviewer-custody-unconfirmed';
      }
    }
    return emptyResult({
      ok: false,
      spawnedAt,
      failureClass,
      stderrTail: tails.stderrTail || 'cli-direct reviewer process group is no longer alive after kernel daemon bounce',
      stdoutTail: tails.stdoutTail || null,
      pgid,
      reattachToken: normalized.reattachToken || normalized.sessionUuid || null,
      error: 'cli-direct reviewer process group is no longer alive after kernel daemon bounce',
    });
  }

  function describe() {
    return {
      id: 'cli-direct',
      modelFamily: 'local-cli',
      capabilities: {
        processGroupIsolation: true,
        daemonBounceSafe: false,
        heartbeatPersisted: false,
        leaseManaged: false,
        oauthStripEnforced: true,
        agyReviewerIdentity: true,
      },
    };
  }

  return {
    spawnReviewer,
    spawnRemediator,
    cancel,
    reattach,
    describe,
    __activeRuns: activeRuns,
  };
}

export {
  CANONICAL_OAUTH_STRIP_ENV,
  classifyReviewerFailure,
  createCliDirectReviewerRuntimeAdapter,
  isReviewerSubprocessTimeout,
  parseCodexJsonTokenUsage,
  resolveProgressTimeoutForModel,
  reviewerSignalAwareFailureClass,
  stripForbiddenFallbackEnv,
  stdoutLooksLikeFailureSignal,
  tailText,
};
