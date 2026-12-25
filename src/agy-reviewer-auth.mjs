import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { resolveReviewCliPathAsync } from './review-cli-resolver.mjs';
import { spawn } from 'node:child_process';

const DEFAULT_SAFE_EXEC_MAX_BUFFER = 1024 * 1024;

function reapProcessGroup(child) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (err) {
    if (err?.code === 'ESRCH') return;
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

// execFile-compatible adapter used as the default probe runner.
//
// `agy` spawns a long-lived language-server child that inherits its parent's
// stdout/stderr. A plain execFile resolves only on stdio EOF, which never
// arrives because that grandchild keeps the pipes open — so `agy models`
// wedges until the probe timeout even though agy itself exits in ~2s (and the
// timeout is then mis-reported as `agy-probe-timeout`/transient and retried).
//
// This spawns the probe in its own (detached) process group, accumulates
// output, and the instant the MAIN process exits it SIGKILLs the group to reap
// that orphaned grandchild. That releases the inherited pipes so 'close' fires
// and we settle with agy's real output and exit status. We resolve on 'close'
// (not 'exit') so all buffered output is drained first — no data loss. The
// keychain `security` probe shares this path harmlessly (no grandchild to
// reap). Kept self-contained (node builtins only) on purpose: this module is
// imported by the watcher startup preflight, and pulling in heavier siblings
// perturbs harnesses that stub them.
//
// Keep ALL future agy preflights on this adapter (or a file-redirect spawn) -
// never a bare execFile / `$(...)` / `subprocess.run(capture_output=True)`.
async function safeExecFile(command, args, { env, timeout = 0, maxBuffer = DEFAULT_SAFE_EXEC_MAX_BUFFER } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let timer = null;

    const finalize = (fn) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    if (timeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        reapProcessGroup(child);
      }, timeout);
    }

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= maxBuffer) {
        stdout += chunk;
        return;
      }
      reapProcessGroup(child);
      finalize(() => {
        const err = new Error(`Command failed: stdout maxBuffer exceeded (${maxBuffer} bytes)`);
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      });
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= maxBuffer) {
        stderr += chunk;
        return;
      }
      reapProcessGroup(child);
      finalize(() => {
        const err = new Error(`Command failed: stderr maxBuffer exceeded (${maxBuffer} bytes)`);
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      });
    });

    child.on('error', (err) => finalize(() => {
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    }));

    // Reap orphaned group members the moment the main process exits, so the
    // inherited stdout/stderr pipes reach EOF and 'close' can fire.
    child.on('exit', () => reapProcessGroup(child));

    child.on('close', (code, signal) => finalize(() => {
      if (timedOut) {
        const err = new Error(`Command timed out after ${timeout}ms`);
        err.killed = true;
        err.signal = 'SIGTERM';
        err.timedOut = true;
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const err = new Error(`Command failed (exit ${code ?? signal})`);
      err.code = code;
      err.signal = signal;
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    }));
  });
}

const AGY_KEYCHAIN_SERVICE = 'gemini';
const AGY_KEYCHAIN_ACCOUNT = 'antigravity';
const DEFAULT_AGY_KEYCHAIN_RELATIVE_PATH = 'Library/Keychains/login.keychain-db';
const DEFAULT_AGY_AUTH_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_AGY_AUTH_PROBE_MAX_ATTEMPTS = 3;
const DEFAULT_AGY_AUTH_PROBE_RETRY_BACKOFF_MS = 250;
const DEFAULT_AGY_AUTH_PROBE_SUCCESS_TTL_MS = 60_000;
const AGY_KEYCHAIN_REMEDIATION =
  'Antigravity reviewer auth requires launchd-spawned airlock processes to read the per-user keychain item. '
  + 'Known remediation: unlock the airlock keychain before daemon-spawned work runs and grant command-line access with '
  + 'security set-generic-password-partition-list -S apple-tool:,apple: -s gemini -a antigravity -k <keychain-password>.';
const AGY_TRANSIENT_REMEDIATION =
  'Antigravity agy auth preflight hit a transient agy transport failure. Retry after the local agy/network path is healthy; '
  + 'if this persists, run `agy models` under the same launchd user environment and inspect stderr.';
const AGY_AUTH_SUCCESS_CACHE = new Map();

// Name the keychain explicitly instead of relying on the caller's default search
// list. `security find-generic-password` with no keychain operand searches the
// search list of the calling *security session*; under the system bootstrap
// namespace (a root-launched watcher running as the airlock user) the per-user
// login keychain is not in that list, so the item resolved fine from a login
// shell and missed under launchd. That produced a permanent `keychain-missing`
// verdict for the gemini lane even though the item existed and was readable.
// `modules/worker-pool/bin/agy-keychain-bootstrap-start` already writes and
// re-reads this item with an explicit `AGY_KEYCHAIN_PATH`; this keeps the reader
// on the same contract as the writer.
function resolveAgyKeychainPath(env = process.env) {
  const explicit = String(env?.AGY_KEYCHAIN_PATH ?? '').trim();
  if (explicit) return explicit;
  const home = String(env?.HOME ?? '').trim();
  if (!home) return '';
  return `${home.replace(/\/+$/, '')}/${DEFAULT_AGY_KEYCHAIN_RELATIVE_PATH}`;
}

function agyKeychainProbeArgs(env = process.env) {
  const args = ['find-generic-password', '-s', AGY_KEYCHAIN_SERVICE, '-a', AGY_KEYCHAIN_ACCOUNT];
  // Fall back to the session default search list when HOME is unset rather than
  // passing an empty operand, which `security` would reject outright.
  const keychainPath = resolveAgyKeychainPath(env);
  if (keychainPath) args.push(keychainPath);
  return args;
}

function resolveAgyAuthProbeTimeoutMs(env = process.env) {
  const parsed = Number.parseInt(env.AGY_AUTH_PROBE_TIMEOUT_MS || '', 10);
  return loadAwareTimeoutMs(Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AGY_AUTH_PROBE_TIMEOUT_MS);
}

function resolveAgyAuthProbeMaxAttempts(env = process.env) {
  const parsed = Number.parseInt(env.AGY_AUTH_PROBE_MAX_ATTEMPTS || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AGY_AUTH_PROBE_MAX_ATTEMPTS;
}

function resolveAgyAuthProbeRetryBackoffMs(env = process.env) {
  const parsed = Number.parseInt(env.AGY_AUTH_PROBE_RETRY_BACKOFF_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_AGY_AUTH_PROBE_RETRY_BACKOFF_MS;
}

function resolveAgyAuthProbeSuccessTtlMs(env = process.env) {
  const parsed = Number.parseInt(env.AGY_AUTH_PROBE_SUCCESS_TTL_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_AGY_AUTH_PROBE_SUCCESS_TTL_MS;
}

function isTimeoutError(err) {
  return (err?.killed === true && err?.signal === 'SIGTERM')
    || err?.code === 'ETIMEDOUT'
    || /timed out|timeout/i.test(String(err?.message || ''));
}

function isRetryableAgyModelsProbeError(err) {
  const detail = [
    err?.code,
    err?.message,
    err?.stderr,
    err?.stdout,
  ].filter(Boolean).join('\n').toLowerCase();
  return /\b(etimedout|econnreset|econnrefused|ehostunreach|eai_again|enotfound|epipe|eagain|tls)\b/.test(detail)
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
    || detail.includes('504');
}

function formatDetail(err) {
  return String(err?.stderr || err?.stdout || err?.message || '').trim();
}

function keychainMissingFromError(err) {
  const detail = formatDetail(err);
  return err?.code === 44
    || /the specified item could not be found in the keychain/i.test(detail);
}

function failure(reason, detail = '', remediation = AGY_KEYCHAIN_REMEDIATION) {
  return {
    ok: false,
    reason,
    keychainItem: `${AGY_KEYCHAIN_SERVICE}/${AGY_KEYCHAIN_ACCOUNT}`,
    probe: 'agy models',
    detail,
    remediation,
  };
}

async function runProbe(command, args, { execFileImpl, timeout, env }) {
  return execFileImpl(command, args, {
    env,
    timeout,
    maxBuffer: 1024 * 1024,
  });
}

function isRetriableAgyAuthFailure(result) {
  return result?.reason === 'keychain-probe-timeout'
    || result?.reason === 'agy-probe-timeout'
    || result?.reason === 'agy-probe-transient';
}

function withAttemptDetail(result, attempt, maxAttempts) {
  if (!result || result.ok || !isRetriableAgyAuthFailure(result) || maxAttempts <= 1) {
    return result;
  }
  const detail = result.detail
    ? `${result.detail}; attempt ${attempt}/${maxAttempts}`
    : `attempt ${attempt}/${maxAttempts}`;
  return { ...result, detail };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function agyAuthSuccessCacheKey({ agyCli, env, keychainOnly, securityCli, timeoutMs }) {
  return JSON.stringify({
    agyCli,
    keychainOnly,
    securityCli,
    ...(!keychainOnly ? { timeoutMs } : {}),
    home: env?.HOME || '',
    // Keep the resolved keychain path in the key so an AGY_KEYCHAIN_PATH override
    // cannot be masked by a success cached against a different keychain.
    keychainPath: resolveAgyKeychainPath(env),
    logname: env?.LOGNAME || '',
    path: env?.PATH || '',
    user: env?.USER || '',
  });
}

function clearAgyReviewerAuthCache() {
  AGY_AUTH_SUCCESS_CACHE.clear();
}

async function checkAgyReviewerKeychain({
  env = process.env,
  execFileImpl = safeExecFile,
  timeoutMs = resolveAgyAuthProbeTimeoutMs(env),
  securityCli = 'security',
} = {}) {
  try {
    await runProbe(securityCli, agyKeychainProbeArgs(env), {
      execFileImpl,
      timeout: timeoutMs,
      env,
    });
  } catch (err) {
    if (isTimeoutError(err)) return failure('keychain-probe-timeout', 'security keychain probe timed out');
    if (keychainMissingFromError(err)) return failure('keychain-missing', formatDetail(err));
    return failure('keychain-probe-failed', formatDetail(err));
  }
  return { ok: true };
}

async function checkAgyReviewerAuthOnce({ agyCli, env, execFileImpl, timeoutMs, securityCli }) {
  const keychain = await checkAgyReviewerKeychain({ env, execFileImpl, timeoutMs, securityCli });
  if (!keychain.ok) return keychain;

  try {
    const { stdout = '' } = await runProbe(agyCli, ['models'], {
      execFileImpl,
      timeout: timeoutMs,
      env,
    });
    if (!String(stdout || '').trim()) {
      return failure('agy-probe-empty', '`agy models` returned empty stdout');
    }
  } catch (err) {
    if (isTimeoutError(err)) return failure('agy-probe-timeout', '`agy models` timed out', AGY_TRANSIENT_REMEDIATION);
    if (isRetryableAgyModelsProbeError(err)) {
      return failure('agy-probe-transient', formatDetail(err), AGY_TRANSIENT_REMEDIATION);
    }
    return failure('agy-probe-failed', formatDetail(err));
  }

  return {
    ok: true,
    reason: null,
    keychainItem: `${AGY_KEYCHAIN_SERVICE}/${AGY_KEYCHAIN_ACCOUNT}`,
    probe: 'agy models',
    remediation: AGY_KEYCHAIN_REMEDIATION,
  };
}

async function checkAgyReviewerAuth({
  agyCli = null,
  env = process.env,
  keychainOnly = false,
  execFileImpl = safeExecFile,
  timeoutMs = resolveAgyAuthProbeTimeoutMs(env),
  securityCli = 'security',
  maxAttempts = resolveAgyAuthProbeMaxAttempts(env),
  retryBackoffMs = resolveAgyAuthProbeRetryBackoffMs(env),
  successTtlMs = resolveAgyAuthProbeSuccessTtlMs(env),
  sleepImpl = sleep,
  cacheSuccess,
  nowMs = Date.now(),
} = {}) {
  if (!keychainOnly) agyCli ||= await resolveReviewCliPathAsync('agy', env);
  const attempts = Math.max(1, maxAttempts);
  const useSuccessCache = (cacheSuccess ?? execFileImpl === safeExecFile) && successTtlMs > 0;
  const cacheKey = useSuccessCache
    ? agyAuthSuccessCacheKey({ agyCli, env, keychainOnly, securityCli, timeoutMs })
    : null;
  if (cacheKey) {
    const cached = AGY_AUTH_SUCCESS_CACHE.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return { ...cached.result, cached: true };
    }
    AGY_AUTH_SUCCESS_CACHE.delete(cacheKey);
  }
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const options = { agyCli, env, execFileImpl, timeoutMs, securityCli };
    const result = keychainOnly
      ? await checkAgyReviewerKeychain(options)
      : await checkAgyReviewerAuthOnce(options);
    if (result.ok || !isRetriableAgyAuthFailure(result) || attempt === attempts) {
      const finalResult = withAttemptDetail(result, attempt, attempts);
      if (cacheKey && finalResult?.ok) {
        AGY_AUTH_SUCCESS_CACHE.set(cacheKey, {
          expiresAtMs: nowMs + successTtlMs,
          result: finalResult,
        });
      }
      return finalResult;
    }
    if (retryBackoffMs > 0) {
      await sleepImpl(retryBackoffMs);
    }
  }
}

export {
  DEFAULT_AGY_AUTH_PROBE_MAX_ATTEMPTS,
  DEFAULT_AGY_AUTH_PROBE_RETRY_BACKOFF_MS,
  DEFAULT_AGY_AUTH_PROBE_SUCCESS_TTL_MS,
  AGY_KEYCHAIN_SERVICE,
  AGY_KEYCHAIN_ACCOUNT,
  AGY_KEYCHAIN_REMEDIATION,
  AGY_TRANSIENT_REMEDIATION,
  DEFAULT_AGY_AUTH_PROBE_TIMEOUT_MS,
  DEFAULT_AGY_KEYCHAIN_RELATIVE_PATH,
  agyKeychainProbeArgs,
  resolveAgyKeychainPath,
  checkAgyReviewerAuth,
  clearAgyReviewerAuthCache,
  resolveAgyAuthProbeMaxAttempts,
  resolveAgyAuthProbeRetryBackoffMs,
  resolveAgyAuthProbeSuccessTtlMs,
  resolveAgyAuthProbeTimeoutMs,
  safeExecFile,
};
