import { resolveReviewCliPath, resolveReviewCliPathAsync } from './review-cli-resolver.mjs';
import { reviewWithGrok } from './grok-reviewer.mjs';
import { normalizeReviewerModel } from './adapters/subject/github-pr/routing.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { reviewerStallOptions, isReviewerStall } from './reviewer-stall.mjs';
import { resolveClaudeBrokerProvider, reviewerCredentialKey } from './claude-account-routing.mjs';
// Reviewer model-execution harness.
//
// ARC-10: the bespoke per-harness spawn surface (Claude/Codex/Gemini/Antigravity
// CLI invocation, OAuth preflight, credential-broker checkout, token-usage
// capture, oversized-diff chunking, and reviewer-model dispatch) lives here,
// extracted verbatim from the former `reviewer.mjs` monolith. `reviewer.mjs`
// now assembles the review request and emits the artifact, delegating model
// execution to `dispatchReviewerModel` in this module. Prompt assembly is
// imported from `reviewer-prompt.mjs`; model detection and codex token parsing
// from `reviewer-model-detection.mjs`. Per-harness knowledge that must not live
// in this repo at all belongs in the OS worker classes (os-dispatch runtime);
// this module is the OS-independent local-review lifeline that keeps the review
// pipeline alive when the OS dispatch contract is unavailable.

import { parseReviewerModelUnavailable } from './adapters/reviewer-runtime/cli-direct/classification.mjs';
import { parseReviewerQuotaExhaustion } from './reviewer-quota-signal.mjs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  fstatSync,
  openSync,
  readSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { resolveHomeDir, resolveHomePath } from './account-home.mjs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { prepareServiceCodexHome, serviceCodexConfigArgs } from './codex-service-home.mjs';
import { summarizeCodexReviewExecFailure } from './codex-review-exec-diagnostic.mjs';
import { materializePerWorkerCodexAuth } from './codex-per-worker-auth.mjs';
import { normalizeTokenUsage, readCodexTranscriptTokenUsage } from './reviewer-pass-tokens.mjs';
import { ReviewerPromptTooLargeError } from './reviewer-outcomes.mjs';
import { CHUNK_HEAD_LEGEND, annotateRemovedDiffLines, boundChunkExtraContext, buildPostImageContext, splitHunkPostImages } from './reviewer-chunk-context.mjs';
import { CODEX_REVIEWER_DEFAULT_EFFORT, reviewWithCodexOAuthResponses } from './codex-oauth-responses.mjs';
import {
  AGY_PRINT_TIMEOUT_SUBPROCESS_SLACK_MS,
  resolveAgyPrintTimeoutMs,
  resolveStreamedReviewerModelTimeoutMs,
  resolveAgyChunkTimeoutPlan,
  resolveAgyReviewerSubprocessTimeoutMs,
  resolveProgressTimeoutMs,
  resolveFirstOutputTimeoutMs,
  resolveReviewerTimeoutMs,
} from './reviewer-timeout.mjs';
import { spawnCapturedProcessGroup } from './process-group-spawn.mjs';
import { isOwnedReviewerCwd } from './reviewer-harness-cwd.mjs';
import { auditReviewerSubprocess } from './reviewer-workspace.mjs';
import {
  extractReviewVerdict,
  looksLikeRuntimeJunk,
  normalizeReviewVerdict,
  normalizeWhitespace,
  sanitizeReviewPayloadBestEffort,
  sanitizeCodexReviewPayload,
} from './kernel/verdict.mjs';
import { assertReviewerReply, normalizeReviewerReply, validateReviewerReply } from './kernel/review-reply.mjs';
import { parseReviewFindings } from './kernel/review-findings.mjs';
import { INCONSISTENT_VERDICT_MARKER, verdictSection } from './kernel/verdict-consistency.mjs';
import { OAUTH_ENV_STRIP_LIST, scrubOAuthFallbackEnv } from './secret-source/env.mjs';
import {
  mintClaudeCodeRemediationBrokerToken,
} from './remediation-oauth-preflight.mjs';
import { resolveClaudeReviewerOAuthTransport } from './claude-reviewer-oauth-transport.mjs';
import { REVIEWER_TOKEN_POST_SLACK_MS } from './reviewer-broker-refresh.mjs';
import {
  CLAUDE_REVIEWER_PROXIED_HANDOFF_FLOOR_MS,
  claudeReviewerTokenProxyEnabled,
  startClaudeReviewerTokenProxyForAuth,
} from './claude-reviewer-token-proxy.mjs';
import { REVIEWER_MODELS } from './reviewer-pass-posted-review-sql.mjs';
import {
  AGY_KEYCHAIN_ACCOUNT,
  AGY_KEYCHAIN_REMEDIATION,
  AGY_KEYCHAIN_SERVICE,
  checkAgyReviewerAuth,
  resolveAgyAuthProbeTimeoutMs,
} from './agy-reviewer-auth.mjs';
import { resolveGeminiRuntime, resolveGeminiAntigravityModel } from './role-config.mjs';
import { unversionedAlias } from './reviewer-model-substitution.mjs';
import { agyReviewText, agyStreamEvidence, readAgyUsage } from './agy-usage.mjs';
import {
  AGY_REVIEWER_PINNED_AGY,
  PINNED_COMMAND_ENV,
  buildPinnedCommand,
  finishAgyIdentityReview,
  prepareAgyIdentityReview,
  resolveAgyReviewIdentityFromEnv,
} from './agy-reviewer-identities.mjs';
import { ensureWorkerRegistryReady, hasRemediationEnvironmentPin, RegistryUnavailableError, resolveRemediationModel } from './adapters/agent-runtime/local/remediation.mjs';
import {
  REVIEW_POST_RETRY_DELAYS_MS,
  WAKE_HOOK_RETRY_DELAYS_MS,
  buildGhErrorDetail,
  normalizeBuilderTag,
  parseDiffFiles,
} from './reviewer-util.mjs';
import {
  reviewerPromptProvenance,
  selectReviewerRubric,
  buildReviewerPromptPrefix,
  buildReviewerPrompt,
  buildPromptForReviewerModel,
  buildAgyReviewerPromptPrefix,
} from './reviewer-prompt.mjs';
import { parseCodexJsonTokenUsage } from './reviewer-model-detection.mjs';
import { countChangedLines, resolveReviewerAbsoluteCeilingMs } from './reviewer-timeout-model.mjs';
import { resolveClaudeLaunchctlUidFromConfig } from './claude-launchctl-uid.mjs';
import { recordReviewMesShadow } from './mes-shadow-hook.mjs';

const execFileAsync = promisify(execFile);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withReviewerSubprocessCwdEnv(env, cwd) {
  if (!cwd || !env || typeof env !== 'object') return env;
  return { ...env, PWD: cwd };
}

function withSnapshotBoundaryPrompt(promptPrefix) {
  const boundary = '- Limit local lookups to the supplied workspace. Do not apply the diff, write files, or run tests.';
  const lines = String(promptPrefix || '').split('\n');
  const lookupIndex = lines.findIndex((line) => line.startsWith('- Use at most one narrowly targeted lookup'));
  lines.splice(lookupIndex >= 0 ? lookupIndex + 1 : lines.length, 0, boundary);
  return lines.join('\n');
}

async function spawnWithInput(command, args, {
  env,
  cwd,
  input = '',
  timeout = 0,
  progressTimeout = resolveProgressTimeoutMs(env),
  progressOnStdoutOnly = false,
  killGraceMs,
  maxBuffer = 10 * 1024 * 1024,
  signal,
  reapGroupOnExit = false,
  onStdoutData,
  firstOutputTimeout = 0,
  stallReviewer,
  onStall,
  // Side-channel capture files and the hard settle deadline; see
  // spawnCapturedProcessGroup. Only passed when set, so other callers are
  // unchanged.
  stdoutPath,
  stderrPath,
  settleAfterKillMs,
} = {}) {
  return auditReviewerSubprocess(({ onSpawn }) => spawnCapturedProcessGroup(command, args, {
    env,
    cwd,
    input,
    timeout: Math.min(timeout > 0 ? timeout : resolveReviewerAbsoluteCeilingMs(env), resolveReviewerAbsoluteCeilingMs(env)),
    progressTimeout,
    progressOnStdoutOnly,
    killGraceMs,
    maxBuffer,
    signal,
    reapGroupOnExit,
    onSpawn,
    onStdoutData,
    firstOutputTimeout,
    ...(stallReviewer ? { stallReviewer } : {}),
    ...(onStall ? { onStall } : {}),
    ...(stdoutPath ? { stdoutPath } : {}),
    ...(stderrPath ? { stderrPath } : {}),
    ...(settleAfterKillMs ? { settleAfterKillMs } : {}),
  }), cwd);
}

async function spawnCaptured(command, args, {
  env,
  cwd,
  timeout = 0,
  progressTimeout = resolveProgressTimeoutMs(env),
  progressOnStdoutOnly = false,
  killGraceMs,
  maxBuffer = 10 * 1024 * 1024,
  signal,
  onStdoutData,
  firstOutputTimeout = 0,
  stallReviewer,
  onStall,
} = {}) {
  return spawnWithInput(command, args, {
    env,
    cwd,
    input: '',
    timeout,
    progressTimeout,
    progressOnStdoutOnly,
    killGraceMs,
    maxBuffer,
    signal,
    onStdoutData,
    firstOutputTimeout,
    ...(stallReviewer ? { stallReviewer } : {}),
    ...(onStall ? { onStall } : {}),
  });
}

// ── CLI paths ────────────────────────────────────────────────────────────────

// Claude Code CLI — runs as the current user.
// Must NOT have ANTHROPIC_API_KEY in env when validating or invoking,
// otherwise the CLI may report API-key auth instead of its native login state.
const CLAUDE_CLI = 'claude'; // Registry identity only; resolve at the execution boundary.
const LAUNCHCTL = '/bin/launchctl';
const ENV_BIN = '/usr/bin/env';
const CLAUDE_STRIPPED_ENV_VARS = OAUTH_ENV_STRIP_LIST;

// Registry identities are safe to export without resolving at module import.
const CODEX_CLI = 'codex';

// Native Gemini CLI — used for adversarial reviews when reviewerModel='gemini'.
// Like Claude/Codex, it MUST authenticate via OAuth (~/.gemini/oauth_creds.json);
// GEMINI_API_KEY / GOOGLE_API_KEY are scrubbed from the env before invoking.
const GEMINI_CLI = 'gemini';
const AGY_CLI = 'agy';

// OPENAI_API_KEY is stripped from env so Codex cannot fall back to API-key auth.

function resolveClaudeAuthProbeTimeoutMs(env = process.env) {
  const parsed = Number.parseInt(env.CLAUDE_AUTH_PROBE_TIMEOUT_MS || '', 10);
  return loadAwareTimeoutMs(Number.isFinite(parsed) && parsed > 0 ? parsed : 60_000);
}

function resolveClaudeCliPath(env = process.env) {
  return resolveReviewCliPath('claude', env);
}

function resolveCodexCliPath(env = process.env) {
  return resolveReviewCliPath('codex', env);
}

function resolveGeminiCliPath(env = process.env) {
  return resolveReviewCliPath('gemini', env);
}

function resolveAgyCliPath(env = process.env) {
  return resolveReviewCliPath('agy', env);
}

// ── OAuth credential checks ──────────────────────────────────────────────────

/**
 * Verify Claude auth is available through the CLI's native login state.
 *
 * IMPORTANT: strip ANTHROPIC_API_KEY from env before probing, otherwise
 * `claude auth status` may report API-key mode and mask the real login state.
 */
const CLAUDE_LAUNCHCTL_RETRY_DELAYS_MS = [250, 750];

async function resolveClaudeLaunchctlUidForSpawn({
  platform = process.platform,
  env = process.env,
  resolveClaudeLaunchctlUidImpl = resolveClaudeLaunchctlUidFromConfig,
  logger = console,
} = {}) {
  if (platform !== 'darwin') return null;
  const uid = await resolveClaudeLaunchctlUidImpl({ env, logger });
  if (uid !== null) return uid;
  throw new Error('Cannot resolve configured admin uid for Claude launchctl asuser');
}

async function withClaudeLaunchctlRetry(operation, {
  retryDelaysMs = CLAUDE_LAUNCHCTL_RETRY_DELAYS_MS,
  sleepImpl = sleep,
} = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (!err?.isLaunchctlSessionError || attempt >= retryDelaysMs.length) throw err;
      await sleepImpl(retryDelaysMs[attempt]);
    }
  }
}

async function prepareClaudeOAuthEnv({
  model = null,
  sourceEnv = process.env,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  fetchImpl = globalThis.fetch,
  mintClaudeCodeBrokerTokenImpl = mintClaudeCodeRemediationBrokerToken,
  logger = console,
  nowMs = Date.now(),
  reviewerTimeoutMs = null,
  postSlackMs = REVIEWER_TOKEN_POST_SLACK_MS,
  // TOKDZ-01: with the token-refresh proxy the spawn-time grant only has to
  // clear the proxied floor, not outlive the reviewer's maximum timeout.
  proxied = claudeReviewerTokenProxyEnabled(sourceEnv),
} = {}) {
  const { env, stripped } = scrubOAuthFallbackEnv(sourceEnv);
  const provider = resolveClaudeBrokerProvider(env);
  const corporate = reviewerCredentialKey('claude', provider) !== 'claude';
  const transport = resolveClaudeReviewerOAuthTransport(env);
  if (corporate && transport !== 'broker') {
    throw new OAuthError('claude', 'corporate Claude reviewer requires broker transport');
  }
  if (transport !== 'broker') {
    return { env, stripped, transport: 'keychain' };
  }

  const brokerModel = model || (await resolveReviewerExecutionAsync('claude', { env, log: logger, ensureWorkerRegistryReadyImpl })).model;
  if (corporate && !brokerModel) {
    throw new RegistryUnavailableError('claude-reviewer');
  }
  const brokerEnv = {
    ...env,
    ADVERSARIAL_REVIEW_CLAUDE_CODE_OAUTH_TRANSPORT: 'broker',
  };
  delete brokerEnv.ANTHROPIC_AUTH_TOKEN;
  const minted = await mintClaudeCodeBrokerTokenImpl({
    env: brokerEnv,
    provider,
    ...(brokerModel ? { model: brokerModel } : {}),
    fetchImpl,
    log: logger,
  });
  const authEnv = { ...env };
  delete authEnv.ANTHROPIC_AUTH_TOKEN;
  delete authEnv.OAUTH_BROKER_SHARED_SECRET;
  delete authEnv.OAUTH_BROKER_SHARED_SECRET_FILE;
  if (minted?.token) {
    authEnv.ANTHROPIC_AUTH_TOKEN = minted.token;
  }
  if (!String(authEnv.ANTHROPIC_AUTH_TOKEN || '').trim()) {
    throw new OAuthError('claude', 'broker Claude reviewer token mint returned no ANTHROPIC_AUTH_TOKEN bearer');
  }
  if (minted?.token) {
    assertClaudeBrokerTokenHandoffLifetime({
      expiresAt: minted.expiresAt,
      env: authEnv,
      nowMs,
      reviewerTimeoutMs,
      postSlackMs,
      proxied,
    });
    logger?.info?.(
      `[reviewer] Claude reviewer broker token prepared for subprocess handoff ` +
      `(broker_url=${minted?.brokerUrl || 'unknown'} expires_at=${minted?.expiresAt || 'unknown'})`
    );
  }
  return {
    env: authEnv,
    stripped,
    transport: 'broker',
    provider,
    tokenInjected: minted?.injected === true || Boolean(minted?.token),
    brokerUrl: minted?.brokerUrl || null,
    expiresAt: minted?.expiresAt || null,
    // Re-read the broker's CURRENT grant for the token-refresh proxy. The same
    // `/token` mint as above, never a refresh; the shared secret stays in this
    // closure and never reaches the subprocess env.
    remint: async () => {
      const again = await mintClaudeCodeBrokerTokenImpl({ env: brokerEnv, provider, ...(brokerModel ? { model: brokerModel } : {}), fetchImpl, log: logger });
      return { token: again?.token || null, expiresAt: again?.expiresAt || null };
    },
  };
}

function assertClaudeBrokerTokenHandoffLifetime({
  expiresAt,
  env = process.env,
  nowMs = Date.now(),
  reviewerTimeoutMs = null,
  postSlackMs = REVIEWER_TOKEN_POST_SLACK_MS,
  proxied = false,
} = {}) {
  const expiresAtMs = Date.parse(String(expiresAt || ''));
  if (!Number.isFinite(expiresAtMs)) {
    throw new OAuthError('claude', 'broker Claude reviewer token response missing parseable expiresAt');
  }
  const requiredLifetimeMs = proxied
    ? CLAUDE_REVIEWER_PROXIED_HANDOFF_FLOOR_MS
    : (reviewerTimeoutMs ?? resolveReviewerTimeoutMs(env)) + postSlackMs;
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= requiredLifetimeMs) {
    // `expires_at` lets the watcher's hold compute the next rotation
    // (token-refresh-hold.mjs) without trusting settle-time latency.
    throw new TokenRefreshPendingError(
      `broker Claude reviewer token expires too soon for subprocess handoff: ` +
      `remaining=${remainingMs}ms minimum=${requiredLifetimeMs}ms ` +
      `expires_at=${new Date(expiresAtMs).toISOString()} handoff=${proxied ? 'proxied' : 'direct'}`
    );
  }
  return { expiresAtMs, remainingMs, requiredLifetimeMs };
}

function claudeAuthOutputIndicatesLoggedOut(stdout = '', stderr = '', message = '') {
  const raw = String(stdout || '').trim();
  if (raw) {
    try {
      const doc = JSON.parse(raw);
      if (doc && typeof doc === 'object' && doc.loggedIn === false) {
        return true;
      }
    } catch {
      // Fall through to substring checks for non-JSON CLI output.
    }
  }
  const text = `${message || ''}\n${stdout || ''}\n${stderr || ''}`.toLowerCase();
  return /"loggedin"\s*:\s*false/.test(text)
    || text.includes('not logged in')
    || text.includes('login required')
    || text.includes('unauthorized');
}

async function assertClaudeOAuth({
  model = null,
  spawnClaudeImpl = spawnClaude,
  retryDelaysMs,
  sleepImpl,
  resolveClaudeLaunchctlUidImpl = resolveClaudeLaunchctlUidFromConfig,
  prepareClaudeOAuthEnvImpl = prepareClaudeOAuthEnv,
  fetchImpl = globalThis.fetch,
  mintClaudeCodeBrokerTokenImpl = mintClaudeCodeRemediationBrokerToken,
  logger = console,
  platform = process.platform,
} = {}) {
  const auth = await prepareClaudeOAuthEnvImpl({
    ...(model ? { model } : {}),
    sourceEnv: process.env,
    fetchImpl,
    mintClaudeCodeBrokerTokenImpl,
    logger,
  });
  const { env } = auth;
  const claudeLaunchctlUid = auth.transport === 'broker'
    ? null
    : await resolveClaudeLaunchctlUidForSpawn({
      platform,
      env,
      resolveClaudeLaunchctlUidImpl,
      logger,
    });

  let stdout = '';
  let stderr = '';
  try {
    ({ stdout, stderr } = await withClaudeLaunchctlRetry(
      () => spawnClaudeImpl(['auth', 'status', '--json'], {
        env,
        timeout: resolveClaudeAuthProbeTimeoutMs(env),
        ...(auth.transport === 'broker' ? { useLaunchctl: false } : { uid: claudeLaunchctlUid }),
      }),
      { retryDelaysMs, sleepImpl },
    ));
  } catch (err) {
    if (err?.isLaunchctlSessionError) {
      throw err;
    }
    stdout = err.stdout || '';
    stderr = err.stderr || '';
    if (claudeAuthOutputIndicatesLoggedOut(stdout, stderr, err.message || '')) {
      throw new OAuthError('claude', `Claude CLI reports not logged in: ${(stdout || stderr || err.message).trim()}`);
    }
    throw new OAuthError('claude', `Claude auth probe failed: ${(stdout || stderr || err.message).trim()}`);
  }

  if (claudeAuthOutputIndicatesLoggedOut(stdout, stderr)) {
    throw new OAuthError('claude', `Claude CLI reports not logged in: ${(stdout || stderr).trim()}`);
  }

  return auth;
}

async function spawnClaude(args, options = {}) {
  const {
    execFileImpl = execFileAsync,
    platform = process.platform,
    uid = null,
    useLaunchctl = true,
    ...execOptions
  } = options;
  const claudeCli = await resolveReviewCliPathAsync('claude', execOptions.env || process.env);

  return auditReviewerSubprocess(async ({ onSpawn }) => {
    if (platform === 'darwin' && useLaunchctl) {
      if (!Number.isInteger(uid) || uid <= 0) {
        throw new Error('Cannot resolve a non-root user uid for launchctl asuser');
      }

      try {
        const command = LAUNCHCTL;
        const commandArgs = [
          'asuser',
          String(uid),
          ENV_BIN,
          ...CLAUDE_STRIPPED_ENV_VARS.flatMap((name) => ['-u', name]),
          claudeCli,
          ...args,
        ];
        if (execFileImpl === execFileAsync) {
          return await spawnCapturedProcessGroup(command, commandArgs, { ...execOptions, onSpawn });
        }
        return await execFileImpl(command, commandArgs, execOptions);
      } catch (err) {
        const details = formatChildProcessFailureDetails(err);
        if (!isClaudeLoggedOutStatus(details) && isLaunchctlSessionFailure(details)) {
          throw new LaunchctlSessionError(details.trim(), { cause: err, stdout: err?.stdout, stderr: err?.stderr });
        }
        throw err;
      }
    }

    if (execFileImpl === execFileAsync) {
      return spawnCapturedProcessGroup(claudeCli, args, { ...execOptions, onSpawn });
    }
    return execFileImpl(claudeCli, args, execOptions);
  }, execOptions.cwd);
}

function resolveCodexAuthPath(env = process.env, { existsSyncImpl = existsSync } = {}) {
  // CODEX_AUTH_PATH env var allows explicit override. CODEX_HOME supports
  // local/manual runs only when it points at a usable OAuth auth.json.
  // Prefer the current operator's default auth location. A split-user
  // deployment, where the daemon user differs from the Codex OAuth owner, names
  // the other user's auth file in ADVERSARIAL_LEGACY_CODEX_AUTH_PATH.
  if (env.CODEX_AUTH_PATH) return env.CODEX_AUTH_PATH;
  if (env.CODEX_HOME) {
    const codexHomeAuth = join(env.CODEX_HOME, 'auth.json');
    if (isCodexOAuthAuthFile(codexHomeAuth)) return codexHomeAuth;
  }
  const legacyAuth = String(env.ADVERSARIAL_LEGACY_CODEX_AUTH_PATH || '').trim();
  const homeAuth = resolveHomePath(env, '.codex', 'auth.json');
  if (homeAuth && (!legacyAuth || existsSyncImpl(homeAuth))) return homeAuth;
  return legacyAuth && existsSyncImpl(legacyAuth) ? legacyAuth : homeAuth;
}

function isCodexOAuthAuthFile(authPath) {
  if (!existsSync(authPath)) return false;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(authPath, 'utf8'));
  } catch {
    return false;
  }
  return (
    (parsed?.auth_mode || '').toLowerCase() === 'chatgpt' &&
    Boolean(parsed?.tokens?.access_token) &&
    Boolean(parsed?.tokens?.refresh_token)
  );
}

/**
 * Verify the intended Codex auth.json exists, is readable, and is OAuth/chatgpt mode.
 * This reads the file directly rather than trusting CLI commands that may be unavailable.
 */
function assertCodexAuthReadable() {
  const authPath = resolveCodexAuthPath();
  if (!existsSync(authPath)) {
    throw new OAuthError('codex', `OAuth auth.json missing: ${authPath}`);
  }

  let raw;
  try {
    raw = readFileSync(authPath, 'utf8');
  } catch (err) {
    throw new OAuthError('codex', `cannot read ${authPath}: ${err.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new OAuthError('codex', `invalid auth.json at ${authPath}: ${err.message}`);
  }

  if ((parsed?.auth_mode || '').toLowerCase() !== 'chatgpt') {
    throw new OAuthError('codex', `Codex auth file is not OAuth/chatgpt mode (found: ${parsed?.auth_mode}): ${authPath}`);
  }

  if (!parsed?.tokens?.access_token || !parsed?.tokens?.refresh_token) {
    throw new OAuthError('codex', `Codex auth.json missing required OAuth tokens: ${authPath}`);
  }

  return authPath;
}

async function assertCodexOAuth({ codexCli = null } = {}) {
  if (!codexCli) await resolveReviewCliPathAsync('codex');

  // Verify auth.json is readable and contains valid OAuth tokens.
  // This is more reliable than CLI probes, which may not support `login status`.
  if (process.env.CODEX_BROKER_PROVIDER !== 'codex-corp') assertCodexAuthReadable();
}

// ── Gemini OAuth checks ──────────────────────────────────────────────────────

/**
 * Resolve the Gemini OAuth credential file. Mirrors the native Gemini worker adapter
 * contract: a pinned
 * HOME holds a private `~/.gemini/oauth_creds.json`. GEMINI_OAUTH_CREDS_PATH
 * overrides explicitly; GEMINI_HOME (when set) points at the `.gemini` dir.
 */
function resolveGeminiOAuthCredsPath(env = process.env) {
  if (env.GEMINI_OAUTH_CREDS_PATH) return env.GEMINI_OAUTH_CREDS_PATH;
  return env.GEMINI_HOME ? join(env.GEMINI_HOME, 'oauth_creds.json')
    : resolveHomePath(env, '.gemini', 'oauth_creds.json');
}

/**
 * Verify the Gemini OAuth creds file exists, is readable, and carries an
 * access token. Reads the file directly rather than trusting CLI probes,
 * matching assertCodexAuthReadable.
 */
function assertGeminiAuthReadable(env = process.env) {
  const credsPath = resolveGeminiOAuthCredsPath(env);
  if (!existsSync(credsPath)) {
    throw new OAuthError('gemini', `OAuth oauth_creds.json missing: ${credsPath}`);
  }

  let raw;
  try {
    raw = readFileSync(credsPath, 'utf8');
  } catch (err) {
    throw new OAuthError('gemini', `cannot read ${credsPath}: ${err.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new OAuthError('gemini', `invalid oauth_creds.json at ${credsPath}: ${err.message}`);
  }

  if (!parsed?.access_token) {
    throw new OAuthError('gemini', `Gemini oauth_creds.json missing access_token: ${credsPath}`);
  }

  return credsPath;
}

async function assertGeminiOAuth(env = process.env, geminiCli = null) {
  if (!geminiCli) await resolveReviewCliPathAsync('gemini', env);

  // Verify oauth_creds.json is readable and carries an access token.
  assertGeminiAuthReadable(env);
}

async function assertAgyReviewerAuth({
  agyCli = null,
  env = process.env,
  checkAuthImpl = checkAgyReviewerAuth,
  timeoutMs = resolveAgyAuthProbeTimeoutMs(env),
} = {}) {
  agyCli ||= await resolveReviewCliPathAsync('agy', env);
  const result = await checkAuthImpl({ agyCli, env, timeoutMs });
  if (!result?.ok) {
    const reason = result?.reason || 'agy-probe-failed';
    const detail = result?.detail ? `: ${result.detail}` : '';
    const remediation = result?.remediation || AGY_KEYCHAIN_REMEDIATION;
    throw new OAuthError(
      'gemini',
      `Antigravity agy auth failed (${reason})${detail}. ${remediation}`
    );
  }
  return result;
}

/**
 * Custom error class for OAuth failures — triggers Clio alert in main().
 */
class OAuthError extends Error {
  constructor(model, reason) {
    super(`[OAuth] ${model} credentials unavailable: ${reason}`);
    this.model = model;
    this.isOAuthError = true;
  }
}

class TokenRefreshPendingError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'TokenRefreshPendingError';
    this.failureClass = 'token-refresh-pending';
  }
}

class LaunchctlSessionError extends Error {
  constructor(reason, { cause, stdout = '', stderr = '' } = {}) {
    const text = String(reason || '');
    const detail = /\bstd(?:out|err):\n/.test(text) || /\bcode=.*\bexitCode=.*\bsignal=.*\bkilled=(?:true|false)\b/.test(text)
      ? text.trim()
      : formatChildProcessFailureDetails({
        message: text,
        stdout,
        stderr,
        code: cause?.code,
        exitCode: cause?.exitCode,
        signal: cause?.signal,
        killed: cause?.killed,
      }).trim();
    super(`Claude launchctl session bootstrap failed: ${detail || reason}`);
    this.name = 'LaunchctlSessionError';
    this.cause = cause;
    this.stdout = stdout;
    this.stderr = stderr;
    this.isLaunchctlSessionError = true;
  }
}

// ── Utility functions ────────────────────────────────────────────────────────

function stripCodexRuntimeNoise(text) {
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');

  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    return !(
      /^warning:\s+proceeding, even though we could not update path:/i.test(trimmed) ||
      /^reading prompt from stdin/i.test(trimmed) ||
      /^reading additional input from stdin/i.test(trimmed) ||
      /^openai codex v/i.test(trimmed) ||
      /^model:/i.test(trimmed) ||
      /^cwd:/i.test(trimmed) ||
      /^approval:/i.test(trimmed) ||
      /^sandbox:/i.test(trimmed) ||
      /^reasoning:/i.test(trimmed)
    );
  });

  return filtered.join('\n').trim();
}

function previewText(text, limit = 200) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '<empty>';
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
}

function formatChildProcessFailureDetails(err) {
  const code = err?.code ?? err?.exitCode ?? '<none>';
  return [
    err?.message || '',
    `code=${code} exitCode=${err?.exitCode ?? '<none>'} signal=${err?.signal ?? '<none>'} killed=${err?.killed === true}`,
    err?.stdout ? `stdout:\n${err.stdout}` : '',
    err?.stderr ? `stderr:\n${err.stderr}` : '',
  ].filter(Boolean).join('\n');
}

function isLaunchctlSessionFailure(text) {
  return /(launchctl|bootstrap failed|could not find domain|could not switch to audit session|input\/output error|not privileged to set domain|gui\/\d+)/i.test(String(text ?? ''));
}

function isClaudeLoggedOutStatus(text) {
  return /"loggedin"\s*:\s*false|"authmethod"\s*:\s*"none"/i.test(String(text ?? ''));
}

// ── AI review via CLI (OAuth only) ──────────────────────────────────────────

/**
 * Run adversarial review using Claude Code CLI (OAuth).
 * ANTHROPIC_API_KEY is explicitly removed from the env so the CLI
 * uses its native OAuth path only. Preflight auth validation is aligned with
 * the broker/Keychain path used by the live stack.
 */
async function reviewWithClaude(diff, extraContext = '', {
  promptStage = 'first', reviewKind = selectReviewerRubric(diff), reviewerSubprocessCwd = process.cwd(), assertClaudeOAuthImpl = assertClaudeOAuth,
  spawnClaudeImpl = spawnClaude, launchctlRetryDelaysMs, sleepImpl,
  resolveClaudeLaunchctlUidImpl = resolveClaudeLaunchctlUidFromConfig,
  logger = console,
  platform = process.platform,
  nowMs = () => Date.now(),
  silentRetryAttempts = 1,
  onSilentRetry = null,
  reviewerDeadlineMs = null,
  onProgress = null,
  startTokenProxyImpl = startClaudeReviewerTokenProxyForAuth,
  // ARGUSDRAIN-01: a caller with its own rubric (the Argus security drain)
  // supplies the whole prompt and keeps the rest of this harness.
  promptOverride = null,
  modelPin = '', reasoningPin = '', mes = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
} = {}) {
  const readNowMs = () => (typeof nowMs === 'function' ? nowMs() : Date.now());
  const claudeStartedAtMs = readNowMs();
  const reviewerExecution = await resolveReviewerExecutionAsync('claude', { modelPin, reasoningPin, mes, log: logger, ensureWorkerRegistryReadyImpl });
  const auth = await assertClaudeOAuthImpl({ resolveClaudeLaunchctlUidImpl, logger, platform,
    model: reviewerExecution.model });

  const prompt = promptOverride ?? buildReviewerPrompt({
    promptPrefix: withSnapshotBoundaryPrompt(buildReviewerPromptPrefix({ stage: promptStage, reviewKind })), extraContext, diff,
  });

  // Strip API key from env — Claude CLI falls back to OAuth when it's absent
  const hasAuthEnv = auth?.env && typeof auth.env === 'object';
  if (auth?.transport === 'broker' && (!hasAuthEnv || !String(auth.env.ANTHROPIC_AUTH_TOKEN || '').trim())) {
    throw new OAuthError('claude', 'broker Claude reviewer auth did not return an ANTHROPIC_AUTH_TOKEN-bearing env');
  }
  const env = hasAuthEnv ? auth.env : scrubOAuthFallbackEnv(process.env).env;
  const subprocessEnv = withReviewerSubprocessCwdEnv(env, reviewerSubprocessCwd);
  const authTransport = hasAuthEnv ? (auth?.transport || resolveClaudeReviewerOAuthTransport(subprocessEnv)) : 'keychain';
  // The retry runs inside the SAME reviewer pass, so it must share that pass's
  // wall-clock budget. Without this a silent first attempt plus a fresh full
  // timeout could exceed the budget the recovery paths reason about.
  const changedLines = countChangedLines(diff);
  const resolvedReviewerTimeoutMs = resolveStreamedReviewerModelTimeoutMs({
    changedLines, effort: reviewerExecution.effort, env: subprocessEnv,
  });
  const reviewerBudgetDeadlineMs = reviewerDeadlineMs ?? (claudeStartedAtMs + resolvedReviewerTimeoutMs);
  const reviewerTimeoutMs = Math.max(
    1_000,
    Math.min(resolvedReviewerTimeoutMs, reviewerBudgetDeadlineMs - readNowMs()),
  );
  const claudeLaunchctlUid = authTransport === 'broker'
    ? null
    : await resolveClaudeLaunchctlUidForSpawn({
      platform,
      env: subprocessEnv,
      resolveClaudeLaunchctlUidImpl,
      logger,
    });
  // TOKDZ-01: the token-refresh proxy carries the CLI across a broker rotation,
  // so a proxied handoff needs only the proxied floor. Without it (disabled, or
  // it could not start) the static bearer must outlive the whole pass.
  let tokenProxy = null;
  if (authTransport === 'broker') {
    const handoffNowMs = typeof nowMs === 'function' ? nowMs() : Number(nowMs);
    tokenProxy = await startTokenProxyImpl({ auth, env: subprocessEnv, logger });
    try {
      assertClaudeBrokerTokenHandoffLifetime({
        expiresAt: auth?.expiresAt,
        env: subprocessEnv,
        nowMs: handoffNowMs,
        reviewerTimeoutMs,
        proxied: Boolean(tokenProxy),
      });
    } catch (err) {
      await tokenProxy?.close();
      throw err;
    }
  }
  const spawnEnv = tokenProxy ? { ...subprocessEnv, ANTHROPIC_BASE_URL: tokenProxy.baseUrl } : subprocessEnv;

  let stdout, stderr;
  let streamRemainder = '';
  const replySelector = createClaudeReplySelector();
  let sawStreamEvent = false;
  const noteStreamEvents = (chunk) => {
    streamRemainder += chunk;
    const lines = streamRemainder.split('\n');
    streamRemainder = lines.pop() || '';
    let sawEvent = false;
    for (const line of lines) {
      try {
        const event = JSON.parse(line);
        if (event && typeof event === 'object' && typeof event.type === 'string') {
          sawEvent = true;
          sawStreamEvent = true;
          replySelector.add(event);
          onProgress?.({ changedLines, effort: reviewerExecution.effort });
        }
      } catch { /* An incomplete or diagnostic line is not a heartbeat. */ }
    }
    return sawEvent;
  };
  try {
    onProgress?.({ changedLines, effort: reviewerExecution.effort });
    ({ stdout, stderr } = await withClaudeLaunchctlRetry(
      () => spawnClaudeImpl(buildClaudeReviewArgs(prompt, reviewerExecution), {
        env: spawnEnv,
        input: prompt,
        cwd: reviewerSubprocessCwd,
        timeout: reviewerTimeoutMs,
        ...reviewerStallOptions(reviewerTimeoutMs, { model: reviewerExecution.model, runtime: 'claude' }, { env: subprocessEnv }),
        progressOnStdoutOnly: true,
        onStdoutData: noteStreamEvents,
        stdoutCapture: 'tail',
        maxBuffer: 10 * 1024 * 1024,
        ...(authTransport === 'broker' ? { useLaunchctl: false } : { uid: claudeLaunchctlUid }),
      }),
      { retryDelaysMs: launchctlRetryDelaysMs, sleepImpl },
    ));
  } catch (err) {
    await tokenProxy?.close();
    if (isReviewerStall(err)) throw err;
    if (err?.isLaunchctlSessionError) {
      throw err;
    }
    if ((err?.firstOutputTimedOut || (err?.progressTimedOut && !sawStreamEvent)) && silentRetryAttempts > 0) {
      // Durable trace: a silent invocation that is retried in-process is
      // invisible to per-model exec-failure accounting and to
      // review-pipeline-health unless it is recorded here. Without this a
      // claude CLI wedged one time in two looks half as unhealthy as it is.
      onSilentRetry?.({
        reason: err?.progressTimedOut ? 'silent-progress-timeout' : 'first-output-timeout',
        attemptsRemaining: silentRetryAttempts - 1,
        elapsedMs: readNowMs() - claudeStartedAtMs,
        firstOutputTimeoutMs: resolveFirstOutputTimeoutMs(subprocessEnv),
      });
      logger.warn?.(
        `[reviewer] Claude produced no stream event before its output deadline; ` +
        `retrying claude under the same reviewer pass with freshly prepared ` +
        `credentials (${silentRetryAttempts} retry remaining)`,
      );
      return reviewWithClaude(diff, extraContext, {
        promptStage, reviewKind,
        reviewerSubprocessCwd,
        assertClaudeOAuthImpl,
        spawnClaudeImpl,
        launchctlRetryDelaysMs,
        sleepImpl,
        resolveClaudeLaunchctlUidImpl,
        logger,
        platform,
        nowMs,
        onSilentRetry,
        onProgress,
        // Carry the ORIGINAL pass deadline into the retry.
        reviewerDeadlineMs: reviewerBudgetDeadlineMs,
        silentRetryAttempts: silentRetryAttempts - 1,
        startTokenProxyImpl,
        promptOverride, modelPin, reasoningPin,
      });
    }
    if (tokenProxy?.rotationPending()) {
      // The proxy saw the grant rejected and the broker still serving it: a
      // rotation lag, not a bad credential. Hold (TOKDZ-01), never page OAuth.
      throw new TokenRefreshPendingError(
        `broker Claude reviewer token was rejected mid-review and the broker has not rotated it yet: ` +
        `expires_at=${tokenProxy.currentExpiresAt() || 'unknown'} handoff=proxied`
      );
    }
    // Detect OAuth expiry in error output
    const msg = (err.message || '') + (err.stderr || '');
    if (/\b(?:401|403)\b|invalid_grant|refresh_token|not logged in|\blogin\b/i.test(msg)) {
      throw new OAuthError('claude', `CLI returned auth error: ${msg.substring(0, 200)}`);
    }
    throw err;
  }
  await tokenProxy?.close();

  // The process helper retains only a bounded diagnostic tail. Keep the newest
  // contract-valid reply independently, so a trailing follow-up cannot erase it.
  if (streamRemainder.trim()) {
    try {
      const event = JSON.parse(streamRemainder);
      replySelector.add(event);
    } catch { /* Leave malformed trailing output to the normal parser. */ }
  }
  const replySelection = replySelector.selection();
  if (replySelection) stdout = replySelection.jsonText;

  if (!stdout?.trim()) {
    const hint = stderr?.trim() ? ` stderr: ${stderr.substring(0, 200)}` : '';
    throw new Error(`Claude CLI returned empty output.${hint}`);
  }

  // Select one intact reply and the final result's exact usage block, so
  // claude reviewers no longer depend on the flaky ~/.claude/projects transcript
  // scrape (which missed ~90% of passes -> token_source='unknown'). Fail closed:
  // malformed JSON or an invalid result must use the normal reviewer retry path,
  // not post a raw CLI payload as a GitHub review.
  const raw = stdout.trim();
  const parsed = parseClaudeJsonOutput(raw, replySelection ?? undefined);
  return { reviewText: parsed.reviewText, tokenUsage: parsed.tokenUsage,
    execution: { ...reviewerPromptProvenance(prompt, { reviewKind, promptStage, promptOverride: promptOverride !== null }), harness: reviewerExecutionHarness('claude'), model: reviewerExecution.model, modelSource: reviewerExecution.modelSource, effort: reviewerExecution.effort,
      effortSource: reviewerExecution.effortSource, replySelection: parsed.replySelection } };
}

// Retain at most the latest result and latest valid reply, even for streams
// larger than the diagnostic tail. Never join text across assistant messages.
function createClaudeReplySelector() {
  let candidateCount = 0;
  let latestResult = null;
  let newestValid = null;
  return {
    add(event) {
      if (!event || typeof event !== 'object') return;
      let text;
      if (event.type === 'result' || (!event.type && typeof event.result === 'string')) {
        text = event.result;
        latestResult = { event, index: ++candidateCount };
      } else if (event.type === 'assistant' && !event.parent_tool_use_id && Array.isArray(event.message?.content)) {
        const blocks = event.message.content.filter((block) => block?.type === 'text' && typeof block.text === 'string');
        if (blocks.length === 0) return;
        text = blocks.map((block) => block.text).join('');
        candidateCount += 1;
      } else return;
      if (typeof text === 'string' && validateReviewerReply(normalizeReviewerReply(text).text).ok) {
        newestValid = { text, index: candidateCount, type: event.type || 'result' };
      }
    },
    selection() {
      if (!latestResult && !newestValid) return null;
      const index = newestValid?.index ?? latestResult.index;
      return {
        // Usage belongs to the invocation: preserve the final result's usage
        // even when the reply came from an earlier result or assistant message.
        jsonText: JSON.stringify(newestValid
          ? { ...latestResult?.event, result: newestValid.text }
          : latestResult.event),
        replySelection: {
          candidateCount,
          selectedCandidate: index,
          selectedType: newestValid?.type ?? 'result',
          laterCandidates: candidateCount - index,
          contractValid: Boolean(newestValid),
        },
      };
    },
  };
}

function parseClaudeJsonOutput(raw, selection = selectClaudeJsonOutput(raw)) {
  let doc;
  try {
    doc = JSON.parse(selection.jsonText);
  } catch (err) {
    throw new Error(`Failed to parse Claude JSON output: ${err.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('Claude JSON output is not an object');
  }
  if (typeof doc.result !== 'string') {
    throw new Error("Claude JSON output missing string 'result' field");
  }
  if (!doc.result.trim()) {
    throw new Error("Claude JSON output contains empty 'result' field");
  }
  const tokenUsage = mapClaudeJsonUsage(doc.usage);
  return { reviewText: doc.result, tokenUsage: tokenUsage ? { ...tokenUsage, model: doc.model || null } : null,
    replySelection: selection.replySelection };
}

function selectClaudeJsonOutput(raw) {
  const text = String(raw ?? '').trim();
  const selector = createClaudeReplySelector();
  if (text.includes('\n')) {
    for (const line of text.split(/\r?\n/)) {
      try { selector.add(JSON.parse(line)); } catch { /* Diagnostic or incomplete line. */ }
    }
    const selection = selector.selection();
    if (selection) return selection;
  }
  const jsonStart = text.indexOf('{');
  const jsonText = jsonStart < 0 ? text : text.slice(jsonStart);
  try { selector.add(JSON.parse(jsonText)); } catch { /* Keep the existing parse error. */ }
  return selector.selection() ?? { jsonText, replySelection: null };
}

function extractClaudeJsonText(raw) {
  return selectClaudeJsonOutput(raw).jsonText;
}

function mapClaudeJsonUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);
  const input = num(usage.input_tokens);
  const output = num(usage.output_tokens);
  const cacheRead = num(usage.cache_read_input_tokens);
  const cacheWrite = num(usage.cache_creation_input_tokens);
  if (input === null && output === null && cacheRead === null && cacheWrite === null) {
    return null;
  }
  return {
    input,
    output,
    // Claude does not expose reasoning as a separate dimension (thinking is
    // folded into output_tokens); no tool-context dimension either.
    cacheRead,
    cacheWrite,
    total: (input || 0) + (output || 0) + (cacheRead || 0) + (cacheWrite || 0),
    source: 'claude-json',
  };
}

// Claude --print is a boolean flag; stdin carries the prompt while --model stays explicit.
// The agy value-taking --print contract below is intentionally different.
function buildClaudeReviewArgs(_prompt, { model = null, effort = null } = {}) {
  return ['--print', '--verbose', '--output-format', 'stream-json', '--include-partial-messages', '--permission-mode', 'bypassPermissions',
    ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

const CODEX_EXEC_CONFIG_FORWARD_KEYS = [
  'model',
  'model_provider',
  'model_reasoning_effort',
];

function resolveReviewerExecution(harness, { env = process.env, fallbackEffort = null, modelPin = '', reasoningPin = '',
  mesDecision = null, seed, log = console, runtime = null } = {}) {
  const pin = modelPin || (harness === 'gemini' ? env.GEMINI_REVIEWER_MODEL : '');
  // Account routing changes the broker binding, not the governed reviewer role.
  const className = `${harness}-reviewer`;
  const resolution = resolveRemediationModel(className, { env, pin, reasoningPin, mesDecision, seed, log });
  const offeredModel = env.GEMINI_REVIEWER_OFFERED_MODEL;
  const model = harness === 'gemini' && runtime === 'antigravity' && pin && offeredModel
    && offeredModel === unversionedAlias(resolution.resolvedModel) ? offeredModel : resolution.resolvedModel;
  const effort = resolution.resolvedReasoningLevel || fallbackEffort;
  const modelSource = resolution.modelSource;
  const effortSource = resolution.resolvedReasoningLevel ? resolution.reasoningSource : (fallbackEffort ? 'host-config' : 'none');
  log.info?.(`[reviewer-harness] ${harness} model=${model} modelSource=${modelSource}; effort=${effort || 'none'} source=${effortSource}`);
  return { model, effort, modelSource, effortSource };
}

// REVIEWPROV-01: the review stamp names the runtime that executed the review,
// never the model family. One table so the reviewer families cannot drift.
const REVIEWER_EXECUTION_HARNESSES = Object.freeze({
  claude: 'claude-code',
  codex: 'codex',
  'gemini:antigravity': 'antigravity',
  'gemini:cli': 'gemini-cli',
});

function reviewerExecutionHarness(family, runtime = null) {
  const key = family === 'gemini' ? `gemini:${runtime}` : family;
  const harness = REVIEWER_EXECUTION_HARNESSES[key];
  if (!harness) throw new Error(`Unknown reviewer execution harness: ${key}`);
  return harness;
}

// agy has no effort flag: the thinking level is the display-name suffix it is
// asked for (`Gemini 3.8 Flash (High)` -> `high`). The gemini CLI receives no
// thinking level at all, so its effort is null (rendered `n/a`).
function geminiRequestedThinkingLevel(model, runtime) {
  if (runtime !== 'antigravity') return null;
  const match = /\(([^()]+)\)\s*$/u.exec(String(model || ''));
  const effort = match?.[1].trim().toLowerCase();
  return ['low', 'medium', 'high', 'xhigh'].includes(effort) ? effort : null;
}

// Readiness is process-local and refreshes on expiry before any sync selection.
async function resolveReviewerExecutionAsync(harness, args = {}) {
  const { ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady } = args;
  await ensureWorkerRegistryReadyImpl({env: args.env ?? process.env, pin: args.modelPin});
  return withReviewerMesShadow(harness, resolveReviewerExecution(harness, args), args);
}

// MES-09: decide once per pass; only an implicit registry pair can be replaced.
// Optional policy failures retain the already resolved execution.
async function withReviewerMesShadow(harness, execution, args = {}) {
  const { mes = null, log = console } = args;
  if (!mes) return execution;
  const outcome = await recordReviewMesShadow({ env: args.env, ...mes, reviewerArm: Boolean(mes.reviewerArm) && !hasRemediationEnvironmentPin(`${harness}-reviewer`, args.env ?? process.env), log, harness, execution });
  if (outcome.recorded && outcome.decision?.apply === true && harness !== 'gemini'
    && ['registry', 'committed-seed'].includes(execution.modelSource)
    && !['env', 'env-pin'].includes(execution.effortSource)) {
    try {
      return resolveReviewerExecution(harness, { ...args, mesDecision: outcome });
    } catch {
      try { log.warn?.('[mes] resolver-error; execution unchanged'); } catch { /* optional logging */ }
    }
  }
  return execution;
}

function resolveCodexExecOverrides({ env = process.env, modelPin = '', reasoningPin = '', execution = null, log = console } = {}) {
  const resolved = execution || resolveReviewerExecution('codex', {
    env, modelPin, reasoningPin, log,
  });
  const configOverrides = [];
  if (resolved.effort) configOverrides.push({ key: 'model_reasoning_effort', value: resolved.effort });
  return {
    model: resolved.model,
    modelProvider: null,
    configOverrides,
    reasoningEffort: resolved.effort,
    modelSource: resolved.modelSource,
    effortSource: resolved.effortSource,
  };
}

function formatCodexConfigOverride({ key, value }) {
  return `${key}="${String(value).replaceAll('"', '\\"')}"`;
}

function buildCodexReviewArgs({
  outputPath,
  prompt,
  model = null,
  modelProvider = null,
  configOverrides = null,
  persistSession = false,
  modelCatalogPath = null,
  skipGitRepoCheck = false,
}) {
  const args = [
    'exec',
    '--ignore-user-config',
    ...(skipGitRepoCheck ? ['--skip-git-repo-check'] : []),
    '--dangerously-bypass-approvals-and-sandbox',
    ...(!persistSession ? ['--ephemeral'] : []),
    '--json',
  ];
  args.push(...serviceCodexConfigArgs());
  if (model) args.push('--model', model);
  const overrides = Array.isArray(configOverrides)
    ? configOverrides
    : (modelProvider ? [{ key: 'model_provider', value: modelProvider }] : []);
  for (const override of overrides) {
    if (!override?.key) continue;
    args.push('--config', formatCodexConfigOverride(override));
  }
  if (modelCatalogPath) args.push('--config', `model_catalog_json=${JSON.stringify(modelCatalogPath)}`);
  args.push(
    '--output-last-message',
    outputPath,
    '--',
    prompt,
  );
  return args;
}

function estimateTokensFromText(text) {
  // ~4 chars/token heuristic; a visible-text LOWER BOUND (system prompt, tools,
  // and reasoning tokens are unseen), hence a floor, not an exact count. Used
  // only for antigravity (agy) reviewers, which expose no local usage.
  const s = typeof text === 'string' ? text : '';
  return Math.max(0, Math.round(s.length / 4));
}

function shouldRecoverCodexWithOAuth(err, modelProvider) {
  const provider = String(modelProvider || '').trim().toLowerCase();
  return Boolean(err?.progressTimedOut) && (!provider || provider === 'openai');
}

async function spawnCodexReview({
  codexCli = null,
  outputPath,
  prompt,
  model = null,
  modelProvider = null,
  configOverrides = null,
  persistSession = false,
  env,
  cwd = process.cwd(),
  timeout = resolveReviewerTimeoutMs(env),
  maxBuffer = 10 * 1024 * 1024,
  spawnCapturedImpl = spawnCaptured,
  onStdoutData,
  serviceHome = null,
  execFileSyncImpl,
}) {
  codexCli ||= await resolveReviewCliPathAsync('codex', env || process.env);
  const home = serviceHome || prepareServiceCodexHome({ env, workspaceDir: cwd, model, codexCli, execFileSyncImpl,
    preserveToolCapabilities: true,
    effort: configOverrides?.find((item) => item.key === 'model_reasoning_effort')?.value });
  try {
    return await spawnCapturedImpl(
      codexCli,
      buildCodexReviewArgs({ outputPath, prompt, model, modelProvider, configOverrides, persistSession,
        modelCatalogPath: home.catalogPath, skipGitRepoCheck: isOwnedReviewerCwd(cwd) }),
      {
        env: { ...scrubOAuthFallbackEnv(env).env, CODEX_HOME: home.codexHome, CODEX_AUTH_PATH: home.authPath },
        cwd,
        timeout,
        ...reviewerStallOptions(timeout, { model, runtime: 'codex' }, { env }),
        progressOnStdoutOnly: true,
        maxBuffer,
        ...(onStdoutData ? { onStdoutData } : {}),
      },
    );
  } finally {
    if (!serviceHome) home.cleanup();
  }
}

/**
 * Run adversarial review using Codex CLI (OAuth).
 * OPENAI_API_KEY is explicitly removed from the env so Codex
 * uses its stored OAuth credentials only.
 */
async function reviewWithCodex(diff, extraContext = '', {
  promptStage = 'first', reviewKind = selectReviewerRubric(diff),
  reviewerSubprocessCwd = process.cwd(),
  onProgress = null,
  promptOverride = null,
  modelPin = '', reasoningPin = '', mes = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  codexCli = null,
  assertCodexOAuthImpl = assertCodexOAuth,
  spawnCodexReviewImpl = spawnCodexReview,
  materializePerWorkerCodexAuthImpl = materializePerWorkerCodexAuth,
  execFileSyncImpl,
  reviewWithCodexOAuthResponsesImpl = reviewWithCodexOAuthResponses,
  log = console,
} = {}) {
  await ensureWorkerRegistryReadyImpl({pin: modelPin});
  // Resolve infrastructure before probing credentials; refresh again after auth.
  const execution = await withReviewerMesShadow('codex', resolveReviewerExecution('codex', { modelPin, reasoningPin, log }), { modelPin, reasoningPin, mes, log });
  codexCli ||= await resolveReviewCliPathAsync('codex');
  console.error('[reviewWithCodex] asserting OAuth...');
  await assertCodexOAuthImpl({ codexCli });
  console.error('[reviewWithCodex] OAuth OK');

  if (!existsSync(codexCli)) {
    throw new Error(`Codex CLI not found at ${codexCli}`);
  }

  const prompt = promptOverride ?? buildReviewerPrompt({
    promptPrefix: withSnapshotBoundaryPrompt(buildReviewerPromptPrefix({ stage: promptStage, reviewKind })), extraContext, diff,
  });
  const authPath = resolveCodexAuthPath();
  // Per-worker codex credential (burst OAuth-cascade fix). Each reviewer spawn
  // gets its own auth.json with a placeholder refresh_token so a review storm
  // (or a reviewer racing the hq-dispatch fleet) cannot rotate-and-revoke the
  // shared ChatGPT credential. Fail-safe: null -> use the shared path.
  let perWorkerAuth;
  try {
    perWorkerAuth = process.env.CODEX_REVIEWER_AUTH_PROVIDER === 'codex-corp'
      && process.env.CODEX_BROKER_PROVIDER === 'codex-corp'
      ? null : materializePerWorkerCodexAuthImpl({
      sharedAuthPath: authPath,
      provider: process.env.CODEX_BROKER_PROVIDER || 'codex',
      key: `reviewer-${process.pid}-${Date.now()}`,
    });
  } catch (err) {
    throw new OAuthError('codex', err.message);
  }
  const effectiveAuthPath = perWorkerAuth?.authPath || authPath;

  const outputPath = join(tmpdir(), `codex-review-${process.pid}-${Date.now()}.md`);
  let serviceHome;
  try {
    await ensureWorkerRegistryReadyImpl({pin: modelPin});
    const refreshedExecution = resolveReviewerExecution('codex', { modelPin, reasoningPin, log,
      mesDecision: execution.modelSource === 'mes' ? { recorded: true, decision: { apply: true,
        choice: { workerClass: 'codex-reviewer', model: execution.model, effort: execution.effort } } } : null });
    const codexExecOverrides = resolveCodexExecOverrides({ execution: refreshedExecution, log });
    const { env } = scrubOAuthFallbackEnv({
      ...process.env,
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      CODEX_AUTH_PATH: effectiveAuthPath,
      HOME: resolveHomeDir() ?? undefined,
    });
    serviceHome = prepareServiceCodexHome({ env, workspaceDir: reviewerSubprocessCwd, codexCli, execFileSyncImpl,
      model: codexExecOverrides.model, effort: codexExecOverrides.reasoningEffort, preserveToolCapabilities: true, log });
    const codexSessionHome = serviceHome.codexHome;
    const changedLines = countChangedLines(diff);
    const effort = codexExecOverrides.reasoningEffort;
    onProgress?.({ changedLines, effort });
    const startedAt = new Date().toISOString();

    const subprocessEnv = withReviewerSubprocessCwdEnv(serviceHome.env, reviewerSubprocessCwd);

    let stdout = '';
    let stderr = '';
    try {
      console.error('[reviewWithCodex] invoking native Codex CLI');
      const result = await spawnCodexReviewImpl({
        codexCli,
        serviceHome,
        outputPath,
        prompt,
        model: codexExecOverrides.model,
        modelProvider: codexExecOverrides.modelProvider,
        configOverrides: codexExecOverrides.configOverrides,
        persistSession: Boolean(perWorkerAuth),
        env: subprocessEnv,
        cwd: reviewerSubprocessCwd,
        timeout: resolveStreamedReviewerModelTimeoutMs({ changedLines, effort, env: subprocessEnv }),
        maxBuffer: 10 * 1024 * 1024,
        onStdoutData: () => onProgress?.({ changedLines, effort }),
      });
      stdout = result.stdout || '';
      stderr = result.stderr || '';
    } catch (err) {
      if (isReviewerStall(err)) throw err;
      stdout = err.stdout || '';
      stderr = err.stderr || '';
      const { authRejected, diagnostic } = summarizeCodexReviewExecFailure(err);
      if (authRejected) {
        const authError = new OAuthError('codex', `CLI returned auth error: ${diagnostic}`);
        console.error(`[reviewWithCodex] ${authError.message}`);
        throw authError;
      }
      if (shouldRecoverCodexWithOAuth(err, codexExecOverrides.modelProvider)) {
        console.error('[reviewWithCodex] native CLI made no progress; retrying through OAuth Responses transport');
        try {
          const reasoningEffort = codexExecOverrides.configOverrides
            .find((override) => override.key === 'model_reasoning_effort')?.value || CODEX_REVIEWER_DEFAULT_EFFORT;
          const effortSource = codexExecOverrides.reasoningEffort ? codexExecOverrides.effortSource : 'transport-default';
          const recovered = await reviewWithCodexOAuthResponsesImpl(prompt, {
            env,
            authPath: effectiveAuthPath,
            model: codexExecOverrides.model,
            reasoningEffort,
            timeoutMs: resolveReviewerTimeoutMs(env),
            idleTimeoutMs: Math.min(resolveReviewerAbsoluteCeilingMs(env), resolveProgressTimeoutMs(env)),
          });
          return { ...recovered, execution: { ...reviewerPromptProvenance(prompt, { reviewKind, promptStage, promptOverride: promptOverride !== null }), harness: reviewerExecutionHarness('codex'), model: codexExecOverrides.model, modelSource: codexExecOverrides.modelSource, effort: reasoningEffort, effortSource } };
        } catch (fallbackErr) {
          throw new Error(
            `Native Codex made no progress and OAuth Responses recovery failed: `
            + `${fallbackErr?.message || fallbackErr}`
          );
        }
      }
      try {
        const rollout = codexSessionHome && readCodexTranscriptTokenUsage({
          workspacePath: reviewerSubprocessCwd, startedAt, endedAt: new Date().toISOString(),
          sessionRoots: [join(codexSessionHome, 'sessions')],
        });
        const failedUsage = rollout || parseCodexJsonTokenUsage(stdout);
        if (failedUsage) console.log(JSON.stringify({ type: 'reviewer.token_usage',
          tokenUsage: { ...failedUsage, partial: true } }));
      } catch {
        // Failure telemetry is best effort.
      }
      throw new Error(`Native Codex exec failed: ${diagnostic}`);
    }

    let fileOutput = '';
    const outputFileExists = existsSync(outputPath);
    if (outputFileExists) {
      fileOutput = readFileSync(outputPath, 'utf8');
    }

  console.error(`[reviewWithCodex] native Codex returned stdout length=${stdout.length}; stderr length=${stderr.length}; file exists=${outputFileExists}; file length=${fileOutput.length}`);
  // Usage events can contain token counters; keep them out of diagnostics.
  console.error(`[reviewWithCodex] file preview: ${previewText(fileOutput)}`);
  const parsedTokenUsage = parseCodexJsonTokenUsage(stdout);
  let tokenUsage = parsedTokenUsage
    ? { ...parsedTokenUsage, model: codexExecOverrides.model || null }
    : null;
  try {
    const rollout = codexSessionHome && readCodexTranscriptTokenUsage({
      workspacePath: reviewerSubprocessCwd, startedAt, endedAt: new Date().toISOString(),
      sessionRoots: [join(codexSessionHome, 'sessions')],
    });
    if (rollout) tokenUsage = tokenUsage
      ? { ...tokenUsage, model: rollout.model || tokenUsage.model,
          rateLimits: rollout.rateLimits || [], partial: rollout.partial }
      : rollout;
  } catch {
    // Session files may be absent if isolated auth could not be materialized.
  }

  const cleanedStdout = stripCodexRuntimeNoise(stdout);
  const cleanedStderr = stripCodexRuntimeNoise(stderr);
  const cleanedFile = stripCodexRuntimeNoise(fileOutput);
  const combined = normalizeWhitespace(cleanedFile || cleanedStdout || cleanedStderr || '');

  if (looksLikeRuntimeJunk(stdout) && !combined) {
    throw new Error(`Native Codex returned runtime/status junk instead of a review: ${stdout.substring(0, 400)}`);
  }

  if (!combined) {
    const hint = stderr?.trim() ? ` stderr: ${stderr.substring(0, 200)}` : '';
    throw new Error(`Native Codex returned empty output.${hint}`);
  }

    return {
      reviewText: combined,
      tokenUsage,
      execution: { ...reviewerPromptProvenance(prompt, { reviewKind, promptStage, promptOverride: promptOverride !== null }), harness: reviewerExecutionHarness('codex'), model: codexExecOverrides.model, modelSource: codexExecOverrides.modelSource,
        effort: codexExecOverrides.reasoningEffort, effortSource: codexExecOverrides.effortSource },
    };
  } finally {
    // Always remove the codex temp file — including when spawnCodexReview throws
    // before the read block runs (its throw would otherwise skip cleanup).
    try { unlinkSync(outputPath); } catch {}
    serviceHome?.cleanup();
    perWorkerAuth?.cleanup();
  }
}

// ── Gemini review ─────────────────────────────────────────────────────────────

const REVIEWER_METADATA_BY_MODEL = Object.freeze({
  grok: {
    displayName: 'Grok',
    reviewerIdentity: 'grok-reviewer',
  },
  claude: {
    displayName: 'Claude',
    reviewerIdentity: 'claude-reviewer-lacey',
  },
  codex: {
    displayName: 'Codex',
    reviewerIdentity: 'codex-reviewer-lacey',
  },
  gemini: {
    displayName: 'Gemini',
    reviewerIdentity: 'gemini-reviewer-lacey',
  },
});

function resolveGeminiReviewerModel(env = process.env) {
  return resolveReviewerExecution('gemini', { env }).model;
}

const DEFAULT_CQP_BROKER_URL = 'http://127.0.0.1:4099';
const GEMINI_REVIEWER_SESSION_DIR_PREFIX = 'review-';
const GEMINI_CQP_CHECKOUT_TIMEOUT_MS = 5_000;
const GEMINI_CQP_FALLBACK_LOCK_WAIT_MS = 30 * 60 * 1000;
const DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_RETRIES = 4;
const DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_MS = 250;
// How long to keep waiting for the shared Gemini credential before degrading to
// the serialized legacy lock.
//
// The pool holds exactly ONE credential (`default`) because `agy` is
// single-process, so a 409 on checkout is the NORMAL state whenever another
// reviewer holds it — not an error. The old bound was 4 retries at 250ms
// linear backoff: 250+500+750+1000 = 2.5 seconds. A first-pass Gemini review
// takes ~2 minutes and the lease TTL is 10 minutes, so the client gave up
// roughly 50x too early and fell through to
// GEMINI_CQP_FALLBACK_LOCK_WAIT_MS — a THIRTY MINUTE serialized lock.
//
// That inversion is what collapsed review throughput: 2055 `checkout
// unavailable` fallbacks in a single log, and reviewer dispatch drains of
// 442s / 487s / 587s / 858s / 1551s against 7 candidates. Waiting a couple of
// minutes for a 2-minute review is strictly better than taking a 30-minute
// lock, and the window stays under the lease TTL so a genuinely orphaned lease
// still expires into the fallback rather than blocking forever.
const DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_CAP_MS = 5_000;
const MIN_GEMINI_CQP_CHECKOUT_CONFLICT_WINDOW_SLEEP_MS = 50;
const GEMINI_REVIEWER_SESSION_STALE_AGE_MS = 12 * 60 * 60 * 1000;
let geminiReviewerSessionPreflightDone = false;
let geminiCredentialCheckoutQueue = Promise.resolve();

class GeminiCredentialPoolUnavailableError extends Error {
  constructor(reason, { cause } = {}) {
    super(`Gemini credential checkout unavailable: ${reason}`);
    this.name = 'GeminiCredentialPoolUnavailableError';
    this.cause = cause;
    this.isGeminiCredentialPoolUnavailable = true;
  }
}

class GeminiCredentialPoolNoCreditError extends Error {
  constructor(reason = 'no-credit', body = null) {
    const signal = parseReviewerQuotaExhaustion({ brokerBody: body });
    super(`Gemini credential checkout deferred: ${reason}${signal.resetAt ? `; resets at ${signal.resetAt}` : ''}`);
    this.resetAt = signal.resetAt;
    this.name = 'GeminiCredentialPoolNoCreditError';
    this.isGeminiCredentialPoolNoCredit = true;
  }
}

class GeminiCredentialPoolBusyError extends Error {
  constructor(reason = 'shared-credential-busy', { cause } = {}) {
    super(`Gemini credential checkout busy: ${reason}`);
    this.name = 'GeminiCredentialPoolBusyError';
    this.cause = cause;
    this.isGeminiCredentialPoolBusy = true;
  }
}

function resolveGeminiReviewerSessionParent(env = process.env) {
  const parent = env.GEMINI_REVIEWER_SESSION_PARENT || resolveHomePath(env, '.gemini', 'reviewer-sessions');
  if (!parent) throw new Error('Gemini reviewer session parent requires an absolute account home or GEMINI_REVIEWER_SESSION_PARENT');
  return parent;
}

function normalizeGeminiReviewerHostname(value) {
  return String(value || '').trim().toLowerCase();
}

function currentGeminiReviewerHostname() {
  return normalizeGeminiReviewerHostname(hostname());
}

function maybeChmodOwnedPath(path, mode, { chmodSyncImpl = chmodSync, log = console } = {}) {
  try {
    chmodSyncImpl(path, mode);
  } catch (err) {
    if (err?.code !== 'EPERM') throw err;
    log.warn?.(`[reviewWithGemini] WARN: cannot chmod shared Gemini reviewer path ${path}: ${err.message}`);
  }
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

function readGeminiReviewerOwner(fullPath, { readFileSyncImpl = readFileSync } = {}) {
  try {
    const owner = JSON.parse(readFileSyncImpl(join(fullPath, 'owner.json'), 'utf8'));
    return owner && typeof owner === 'object' ? owner : null;
  } catch {
    return null;
  }
}

function shouldPurgeGeminiReviewerSessionDir(name, fullPath, {
  nowMs = Date.now(),
  staleAgeMs = GEMINI_REVIEWER_SESSION_STALE_AGE_MS,
  statSyncImpl = statSync,
  readFileSyncImpl = readFileSync,
  isProcessAliveImpl = isProcessAlive,
  localHostname = currentGeminiReviewerHostname(),
} = {}) {
  const owner = readGeminiReviewerOwner(fullPath, { readFileSyncImpl });
  const ownerHostname = normalizeGeminiReviewerHostname(owner?.hostname);
  const normalizedLocalHostname = normalizeGeminiReviewerHostname(localHostname);
  if (ownerHostname) {
    if (normalizedLocalHostname && ownerHostname !== normalizedLocalHostname) return false;
    const ownerPid = Number(owner?.pid);
    if (Number.isSafeInteger(ownerPid) && ownerPid > 0) return !isProcessAliveImpl(ownerPid);
  }
  try {
    const stat = statSyncImpl(fullPath);
    return nowMs - stat.mtimeMs > staleAgeMs;
  } catch {
    return false;
  }
}

function purgeStaleGeminiReviewerSessionDirs({
  env = process.env,
  sessionParent = resolveGeminiReviewerSessionParent(env),
  rmSyncImpl = rmSync,
  readdirSyncImpl = readdirSync,
  mkdirSyncImpl = mkdirSync,
  statSyncImpl = statSync,
  readFileSyncImpl = readFileSync,
  chmodSyncImpl = chmodSync,
  isProcessAliveImpl = isProcessAlive,
  localHostname = currentGeminiReviewerHostname(),
  nowMs = Date.now(),
  staleAgeMs = GEMINI_REVIEWER_SESSION_STALE_AGE_MS,
  log = console,
} = {}) {
  mkdirSyncImpl(sessionParent, { recursive: true, mode: 0o700 });
  maybeChmodOwnedPath(sessionParent, 0o700, { chmodSyncImpl, log });
  let entries = [];
  try {
    entries = readdirSyncImpl(sessionParent, { withFileTypes: true });
  } catch {
    return { sessionParent, purged: 0 };
  }
  let purged = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(GEMINI_REVIEWER_SESSION_DIR_PREFIX)) continue;
    const fullPath = join(sessionParent, entry.name);
    if (!shouldPurgeGeminiReviewerSessionDir(entry.name, fullPath, {
      nowMs,
      staleAgeMs,
      statSyncImpl,
      readFileSyncImpl,
      isProcessAliveImpl,
      localHostname,
    })) continue;
    try {
      rmSyncImpl(fullPath, { recursive: true, force: true });
      purged += 1;
    } catch (err) {
      log.warn?.(`[reviewWithGemini] WARN: failed to purge stale Gemini reviewer session ${entry.name}: ${err.message}`);
    }
  }
  return { sessionParent, purged };
}

function resetGeminiReviewerSessionPreflightForTest() {
  geminiReviewerSessionPreflightDone = false;
}

function createGeminiReviewerSessionDir({
  env = process.env,
  sessionParent = resolveGeminiReviewerSessionParent(env),
  mkdirSyncImpl = mkdirSync,
  writeFileSyncImpl = writeFileSync,
  rmSyncImpl = rmSync,
  chmodSyncImpl = chmodSync,
  log = console,
} = {}) {
  mkdirSyncImpl(sessionParent, { recursive: true, mode: 0o700 });
  maybeChmodOwnedPath(sessionParent, 0o700, { chmodSyncImpl, log });
  const sessionDir = join(
    sessionParent,
    `${GEMINI_REVIEWER_SESSION_DIR_PREFIX}${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  mkdirSyncImpl(sessionDir, { mode: 0o700 });
  try {
    writeFileSyncImpl(join(sessionDir, 'owner.json'), `${JSON.stringify({
      pid: process.pid,
      hostname: currentGeminiReviewerHostname(),
      acquiredAt: new Date().toISOString(),
    })}\n`, { mode: 0o600 });
    chmodSyncImpl(sessionDir, 0o700);
  } catch (err) {
    rmSyncImpl(sessionDir, { recursive: true, force: true });
    throw err;
  }
  return sessionDir;
}

function normalizeGeminiOauthCredsPayload(body) {
  const candidates = [
    body?.oauth_creds_json,
    body?.oauthCredsJson,
    body?.credentials?.oauth_creds_json,
    body?.credentials?.oauthCredsJson,
    body?.credential?.oauth_creds_json,
    body?.credential?.oauthCredsJson,
    body?.credential?.secret_json,
    body?.credential?.secretJson,
    body?.credential?.value,
    body?.credential,
    body?.credentials,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (typeof candidate === 'string') {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        continue;
      }
    }
    if (typeof candidate === 'object' && candidate.access_token) return candidate;
  }
  if (body?.access_token) {
    return {
      access_token: body.access_token,
      expires_at: body.expires_at,
      metadata: body.metadata,
    };
  }
  return null;
}

function normalizeGeminiCheckout(body) {
  const oauthCreds = normalizeGeminiOauthCredsPayload(body);
  const checkoutId = body?.checkout_id || body?.checkoutId || body?.lease_id || body?.leaseId || body?.lease?.id || body?.id || null;
  const credentialId = body?.credential_id || body?.credentialId || body?.credential?.id || body?.credentials?.id || null;
  if (!oauthCreds?.access_token) {
    throw new GeminiCredentialPoolUnavailableError('broker response missing oauth credential JSON');
  }
  if (!checkoutId) {
    throw new GeminiCredentialPoolUnavailableError('broker response missing checkout id');
  }
  return {
    checkoutId: String(checkoutId),
    credentialId: credentialId ? String(credentialId) : null,
    oauthCreds,
    releaseUrl: body?.release_url || body?.releaseUrl || null,
    quotaUrl: body?.quota_url || body?.quotaUrl || null,
  };
}

function isTypedNoCreditResponse(status, body) {
  const values = [
    body?.type,
    body?.status,
    body?.code,
    body?.reason,
    body?.error,
    body?.error?.type,
    body?.error?.code,
    body?.error?.reason,
  ].map((value) => String(value || '').trim().toLowerCase());
  return values.some((value) => value === 'no-credit' || value === 'no_credit' || value === 'quota-exhausted' || value === 'quota_exhausted')
    || ((status === 409 || status === 429) && values.some((value) => value.includes('no-credit') || value.includes('quota')));
}

function stringifyGeminiBrokerReason(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function resolveCqpBrokerConfig(env = process.env) {
  return {
    brokerUrl: (env.CQP_BROKER_URL || env.OAUTH_BROKER_URL || DEFAULT_CQP_BROKER_URL).replace(/\/+$/, ''),
    secretFile: env.CQP_BROKER_SHARED_SECRET_FILE || env.OAUTH_BROKER_SHARED_SECRET_FILE || '',
  };
}

function readCqpBrokerSecret({ env = process.env, readFileImpl = readFileSync } = {}) {
  const { secretFile } = resolveCqpBrokerConfig(env);
  if (!secretFile) return '';
  return String(readFileImpl(secretFile, 'utf8') || '').trim();
}

async function readJsonResponse(res) {
  try {
    return await res.json();
  } catch (err) {
    throw new GeminiCredentialPoolUnavailableError(`malformed broker JSON response: ${err.message}`, { cause: err });
  }
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function resolveGeminiCheckoutConflictRetries(env = process.env) {
  const raw = firstNonEmptyEnv(
    env.AGENT_OS_GEMINI_CHECKOUT_409_RETRIES,
    env.GEMINI_CQP_CHECKOUT_409_RETRIES,
  );
  if (raw === undefined || raw === null || raw === '') return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_RETRIES;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_RETRIES;
  return parsed;
}

function resolveGeminiCheckoutConflictWindowMs(env = process.env) {
  const raw = firstNonEmptyEnv(
    env.AGENT_OS_GEMINI_CHECKOUT_409_WINDOW_MS,
    env.GEMINI_CQP_CHECKOUT_409_WINDOW_MS,
  );
  const retryRaw = firstNonEmptyEnv(
    env.AGENT_OS_GEMINI_CHECKOUT_409_RETRIES,
    env.GEMINI_CQP_CHECKOUT_409_RETRIES,
  );
  if (raw === undefined || raw === null || raw === '') {
    if (retryRaw !== undefined && retryRaw !== null && retryRaw !== '') {
      return 0;
    }
    return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_WINDOW_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_WINDOW_MS;
  }
  return Math.floor(parsed);
}

function resolveGeminiCheckoutConflictBackoffMs(env = process.env) {
  const raw = firstNonEmptyEnv(
    env.AGENT_OS_GEMINI_CHECKOUT_409_BACKOFF_MS,
    env.GEMINI_CQP_CHECKOUT_409_BACKOFF_MS,
  );
  if (raw === undefined || raw === null || raw === '') return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_MS;
  return Math.floor(parsed);
}

function firstNonEmptyEnv(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

async function checkoutGeminiCredentialFromBrokerOnce({
  env = process.env,
  fetchImpl = globalThis.fetch,
  readFileImpl = readFileSync,
  timeoutMs = loadAwareTimeoutMs(GEMINI_CQP_CHECKOUT_TIMEOUT_MS),
} = {}) {
  const { brokerUrl } = resolveCqpBrokerConfig(env);
  const secret = readCqpBrokerSecret({ env, readFileImpl });
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, `${brokerUrl}/checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider: 'gemini',
        consumer: 'adversarial-reviewer',
        pid: process.pid,
        // A first-pass Gemini review takes ~2 minutes. A 30-minute lease meant
        // any reviewer that died without releasing blocked the ENTIRE pool for
        // 28 more minutes — and the pool is a single credential (`default`), so
        // one orphan stalls every review on the fleet.
        //
        // Release lives in a `finally`, which does NOT run on SIGKILL, and the
        // watcher does signal reviewer process groups (stale-claim sweep, pool
        // eviction). So orphaned leases are not an edge case, they are the
        // expected outcome of a normal kill, and the TTL is the only bound.
        //
        // Live on 2026-08-22: lease 7e6a131f acquired 17:36Z, holder gone by
        // 17:38Z, still blocking until 18:06Z. 2012 `checkout unavailable`
        // fallbacks that day, each one degrading to the SERIALIZED legacy
        // credential lock, which is what collapsed review throughput.
        //
        // 10 minutes keeps 5x headroom over a normal review while cutting the
        // worst-case stall from 28 minutes to 8.
        ttl_seconds: 10 * 60,
      }),
    }, timeoutMs);
  } catch (err) {
    throw new GeminiCredentialPoolUnavailableError(err?.name === 'AbortError' ? 'broker checkout timed out' : err.message, { cause: err });
  }
  const body = await readJsonResponse(res);
  if (isTypedNoCreditResponse(res.status, body)) {
    throw new GeminiCredentialPoolNoCreditError(
      stringifyGeminiBrokerReason(body?.reason)
      || stringifyGeminiBrokerReason(body?.error?.reason)
      || stringifyGeminiBrokerReason(body?.error)
      || 'no-credit',
      body
    );
  }
  if (!res.ok) {
    throw new GeminiCredentialPoolUnavailableError(`broker returned HTTP ${res.status}`);
  }
  try {
    return normalizeGeminiCheckout(body);
  } catch (err) {
    const checkoutId = body?.checkout_id || body?.checkoutId || body?.lease_id || body?.leaseId || body?.lease?.id || body?.id || null;
    if (checkoutId) {
      await releaseGeminiCredentialCheckout({
        checkout: {
          checkoutId: String(checkoutId),
          credentialId: body?.credential_id || body?.credentialId || body?.credential?.id || body?.credentials?.id || null,
          releaseUrl: body?.release_url || body?.releaseUrl || null,
        },
        quotaSignal: false,
        env,
        fetchImpl,
        readFileImpl,
        timeoutMs,
      });
    }
    throw err;
  }
}

async function checkoutGeminiCredentialFromBrokerSerialized(options = {}) {
  const {
    env = process.env,
    sleepImpl = sleep,
  } = options;
  const retries = resolveGeminiCheckoutConflictRetries(env);
  const backoffMs = resolveGeminiCheckoutConflictBackoffMs(env);
  const windowMs = resolveGeminiCheckoutConflictWindowMs(env);
  const nowMs = options.nowImpl ?? (() => performance.now());
  const log = options.log ?? console;
  const startedAt = nowMs();
  let lastError = null;
  let loggedConflictWait = false;
  // Bounded by WALL CLOCK, not attempt count. A 409 means another reviewer
  // holds the single shared credential and will release it in ~2 minutes;
  // giving up after a fixed handful of attempts is what sent callers into the
  // 30-minute legacy lock. Backoff is capped so late attempts stay responsive
  // instead of sleeping through the release.
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await checkoutGeminiCredentialFromBrokerOnce(options);
    } catch (err) {
      lastError = err;
      if (!err?.isGeminiCredentialPoolUnavailable || !/broker returned HTTP 409\b/.test(err.message)) {
        throw err;
      }
      const elapsed = nowMs() - startedAt;
      const attemptsExhausted = attempt >= retries;
      const windowExhausted = elapsed >= windowMs;
      // Honour whichever bound the operator actually configured: when the
      // window is disabled (0) the legacy attempt-count behaviour stands.
      if (windowMs <= 0 ? attemptsExhausted : windowExhausted) break;
      if (!loggedConflictWait && windowMs > 0 && typeof log?.info === 'function') {
        log.info(`Gemini credential checkout conflict; waiting up to ${windowMs}ms for shared credential release`);
        loggedConflictWait = true;
      }
      const wait = Math.min(
        backoffMs * (attempt + 1),
        DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_CAP_MS,
      );
      const remaining = windowMs > 0 ? Math.max(0, windowMs - elapsed) : wait;
      const sleepMs = windowMs > 0
        ? Math.max(MIN_GEMINI_CQP_CHECKOUT_CONFLICT_WINDOW_SLEEP_MS, Math.min(wait, remaining))
        : Math.max(0, Math.min(wait, remaining));
      await sleepImpl(sleepMs);
    }
  }
  if (lastError?.isGeminiCredentialPoolUnavailable && /broker returned HTTP 409\b/.test(lastError.message)) {
    const elapsedMs = Math.max(0, Math.round(nowMs() - startedAt));
    const bound = windowMs > 0
      ? `after ${elapsedMs}ms (${windowMs}ms conflict window)`
      : `after ${retries + 1} checkout attempts`;
    throw new GeminiCredentialPoolBusyError(`shared credential lease still busy ${bound}`, {
      cause: lastError,
    });
  }
  throw lastError;
}

async function checkoutGeminiCredentialFromBroker(options = {}) {
  const prior = geminiCredentialCheckoutQueue.catch(() => {});
  let release;
  geminiCredentialCheckoutQueue = new Promise((resolve) => {
    release = resolve;
  });
  await prior;
  try {
    return await checkoutGeminiCredentialFromBrokerSerialized(options);
  } finally {
    release();
  }
}

function resetGeminiCredentialCheckoutQueueForTest() {
  geminiCredentialCheckoutQueue = Promise.resolve();
}

async function releaseGeminiCredentialCheckout({
  checkout,
  quotaSignal = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  readFileImpl = readFileSync,
  timeoutMs = loadAwareTimeoutMs(GEMINI_CQP_CHECKOUT_TIMEOUT_MS),
  log = console,
} = {}) {
  if (!checkout?.checkoutId || typeof fetchImpl !== 'function') return;
  const { brokerUrl } = resolveCqpBrokerConfig(env);
  const secret = readCqpBrokerSecret({ env, readFileImpl });
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  const url = quotaSignal && checkout.quotaUrl
    ? checkout.quotaUrl
    : checkout.releaseUrl || `${brokerUrl}/checkout/release`;
  const payload = {
    provider: 'gemini',
    lease_id: checkout.checkoutId,
    credential_id: checkout.credentialId,
    kind: quotaSignal ? 'quota_exhausted' : 'release',
    window: 'weekly',
    reset_at: env.CQP_GEMINI_QUOTA_RESET_AT || nextWeeklyQuotaResetIso(),
  };
  if (!quotaSignal) {
    payload.unit = 'requests';
    const requestLimit = quotaLimitFromEnv(env.CQP_GEMINI_QUOTA_LIMIT_REQUESTS, 1000);
    if (requestLimit >= 0) {
      payload.limit = requestLimit;
    }
  }
  try {
    await fetchWithTimeout(fetchImpl, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }, timeoutMs);
  } catch (err) {
    log.warn?.(`[reviewWithGemini] WARN: failed to release Gemini credential checkout ${checkout.checkoutId}: ${err.message}`);
  }
}

function nextWeeklyQuotaResetIso(nowMs = Date.now()) {
  const now = new Date(nowMs);
  const reset = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0,
    0,
    0,
    0
  ));
  const daysUntilMonday = (8 - reset.getUTCDay()) % 7 || 7;
  reset.setUTCDate(reset.getUTCDate() + daysUntilMonday);
  return reset.toISOString();
}

function quotaLimitFromEnv(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function geminiSpendReportsForUsage(tokenUsage, env = process.env) {
  const reports = [{
    unit: 'requests',
    amount: 1,
    window: 'weekly',
    limit: quotaLimitFromEnv(env.CQP_GEMINI_QUOTA_LIMIT_REQUESTS, 1000),
    reset_at: env.CQP_GEMINI_QUOTA_RESET_AT || nextWeeklyQuotaResetIso(),
  }];
  const totalTokens = Number(tokenUsage?.total);
  if (Number.isFinite(totalTokens) && totalTokens > 0) {
    reports.push({
      unit: 'tokens',
      amount: Math.trunc(totalTokens),
      window: 'weekly',
      limit: quotaLimitFromEnv(env.CQP_GEMINI_QUOTA_LIMIT_TOKENS, 1_000_000),
      reset_at: env.CQP_GEMINI_QUOTA_RESET_AT || nextWeeklyQuotaResetIso(),
    });
  }
  return reports.filter((report) => Number.isFinite(report.limit) && report.limit >= 0);
}

async function reportGeminiCredentialSpend({
  checkout,
  tokenUsage = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  readFileImpl = readFileSync,
  timeoutMs = loadAwareTimeoutMs(GEMINI_CQP_CHECKOUT_TIMEOUT_MS),
  log = console,
} = {}) {
  if (!checkout?.credentialId || typeof fetchImpl !== 'function') return;
  const { brokerUrl } = resolveCqpBrokerConfig(env);
  const secret = readCqpBrokerSecret({ env, readFileImpl });
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  for (const report of geminiSpendReportsForUsage(tokenUsage, env)) {
    try {
      await fetchWithTimeout(fetchImpl, `${brokerUrl}/quota/report`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          provider: 'gemini',
          credential_id: checkout.credentialId,
          kind: 'spend',
          ...report,
        }),
      }, timeoutMs);
    } catch (err) {
      log.warn?.(`[reviewWithGemini] WARN: failed to report Gemini credential spend ${checkout.credentialId}: ${err.message}`);
    }
  }
}

function materializeGeminiCheckoutSession({
  checkout,
  env = process.env,
  sessionParent = resolveGeminiReviewerSessionParent(env),
  mkdirSyncImpl = mkdirSync,
  writeFileSyncImpl = writeFileSync,
  chmodSyncImpl = chmodSync,
  rmSyncImpl = rmSync,
} = {}) {
  const sessionDir = createGeminiReviewerSessionDir({
    env,
    sessionParent,
    mkdirSyncImpl,
    writeFileSyncImpl,
    chmodSyncImpl,
    rmSyncImpl,
  });
  const credsPath = join(sessionDir, 'oauth_creds.json');
  try {
    writeFileSyncImpl(credsPath, `${JSON.stringify(checkout.oauthCreds, null, 2)}\n`, { mode: 0o600 });
    chmodSyncImpl(credsPath, 0o600);
  } catch (err) {
    // Roll back the freshly created session dir: the caller only learns the
    // dir path via the return value, so a write failure would otherwise orphan it.
    rmSyncImpl(sessionDir, { recursive: true, force: true });
    throw err;
  }
  return {
    sessionDir,
    credsPath,
    env: {
      ...env,
      GEMINI_HOME: sessionDir,
      GEMINI_OAUTH_CREDS_PATH: credsPath,
    },
    cleanup() {
      rmSyncImpl(sessionDir, { recursive: true, force: true });
    },
  };
}

// Release the checkout on a TERMINATING SIGNAL, not just on the `finally` path.
//
// `finally` does not run when the process is signalled, and the watcher DOES
// signal reviewer process groups (stale-claim sweep, reviewer-pool eviction).
// With a single-credential pool, one signalled reviewer strands every other
// review until the lease TTL expires. SIGKILL is still unstoppable — that is
// what the shortened TTL bounds — but SIGTERM/SIGINT are catchable and are the
// signals the watcher actually sends first.
//
// Registered once, idempotent, and deliberately best-effort: a failed release
// here must never change the exit code or mask the original termination.
const GEMINI_SIGNAL_RELEASE_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
const GEMINI_SIGNAL_RELEASE_GRACE_MS = 1000;
const activeGeminiSignalCheckouts = new Map();
const activeAgyControllers = new Set();
let geminiTerminationPending = false;
const geminiSignalReleaseHandlers = new Map();
let geminiSignalReleaseReleaseImpl = releaseGeminiCredentialCheckout;
let geminiSignalReleaseSleepImpl = sleep;
let geminiSignalReleaseKillImpl = (pid, signal) => process.kill(pid, signal);

function geminiSignalCheckoutKey(checkout) {
  return checkout?.checkoutId || checkout?.credentialId || checkout?.lockDir || null;
}

function armGeminiCheckoutSignalRelease() {
  for (const signal of GEMINI_SIGNAL_RELEASE_SIGNALS) {
    if (geminiSignalReleaseHandlers.has(signal)) continue;
    const handler = () => {
      void releaseActiveGeminiCheckoutsForSignal(signal);
    };
    geminiSignalReleaseHandlers.set(signal, handler);
    process.on(signal, handler);
  }
}

function disarmGeminiCheckoutSignalRelease() {
  if (activeGeminiSignalCheckouts.size > 0 || activeAgyControllers.size > 0) return;
  for (const [signal, handler] of geminiSignalReleaseHandlers.entries()) {
    process.removeListener(signal, handler);
    geminiSignalReleaseHandlers.delete(signal);
  }
}

function trackGeminiCheckoutForSignalRelease(checkout, { env = process.env, log = console } = {}) {
  const key = geminiSignalCheckoutKey(checkout);
  if (!key) return () => {};
  armGeminiCheckoutSignalRelease();
  activeGeminiSignalCheckouts.set(key, { checkout, env, log });
  return () => {
    activeGeminiSignalCheckouts.delete(key);
    disarmGeminiCheckoutSignalRelease();
  };
}

function trackGeminiFallbackLockForSignalRelease(fallbackLock, { log = console } = {}) {
  const key = geminiSignalCheckoutKey(fallbackLock);
  if (!key || typeof fallbackLock?.release !== 'function') return () => {};
  armGeminiCheckoutSignalRelease();
  activeGeminiSignalCheckouts.set(key, {
    checkout: fallbackLock,
    log,
    releaseImpl: async ({ checkout }) => {
      checkout.release();
    },
    releaseLabel: 'Gemini fallback lock',
  });
  return () => {
    activeGeminiSignalCheckouts.delete(key);
    disarmGeminiCheckoutSignalRelease();
  };
}

async function releaseActiveGeminiCheckoutsForSignal(signal, { log = console } = {}) {
  geminiTerminationPending = true;
  // agy is detached from reviewer.mjs. Forward termination before releasing
  // any credential. Added-user children still require the survivor drain:
  // none of the sanctioned pinned helpers exposes a stop operation.
  for (const controller of activeAgyControllers) controller.abort(new Error(`review aborted by ${signal}`));
  const entries = [...activeGeminiSignalCheckouts.entries()];
  const releases = entries.map(async ([key, state]) => {
    const stateLog = state.log || log;
    const releaseLabel = state.releaseLabel || 'Gemini checkout';
    try {
      const releaseImpl = state.releaseImpl || geminiSignalReleaseReleaseImpl;
      await releaseImpl({
        checkout: state.checkout,
        quotaSignal: false,
        env: state.env || process.env,
        log: stateLog,
        signal,
      });
      stateLog.warn?.(
        `[reviewWithGemini] ${signal} received; released ${releaseLabel} `
        + `${state.checkout.checkoutId || '(unknown)'} before exit`,
      );
    } catch {
      // Never let cleanup failure alter termination behavior.
    } finally {
      activeGeminiSignalCheckouts.delete(key);
    }
  });

  try {
    await Promise.race([
      Promise.allSettled(releases),
      geminiSignalReleaseSleepImpl(GEMINI_SIGNAL_RELEASE_GRACE_MS),
    ]);
  } finally {
    const handler = geminiSignalReleaseHandlers.get(signal);
    if (handler) {
      process.removeListener(signal, handler);
      geminiSignalReleaseHandlers.delete(signal);
    }
    disarmGeminiCheckoutSignalRelease();
    geminiSignalReleaseKillImpl(process.pid, signal);
  }
}

function resetGeminiSignalReleaseForTest() {
  for (const [signal, handler] of geminiSignalReleaseHandlers.entries()) {
    process.removeListener(signal, handler);
  }
  geminiSignalReleaseHandlers.clear();
  activeGeminiSignalCheckouts.clear();
  activeAgyControllers.clear();
  geminiTerminationPending = false;
  geminiSignalReleaseReleaseImpl = releaseGeminiCredentialCheckout;
  geminiSignalReleaseSleepImpl = sleep;
  geminiSignalReleaseKillImpl = (pid, signal) => process.kill(pid, signal);
}

function configureGeminiSignalReleaseForTest({
  releaseImpl = releaseGeminiCredentialCheckout,
  sleepImpl = sleep,
  killImpl = (pid, signal) => process.kill(pid, signal),
} = {}) {
  geminiSignalReleaseReleaseImpl = releaseImpl;
  geminiSignalReleaseSleepImpl = sleepImpl;
  geminiSignalReleaseKillImpl = killImpl;
}

async function cleanupGeminiAntigravityResources({
  checkout,
  checkoutSession,
  fallbackLock,
  quotaSignal = false,
  env = process.env,
  log = console,
  releaseGeminiCredentialCheckoutImpl = releaseGeminiCredentialCheckout,
}) {
  try {
    await releaseGeminiCredentialCheckoutImpl({
      checkout,
      quotaSignal,
      env,
      log,
    });
  } catch (err) {
    log.warn?.(`[reviewWithGemini] WARN: failed to release Gemini credential checkout ${checkout?.checkoutId || 'unknown'}: ${err.message}`);
  } finally {
    try {
      checkoutSession?.cleanup();
    } finally {
      fallbackLock?.release();
    }
  }
}

async function acquireGeminiFallbackLock({
  env = process.env,
  waitMs = loadAwareTimeoutMs(GEMINI_CQP_FALLBACK_LOCK_WAIT_MS, { maxMs: Infinity }),
  sleepImpl = sleep,
  writeFileSyncImpl = writeFileSync,
  readFileSyncImpl = readFileSync,
  statSyncImpl = statSync,
  rmSyncImpl = rmSync,
  mkdirSyncImpl = mkdirSync,
  chmodSyncImpl = chmodSync,
  isProcessAliveImpl = isProcessAlive,
  log = console,
} = {}) {
  const parent = resolveGeminiReviewerSessionParent(env);
  mkdirSyncImpl(parent, { recursive: true, mode: 0o700 });
  maybeChmodOwnedPath(parent, 0o700, { chmodSyncImpl, log });
  const lockDir = join(parent, 'legacy-fallback.lock');
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSyncImpl(lockDir, { mode: 0o700 });
      try {
        writeFileSyncImpl(join(lockDir, 'owner.json'), `${JSON.stringify({
          pid: process.pid,
          hostname: currentGeminiReviewerHostname(),
          acquiredAt: new Date().toISOString(),
        })}\n`, { mode: 0o600 });
      } catch (err) {
        rmSyncImpl(lockDir, { recursive: true, force: true });
        throw err;
      }
      return {
        lockDir,
        release() {
          rmSyncImpl(lockDir, { recursive: true, force: true });
        },
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const owner = JSON.parse(readFileSyncImpl(join(lockDir, 'owner.json'), 'utf8'));
        const ownerPid = Number(owner?.pid);
        const ownerHostname = normalizeGeminiReviewerHostname(owner?.hostname);
        if (
          ownerHostname
          && ownerHostname === currentGeminiReviewerHostname()
          && Number.isSafeInteger(ownerPid)
          && ownerPid > 0
          && !isProcessAliveImpl(ownerPid)
        ) {
          rmSyncImpl(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        try {
          if (Date.now() - statSyncImpl(lockDir).mtimeMs >= 5_000) {
            rmSyncImpl(lockDir, { recursive: true, force: true });
            continue;
          }
        } catch {
          // A concurrent owner may have completed or removed the lock.
        }
      }
      if (Date.now() >= deadline) {
        throw new GeminiCredentialPoolUnavailableError('legacy fallback lock wait timed out');
      }
      await sleepImpl(100);
    }
  }
}

function looksLikeGeminiQuotaError(err, stdout = '', stderr = '') {
  const text = `${err?.message || ''}\n${err?.stdout || ''}\n${err?.stderr || ''}\n${stdout || ''}\n${stderr || ''}`.toLowerCase();
  return /\b429\b/.test(text)
    || /resource[_ -]?exhausted/.test(text)
    || /quota/.test(text)
    || /rate limit/.test(text);
}

function resolveReviewerMetadata(reviewerModel) {
  const key = String(reviewerModel || '').trim().toLowerCase();
  return REVIEWER_METADATA_BY_MODEL[key] || REVIEWER_METADATA_BY_MODEL.codex;
}

/**
 * Build the headless Gemini argv. The actual prompt, diff, and extra context
 * still travel over stdin; `--prompt ''` only switches the Gemini CLI out of
 * interactive mode so stdin is consumed as headless prompt content.
 */
function buildGeminiReviewArgs({ model }) {
  return ['-m', model, '-o', 'json', '--prompt', ''];
}

function formatAgyPrintTimeout(timeoutMs) {
  const ms = Math.max(1_000, Math.floor(Number(timeoutMs) || 0));
  const seconds = Math.max(1, Math.floor(ms / 1000));
  return `${seconds}s`;
}

// agy's `--print` is a VALUE-taking flag (it consumes the next token as the
// prompt body), NOT a boolean. The previous form
//   ['--print', '--print-timeout', <T>, '-m', <model>]
// with the prompt on stdin caused `--print` to swallow `--print-timeout`'s
// value and left `-m`/`--model` unbound, so agy logged `model=""` and fell
// back to the persisted default ("Gemini 3.5 Flash (High)") — the reviewer
// silently ran Flash regardless of config.
//
// The verified-working form binds the model and delivers the prompt as the
// `--print` ARGUMENT:
//   ['--model', <token>, '--print-timeout', <T>, '--sandbox', '--add-dir', <cwd>, '--dangerously-skip-permissions', '--print', <prompt>]
// Every flag with its own value sits BEFORE `--print` so `--print` consumes
// the prompt (the last argv element) as its value.
function buildAgyReviewArgs({
  model,
  prompt,
  printTimeoutMs = resolveAgyPrintTimeoutMs(),
  workspaceDir = null,
  streamJson = true,
}) {
  const args = [
    '--model', model,
    ...(streamJson ? ['--output-format', 'stream-json'] : []),
    '--print-timeout', formatAgyPrintTimeout(printTimeoutMs),
    '--sandbox',
  ];
  if (workspaceDir) {
    args.push('--add-dir', workspaceDir);
  }
  args.push(
    '--dangerously-skip-permissions',
    '--print', String(prompt ?? ''),
  );
  return args;
}

// Antigravity `agy --print <prompt>` carries the full review prompt on argv so
// `--model` remains bound. The observed agy argv budget from #3074/#3122/#3124
// is 262144 bytes; do not revert oversized prompts to stdin because stdin
// unbinds `--model` and silently runs the persisted default model.
const DEFAULT_AGY_ARGV_MAX_BYTES = 262_144;

function resolveAgyArgvMaxBytes(env = process.env) {
  const raw = env.ADVERSARIAL_REVIEW_AGY_ARGV_MAX_BYTES || env.AGY_ARGV_MAX_BYTES;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_AGY_ARGV_MAX_BYTES;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_AGY_ARGV_MAX_BYTES;
}

const AGY_ARGV_MAX_BYTES = resolveAgyArgvMaxBytes();

function agyPromptBytes(prompt) {
  return Buffer.byteLength(String(prompt ?? ''), 'utf8');
}

function assertAgyPromptFitsArgv(prompt, { maxBytes = resolveAgyArgvMaxBytes() } = {}) {
  const bytes = Buffer.byteLength(String(prompt ?? ''), 'utf8');
  if (bytes > maxBytes) {
    throw new Error(
      `Antigravity agy review prompt is ${bytes} bytes, exceeding the ${maxBytes}-byte argv budget. `
      + 'agy requires the prompt on argv to bind --model; refusing rather than reverting to the '
      + 'stdin form (which unbinds the model and silently runs the persisted default).',
    );
  }
  return bytes;
}

function hasAgyErrorSentinel(output) {
  const text = String(output ?? '');
  return /^Error:\s+timed out waiting for response\s*$/im.test(text)
    || /^Error:\s+/m.test(text)
    || /^panic:\s+/im.test(text)
    || /^fatal:\s+/im.test(text)
    || /\bagy(?:\s+\w+)*\s+failed\b/i.test(text);
}

function candidateAgyReviewBlocks(rawOutput) {
  const text = normalizeWhitespace(rawOutput);
  if (!text) return [];

  const reviewStarts = [];
  const reviewPattern = /^##\s+Adversarial Review\b.*$/gm;
  for (let match; (match = reviewPattern.exec(text));) {
    reviewStarts.push(match.index);
  }
  if (reviewStarts.length > 0) {
    return reviewStarts.map((start, index) => {
      const end = reviewStarts[index + 1] ?? text.length;
      return text.slice(start, end).trim();
    }).filter(Boolean);
  }

  const firstHeading = text.match(/^##\s+/m);
  return firstHeading ? [text.slice(firstHeading.index).trim()] : [];
}

function normalizeAgyReviewBlock(block) {
  return normalizeWhitespace(block)
    .replace(/^##\s+Verdict\s*:\s*(.+?)\s*$/gim, '## Verdict\n$1')
    .trim();
}

function sanitizeAgyReviewOutput(rawOutput) {
  const text = normalizeWhitespace(rawOutput);
  if (!text) {
    throw new Error('Antigravity agy returned empty output');
  }

  const candidates = candidateAgyReviewBlocks(text);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = normalizeAgyReviewBlock(candidates[index]);
    const verdict = normalizeReviewVerdict(extractReviewVerdict(candidate));
    if (verdict && verdict !== 'unknown') {
      return candidate;
    }
  }

  const modelUnavailable = parseReviewerModelUnavailable(text);
  if (modelUnavailable) {
    throw Object.assign(new Error(`Antigravity agy model unavailable: ${text}`), {
      failureClass: 'reviewer-model-unavailable', failureDetail: modelUnavailable, stderr: text,
    });
  }

  if (hasAgyErrorSentinel(text)) {
    throw new Error(`Antigravity agy returned error output instead of a review: ${previewText(text, 400)}`);
  }

  throw new Error(`Antigravity agy returned output without a parseable review verdict: ${previewText(text, 400)}`);
}

function isRetryableGeminiSubprocessError(err) {
  if (isReviewerStall(err)) return false;
  const detail = buildGhErrorDetail(err);
  if (parseReviewerModelUnavailable(detail)) return false;
  return /\b(etimedout|econnreset|econnrefused|ehostunreach|eai_again|enotfound|epipe|eagain|eio|tls)\b/.test(detail)
    || detail.includes('timeout')
    || detail.includes('timed out')
    || detail.includes('temporary failure')
    || detail.includes('temporarily unavailable')
    || detail.includes('socket hang up')
    || detail.includes('network')
    || detail.includes('connection reset')
    || detail.includes('connection refused')
    || detail.includes('service unavailable')
    || detail.includes('503')
    || detail.includes('504')
    || detail.includes('429')
    || detail.includes('rate limit');
}

function isRetryableCurlWakeError(err) {
  const curlTransientExitCodes = new Set([5, 6, 7, 22, 28, 35, 52, 55, 56]);
  return curlTransientExitCodes.has(Number(err?.code))
    || err?.killed === true
    || err?.signal === 'SIGTERM'
    || isRetryableGeminiSubprocessError(err);
}

async function execFileWithTransientRetry(command, args, {
  execFileImpl = execFileAsync,
  retryDelaysMs = WAKE_HOOK_RETRY_DELAYS_MS,
  sleepImpl = sleep,
  isRetryable = isRetryableCurlWakeError,
  timeout,
} = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      return await execFileImpl(command, args, { timeout });
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt >= retryDelaysMs.length) throw err;
      await sleepImpl(retryDelaysMs[attempt]);
    }
  }
  throw lastErr;
}

async function withGeminiSubprocessRetry(operation, {
  retryDelaysMs = REVIEW_POST_RETRY_DELAYS_MS,
  sleepImpl = sleep,
  log = console,
  isRetryableError = isRetryableGeminiSubprocessError,
  signal,
} = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      signal?.throwIfAborted();
      return await operation();
    } catch (err) {
      lastErr = err;
      signal?.throwIfAborted();
      if (err?.aborted || !isRetryableError(err) || attempt >= retryDelaysMs.length) {
        throw err;
      }
      log.warn?.(
        `[reviewWithGemini] transient Gemini subprocess failure on attempt ${attempt + 1}/${retryDelaysMs.length + 1}; retrying: ${err?.message || err}`
      );
      await sleepImpl(retryDelaysMs[attempt]);
    }
  }
  throw lastErr;
}

function resolveGeminiRuntimeForReview(resolveGeminiRuntimeImpl, log = console) {
  try {
    return resolveGeminiRuntimeImpl();
  } catch (err) {
    if (err?.name === 'AgentOSConfigError' && err?.key === 'reviewer.gemini.runtime') {
      log.warn?.(`[reviewWithGemini] invalid reviewer.gemini.runtime; falling back to cli until AGR-04 boot validation owns this key: ${err.message}`);
      return 'cli';
    }
    throw err;
  }
}

async function captureAgyReviewUsage({ stdout, model, env, identity }) {
  let requestCounts = null;
  const conversationId = agyStreamEvidence(stdout).conversationId;
  if (identity && /^[A-Za-z0-9][A-Za-z0-9_-]{0,94}$/u.test(conversationId || '')) {
    try {
      const pinned = buildPinnedCommand({
        user: identity.user, command: 'agy-reviewer-workspace-helper',
        args: ['usage', conversationId],
      });
      const captured = await execFileAsync(pinned.command, pinned.args, {
        env: { ...PINNED_COMMAND_ENV }, timeout: 10_000, maxBuffer: 64 * 1024,
      });
      requestCounts = JSON.parse(captured.stdout);
    } catch { /* An older helper or absent transcript retains the fallback. */ }
  }
  return readAgyUsage({ stdout, model, env, requestCounts });
}

async function spawnGeminiReview({
  geminiCli = null,
  prompt,
  model = resolveGeminiReviewerModel(),
  env,
  cwd = process.cwd(),
  timeout = resolveReviewerTimeoutMs(env),
  signal,
  maxBuffer = 10 * 1024 * 1024,
  spawnWithInputImpl = spawnWithInput,
}) {
  geminiCli ||= await resolveReviewCliPathAsync('gemini', env || process.env);
  // Prompt content is delivered on stdin only — see buildGeminiReviewArgs.
  return spawnWithInputImpl(
    geminiCli,
    buildGeminiReviewArgs({ model }),
    {
      env,
      cwd,
      input: prompt,
      timeout,
      ...reviewerStallOptions(timeout, { model, runtime: 'gemini' }, { env, progressOnStdoutOnly: false }),
      signal,
      maxBuffer,
    },
  );
}

async function spawnAgyReview({
  agyCli = null,
  prompt,
  model = resolveGeminiAntigravityModel(),
  env,
  cwd = process.cwd(),
  timeout = resolveReviewerTimeoutMs(env),
  signal,
  printTimeoutMs = resolveAgyPrintTimeoutMs(env),
  maxBuffer = 10 * 1024 * 1024,
  spawnWithInputImpl = spawnWithInput,
  // CCX-08: an added reviewer identity `{ user, workspaceDir, cwd }`. agy then
  // runs as that user through sudo and the root-owned pinned command, against
  // the user's scratch copy; model and timeout cross sudo only as these pinned
  // args, everything else comes from the root-owned settings file.
  identity = null,
}) {
  if (!identity) agyCli ||= await resolveReviewCliPathAsync('agy', env || process.env);
  const effectiveTimeout = resolveAgyReviewerSubprocessTimeoutMs(env, {
    reviewerTimeoutMs: timeout,
    printTimeoutMs,
  });
  // The prompt MUST travel on argv (as the `--print` value) so `--model`
  // binds. Refuse if it would blow the argv budget rather than silently
  // reverting to stdin (which unbinds the model — the bug this fixes).
  assertAgyPromptFitsArgv(prompt, { maxBytes: resolveAgyArgvMaxBytes(env) });
  const argsFor = (streamJson) => buildAgyReviewArgs({
    model, prompt, printTimeoutMs, workspaceDir: identity ? identity.workspaceDir : cwd, streamJson,
  });
  if (geminiTerminationPending) throw new Error('review termination in progress');
  const controller = new AbortController();
  const childSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  childSignal.throwIfAborted();
  activeAgyControllers.add(controller);
  armGeminiCheckoutSignalRelease();
  try {
    const deadline = Date.now() + effectiveTimeout;
    const run = async (streamJson) => {
      childSignal.throwIfAborted();
      const remainingMs = streamJson ? effectiveTimeout : deadline - Date.now();
      if (remainingMs <= 0) throw new Error('Antigravity agy subprocess timeout');
      const agyArgs = argsFor(streamJson);
      if (identity) {
        return spawnAgyIdentityReview({ identity, model, agyArgs, timeout: remainingMs, signal: childSignal, maxBuffer, spawnWithInputImpl, env, streamJson });
      }
      return spawnWithInputImpl(
        agyCli,
        agyArgs,
        {
          env,
          cwd,
          // Prompt is delivered on argv (see buildAgyReviewArgs); stdin is closed.
          input: '',
          timeout: remainingMs,
          ...reviewerStallOptions(remainingMs, { model, runtime: 'antigravity' }, { env, progressOnStdoutOnly: streamJson }),
          signal: childSignal,
          killGraceMs: 0,
          maxBuffer,
          // agy leaves a long-lived language-server child holding our stdout/stderr
          // pipes; without this the capture never sees EOF and every review stalls
          // until the progress/wall timeout SIGKILLs it. `reapGroupOnExit`
          // treats main-process exit as authoritative and reaps descendants.
          reapGroupOnExit: true,
        },
      );
    };
    try {
      return await run(true);
    } catch (err) {
      if (isReviewerStall(err)) throw err;
      const diagnostic = `${err.message || ''}\n${err.stdout || ''}\n${err.stderr || ''}`;
      // Only a parser rejection of this optional telemetry flag authorizes
      // replay. Auth, model, review and transport failures retain their routing.
      if (!/(?:unknown|unrecognized|unsupported|unexpected|invalid)\s+(?:option|flag|argument)[^\n]*--output-format/iu.test(diagnostic)) throw err;
      return await run(false);
    }
  } finally {
    activeAgyControllers.delete(controller);
    disarmGeminiCheckoutSignalRelease();
  }
}

// Settle on the next timer turn after a kill attempt. The pool observes actual
// survivor exit; capture must not hold its bookkeeping lease for a drain timer.
// Zero disables the capture's settle deadline, so use the minimum positive tick.
const AGY_IDENTITY_SETTLE_AFTER_KILL_MS = 1;
// The added-identity path runs agy through sudo, which forwards SIGTERM to its
// child but cannot forward SIGKILL, so SIGKILL waits this long after SIGTERM.
const AGY_IDENTITY_KILL_GRACE_MS = 2_000;

function readCapturedFile(path, maxBytes) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const length = Math.min(size, Math.max(0, Math.floor(maxBytes)));
    const bytes = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = readSync(fd, bytes, offset, length - offset, size - length + offset);
      if (read === 0) break;
      offset += read;
    }
    return bytes.subarray(0, offset).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// CCX-08: agy as an added identity runs as another OS user behind sudo. The
// HQ owner cannot signal that user's processes, so the exit reap and the
// timeout kill never reach agy's language server (or, on a timeout, agy). A
// descendant holding an inherited stdout pipe would then keep the capture from
// ever closing. agy's output therefore goes to HQ-owner files it writes through
// the inherited descriptors: 'close' follows sudo's exit whatever survives it,
// and `settleAfterKillMs` settles even if sudo itself outlives the kill. What
// survives is the watcher's to handle: the identity is not leased again while
// any process still runs as that user.
async function spawnAgyIdentityReview({ identity, model, agyArgs, timeout, signal, maxBuffer, spawnWithInputImpl, env, streamJson }) {
  const printIndex = agyArgs.indexOf('--print');
  const prompt = agyArgs[printIndex + 1];
  const safeArgs = [...agyArgs];
  safeArgs[printIndex + 1] = '__AGY_PROMPT_STDIN__';
  const pinned = buildPinnedCommand({ user: identity.user, command: AGY_REVIEWER_PINNED_AGY, args: ['--prompt-stdin', ...safeArgs] });
  const outputDir = mkdtempSync(join(tmpdir(), 'agy-identity-output-'));
  const stdoutPath = join(outputDir, 'stdout');
  const stderrPath = join(outputDir, 'stderr');
  const captured = () => ({
    stdout: readCapturedFile(stdoutPath, maxBuffer),
    stderr: readCapturedFile(stderrPath, maxBuffer),
  });
  try {
    const result = await spawnWithInputImpl(pinned.command, pinned.args, {
      env: { ...PINNED_COMMAND_ENV },
      cwd: identity.cwd,
      input: prompt,
      timeout,
      signal,
      maxBuffer,
      reapGroupOnExit: true,
      stdoutPath,
      stderrPath,
      settleAfterKillMs: AGY_IDENTITY_SETTLE_AFTER_KILL_MS,
      ...reviewerStallOptions(timeout, { model, runtime: 'antigravity', identity: identity.user }, { env, progressOnStdoutOnly: streamJson }),
      // sudo relays SIGTERM to the pinned agy command but cannot relay SIGKILL;
      // give it a moment to forward the TERM before the group is killed.
      killGraceMs: AGY_IDENTITY_KILL_GRACE_MS,
    });
    return { ...result, ...captured() };
  } catch (err) {
    if (err && typeof err === 'object') Object.assign(err, captured());
    throw err;
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

/**
 * Run adversarial review using the native Gemini CLI (OAuth only).
 * GEMINI_API_KEY / GOOGLE_API_KEY are scrubbed from the env so Gemini uses
 * its stored OAuth credentials only. The prompt is fed over stdin (never
 * argv). Structured JSON output carries the review and per-model usage.
 */
async function reviewWithGemini(diff, extraContext = '', {
  promptStage = 'first', reviewKind = selectReviewerRubric(diff),
  reviewerSubprocessCwd = process.cwd(),
  assertOAuthImpl = assertGeminiOAuth,
  spawnGeminiReviewImpl = spawnGeminiReview,
  assertAgyAuthImpl = assertAgyReviewerAuth,
  spawnAgyReviewImpl = spawnAgyReview,
  resolveGeminiRuntimeImpl = resolveGeminiRuntime,
  checkoutGeminiCredentialImpl = checkoutGeminiCredentialFromBroker,
  releaseGeminiCredentialCheckoutImpl = releaseGeminiCredentialCheckout,
  materializeGeminiCheckoutSessionImpl = materializeGeminiCheckoutSession,
  purgeStaleGeminiReviewerSessionDirsImpl = purgeStaleGeminiReviewerSessionDirs,
  acquireGeminiFallbackLockImpl = acquireGeminiFallbackLock,
  retryDelaysMs = REVIEW_POST_RETRY_DELAYS_MS,
  sleepImpl = sleep,
  log = console,
  promptOverride = null,
  signal,
  timeoutMs = null,
  // CCX-08: the added reviewer identity this review leased (`{ user, reviewId }`),
  // null for the HQ owner. Defaults to what the watcher put in the child env.
  agyIdentity = undefined,
  prepareAgyIdentityReviewImpl = prepareAgyIdentityReview,
  finishAgyIdentityReviewImpl = finishAgyIdentityReview,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  mes = null,
} = {}) {
  await ensureWorkerRegistryReadyImpl();
  resolveReviewerExecution('gemini', { log });
  const runtime = resolveGeminiRuntimeForReview(resolveGeminiRuntimeImpl, log);
  if (runtime !== 'cli' && runtime !== 'antigravity') {
    throw new Error(`Unsupported Gemini runtime: ${runtime}`);
  }
  // An added identity brings its own HOME/keychain through sudo: no broker
  // checkout, no HQ-owner auth probe (the watcher's readiness pass covers it).
  const addedIdentity = runtime === 'antigravity'
    ? (agyIdentity === undefined ? resolveAgyReviewIdentityFromEnv(process.env) : agyIdentity)
    : null;
  let promptProvenance = {};
  let identityRun = null;

  // Strip API keys (incl. GEMINI_API_KEY / GOOGLE_API_KEY) before any Gemini
  // subprocess probe or review spawn so the runtime exercises OAuth only.
  const { env } = scrubOAuthFallbackEnv({
    ...process.env,
    HOME: resolveHomeDir() ?? undefined,
  });
  let reviewEnv = env;
  let checkout = null;
  let checkoutSession = null;
  let untrackSignalCheckout = null;
  let untrackSignalFallbackLock = null;
  let fallbackLock = null;
  let quotaSignal = false;
  let spendReported = false;
  let stalled = false;
  signal?.throwIfAborted();
  console.error('[reviewWithGemini] asserting OAuth...');
  if (runtime === 'antigravity' && !addedIdentity) {
    if (!geminiReviewerSessionPreflightDone) {
      geminiReviewerSessionPreflightDone = true;
      purgeStaleGeminiReviewerSessionDirsImpl({ env });
    }
    try {
      checkout = await checkoutGeminiCredentialImpl({ env });
      // Arm signal-release as soon as we HOLD the lease, so a SIGTERM between
      // here and the `finally` cannot strand the single-credential pool.
      untrackSignalCheckout = trackGeminiCheckoutForSignalRelease(checkout, { env, log });
      checkoutSession = materializeGeminiCheckoutSessionImpl({ checkout, env });
      reviewEnv = checkoutSession.env;
    } catch (err) {
      if (checkout) {
        try {
          await cleanupGeminiAntigravityResources({
            checkout,
            checkoutSession,
            fallbackLock,
            quotaSignal: false,
            env,
            log,
            releaseGeminiCredentialCheckoutImpl,
          });
        } finally {
          untrackSignalCheckout?.();
          untrackSignalFallbackLock?.();
          checkout = null;
          checkoutSession = null;
          untrackSignalCheckout = null;
          untrackSignalFallbackLock = null;
          fallbackLock = null;
        }
        throw err;
      }
      if (err?.isGeminiCredentialPoolNoCredit || err?.isGeminiCredentialPoolBusy) {
        throw err;
      }
      if (!err?.isGeminiCredentialPoolUnavailable) {
        throw err;
      }
      log.warn?.(`[reviewWithGemini] WARN: ${err.message}; using serialized legacy Gemini credential fallback`);
      fallbackLock = await acquireGeminiFallbackLockImpl({ env, sleepImpl });
      untrackSignalFallbackLock = trackGeminiFallbackLockForSignalRelease(fallbackLock, { log });
      reviewEnv = env;
    }
  }

  const callTimeoutMs = Math.min(resolveReviewerAbsoluteCeilingMs(reviewEnv), timeoutMs ?? (runtime === 'antigravity'
    ? resolveAgyReviewerSubprocessTimeoutMs(reviewEnv) : resolveReviewerTimeoutMs(reviewEnv)));
  const callController = new AbortController();
  const callTimeoutError = Object.assign(new Error(`Command timed out after ${callTimeoutMs}ms`), { timedOut: true });
  const callTimer = setTimeout(() => callController.abort(callTimeoutError), callTimeoutMs);
  signal = signal ? AbortSignal.any([signal, callController.signal]) : callController.signal;
  let stdout = '';
  let stderr = '';
  let agyMeasuredUsage = null;
  let selectedModel = null;
  let selectedModelSource = null;
  let subprocessStarted = false;
  try {
    reviewEnv = withReviewerSubprocessCwdEnv(reviewEnv, reviewerSubprocessCwd);
    const runtimeCli = addedIdentity ? null : await resolveReviewCliPathAsync(
      runtime === 'antigravity' ? 'agy' : 'gemini', reviewEnv);
    if (addedIdentity) {
      identityRun = { user: addedIdentity.user, reviewId: addedIdentity.reviewId, cwd: null, workspaceDir: null };
      await prepareAgyIdentityReviewImpl(identityRun, { sourceDir: reviewerSubprocessCwd });
      console.error(`[reviewWithGemini] agy identity=${identityRun.user} review=${identityRun.reviewId} scratch=${identityRun.workspaceDir}`);
    } else if (runtime === 'antigravity') {
      await assertAgyAuthImpl({ agyCli: runtimeCli, env: reviewEnv });
    } else {
      await assertOAuthImpl(reviewEnv, runtimeCli);
    }
    console.error('[reviewWithGemini] OAuth OK');

    const prompt = promptOverride ?? buildReviewerPrompt({
      promptPrefix: withSnapshotBoundaryPrompt(runtime === 'antigravity'
        ? buildAgyReviewerPromptPrefix({ stage: promptStage, reviewKind })
        : buildReviewerPromptPrefix({ stage: promptStage, reviewKind })),
      extraContext,
      diff,
    });
    promptProvenance = reviewerPromptProvenance(prompt, { reviewKind, promptStage, promptOverride: promptOverride !== null });
    // Runtime-aware model token. The token FORMATS differ and are NOT
    // interchangeable: the gemini-CLI path expects a slug (gemini-2.5-pro);
    // the agy/antigravity path expects agy's verbatim display name
    // (e.g. "Gemini 3.8 Flash (High)"). Feeding the cli slug to agy is the bug
    // that previously left the model unbound — agy ignores an unknown token and
    // falls back to its persisted default (Flash).
    const reviewerExecution = await resolveReviewerExecutionAsync('gemini', { env: reviewEnv, runtime, mes, log, ensureWorkerRegistryReadyImpl });
    // agy requires a display-name token; the registry's Gemini CLI slug is
    // invalid for that runtime and would silently select its persisted default.
    const model = runtime === 'antigravity' && !/^Gemini\s/u.test(reviewerExecution.model || '')
      ? resolveGeminiAntigravityModel({ env: reviewEnv })
      : reviewerExecution.model;
    if (model !== reviewerExecution.model) {
      log.info?.(`[reviewer-harness] gemini agy model=${model} source=runtime-display-token`);
    }
    selectedModel = model;
    selectedModelSource = model !== reviewerExecution.model
      ? 'runtime-display-token' : reviewerExecution.modelSource;

    console.error(`[reviewWithGemini] invoking Gemini reviewer CLI (model=${model}, runtime=${runtime})`);
    signal?.throwIfAborted();
    subprocessStarted = true;
    const result = runtime === 'antigravity'
      ? await withGeminiSubprocessRetry(
        () => spawnAgyReviewImpl({
          agyCli: runtimeCli,
          prompt,
          model,
          env: reviewEnv,
          cwd: reviewerSubprocessCwd,
          timeout: callTimeoutMs,
          // Leave agy's graceful timeout plus subprocess slack inside an
          // explicit allocation. The CLI has a one-second floor; allocations
          // below 31s still rely on the authoritative call timer.
          ...(timeoutMs != null ? { printTimeoutMs: Math.min(resolveAgyPrintTimeoutMs(reviewEnv),
            Math.max(1000, callTimeoutMs - AGY_PRINT_TIMEOUT_SUBPROCESS_SLACK_MS)) } : {}),
          signal,
          maxBuffer: 10 * 1024 * 1024,
          ...(identityRun ? { identity: identityRun } : {}),
        }),
        { retryDelaysMs, sleepImpl, signal },
      )
      : await withGeminiSubprocessRetry(
        () => spawnGeminiReviewImpl({
          geminiCli: runtimeCli,
          prompt,
          model,
          env: reviewEnv,
          cwd: reviewerSubprocessCwd,
          timeout: callTimeoutMs,
          signal,
          maxBuffer: 10 * 1024 * 1024,
        }),
        { retryDelaysMs, sleepImpl, signal },
      );
    stdout = result.stdout || '';
    stderr = result.stderr || '';
    if (runtime === 'antigravity') {
      agyMeasuredUsage = await captureAgyReviewUsage({
        stdout, model: selectedModel, env: reviewEnv, identity: addedIdentity,
      });
    }
    if (runtime === 'antigravity' && checkout?.credentialId) {
      try {
        await reportGeminiCredentialSpend({
          checkout,
          tokenUsage: agyMeasuredUsage || result.tokenUsage || null,
          env,
          log,
        });
        spendReported = true;
      } catch (err) {
        spendReported = true;
        log.warn?.(`[reviewWithGemini] WARN: failed to report Gemini credential spend ${checkout.credentialId}: ${err.message}`);
      }
    }
  } catch (err) {
    if (signal.aborted) throw signal.reason;
    if (isReviewerStall(err)) {
      stalled = true;
      throw err;
    }
    if (err.failureClass === 'reviewer-model-unavailable') throw err;
    stdout = err.stdout || '';
    stderr = err.stderr || '';
    quotaSignal = runtime === 'antigravity' && looksLikeGeminiQuotaError(err, stdout, stderr);
    const msg = `${err.message || ''}\n${runtime === 'antigravity' ? agyReviewText(stdout) : stdout}\n${stderr}`;
    if (!subprocessStarted) {
      throw err;
    }
    if (/\b(?:401|403)\b|invalid_grant|refresh_token|not logged in|\blogin\b/i.test(msg)) {
      throw new OAuthError('gemini', `CLI returned auth error: ${String(err.message || stderr || '').substring(0, 200)}`);
    }
    const modelUnavailable = runtime === 'antigravity' && parseReviewerModelUnavailable(msg);
    const stderrText = String(stderr).trim();
    const detail = modelUnavailable
      ? `${stderrText || err.message}\nRefused model: ${modelUnavailable.refusedModel}\nAvailable models:\n${modelUnavailable.availableModels.map((name) => `  ${name}`).join('\n')}`
      : [String(err.message || '').substring(0, 800), stderrText].filter(Boolean).join('\n');
    throw Object.assign(new Error(`Gemini exec failed: ${detail}`), {
      stdout, stderr, ...(modelUnavailable ? { failureClass: 'reviewer-model-unavailable', failureDetail: modelUnavailable } : {}),
    });
  } finally {
    clearTimeout(callTimer);
    if (identityRun) {
      await finishAgyIdentityReviewImpl(identityRun, { log });
    }
    if (runtime === 'antigravity') {
      if (checkout?.credentialId && !quotaSignal && !spendReported && subprocessStarted && !stalled) {
        try {
          await reportGeminiCredentialSpend({
            checkout,
            tokenUsage: null,
            env,
            log,
          });
        } catch (err) {
          log.warn?.(`[reviewWithGemini] WARN: failed to report Gemini credential spend ${checkout.credentialId}: ${err.message}`);
        }
      }
      try {
        await cleanupGeminiAntigravityResources({
          checkout,
          checkoutSession,
          fallbackLock,
          quotaSignal,
          env,
          log,
          releaseGeminiCredentialCheckoutImpl,
        });
      } finally {
        untrackSignalCheckout?.();
        untrackSignalFallbackLock?.();
        checkout = null;
        checkoutSession = null;
        untrackSignalCheckout = null;
        untrackSignalFallbackLock = null;
        fallbackLock = null;
      }
    }
  }

  console.error(`[reviewWithGemini] gemini returned stdout length=${stdout.length}; stderr length=${stderr.length}`);
  // Provider output may contain usage counters; lengths above are sufficient.

  const combined = normalizeWhitespace(stdout || stderr || '');
  if (!combined) {
    // Forensic: surface the raw output in the thrown error rather than
    // silently dropping it (mirrors the codex empty-output handling).
    const hint = stderr?.trim() ? ` stderr: ${stderr.substring(0, 200)}` : '';
    throw new Error(`Gemini returned empty output.${hint}`);
  }

  let geminiUsage = agyMeasuredUsage;
  let reviewPayload = runtime === 'antigravity'
    ? agyReviewText(stdout) || combined : combined;
  if (runtime !== 'antigravity' && combined.startsWith('{')) {
    try {
      const doc = JSON.parse(combined);
      if (typeof doc.response === 'string') {
        reviewPayload = doc.response;
        const models = doc.stats?.models;
        const metrics = models && typeof models === 'object' ? Object.entries(models) : [];
        const figures = { input: 0, output: 0, reasoning: 0, cacheRead: 0, toolContext: 0 };
        for (const [, metric] of metrics) {
          const tokens = metric?.tokens || {};
          figures.input += Number(tokens.prompt ?? tokens.input ?? 0) || 0;
          figures.output += Number(tokens.candidates ?? 0) || 0;
          figures.reasoning += Number(tokens.thoughts ?? 0) || 0;
          figures.cacheRead += Number(tokens.cached ?? 0) || 0;
          figures.toolContext += Number(tokens.tool ?? 0) || 0;
        }
        if (metrics.length > 0) geminiUsage = {
          ...figures, model: metrics.length === 1 ? metrics[0][0] : selectedModel,
          source: 'gemini-json',
        };
      }
    } catch {
      // Older CLI output can still be plain text; preserve review delivery.
    }
  }
  const reviewText = runtime === 'antigravity'
    ? sanitizeAgyReviewOutput(reviewPayload)
    : reviewPayload;
  if (!reviewText.trim()) throw new Error('Gemini returned empty response.');

  const effort = geminiRequestedThinkingLevel(selectedModel, runtime);
  return { reviewText, tokenUsage: geminiUsage,
    execution: { ...promptProvenance, harness: reviewerExecutionHarness('gemini', runtime), model: selectedModel, modelSource: selectedModelSource,
      effort, effortSource: effort ? 'model-display-name' : 'none' } };
}

// ── Reviewer-model selection ──────────────────────────────────────────────────

const REVIEWER_ROUTE_BY_MODEL = Object.freeze(Object.fromEntries(
  REVIEWER_MODELS.map((reviewerModel) => [reviewerModel, {
    reviewerModel,
    botTokenEnv: `GH_${reviewerModel.toUpperCase()}_REVIEWER_TOKEN`,
  }])
));

const CROSS_MODEL_PRIMARY_BY_BUILDER_CLASS = Object.freeze({
  codex: 'claude',
  'claude-code': 'codex',
  'clio-agent': 'claude',
});

const DEFAULT_AGY_CHUNK_MAX_CHUNKS = 20;

function resolveAgyChunkMaxChunks(env = process.env) {
  const raw = env.ADVERSARIAL_REVIEW_AGY_CHUNK_MAX_CHUNKS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_AGY_CHUNK_MAX_CHUNKS;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_AGY_CHUNK_MAX_CHUNKS;
}

function agyOversizedChunkContextSuffix(index, total) {
  return `\n\nOversized-diff chunk ${index} of ${total}. Review only this chunk; findings will be merged.`;
}

function agyOversizedChunkContextBudgetSuffix(maxChunks) {
  const safeMaxChunks = Math.max(1, Number(maxChunks) || DEFAULT_AGY_CHUNK_MAX_CHUNKS);
  return agyOversizedChunkContextSuffix(safeMaxChunks, safeMaxChunks);
}

function chooseAgyOversizedCrossModelRoute(builderTag) {
  const builderClass = normalizeBuilderTag(builderTag);
  const reviewerModel = CROSS_MODEL_PRIMARY_BY_BUILDER_CLASS[builderClass];
  if (!reviewerModel) return null;
  return REVIEWER_ROUTE_BY_MODEL[reviewerModel] || null;
}

// Environment knobs mirror the existing agy argv budget without adding shared CFG keys.
// Reserve context for tools/output; two UTF-8 bytes per token is conservative for code.
function reviewerPromptBudget(model, env = process.env, runtime = 'antigravity') {
  const positive = (key, fallback) => {
    const value = Number(env[key]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const tokens = positive(`ADVERSARIAL_REVIEW_${model.toUpperCase()}_CONTEXT_TOKENS`, 150000);
  const bytesPerToken = positive('ADVERSARIAL_REVIEW_BYTES_PER_TOKEN', 2);
  const deliveryBytes = model === 'gemini' && runtime === 'antigravity'
    ? resolveAgyArgvMaxBytes(env)
    : positive(`ADVERSARIAL_REVIEW_${model.toUpperCase()}_DELIVERY_MAX_BYTES`, 16 * 1024 * 1024);
  return Math.floor(Math.min(deliveryBytes, Math.max(1, tokens * bytesPerToken - 64 * 1024)));
}

function resolveAgyOversizedReviewRoute({
  env = process.env,
  reviewerModel, botTokenEnv, builderTag, diff, extraContext = '',
  promptStage = 'first', reviewKind = selectReviewerRubric(diff), geminiRuntime = 'cli', maxBytes = resolveAgyArgvMaxBytes(env),
} = {}) {
  const model = String(reviewerModel || '').trim().toLowerCase();
  const isAgy = model === 'gemini' && geminiRuntime === 'antigravity';
  const budget = isAgy ? Math.max(1, Math.min(maxBytes, reviewerPromptBudget(model, env)) - 1024) : reviewerPromptBudget(model, env, geminiRuntime);
  const bytesFor = (target) => agyPromptBytes(buildPromptForReviewerModel(target, diff, extraContext, {
    promptStage, reviewKind, runtime: target === 'gemini' ? geminiRuntime : undefined,
  }));
  const promptBytes = bytesFor(model);
  const diffBytes = agyPromptBytes(diff);
  const contextBytes = agyPromptBytes(extraContext);
  const components = { diffBytes, contextBytes, promptOverheadBytes: promptBytes - diffBytes - contextBytes };
  if (promptBytes <= budget) return { oversized: false, ...components, promptBytes, maxBytes: budget, route: { reviewerModel, botTokenEnv } };
  const candidate = isAgy ? chooseAgyOversizedCrossModelRoute(builderTag) : null;
  const route = candidate && bytesFor(candidate.reviewerModel) <= reviewerPromptBudget(candidate.reviewerModel, env)
    ? candidate : null;
  return { oversized: true, ...components, promptBytes, maxBytes: budget, route,
    reason: isAgy ? 'agy-argv-budget-exceeded' : 'reviewer-prompt-budget-exceeded' };
}

function pushAgyChunk(chunks, chunkDiff, {
  reviewerModel = 'gemini',
  extraContext,
  promptStage, reviewKind,
  maxBytes,
  maxChunks,
}) {
  const diff = String(chunkDiff || '');
  if (diff === '') return { ok: true };
  const prompt = buildPromptForReviewerModel(reviewerModel, diff, extraContext, {
    promptStage, reviewKind,
    runtime: reviewerModel === 'gemini' ? 'antigravity' : undefined,
  });
  const bytes = agyPromptBytes(prompt);
  if (bytes > maxBytes) return { ok: false, reason: 'chunk-over-budget', bytes };
  if (chunks.length >= maxChunks) return { ok: false, reason: 'chunk-cap-hit', bytes };
  chunks.push({ diff, promptBytes: bytes });
  return { ok: true };
}

function splitPatchHeaderAndBodyLines(lines) {
  const hunkIndex = lines.findIndex((line) => /^@@\s/.test(line));
  if (hunkIndex < 0) return { headerLines: [], bodyLines: lines };
  return {
    headerLines: lines.slice(0, hunkIndex),
    bodyLines: lines.slice(hunkIndex),
  };
}

function joinPatchLines(headerLines, bodyLines) {
  if (headerLines.length === 0) return bodyLines.join('\n');
  if (bodyLines.length === 0) return headerLines.join('\n');
  return `${headerLines.join('\n')}\n${bodyLines.join('\n')}`;
}

function splitOversizedPatchByLines(patch, {
  reviewerModel = 'gemini',
  extraContext,
  chunkContextBudgetSuffix = '',
  promptStage, reviewKind,
  maxBytes,
  maxChunks,
  chunks,
  elideOptions = null,
  elisions = [],
  diffLineOffset = 0,
  postImageReserveBytes = 0,
  splitRecords = null,
}) {
  const lines = String(patch || '').replace(/\r\n/g, '\n').split('\n');
  const { headerLines } = splitPatchHeaderAndBodyLines(lines);
  const budgetExtraContext = `${extraContext || ''}${chunkContextBudgetSuffix || ''}`;
  const promptOverheadBytes = agyPromptBytes(buildPromptForReviewerModel(reviewerModel, '', budgetExtraContext, {
    promptStage, reviewKind,
    runtime: reviewerModel === 'gemini' ? 'antigravity' : undefined,
  }));
  const headerText = headerLines.join('\n');
  const headerBytes = agyPromptBytes(headerText);
  const headerBodySeparatorBytes = headerLines.length > 0 ? 1 : 0;
  let currentLines = [];
  let currentBodyBytes = 0;
  let activeHunkLine = null;
  let activeHunkBytes = 0;
  const promptBytesForBody = (bodyBytes) => promptOverheadBytes
    + headerBytes
    + (headerLines.length > 0 && bodyBytes > 0 ? headerBodySeparatorBytes : 0)
    + bodyBytes;
  // Preserve every line that can fit with its file and active hunk headers,
  // even when the entire file needs multiple chunks.
  const elided = elideOptions ? elideLongDiffLines(patch, {
    ...elideOptions,
    diffLineOffset,
    shouldElide: (value, { kind, hunkLine, index }) => kind !== null
      && index >= headerLines.length
      && promptBytesForBody(agyPromptBytes(value) + (hunkLine ? agyPromptBytes(hunkLine) + 1 : 0)) > maxBytes,
  }) : null;
  if (elided) elisions.push(...elided.elisions);
  const { bodyLines } = splitPatchHeaderAndBodyLines(elided ? elided.diff.split('\n') : lines);
  const startBodyWithLine = (line, lineBytes) => {
    if (/^@@\s/.test(line)) return { lines: [line], bytes: lineBytes };
    if (activeHunkLine) {
      return {
        lines: [activeHunkLine, line],
        bytes: activeHunkBytes + 1 + lineBytes,
      };
    }
    return { lines: [line], bytes: lineBytes };
  };
  // REVIEWCHUNK-01: a caller that appends a split hunk's head post-image packs
  // lines short of maxBytes; a chunk's first line may still use the full budget.
  let currentStart = 0;
  const recordSplit = (end) => splitRecords?.push({ chunk: chunks[chunks.length - 1], headerLines, bodyLines, start: currentStart, end });
  for (const [lineIndex, line] of bodyLines.entries()) {
    const lineBytes = agyPromptBytes(line);
    if (/^@@\s/.test(line)) {
      activeHunkLine = line;
      activeHunkBytes = lineBytes;
    }
    const start = currentLines.length === 0 ? startBodyWithLine(line, lineBytes) : null;
    const candidateBodyBytes = start
      ? start.bytes
      : currentBodyBytes + 1 + lineBytes;
    const candidatePromptBytes = promptBytesForBody(candidateBodyBytes);
    if (candidatePromptBytes <= (start ? maxBytes : maxBytes - postImageReserveBytes)) {
      if (start) {
        currentLines = start.lines;
        currentStart = lineIndex;
      } else {
        currentLines.push(line);
      }
      currentBodyBytes = candidateBodyBytes;
      continue;
    }
    if (currentLines.length === 0) {
      return { ok: false, reason: 'single-line-over-budget' };
    }
    const pushed = pushAgyChunk(chunks, joinPatchLines(headerLines, currentLines), {
      reviewerModel,
      extraContext: budgetExtraContext,
      promptStage, reviewKind,
      maxBytes,
      maxChunks,
    });
    if (!pushed.ok) return pushed;
    recordSplit(lineIndex);
    const next = startBodyWithLine(line, lineBytes);
    if (promptBytesForBody(next.bytes) > maxBytes) {
      return { ok: false, reason: 'single-line-over-budget' };
    }
    currentLines = next.lines;
    currentBodyBytes = next.bytes;
    currentStart = lineIndex;
  }
  if (currentLines.length > 0) {
    const pushed = pushAgyChunk(chunks, joinPatchLines(headerLines, currentLines), {
      reviewerModel,
      extraContext: budgetExtraContext,
      promptStage, reviewKind,
      maxBytes,
      maxChunks,
    });
    if (!pushed.ok) return pushed;
    recordSplit(bodyLines.length);
  }
  return { ok: true };
}

function splitDiffForAgyChunks(diff, {
  reviewerModel = 'gemini',
  extraContext = '',
  chunkContextBudgetSuffix = '',
  promptStage = 'first', reviewKind = selectReviewerRubric(diff),
  maxBytes = resolveAgyArgvMaxBytes(),
  maxChunks = resolveAgyChunkMaxChunks(),
  elideOptions = null,
  postImageReserveBytes = 0,
  splitRecords = null,
} = {}) {
  if (maxChunks <= 0) {
    return { ok: false, chunks: [], truncated: true, reason: 'chunking-disabled' };
  }
  const chunks = [];
  const elisions = [];
  const normalizedDiff = String(diff || '').replace(/\r\n/g, '\n');
  const files = parseDiffFiles(normalizedDiff);
  const units = files.length > 0 ? files.map((file) => file.patch) : [normalizedDiff];
  let unitOffset = 0;
  let lineOffset = 0;
  const budgetExtraContext = `${extraContext || ''}${chunkContextBudgetSuffix || ''}`;
  let pendingUnit = '';
  const canFitUnit = (unit) => pushAgyChunk([], unit, {
    reviewerModel,
    extraContext: budgetExtraContext,
    promptStage, reviewKind,
    maxBytes,
    maxChunks: 1,
  }).ok;
  const flushPendingUnit = () => {
    if (!pendingUnit) return { ok: true };
    const pushed = pushAgyChunk(chunks, pendingUnit, {
      reviewerModel,
      extraContext: budgetExtraContext,
      promptStage, reviewKind,
      maxBytes,
      maxChunks,
    });
    pendingUnit = '';
    return pushed;
  };
  for (const unit of units) {
    if (!unit) continue;
    const unitStart = normalizedDiff.indexOf(unit, unitOffset);
    lineOffset += normalizedDiff.slice(unitOffset, unitStart).split('\n').length - 1;
    const diffLineOffset = lineOffset;
    lineOffset += unit.split('\n').length - 1;
    unitOffset = unitStart + unit.length;
    if (pendingUnit) {
      const combinedUnit = `${pendingUnit}\n${unit}`;
      if (canFitUnit(combinedUnit)) {
        pendingUnit = combinedUnit;
        continue;
      }
      const flushed = flushPendingUnit();
      if (!flushed.ok) {
        if (flushed.reason === 'chunk-cap-hit') {
          return { ok: true, chunks, truncated: true, reason: flushed.reason };
        }
        return { ok: false, chunks, truncated: false, reason: flushed.reason };
      }
    }
    if (canFitUnit(unit)) {
      pendingUnit = unit;
      continue;
    }
    const flushed = flushPendingUnit();
    if (!flushed.ok) {
      if (flushed.reason === 'chunk-cap-hit') {
        return { ok: true, chunks, truncated: true, reason: flushed.reason };
      }
      return { ok: false, chunks, truncated: false, reason: flushed.reason };
    }
    const split = splitOversizedPatchByLines(unit, {
      reviewerModel,
      extraContext,
      chunkContextBudgetSuffix,
      promptStage, reviewKind,
      maxBytes,
      maxChunks,
      chunks,
      elideOptions,
      elisions,
      diffLineOffset,
      postImageReserveBytes,
      splitRecords,
    });
    if (!split.ok) {
      if (split.reason === 'chunk-cap-hit') {
        return { ok: true, chunks, truncated: true, reason: split.reason };
      }
      return { ok: false, chunks, truncated: false, reason: split.reason };
    }
  }
  const flushed = flushPendingUnit();
  if (!flushed.ok) {
    if (flushed.reason === 'chunk-cap-hit') {
      return { ok: true, chunks, truncated: true, reason: flushed.reason };
    }
    return { ok: false, chunks, truncated: false, reason: flushed.reason };
  }
  return { ok: chunks.length > 0, chunks, elisions, truncated: false, reason: chunks.length > 0 ? null : 'empty-diff' };
}

function markdownSectionBody(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const sectionStart = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (sectionStart < 0) return '';
  const sectionLines = [];
  for (const line of lines.slice(sectionStart + 1)) {
    if (/^##\s+/.test(line)) break;
    sectionLines.push(line);
  }
  return sectionLines.join('\n').trim();
}

function extractMarkdownIssueList(markdown, heading) {
  const body = markdownSectionBody(markdown, heading);
  if (!body || /^[-*+]\s+none\.?\s*$/i.test(body)) return [];
  const lines = body.split('\n');
  const issues = [];
  let current = [];
  for (const line of lines) {
    if (/^[-*+]\s+/.test(line)) {
      if (current.length > 0) issues.push(current.join('\n').trimEnd());
      current = [line];
      continue;
    }
    if (current.length > 0) current.push(line);
  }
  if (current.length > 0) issues.push(current.join('\n').trimEnd());
  const filtered = issues.filter((issue) => !/^[-*+]\s+none\.?\s*$/i.test(issue.trim()));
  if (filtered.length === 0 && body.trim()) {
    return [`- ${body.trim().replace(/\n/g, '\n  ')}`];
  }
  return filtered;
}

function mergeChunkedAgyReviews(chunkReviews, { truncated = false, promptBytes = null, maxBytes = null, elisions = [] } = {}) {
  if (truncated) throw new ReviewerPromptTooLargeError('cannot merge an incomplete chunk review');
  const texts = chunkReviews.map((chunk) => sanitizeReviewPayloadBestEffort(chunk.reviewText)).filter(Boolean);
  const parts = [
    '## Summary',
    `Reviewed an oversized diff through ${chunkReviews.length} bounded reviewer chunks because the full prompt exceeded its delivery or context budget${promptBytes ? ` (${promptBytes} bytes > ${maxBytes} bytes)` : ''}.`,
  ];
  const inconsistent = texts.filter(text => parseReviewFindings(text).verdict_inconsistent);
  if (inconsistent.length) parts.push(INCONSISTENT_VERDICT_MARKER,
    'Chunk verdicts disagree with their blocking findings; reconciliation is required.',
    ...inconsistent.map(text => `Original chunk verdict:\n${verdictSection(text).trim()}`));
  parts.push('', '## Blocking issues');
  const blocking = texts.flatMap((text) => extractMarkdownIssueList(text, 'Blocking issues'));
  blocking.push(...elisions.filter((entry) => entry.kind === '+').map((entry) =>
    `- **Unreviewed elided content at ${entry.path}:${entry.line ?? 'unknown'} (${entry.side} side, diff line ${entry.diffLine})**\n`
    + `  - **File:** ${entry.path}\n`
    + `  - **Lines:** ${entry.line ?? 'unknown'} (${entry.side} side, diff line ${entry.diffLine})\n`
    + `  - **Problem:** ${entry.byteLength} bytes were partially withheld from the reviewer; sha256=${entry.sha256}.\n`
    + '  - **Why it matters:** Added content has not been fully reviewed.\n'
    + '  - **Recommended fix:** Provide a reviewable diff or obtain an explicit operator risk decision before merging.'));
  parts.push(blocking.length > 0 ? blocking.join('\n') : '- None.');
  const verdict = blocking.length > 0 || inconsistent.length > 0 ? 'Request changes' : 'Comment only';
  parts.push('', '## Non-blocking issues');
  const nonBlocking = texts.flatMap((text) => extractMarkdownIssueList(text, 'Non-blocking issues'));
  nonBlocking.push(...elisions.filter((entry) => entry.kind !== '+').map((entry) =>
    `- **Elided ${entry.kind === '-' ? 'deleted' : 'context'} content at ${entry.path}:${entry.line ?? 'unknown'} (${entry.side} side, diff line ${entry.diffLine})**\n`
    + `  - **File:** ${entry.path}\n`
    + `  - **Lines:** ${entry.line ?? 'unknown'} (${entry.side} side, diff line ${entry.diffLine})\n`
    + `  - **Problem:** ${entry.byteLength} bytes were partially withheld from the reviewer; sha256=${entry.sha256}.\n`
    + '  - **Why it matters:** This line introduces no new content.\n'
    + '  - **Recommended fix:** Retain the elision evidence for operator inspection.'));
  parts.push(nonBlocking.length > 0 ? nonBlocking.join('\n') : '- None.');
  parts.push('', '## Suggested fixes');
  const suggestedFixes = texts.flatMap((text) => extractMarkdownIssueList(text, 'Suggested fixes'));
  parts.push(suggestedFixes.length > 0 ? suggestedFixes.join('\n') : '- None.');
  parts.push('', '## Verdict', verdict);
  return parts.join('\n');
}

/**
 * Route a review to the reviewer matching `effectiveModel`. This is the
 * single selection site: 'gemini' MUST land on reviewWithGemini and never
 * fall through to codex (the GMW-01 regression this guards). Codex output
 * still needs sanitization by the caller, so the codex branch returns the
 * raw text with reviewText=null and needsSanitize=true; claude/gemini are
 * returned ready to post.
 */
async function dispatchReviewerModel(effectiveModel, diff, extraContext, {
  builderClass,
  subjectContext,
  promptStage = 'first', reviewKind = selectReviewerRubric(diff),
  reviewerSubprocessCwd = process.cwd(),
  onProgress = null,
  signal,
  reviewerArm = null,
  mes = null,
  reviewWithClaudeImpl = reviewWithClaude,
  reviewWithCodexImpl = reviewWithCodex,
  reviewWithGeminiImpl = reviewWithGemini,
  reviewWithGrokImpl = reviewWithGrok,
} = {}) {
  effectiveModel = normalizeReviewerModel(effectiveModel);
  if (!effectiveModel) throw new Error('Unknown reviewer family');
  if (effectiveModel === 'grok') {
    const result = await reviewWithGrokImpl(diff, extraContext, {
      builderClass, subjectContext, promptStage, reviewKind,
    });
    const reviewText = sanitizeCodexReviewPayload(result.reviewText);
    assertReviewerReply(reviewText, { allowVerdictInconsistency: true });
    return { rawReviewText: result.reviewText, reviewText,
      tokenUsage: result.tokenUsage ?? null, execution: result.execution ?? null,
      needsSanitize: false };
  }
  const pins = reviewerArm?.harness === effectiveModel
    ? { modelPin: reviewerArm.model, reasoningPin: reviewerArm.effort === 'default' ? '' : reviewerArm.effort } : {};
  // MES-06 shadow context: absent unless the review pass supplies it. Gemini
  // never receives arm pins below, so only Claude/Codex pins are the arm's.
  const armPinned = effectiveModel !== 'gemini' && reviewerArm?.harness === effectiveModel;
  const mesOption = mes ? { mes: { ...mes, reviewerArm: armPinned } } : {};
  if (effectiveModel === 'claude') {
    const claudeResult = await reviewWithClaudeImpl(diff, extraContext, { promptStage, reviewKind, reviewerSubprocessCwd, onProgress, ...pins, ...mesOption });
    // reviewWithClaude now returns { reviewText, tokenUsage } (from --output-format
    // json). Tolerate a bare string too (legacy / mocked impls) so callers and
    // tests that predate the json capture keep working.
    const text = typeof claudeResult === 'string' ? claudeResult : claudeResult?.reviewText;
    const tokenUsage = typeof claudeResult === 'string' ? null : (claudeResult?.tokenUsage ?? null);
    // Best-effort canonicalization: claude/gemini are posted without the hard
    // codex sanitize, but non-`##` canonical headings still break the verdict/
    // blocking-finding parsers the cap + closer depend on. Promote them here
    // (never throws; falls back to the raw body).
    return { rawReviewText: text, reviewText: sanitizeReviewPayloadBestEffort(text), tokenUsage,
      execution: typeof claudeResult === 'string' ? null : claudeResult?.execution, needsSanitize: false };
  }
  if (effectiveModel === 'gemini') {
    const result = await reviewWithGeminiImpl(diff, extraContext, { promptStage, reviewKind, reviewerSubprocessCwd, ...(signal ? { signal } : {}), ...mesOption });
    return {
      rawReviewText: result.reviewText,
      reviewText: sanitizeReviewPayloadBestEffort(result.reviewText),
      tokenUsage: result.tokenUsage ?? null,
      execution: result.execution ?? null,
      needsSanitize: false,
    };
  }
  const codexResult = await reviewWithCodexImpl(diff, extraContext, { promptStage, reviewKind, reviewerSubprocessCwd, onProgress, ...pins, ...mesOption });
  return {
    rawReviewText: codexResult.reviewText,
    reviewText: null,
    tokenUsage: codexResult.tokenUsage,
    execution: codexResult.execution ?? null,
    needsSanitize: true,
  };
}

// Buffer cuts must not turn a valid UTF-8 preview into replacement characters.
function utf8DiffPreview(bytes, edgeBytes, fromEnd = false) {
  let start = fromEnd ? Math.max(0, bytes.length - edgeBytes) : 0;
  let end = fromEnd ? bytes.length : Math.min(edgeBytes, bytes.length);
  if (fromEnd) {
    while (start < end && (bytes[start] & 0xc0) === 0x80) start += 1;
  } else if (end < bytes.length) {
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  }
  return bytes.subarray(start, end).toString('utf8');
}

export function elideLongDiffLines(diff, {
  thresholdBytes = 32 * 1024, edgeBytes = 1024, shouldElide = null, diffLineOffset = 0,
} = {}) {
  const elisions = [];
  let oldPath = '<unknown>';
  let newPath = '<unknown>';
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let hunkLine = null;
  const text = String(diff || '').split('\n').map((value, index) => {
    if (value.startsWith('diff --git ')) {
      inHunk = false;
      hunkLine = null;
      oldPath = newPath = '<unknown>';
    }
    if (!inHunk && value.startsWith('--- ')) oldPath = value.slice(4).replace(/^a\//, '');
    if (!inHunk && value.startsWith('+++ ')) newPath = value.slice(4).replace(/^b\//, '');
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(value);
    let line = null;
    let side = 'new';
    const kind = !hunk && /^[+ -]/.test(value)
      && (inHunk || (!value.startsWith('--- ') && !value.startsWith('+++ '))) ? value[0] : null;
    if (hunk) {
      inHunk = true;
      hunkLine = value;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
    } else if (inHunk) {
      if (value.startsWith('-')) {
        side = 'old';
        line = oldLine++;
      } else if (value.startsWith('+')) line = newLine++;
      else if (value.startsWith(' ')) {
        line = newLine++;
        oldLine += 1;
      }
    }
    const path = side === 'old' || newPath === '/dev/null' ? oldPath : newPath;
    const bytes = Buffer.from(value);
    if (bytes.length <= thresholdBytes || (shouldElide && !shouldElide(value, { kind, hunkLine, index }))) return value;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    elisions.push({ path, line, side, kind, diffLine: diffLineOffset + index + 1, byteLength: bytes.length, sha256 });
    return `${utf8DiffPreview(bytes, edgeBytes)} [elided unreviewed content; bytes=${bytes.length}; sha256=${sha256}] ${utf8DiffPreview(bytes, edgeBytes, true)}`;
  }).join('\n');
  return { diff: text, elisions };
}

async function reviewAgyOversizedInChunks(diff, extraContext, {
  env = process.env,
  reviewerModel = 'gemini',
  dispatchReviewerModelImpl = dispatchReviewerModel,
  promptStage = 'first', reviewKind = selectReviewerRubric(diff),
  reviewerSubprocessCwd = process.cwd(),
  promptBytes = null,
  maxBytes = resolveAgyArgvMaxBytes(env),
  reviewWithGeminiImpl = reviewWithGemini,
  maxChunks = resolveAgyChunkMaxChunks(env),
  onRejectedCodexOutput = null,
  onChunkPlan = null,
  signal,
  mes = null,
} = {}) {
  const configuredHardMaxBytes = Number(env.ADVERSARIAL_REVIEW_CHUNK_HARD_MAX_BYTES);
  const hardMaxBytes = Number.isFinite(configuredHardMaxBytes) && configuredHardMaxBytes > 0
    ? configuredHardMaxBytes : 8 * 1024 * 1024;
  if (agyPromptBytes(diff) + agyPromptBytes(extraContext) > hardMaxBytes) {
    throw new ReviewerPromptTooLargeError(`hard ceiling exceeded: size=${agyPromptBytes(diff) + agyPromptBytes(extraContext)} hardMaxBytes=${hardMaxBytes}`);
  }
  const configuredThreshold = Number(env.ADVERSARIAL_REVIEW_LONG_LINE_MAX_BYTES);
  const thresholdBytes = Math.min(Number.isFinite(configuredThreshold) && configuredThreshold >= 1024
    ? configuredThreshold : 32 * 1024, Math.floor(maxBytes / 4));
  const chunkContextBudgetSuffix = agyOversizedChunkContextBudgetSuffix(maxChunks);
  const snapshotBoundaryBytes = agyPromptBytes(withSnapshotBoundaryPrompt(''));
  const sizingOptions = { promptStage, reviewKind, runtime: reviewerModel === 'gemini' ? 'antigravity' : undefined };
  const chunkPromptBytes = (chunkDiff, context) => snapshotBoundaryBytes
    + agyPromptBytes(buildPromptForReviewerModel(reviewerModel, chunkDiff, context, sizingOptions));
  const sharedOverheadBytes = chunkPromptBytes('', chunkContextBudgetSuffix + CHUNK_HEAD_LEGEND);
  // Share the space left after mandatory instructions between context and diff.
  // Apply the same context to planning, post-image sizing and dispatch.
  extraContext = boundChunkExtraContext(extraContext, Math.max(0, Math.floor((maxBytes - sharedOverheadBytes) / 2)));
  // REVIEWCHUNK-01: mark removed lines, add the head legend, and reserve room for
  // the head post-image of split hunks. Each step is dropped in turn rather than
  // fail a diff the pre-REVIEWCHUNK-01 split could review.
  const splitOptions = {
    reviewerModel,
    extraContext,
    chunkContextBudgetSuffix,
    promptStage, reviewKind,
    maxBytes: maxBytes - snapshotBoundaryBytes,
    maxChunks,
    elideOptions: { thresholdBytes, edgeBytes: Math.max(1, Math.min(1024, Math.floor(thresholdBytes / 8))) },
  };
  const annotatedDiff = annotateRemovedDiffLines(diff, { maxLineBytes: thresholdBytes - 16 });
  const diffBudgetBytes = maxBytes - chunkPromptBytes('', `${extraContext}${splitOptions.chunkContextBudgetSuffix}${CHUNK_HEAD_LEGEND}`);
  let split;
  let splitRecords;
  let chunkLegend;
  for (const attempt of [
    { splitDiff: annotatedDiff, legend: CHUNK_HEAD_LEGEND, postImageReserveBytes: Math.max(0, Math.floor(diffBudgetBytes / 5)) },
    { splitDiff: annotatedDiff, legend: CHUNK_HEAD_LEGEND, postImageReserveBytes: 0 },
    { splitDiff: diff, legend: '', postImageReserveBytes: 0 },
  ]) {
    splitRecords = [];
    chunkLegend = attempt.legend;
    split = splitDiffForAgyChunks(attempt.splitDiff, { ...splitOptions, splitRecords,
      chunkContextBudgetSuffix: `${splitOptions.chunkContextBudgetSuffix}${attempt.legend}`,
      postImageReserveBytes: attempt.postImageReserveBytes });
    if (split.ok && !split.truncated) break;
  }
  const splitRecordByChunk = new Map(splitRecords.map((record) => [record.chunk, record]));
  if (!split.ok || split.truncated) {
    throw new ReviewerPromptTooLargeError(
      `oversized diff chunking unavailable: ${split.reason}; `
      + `repo prompt size=${promptBytes ?? 'unknown'} maxBytes=${maxBytes} chunks=${split.chunks.length}`
    );
  }
  // Plan before acquiring a credential or preparing an identity workspace.
  // The outer process uses the cap as a backstop; this timer is the actual
  // plan-derived deadline, shared by all calls and in-call retries.
  const timeoutPlan = reviewerModel === 'gemini'
    ? resolveAgyChunkTimeoutPlan({ chunkCount: split.chunks.length, promptBytes, env }) : null;
  if (timeoutPlan) console.error(`[reviewer] agy-chunk-plan chunks=${timeoutPlan.chunkCount} perChunkTimeoutMs=${timeoutPlan.perChunkTimeoutMs} timeoutMs=${timeoutPlan.timeoutMs} capMs=${timeoutPlan.capMs} diffBytes=${agyPromptBytes(diff)} contextBytes=${agyPromptBytes(extraContext)} promptBytes=${promptBytes ?? 'unknown'} requestedPerChunkTimeoutMs=${timeoutPlan.requestedPerChunkTimeoutMs} requiredMs=${timeoutPlan.requiredMs}`);
  onChunkPlan?.(timeoutPlan);
  const controller = new AbortController();
  const chunkSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const deadlineError = timeoutPlan && Object.assign(new Error(`Command timed out after ${timeoutPlan.timeoutMs}ms (chunks=${timeoutPlan.chunkCount})`), { timedOut: true });
  const timer = timeoutPlan ? setTimeout(() => controller.abort(deadlineError), timeoutPlan.timeoutMs) : null;
  const chunkReviews = [];
  const chunkUsages = [];
  const promptDigests = [];
  let execution = null;
  let mesArm = null;
  try {
    for (let index = 0; index < split.chunks.length; index += 1) {
      const chunk = split.chunks[index];
      const baseChunkContext = `${extraContext}${agyOversizedChunkContextSuffix(index + 1, split.chunks.length)}${chunkLegend}`;
      const splitRecord = splitRecordByChunk.get(chunk);
      const chunkContext = splitRecord
        ? `${baseChunkContext}${buildPostImageContext(splitHunkPostImages(splitRecord), {
          fits: (postImage) => chunkPromptBytes(chunk.diff, `${baseChunkContext}${postImage}`) <= maxBytes })}`
        : baseChunkContext;
      // MES-09: one decision per pass; retain the selected pair across chunks.
      // The context carries the whole pass diff, so signals never see one chunk.
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        chunkSignal.throwIfAborted();
        const mesOption = mesArm ? { reviewerArm: mesArm } : mes && index === 0 && attempt === 1 ? { mes } : {};
        const result = reviewerModel === 'gemini'
          ? await reviewWithGeminiImpl(chunk.diff, chunkContext, { promptStage, reviewKind, reviewerSubprocessCwd, signal: chunkSignal, timeoutMs: timeoutPlan.perChunkTimeoutMs, ...mesOption })
          : await dispatchReviewerModelImpl(reviewerModel, chunk.diff, chunkContext, { promptStage, reviewKind, reviewerSubprocessCwd, ...mesOption });
        if (mes && result.execution?.modelSource === 'mes') {
          mesArm = { harness: reviewerModel, model: result.execution.model, effort: result.execution.effort };
        }
        chunkUsages.push(normalizeTokenUsage(result.tokenUsage));
        const raw = result.rawReviewText ?? result.reviewText;
        const { text, droppedPreamble } = normalizeReviewerReply(raw);
        let reviewText;
        let rejectedText = raw;
        try {
          reviewText = result.needsSanitize ? sanitizeCodexReviewPayload(text) : result.reviewText;
          if (droppedPreamble && reviewText === raw) reviewText = sanitizeReviewPayloadBestEffort(text);
          // REVIEWVALID-01: validate both the raw reply and the posting body.
          assertReviewerReply(text, { allowVerdictInconsistency: true });
          rejectedText = reviewText;
          assertReviewerReply(reviewText, { allowVerdictInconsistency: true });
        } catch (error) {
          try {
            await onRejectedCodexOutput?.({ rawReviewText: rejectedText,
              rejectionReason: error.message, chunkIndex: index + 1, chunkAttempt: attempt });
          } catch (persistError) {
            console.error(`[reviewer] WARN: failed to persist rejected reviewer chunk output: ${persistError.message}`);
          }
          if (attempt === 2) throw error;
          continue;
        }
        if (droppedPreamble) console.info(`[reviewer] chunk=${index + 1} droppedPreambleBytes=${Buffer.byteLength(droppedPreamble)}`);
        execution ||= result.execution || null;
        if (result.execution?.promptDigest) promptDigests.push(result.execution.promptDigest);
        chunkReviews.push({ index: index + 1, promptBytes: chunk.promptBytes, reviewText });
        break;
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw deadlineError;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const mergedReviewText = mergeChunkedAgyReviews(chunkReviews, {
    truncated: split.truncated,
    promptBytes,
    maxBytes,
    elisions: split.elisions,
  });
  return {
    elisions: split.elisions,
    rawReviewText: mergedReviewText,
    reviewText: mergedReviewText,
    tokenUsage: sumChunkTokenUsage(chunkUsages),
    execution: execution ? { ...execution, promptDigest: null, promptDigests } : null,
    needsSanitize: false,
    chunked: true,
    chunks: split.chunks,
    truncated: split.truncated,
  };
}

function sumChunkTokenUsage(chunkUsages) {
  const usages = chunkUsages.filter(Boolean);
  if (usages.length === 0) return null;
  const total = { source: usages[0].source, model: usages[0].model, usageTag: usages[0].usageTag };
  for (const field of ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'toolContext', 'total', 'guardrail', 'costUSD']) {
    const values = usages.map((usage) => usage[field]).filter((value) => value != null);
    total[field] = values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  }
  if (usages.length !== chunkUsages.length || usages.some((usage) => usage.partial)) total.partial = true;
  return total;
}

const __test__ = {
  withSnapshotBoundaryPrompt,
  AGY_ARGV_MAX_BYTES,
  AGY_CLI,
  AGY_KEYCHAIN_ACCOUNT,
  AGY_KEYCHAIN_REMEDIATION,
  AGY_KEYCHAIN_SERVICE,
  CLAUDE_CLI,
  CLAUDE_STRIPPED_ENV_VARS,
  CODEX_CLI,
  CODEX_EXEC_CONFIG_FORWARD_KEYS,
  CROSS_MODEL_PRIMARY_BY_BUILDER_CLASS,
  DEFAULT_AGY_ARGV_MAX_BYTES,
  DEFAULT_AGY_CHUNK_MAX_CHUNKS,
  DEFAULT_CQP_BROKER_URL,
  DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_BACKOFF_MS,
  DEFAULT_GEMINI_CQP_CHECKOUT_CONFLICT_RETRIES,
  ENV_BIN,
  GEMINI_CLI,
  GEMINI_CQP_CHECKOUT_TIMEOUT_MS,
  GEMINI_CQP_FALLBACK_LOCK_WAIT_MS,
  GEMINI_REVIEWER_SESSION_DIR_PREFIX,
  GEMINI_REVIEWER_SESSION_STALE_AGE_MS,
  GeminiCredentialPoolBusyError,
  GeminiCredentialPoolNoCreditError,
  GeminiCredentialPoolUnavailableError,
  LAUNCHCTL,
  LaunchctlSessionError,
  OAuthError,
  TokenRefreshPendingError,
  REVIEWER_METADATA_BY_MODEL,
  REVIEWER_ROUTE_BY_MODEL,
  acquireGeminiFallbackLock,
  armGeminiCheckoutSignalRelease,
  agyOversizedChunkContextBudgetSuffix,
  agyOversizedChunkContextSuffix,
  agyPromptBytes,
  assertAgyPromptFitsArgv,
  assertAgyReviewerAuth,
  assertClaudeBrokerTokenHandoffLifetime,
  assertClaudeOAuth,
  assertCodexAuthReadable,
  assertCodexOAuth,
  assertGeminiAuthReadable,
  assertGeminiOAuth,
  buildAgyReviewArgs,
  buildClaudeReviewArgs,
  buildCodexReviewArgs,
  buildGeminiReviewArgs,
  candidateAgyReviewBlocks,
  checkAgyReviewerAuth,
  checkoutGeminiCredentialFromBroker,
  checkoutGeminiCredentialFromBrokerOnce,
  chooseAgyOversizedCrossModelRoute,
  cleanupGeminiAntigravityResources,
  claudeAuthOutputIndicatesLoggedOut,
  configureGeminiSignalReleaseForTest,
  createGeminiReviewerSessionDir,
  currentGeminiReviewerHostname,
  dispatchReviewerModel,
  estimateTokensFromText,
  execFileWithTransientRetry,
  extractClaudeJsonText,
  extractMarkdownIssueList,
  fetchWithTimeout,
  formatAgyPrintTimeout,
  formatChildProcessFailureDetails,
  formatCodexConfigOverride,
  geminiSpendReportsForUsage,
  hasAgyErrorSentinel,
  isClaudeLoggedOutStatus,
  isCodexOAuthAuthFile,
  isLaunchctlSessionFailure,
  isProcessAlive,
  isRetryableCurlWakeError,
  isRetryableGeminiSubprocessError,
  isTypedNoCreditResponse,
  joinPatchLines,
  looksLikeGeminiQuotaError,
  mapClaudeJsonUsage,
  markdownSectionBody,
  materializeGeminiCheckoutSession,
  maybeChmodOwnedPath,
  mergeChunkedAgyReviews,
  nextWeeklyQuotaResetIso,
  normalizeAgyReviewBlock,
  normalizeGeminiCheckout,
  normalizeGeminiOauthCredsPayload,
  normalizeGeminiReviewerHostname,
  parseClaudeJsonOutput,
  prepareClaudeOAuthEnv,
  previewText,
  purgeStaleGeminiReviewerSessionDirs,
  pushAgyChunk,
  quotaLimitFromEnv,
  readCqpBrokerSecret,
  readGeminiReviewerOwner,
  readJsonResponse,
  releaseGeminiCredentialCheckout,
  releaseActiveGeminiCheckoutsForSignal,
  reportGeminiCredentialSpend,
  resetGeminiReviewerSessionPreflightForTest,
  resetGeminiCredentialCheckoutQueueForTest,
  resetGeminiSignalReleaseForTest,
  resolveAgyArgvMaxBytes,
  resolveAgyAuthProbeTimeoutMs,
  resolveAgyChunkMaxChunks,
  resolveAgyCliPath,
  resolveAgyOversizedReviewRoute,
  resolveAgyPrintTimeoutMs,
  resolveStreamedReviewerModelTimeoutMs,
  resolveAgyChunkTimeoutPlan,
  resolveAgyReviewerSubprocessTimeoutMs,
  resolveClaudeAuthProbeTimeoutMs,
  resolveClaudeCliPath,
  resolveClaudeLaunchctlUidForSpawn,
  resolveClaudeReviewerOAuthTransport,
  resolveCodexAuthPath,
  resolveCodexCliPath,
  resolveCodexExecOverrides,
  resolveReviewerExecution,
  resolveReviewerExecutionAsync,
  reviewerExecutionHarness,
  geminiRequestedThinkingLevel,
  resolveCqpBrokerConfig,
  resolveGeminiAntigravityModel,
  resolveGeminiCheckoutConflictBackoffMs,
  resolveGeminiCheckoutConflictRetries,
  resolveGeminiCheckoutConflictWindowMs,
  resolveGeminiCliPath,
  resolveGeminiOAuthCredsPath,
  resolveGeminiReviewerModel,
  resolveGeminiReviewerSessionParent,
  resolveGeminiRuntime,
  resolveGeminiRuntimeForReview,
  resolveProgressTimeoutMs,
  resolveReviewerMetadata,
  resolveReviewerTimeoutMs,
  reviewAgyOversizedInChunks,
  reviewWithClaude,
  reviewWithCodex,
  reviewWithGemini,
  sanitizeAgyReviewOutput,
  shouldRecoverCodexWithOAuth,
  shouldPurgeGeminiReviewerSessionDir,
  spawnAgyReview,
  spawnCaptured,
  spawnClaude,
  spawnCodexReview,
  spawnGeminiReview,
  spawnWithInput,
  splitDiffForAgyChunks,
  splitOversizedPatchByLines,
  splitPatchHeaderAndBodyLines,
  stringifyGeminiBrokerReason,
  stripCodexRuntimeNoise,
  trackGeminiCheckoutForSignalRelease,
  withGeminiSubprocessRetry,
};

export {
  resolveAgyChunkMaxChunks,
  resolveReviewerExecution,
  resolveReviewerExecutionAsync,
  dispatchReviewerModel,
  reviewAgyOversizedInChunks,
  reviewWithClaude,
  reviewWithCodex,
  reviewWithGemini,
  resolveAgyOversizedReviewRoute,
  resolveGeminiRuntimeForReview,
  resolveReviewerMetadata,
  estimateTokensFromText,
  execFileWithTransientRetry,
  previewText,
  prepareClaudeOAuthEnv,
  CLAUDE_CLI,
  CODEX_CLI,
  GEMINI_CLI,
  AGY_CLI,
  assertClaudeOAuth,
  assertCodexOAuth,
  spawnCaptured,
  resolveClaudeLaunchctlUidForSpawn,
  __test__,
};
