import { isReviewCliResolutionFailure } from './review-cli-resolver.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { resolveHqRoot } from './hq-root.mjs';
// ITP-11: agy logins are execution holders for gemini-reviewer. CCX-08
// identity-named exports/env fields remain compatibility transport only.
//
// `reviewer.gemini.identities` is an ordered list of OS users. Unset (or a
// list naming only the HQ owner) is one identity: the HQ owner the watcher
// runs as, running agy directly without sudo, exactly as before this module
// existed. Every other entry is an "added" identity: a dedicated reviewer OS
// user the HQ owner reaches only through `sudo -n -H -u <user>` and the three
// root-owned pinned commands CCX-07 installs (agy, keychain helper, workspace
// helper). Nothing here reads or writes that user's HOME or keychain directly.
//
// This module holds the watcher-side identity pool (cap = ready identities,
// one lease per Gemini review, readiness with settings-drift isolation and
// automatic re-admission, startup sweep) and the reviewer-child helpers that
// stream the review snapshot into the reviewer's scratch copy, run agy there
// and clean it up.
//
// The HQ owner cannot signal a process that runs as an added identity, so it
// cannot reap agy or agy's language server there the way it does on the
// HQ-owner path. Two things keep that safe: the reviewer child captures agy's
// output through files, not pipes, so a leftover descendant cannot hold the
// capture open; and an identity is leased again only after no review process
// of its own is left running (agyReviewSurvivors: agy, its language server
// and whatever shares their process group, but not the per-user system agents
// launchd starts for that user), so a surviving agy never shares a HOME with
// the next review.
//
// Holder claims are durable, locked by OS user, and mirrored into the
// reviewer run record (`subjectContext.agyHolderLease`, with the old
// `agyIdentityLease` field retained for rolling readers). cli-direct reviewer
// children outlive a watcher bounce, so every readiness pass re-reads the
// active run records and keeps an identity out while a review from a previous
// watcher still runs on it.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  readReviewerRunRecord, reapStaleLaunchingReviewerRunRecord, REVIEWER_LAUNCH_GRACE_MS, scanActiveReviewerRunRecords,
} from './adapters/reviewer-runtime/run-state.mjs';
import { checkAgyReviewerAuth } from './agy-reviewer-auth.mjs';
import { readGeminiQuotaCooldown, readGeminiQuotaCooldownForIdentities } from './gemini-quota-cooldown.mjs';
import { deliverAlert } from './alert-delivery.mjs';
import { isPgidAlive, PGID_IDENTITY_TOLERANCE_MS, verifyPgidIdentity } from './process-group-identity.mjs';
import { resolveGeminiReviewerIdentities, resolveGeminiRuntime, resolveGeminiAntigravityModel, resolveGeminiReviewerTokenPools } from './role-config.mjs';
import { loadConfigCached, loadGeminiReviewerConfigCached } from './config-loader.mjs';
import { warnPoolConfigConflict } from './pool-config-conflict.mjs';
import { readIdentityTokenPools } from './identity-token-snapshot.mjs';
import { createAgyHolderLeaseStore, agyLeaseOwnerAlive } from './agy-holder-leases.mjs';
import { resolveAdversarialReviewStateDir } from './reviewer-fence.mjs';
import { prepareReviewerHarnessCwd } from './reviewer-workspace.mjs';
import { scrubOAuthFallbackEnv } from './secret-source/env.mjs';

// Fixed install path of the pinned commands (CCX-07 setup-reviewer-os-user.sh).
// The sudoers entry names exactly these three by absolute path.
const AGY_REVIEWER_LIBEXEC_DIR = '/usr/local/libexec/agent-os';
const AGY_REVIEWER_SUDO = '/usr/bin/sudo';
const AGY_REVIEWER_TAR = '/usr/bin/tar';
const AGY_REVIEWER_PS = '/bin/ps';
const AGY_REVIEWER_PINNED_AGY = 'agy-reviewer-agy';
const AGY_REVIEWER_KEYCHAIN_HELPER = 'agy-reviewer-keychain-helper';
const AGY_REVIEWER_WORKSPACE_HELPER = 'agy-reviewer-workspace-helper';

// Mirrors agy-reviewer-common.sh (CCX-07); the pinned commands enforce the
// same patterns, these only fail earlier and louder.
const AGY_REVIEWER_USER_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const AGY_REVIEWER_REVIEW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const AGY_REVIEWER_SETTINGS_KEYS = Object.freeze([
  'AGY_KEYCHAIN_PATH',
  'ALL_PROXY',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'all_proxy',
  'https_proxy',
  'http_proxy',
  'no_proxy',
]);
// Comparison filler: keep equal to the bootstrap's canonical settings filler.
const AGY_REVIEWER_KEYCHAIN_RELATIVE_PATH = 'Library/Keychains/agy-reviewer.keychain-db';
// Distinct initial readiness failures one added identity logs before it is
// first ready. A reason that carries per-pass detail (survivor pids, helper
// stderr) is distinct on every pass and would otherwise log, and be kept,
// on every pass.
const AGY_INITIAL_FAILURE_LOG_LIMIT = 16;
const DEFAULT_DISPATCH_WORKER_USER = 'agentos-worker';
const DISPATCH_WORKER_USER_ENV = ['AGENT_OS_WORKER_RUN_AS_USER', 'HQ_WORKER_RUN_AS_USER'];

// The reviewer child learns its leased identity from these (set by the
// reviewer-runtime adapter in the child env only, never in the watcher's).
const AGY_IDENTITY_USER_ENV = 'ADVERSARIAL_REVIEW_AGY_IDENTITY_USER';
const AGY_IDENTITY_REVIEW_ID_ENV = 'ADVERSARIAL_REVIEW_AGY_REVIEW_ID';

// sudo's env_reset strips the caller's environment anyway (no SETENV); pass a
// minimal one so nothing even reaches sudo itself.
const PINNED_COMMAND_ENV = Object.freeze({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' });

const HELPER_TIMEOUT_MS = 30_000;
// After a helper exits, how long its output pipes may stay open (a descendant
// it left can hold them) before the capture settles without them.
const PIPE_DRAIN_MS = 2_000;
const KILL_GRACE_MS = 2_000;
// The keychain helper bounds its authenticated probe at 60s.
const PROBE_TIMEOUT_MS = 90_000;
const EXTRACT_TIMEOUT_MS = 5 * 60_000;
// Backoff before each re-attempt of a transiently failed snapshot extract.
const EXTRACT_RETRY_DELAYS_MS = Object.freeze([2_000, 10_000]);
const LEASE_WAIT_MS = 5 * 60_000;
const LEASE_POLL_MS = 2_000;
// acquire() runs its own readiness pass when the last one is older than this,
// so a lease never depends on which dispatch path ran before it.
const READINESS_MAX_AGE_MS = 60_000;
// A review that could not lease an identity. Transient, and deliberately not
// `reviewer-timeout`: no reviewer ran, so nothing timed out.
const AGY_IDENTITY_UNAVAILABLE_FAILURE_CLASS = 'agy-identity-unavailable';
const STATE_SUBDIR = ['state', 'agy-reviewer-identities'];
// sudo keeps the caller's cwd, and an added identity cannot enter the HQ
// owner's 0700 snapshot or per-user TMPDIR. agy runs as that user from an
// empty world-traversable dir here and reaches its scratch copy via --add-dir.
const AGY_IDENTITY_CWD_PARENT = '/private/tmp';
// Where the cli-direct reviewer runtime keeps its run records (the watcher's
// ROOT): this module lives in <root>/src.
const DEFAULT_RUN_STATE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// An identity draining this long, or a Gemini lane with no ready identity for
// this long, pages the operator (then at most once per this interval).
const IDENTITY_ALERT_AFTER_MS = 15 * 60_000;
const IDENTITY_DOWN_AFTER_MS = 60 * 60_000;
const IDENTITY_DOWN_REPEAT_MS = 24 * IDENTITY_DOWN_AFTER_MS;
const TRANSIENT_IDENTITY_HOLDS = new Set([
  'no readiness pass yet',
  'holder leased by another watcher',
  'holder release pending',
  'holder occupancy could not be cleared',
  'authenticated holder probe required',
  'holder declaration changed during authenticated probe',
]);
// Process names a review as an identity starts: the pinned agy wrapper, agy,
// and agy's language server. Matched on the basename, and tolerant of macOS's
// 16-character p_comm truncation. The helper verbs (keychain, workspace) are
// deliberately absent.
const AGY_REVIEW_PROCESS_RE = /^(?:agy|agy-reviewer-agy|antigravity.*|language[_-]server.*)$/i;

class AgyReviewerIdentityError extends Error {
  constructor(message, { reason = 'agy-identity-failed', detail = '', transient = false } = {}) {
    super(message);
    this.name = 'AgyReviewerIdentityError';
    this.reason = reason;
    this.detail = detail;
    this.transient = transient;
  }
}

function resolveHqOwner() {
  return userInfo().username;
}

// The dispatch-worker user(s): `agentos-worker` always, plus whatever the
// DBH-07 run-as knob names. No reviewer identity may ever be one of them.
function resolveDispatchWorkerUsers(env = process.env) {
  const users = new Set([DEFAULT_DISPATCH_WORKER_USER]);
  for (const name of DISPATCH_WORKER_USER_ENV) {
    const value = String(env?.[name] || '').trim();
    if (value) users.add(value);
  }
  return users;
}

function identityRefusal(user, { workerUsers }) {
  if (!AGY_REVIEWER_USER_RE.test(user)) return `refusing identity ${JSON.stringify(user)}: not a local user name`;
  if (user === 'root') return 'refusing identity root';
  if (workerUsers.has(user)) {
    return `refusing identity ${user}: it is the dispatch-worker user, and no reviewer credential may live under it`;
  }
  return null;
}

// The identity plan for one configured list. `multi` is false exactly when
// behaviour must stay as it was before CCX-08: the cli runtime, the key unset,
// or a list naming only the HQ owner.
function resolveAgyReviewerIdentityPlan({
  identities = [],
  runtime = 'antigravity',
  hqOwner = resolveHqOwner(),
  env = process.env,
} = {}) {
  const single = { multi: false, hqOwner, identities: [{ user: hqOwner, hqOwner: true }], refused: [] };
  if (runtime !== 'antigravity') return single;
  const ordered = [...new Set((identities || []).map((user) => String(user)))];
  if (!ordered.some((user) => user !== hqOwner)) return single;
  const workerUsers = resolveDispatchWorkerUsers(env);
  const plan = { multi: true, hqOwner, identities: [], refused: [] };
  for (const user of ordered) {
    const refusal = identityRefusal(user, { workerUsers });
    if (refusal) plan.refused.push({ user, reason: refusal });
    else plan.identities.push({ user, hqOwner: user === hqOwner });
  }
  return plan;
}

// ── Settings (mirrors cwp_dispatch.agy_reviewer_identity, CCX-07) ────────────

function canonicalAgySettings(settings, home) {
  const root = String(home || '').replace(/\/+$/, '');
  const lines = [];
  for (const key of AGY_REVIEWER_SETTINGS_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(settings, key)) continue;
    let value = String(settings[key]);
    if (key === 'AGY_KEYCHAIN_PATH' && root && value.startsWith(`${root}/`)) {
      value = `~/${value.slice(root.length + 1)}`;
    }
    lines.push(`${key}=${value}`);
  }
  if (!Object.prototype.hasOwnProperty.call(settings, 'AGY_KEYCHAIN_PATH')) {
    lines.push(`AGY_KEYCHAIN_PATH=~/${AGY_REVIEWER_KEYCHAIN_RELATIVE_PATH}`);
  }
  return lines.sort();
}

// The HQ-owner path's effective agy settings: it runs agy directly, so what
// its environment carries of the settings keys is what agy sees there.
function referenceAgySettingsFromEnv(env = process.env) {
  const present = {};
  for (const key of AGY_REVIEWER_SETTINGS_KEYS) {
    if (env?.[key] !== undefined) present[key] = env[key];
  }
  return canonicalAgySettings(present, env?.HOME || homedir());
}

function agySettingsDrift(reference, effective) {
  const toMap = (lines) => new Map(lines
    .filter((line) => line.includes('='))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const ref = toMap(reference);
  const eff = toMap(effective);
  const drift = [];
  for (const key of [...new Set([...ref.keys(), ...eff.keys()])].sort()) {
    if (!eff.has(key)) drift.push(`${key} is set on the HQ-owner path but not for the identity`);
    else if (!ref.has(key)) drift.push(`${key} is set for the identity but not on the HQ-owner path`);
    else if (ref.get(key) !== eff.get(key)) drift.push(`${key} differs from the HQ-owner path`);
  }
  return drift;
}

function parseHelperKeyValues(stdout) {
  const out = {};
  for (const line of String(stdout || '').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

function settingsLines(stdout) {
  return String(stdout || '').split('\n').filter((line) => line && !line.startsWith('#'));
}

// ── Pinned commands through sudo ────────────────────────────────────────────

function buildPinnedCommand({ user, command, args = [], libexecDir = AGY_REVIEWER_LIBEXEC_DIR, sudo = AGY_REVIEWER_SUDO }) {
  if (!AGY_REVIEWER_USER_RE.test(String(user || ''))) {
    throw new AgyReviewerIdentityError(`refusing identity ${JSON.stringify(user)}: not a local user name`, { reason: 'agy-identity-refused' });
  }
  return { command: sudo, args: ['-n', '-H', '-u', user, join(libexecDir, command), ...args] };
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

// Run one process to completion with a wall-clock bound. `stdin` is a string,
// a Buffer, a readable stream, or null (closed). Never rejects: the caller
// decides what a failure means.
//
// Settlement never waits on pipe EOF alone. A process the pinned command
// starts as an added identity can inherit stdout/stderr and outlive it (agy's
// language server does), and the HQ owner cannot signal it, so `close` may
// never come. Once the direct child exits, output gets `drainMs` to finish;
// after a timeout the kill gets `killGraceMs` and then the same drain. Either
// deadline settles with what was captured and drops the pipes.
function runBoundedProcess(command, args, {
  stdin = null,
  timeoutMs = loadAwareTimeoutMs(HELPER_TIMEOUT_MS),
  env = PINNED_COMMAND_ENV,
  cwd,
  spawnImpl = spawn,
  drainMs = PIPE_DRAIN_MS,
  killGraceMs = KILL_GRACE_MS,
} = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(command, args, { env, cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, signal: null, stdout: '', stderr: String(err?.message || err), timedOut: false, error: err });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let exited = null;
    let drainTimer = null;
    let hardTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      clearTimeout(hardTimer);
      resolve({ stdout, stderr, timedOut, ...result });
    };
    const abandonPipes = () => {
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        try { stream?.destroy(); } catch { /* already closed */ }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, 'SIGTERM');
      setTimeout(() => killGroup(child, 'SIGKILL'), killGraceMs).unref?.();
      hardTimer = setTimeout(() => {
        abandonPipes();
        finish(exited || { code: null, signal: null, pipeHeld: true });
      }, killGraceMs + drainMs);
      hardTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk) => { if (stdout.length < 1024 * 1024) stdout += chunk; });
    child.stderr?.on('data', (chunk) => { if (stderr.length < 64 * 1024) stderr += chunk; });
    child.on('error', (err) => finish({ code: null, signal: null, error: err }));
    child.on('exit', (code, signal) => {
      exited = { code, signal };
      drainTimer = setTimeout(() => {
        abandonPipes();
        finish({ ...exited, pipeHeld: true });
      }, drainMs);
      drainTimer.unref?.();
    });
    child.on('close', (code, signal) => finish({ code, signal }));
    child.stdin?.on('error', () => {});
    if (stdin && typeof stdin.pipe === 'function') {
      stdin.on('error', () => child.stdin?.destroy());
      stdin.pipe(child.stdin);
    } else {
      child.stdin?.end(stdin ?? undefined);
    }
  });
}

async function runPinnedCommand({ user, command, args = [], stdin = null, timeoutMs = loadAwareTimeoutMs(HELPER_TIMEOUT_MS), libexecDir, sudo, spawnImpl }) {
  const pinned = buildPinnedCommand({ user, command, args, libexecDir, sudo });
  return runBoundedProcess(pinned.command, pinned.args, { stdin, timeoutMs, spawnImpl });
}

function describeFailure(label, result) {
  if (result.timedOut) return `${label} timed out`;
  const detail = String(result.stderr || result.error?.message || '').split('\n').map((line) => line.trim()).filter(Boolean).join(' | ').slice(0, 2000);
  return `${label} exited ${result.code ?? result.signal ?? 'abnormally'}${detail ? `: ${detail}` : ''}`;
}

// Processes whose real user is `user`, as `{ pid, pgid, comm }`. `ps` needs no
// privilege for this, and sudo gives the command it runs that real user, so
// this sees agy and anything agy left behind, and also every other process
// that user has (see agyReviewSurvivors). ps exits 1 with no output when
// nothing matches. Never rejects; `ok: false` means the answer is unknown.
async function listUserProcesses({ user, runImpl = runBoundedProcess, ps = AGY_REVIEWER_PS } = {}) {
  if (!AGY_REVIEWER_USER_RE.test(String(user || ''))) {
    return { ok: false, processes: [], error: `not a local user name: ${JSON.stringify(user)}` };
  }
  const result = await runImpl(ps, ['-U', user, '-o', 'pid=,pgid=,comm='], { timeoutMs: loadAwareTimeoutMs(HELPER_TIMEOUT_MS) });
  const stderr = String(result.stderr || '').trim();
  if (result.timedOut || result.error || !(result.code === 0 || (result.code === 1 && !stderr))) {
    return { ok: false, processes: [], error: describeFailure('ps', result) };
  }
  const processes = [];
  for (const line of String(result.stdout || '').split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/u.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const pgid = Number.parseInt(match[2], 10);
    if (pid > 0) processes.push({ pid, pgid, comm: match[3] });
  }
  return { ok: true, processes };
}

function isAgyReviewProcess(proc) {
  return AGY_REVIEW_PROCESS_RE.test(basename(String(proc?.comm || '')));
}

// The processes in `processes` (one identity's, from listUserProcesses) that a
// review left behind:
//   - agy, the pinned agy wrapper or agy's language server, by name;
//   - anything in the process group of one of those;
//   - anything in a process group whose leader is not one of this user's own
//     processes: a group started through sudo (whose leader runs as the HQ
//     owner/root) or one whose leader is gone. Everything a pinned command
//     runs lives in such a group unless it moves itself out.
// Not survivors: the per-user agents launchd starts for the user (cfprefsd,
// distnoted, trustd, secd, ...) and LaunchAgent jobs, which lead their own
// groups, plus anything those start. The pool's own helper calls also match
// the last rule, so the pool never runs this check while one is in flight.
function agyReviewSurvivors(processes = []) {
  const own = new Set(processes.map((proc) => proc.pid));
  const agyGroups = new Set(processes.filter(isAgyReviewProcess).map((proc) => proc.pgid));
  return processes.filter((proc) => isAgyReviewProcess(proc)
    || agyGroups.has(proc.pgid)
    || (proc.pgid !== proc.pid && !own.has(proc.pgid)));
}

// ── Workspace (reviewer child and watcher) ──────────────────────────────────

function assertReviewId(reviewId) {
  if (!AGY_REVIEWER_REVIEW_ID_RE.test(String(reviewId || ''))) {
    throw new AgyReviewerIdentityError(`refusing review id ${JSON.stringify(reviewId)}`, { reason: 'agy-identity-review-id' });
  }
}

// Resolve `promise`, or `onTimeout()` once `ms` elapses first.
function settleWithin(promise, ms, onTimeout) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// A failed pinned helper call worth another attempt: sudo or the helper timed
// out, died on a signal, could not be spawned for lack of a system resource,
// or exited EX_TEMPFAIL (75). Everything else (sudo refusing without a
// password, a missing or non-executable helper, a full disk, a review id that
// already exists) is permanent and fails at once.
const TRANSIENT_SPAWN_ERROR_CODES = new Set(['EAGAIN', 'EBUSY', 'EINTR', 'EMFILE', 'ENFILE', 'ENOMEM']);
const EX_TEMPFAIL = 75;
function helperFailureIsTransient(result) {
  if (!result) return false;
  if (result.timedOut) return true;
  if (result.error) return TRANSIENT_SPAWN_ERROR_CODES.has(String(result.error.code || ''));
  if (result.code === EX_TEMPFAIL) return true;
  if (result.code === null && result.signal) return true;
  return /resource temporarily unavailable/i.test(String(result.stderr || ''));
}

// Stream `sourceDir` as an uncompressed tar into the workspace helper's
// `extract`, running as `user`. It unpacks into a fresh 0700 directory under
// that user's scratch root; no HQ-owned path gains any access for it.
//
// `tar -c` is bounded separately from the helper. A helper that exits (or never
// spawns) before draining stdin leaves tar blocked on a full pipe forever, so
// once the helper settles without a workspace tar is killed rather than
// awaited, and a successful helper leaves tar only `tarGraceMs` to exit.
async function extractAgyReviewWorkspace({
  user,
  reviewId,
  sourceDir,
  runPinnedImpl = runPinnedCommand,
  spawnImpl = spawn,
  tar = AGY_REVIEWER_TAR,
  timeoutMs = loadAwareTimeoutMs(EXTRACT_TIMEOUT_MS),
  tarGraceMs = HELPER_TIMEOUT_MS,
} = {}) {
  assertReviewId(reviewId);
  let archive;
  try {
    archive = spawnImpl(tar, ['-cf', '-', '-C', sourceDir, '.'], { env: PINNED_COMMAND_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    throw new AgyReviewerIdentityError(`archiving the review snapshot for ${user} failed: ${error.message}`, {
      reason: 'agy-identity-extract-failed', transient: helperFailureIsTransient({ error }),
    });
  }
  let tarStderr = '';
  archive.stderr?.on('data', (chunk) => { if (tarStderr.length < 64 * 1024) tarStderr += chunk; });
  archive.stdout?.on('error', () => {});
  const tarExit = new Promise((resolve) => {
    archive.on('error', (err) => resolve({ code: null, error: err }));
    archive.on('close', (code, signal) => resolve({ code, signal }));
  });
  const stopArchive = () => {
    try { archive.stdout?.destroy(); } catch { /* already closed */ }
    try { archive.kill('SIGKILL'); } catch { /* already gone */ }
  };
  let tarTimedOut = false;
  const tarTimer = setTimeout(() => { tarTimedOut = true; stopArchive(); }, timeoutMs);
  tarTimer.unref?.();
  let result = null;
  let dir = '';
  let tarResult;
  try {
    try {
      result = await runPinnedImpl({ user, command: AGY_REVIEWER_WORKSPACE_HELPER, args: ['extract', reviewId], stdin: archive.stdout, timeoutMs });
      dir = result?.code === 0 ? parseHelperKeyValues(result.stdout)['workspace.dir'] || '' : '';
    } finally {
      // The helper is done reading stdin however it ended (including a throw).
      if (!dir) stopArchive();
    }
    if (!dir) {
      tarResult = await settleWithin(tarExit, tarGraceMs, () => ({ code: null, timedOut: true }));
      throw new AgyReviewerIdentityError(describeFailure(`workspace extract as ${user}`, result), {
        reason: 'agy-identity-extract-failed',
        transient: helperFailureIsTransient(result) || tarTimedOut || Boolean(tarResult?.error && helperFailureIsTransient(tarResult)),
      });
    }
    tarResult = await settleWithin(tarExit, tarGraceMs, () => {
      stopArchive();
      return { code: null, timedOut: true, error: new Error(`tar did not exit within ${tarGraceMs}ms of the extract finishing`) };
    });
  } finally {
    clearTimeout(tarTimer);
  }
  if (tarResult.code !== 0) {
    throw new AgyReviewerIdentityError(
      `archiving the review snapshot for ${user} failed: ${String(tarStderr || tarResult.error?.message || tarResult.signal || tarResult.code).trim().slice(0, 200)}`,
      { reason: 'agy-identity-extract-failed', transient: tarTimedOut || helperFailureIsTransient(tarResult) },
    );
  }
  return { user, reviewId, dir };
}

async function cleanupAgyReviewWorkspace({ user, reviewId, runPinnedImpl = runPinnedCommand, log = console } = {}) {
  try {
    assertReviewId(reviewId);
    const result = await runPinnedImpl({ user, command: AGY_REVIEWER_WORKSPACE_HELPER, args: ['cleanup', reviewId] });
    if (result.code !== 0) {
      log.warn?.(`[agy-identities] identity=${user} review=${reviewId} ${describeFailure('workspace cleanup', result)}`);
      return { ok: false, removed: false };
    }
    return { ok: true, removed: parseHelperKeyValues(result.stdout)['workspace.removed'] === 'yes' };
  } catch (err) {
    log.warn?.(`[agy-identities] identity=${user} review=${reviewId} workspace cleanup threw: ${err?.message || err}`);
    return { ok: false, removed: false };
  }
}

async function sweepAgyReviewWorkspaces({ user, runPinnedImpl = runPinnedCommand, log = console } = {}) {
  const result = await runPinnedImpl({ user, command: AGY_REVIEWER_WORKSPACE_HELPER, args: ['sweep'] });
  if (result.code !== 0) {
    log.warn?.(`[agy-identities] identity=${user} ${describeFailure('workspace sweep', result)}`);
    return { user, ok: false, swept: 0 };
  }
  const swept = Number.parseInt(parseHelperKeyValues(result.stdout)['workspace.swept'] || '0', 10) || 0;
  if (swept > 0) log.log?.(`[agy-identities] identity=${user} startup sweep removed ${swept} leaked scratch dir(s)`);
  return { user, ok: true, swept };
}

// The reviewer child's leased identity, from the env the adapter set. Null
// means the HQ-owner path. A malformed or refused identity throws (fail
// closed): it must never silently fall back to the HQ owner's keychain.
function resolveAgyReviewIdentityFromEnv(env = process.env, { hqOwner = resolveHqOwner() } = {}) {
  const user = String(env?.[AGY_IDENTITY_USER_ENV] || '').trim();
  if (!user || user === hqOwner) return null;
  const refusal = identityRefusal(user, { workerUsers: resolveDispatchWorkerUsers(env) });
  if (refusal) throw new AgyReviewerIdentityError(refusal, { reason: 'agy-identity-refused' });
  const reviewId = String(env?.[AGY_IDENTITY_REVIEW_ID_ENV] || '').trim();
  assertReviewId(reviewId);
  return { user, reviewId };
}

// Reviewer child: stage one added-identity review. `run` is `{ user, reviewId }`
// and is filled in place (`cwd`, `workspaceDir`) so the caller's `finally` can
// always hand it to finishAgyIdentityReview, whatever step threw.
//
// The extract runs before any reviewer does, so a transient sudo/helper failure
// is retried here with bounded backoff rather than failing the review. Before
// each re-attempt the review id's scratch copy is cleaned, since a helper that
// timed out may have created it. A permanent failure throws at once. A
// transient one that outlasts the retries throws tagged
// `[agy-identity-unavailable]`: no reviewer ran, so the watcher parks the PR on
// the infra auto-recovery budget instead of charging a review attempt.
async function prepareAgyIdentityReview(run, {
  sourceDir,
  cwdParent = AGY_IDENTITY_CWD_PARENT,
  extractImpl = extractAgyReviewWorkspace,
  cleanupImpl = cleanupAgyReviewWorkspace,
  retryDelaysMs = EXTRACT_RETRY_DELAYS_MS,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console,
} = {}) {
  const launcher = prepareReviewerHarnessCwd(cwdParent, { log, sharedTraversal: true });
  run.cwd = launcher.cwd;
  run.releaseCwd = launcher.release;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const workspace = await extractImpl({ user: run.user, reviewId: run.reviewId, sourceDir });
      run.workspaceDir = workspace.dir;
      return run;
    } catch (err) {
      if (err?.transient !== true) throw err;
      if (attempt >= retryDelaysMs.length) {
        throw new AgyReviewerIdentityError(
          `[${AGY_IDENTITY_UNAVAILABLE_FAILURE_CLASS}] ${err.message} (after ${attempt + 1} attempts)`,
          { reason: 'agy-identity-extract-failed', transient: true },
        );
      }
      log.warn?.(`[agy-identities] identity=${run.user} review=${run.reviewId} ${err.message}; retrying the extract in ${retryDelaysMs[attempt]}ms`);
      const cleanup = await cleanupImpl({ user: run.user, reviewId: run.reviewId, log });
      if (!cleanup?.ok) throw new AgyReviewerIdentityError(
        `[${AGY_IDENTITY_UNAVAILABLE_FAILURE_CLASS}] workspace cleanup failed before extract retry`,
        { reason: 'agy-identity-cleanup-failed', transient: true },
      );
      await sleepImpl(retryDelaysMs[attempt]);
    }
  }
}

// Runs on every exit path of the review (success, failure, timeout). The
// workspace helper's cleanup is idempotent, so the watcher's lease release
// running it again (for a child that was SIGKILLed) is harmless.
async function finishAgyIdentityReview(run, { cleanupImpl = cleanupAgyReviewWorkspace, log = console } = {}) {
  if (!run) return null;
  try {
    return await cleanupImpl({ user: run.user, reviewId: run.reviewId, log });
  } finally { run.releaseCwd?.(); }
}

// ── Watcher-side identity pool ──────────────────────────────────────────────

function readBootstrapRecord(user, { env = process.env } = {}) {
  const hqRoot = resolveHqRoot(env);
  try {
    return JSON.parse(readFileSync(join(hqRoot, ...STATE_SUBDIR, `${user}.json`), 'utf8'));
  } catch {
    return null;
  }
}

// Agent OS owns the comparison and fingerprint recipe. This command only
// reads the world-readable pinned files; it never runs sudo or a helper.
const pinnedCopyWarningReads = new WeakMap();
async function readPinnedCopyWarnings({ env = process.env, runImpl = runBoundedProcess, loadConfigImpl = loadConfigCached } = {}) {
  const root = env.AGENT_OS_DEPLOY_CHECKOUT || loadConfigImpl({ env }).get('roots.deploy');
  if (!root || !isAbsolute(root)) throw new Error('pinned-copy currency requires an absolute deploy checkout');
  let byEnvironment = pinnedCopyWarningReads.get(runImpl);
  if (!byEnvironment) { byEnvironment = new WeakMap(); pinnedCopyWarningReads.set(runImpl, byEnvironment); }
  const at = Date.now();
  const prior = byEnvironment.get(env);
  if (prior?.root === root && at >= prior.at && at - prior.at < 30_000) return prior.promise;
  const promise = (async () => {
    const result = await runImpl(join(root, 'modules/worker-pool/bin/agy-reviewer-identities'), ['currency'], { env });
    if (result.code !== 0 || result.timedOut || result.error) throw new Error(describeFailure('pinned-copy currency', result));
    const warnings = JSON.parse(result.stdout);
    if (!Array.isArray(warnings) || warnings.some(warning => warning?.code !== 'pinned-copy-stale'
      || !/^[a-f0-9]{64}$/.test(warning.fingerprint) || !Array.isArray(warning.files) || !Array.isArray(warning.findings))) {
      throw new Error('invalid pinned-copy currency response');
    }
    return warnings;
  })();
  byEnvironment.set(env, { root, at, promise });
  // Only successful observations retain the TTL; an older failure must not
  // evict a replacement read after the deploy root changes or the TTL expires.
  promise.catch(() => {
    if (byEnvironment.get(env)?.promise === promise) byEnvironment.delete(env);
  });
  return promise;
}

async function defaultCheckHqOwnerAuth({ env, keychainOnly = false }) {
  const { env: scrubbed } = scrubOAuthFallbackEnv({ ...env, HOME: env.HOME || homedir() });
  return checkAgyReviewerAuth({ env: scrubbed, keychainOnly, cacheSuccess: keychainOnly });
}

// AGYSTALELAUNCH-01: a PGID is not an identity. macOS reuses process group
// IDs, so a run record's live PGID is that review only when the group leader
// started with it. `spawnedAt` is stamped before the fork (cli-direct stamps it
// before its preflight), so the leader may start up to the launch grace after
// it, and no earlier than `ps`'s rounding tolerance before it. The result is
// one of:
//   verified   - the leader is this review; the record holds its identity;
//   gone       - no live process group; it does not hold;
//   recycled   - a readable start time proves another process; it does not;
//   unverified - no PGID yet, or the evidence cannot be read. It holds, and a
//                `launching` record only until the launch grace runs out.
// The same rule applies to every state.
async function adoptedRunLiveness(record, { isPgidAliveImpl, verifyPgidIdentityImpl, launchGraceMs }) {
  const pgid = record.pgid;
  if (!Number.isInteger(pgid)) {
    return record.state === 'launching'
      ? { result: 'unverified', detail: 'no process group recorded yet' }
      : { result: 'gone', detail: 'no process group recorded' };
  }
  let alive;
  try {
    alive = isPgidAliveImpl(pgid);
  } catch (err) {
    return { result: 'unverified', detail: `process group ${pgid} probe failed: ${err?.message || err}` };
  }
  if (!alive) return { result: 'gone', detail: `process group ${pgid} is gone` };
  let identity;
  try {
    identity = await verifyPgidIdentityImpl(pgid, record.spawnedAt);
  } catch (err) {
    return { result: 'unverified', detail: `process group ${pgid} identity probe threw: ${err?.message || err}` };
  }
  if (identity?.match) return { result: 'verified', detail: `process group ${pgid} leader started with this review` };
  // An exited leader with live descendants, or no `ps`, gives no start time.
  if (!identity?.startedAt) {
    return { result: 'unverified', detail: `process group ${pgid} identity unreadable: ${identity?.reason || 'no start time'}` };
  }
  const startedMs = Date.parse(identity.startedAt);
  const spawnedMs = Date.parse(record.spawnedAt || '');
  if (Number.isFinite(startedMs) && Number.isFinite(spawnedMs)
    && startedMs >= spawnedMs - PGID_IDENTITY_TOLERANCE_MS && startedMs <= spawnedMs + launchGraceMs) {
    return { result: 'verified', detail: `process group ${pgid} leader started ${identity.startedAt}, within this review's launch` };
  }
  return { result: 'recycled', detail: `process group ${pgid} leader started ${identity.startedAt}, not with this review (spawnedAt ${record.spawnedAt || 'unknown'})` };
}

function formatAgeMs(ms) {
  if (!Number.isFinite(ms)) return 'unknown';
  const s = Math.floor(Math.max(0, ms) / 1000);
  const [d, h, m] = [Math.floor(s / 86_400), Math.floor((s % 86_400) / 3600), Math.floor((s % 3600) / 60)];
  return d ? `${d}d${h}h` : h ? `${h}h${m}m` : m ? `${m}m${s % 60}s` : `${s}s`;
}

function createAgyReviewerIdentityPool({
  env = process.env,
  log = console,
  now = Date.now,
  hqOwner = resolveHqOwner(),
  loadIdentities = () => resolveGeminiReviewerIdentities({ env, loaderImpl: loadGeminiReviewerConfigCached }),
  resolveRuntime = () => resolveGeminiRuntime({ env, loaderImpl: loadGeminiReviewerConfigCached }),
  loadTokenPools = () => resolveGeminiReviewerTokenPools({ env, log }),
  resolveModel = () => resolveGeminiAntigravityModel({ env, loaderImpl: loadGeminiReviewerConfigCached }),
  runPinnedImpl = runPinnedCommand,
  checkHqOwnerAuthImpl = defaultCheckHqOwnerAuth,
  readBootstrapRecordImpl = (user) => readBootstrapRecord(user, { env }),
  readPinnedCopyWarningsImpl = () => readPinnedCopyWarnings({ env }),
  referenceSettings = () => referenceAgySettingsFromEnv(env),
  listUserProcessesImpl = listUserProcesses,
  runStateRootDir = DEFAULT_RUN_STATE_ROOT,
  readQuotaCooldownImpl = (identityUser) => readGeminiQuotaCooldown({
    rootDir: runStateRootDir, env, nowMs: now(), log, hqOwner, identityUser,
  }),
  // `{ records, unreadable }`; a plain array is taken as a complete read.
  readActiveRunRecordsImpl = () => scanActiveReviewerRunRecords(runStateRootDir, { includeTerminalAgyLeases: true }),
  readRunRecordImpl = (sessionUuid) => readReviewerRunRecord(runStateRootDir, sessionUuid),
  isPgidAliveImpl = isPgidAlive,
  verifyPgidIdentityImpl = verifyPgidIdentity,
  // AGYSTALELAUNCH-01: the longest a `launching` record holds its identity
  // without a verified process. Null resolves the load-scaled launch grace on
  // every pass.
  launchGraceMs = null,
  reapStaleLaunchingRecordImpl = (record) => reapStaleLaunchingReviewerRunRecord(runStateRootDir, record, {
    settledAt: new Date(now()).toISOString(),
  }),
  isLeaseOwnerAliveImpl = agyLeaseOwnerAlive,
  deliverAlertImpl = deliverAlert,
  alertAfterMs = IDENTITY_ALERT_AFTER_MS,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  leaseWaitMs = loadAwareTimeoutMs(LEASE_WAIT_MS, { maxMs: Infinity }),
  leasePollMs = LEASE_POLL_MS,
  readinessMaxAgeMs = READINESS_MAX_AGE_MS,
} = {}) {
  const holderStore = createAgyHolderLeaseStore(resolveAdversarialReviewStateDir(runStateRootDir, env));
  const states = new Map();
  let readinessGeneration = null;
  const probes = new Map();
  // Pinned-command calls the pool itself has running as a user (readiness,
  // probe, cleanup). They look like review processes to agyReviewSurvivors.
  const helpersInFlight = new Map();
  let lastReadinessAt = null;
  let readinessInFlight = null;
  let noReadySince = null;
  let noReadyAlertedAt = null;
  let unreadableRunRecords = [];
  const reapFailuresLogged = new Set();
  const notifiedPinnedCopies = new Set();

  async function pinnedCopyWarnings(plan) {
    const users = plan.identities.filter(identity => !identity.hqOwner).map(identity => identity.user).sort();
    if (!users.length) return [];
    let warnings;
    try {
      warnings = await readPinnedCopyWarningsImpl();
    } catch (error) {
      // Unknown currency must not erase a security finding or invent drift.
      log.warn?.(`[agy-identities] pinned-copy currency unavailable: ${error.message}`);
      return [{ code: 'pinned-copy-currency-unavailable', findings: [error.message] }];
    }
    for (const warning of warnings) {
      if (notifiedPinnedCopies.has(warning.fingerprint)) continue;
      try {
        await deliverAlertImpl(`agy reviewer pinned-copy-stale (identities keep serving): ${warning.findings.join('; ')}. From the deploy checkout run: sudo scripts/setup-reviewer-os-user.sh --apply; then ${users.map(user => `sudo scripts/verify-reviewer-os-user.sh --user ${user}`).join('; ')}`, {
          event: 'reviewer.agy_pinned_copy_stale',
          payload: { fingerprint: warning.fingerprint, files: warning.files, users },
        });
        notifiedPinnedCopies.add(warning.fingerprint);
      } catch (error) {
        log.warn?.(`[agy-identities] failed to queue pinned-copy-stale: ${error.message}`);
      }
    }
    return warnings;
  }

  function runHelper(opts) {
    const user = opts.user;
    helpersInFlight.set(user, (helpersInFlight.get(user) || 0) + 1);
    return Promise.resolve()
      .then(() => runPinnedImpl(opts))
      .finally(() => {
        const left = (helpersInFlight.get(user) || 1) - 1;
        if (left > 0) helpersInFlight.set(user, left);
        else helpersInFlight.delete(user);
      });
  }

  function alert(message, { event, payload }) {
    log.error?.(`[agy-identities] ALERT: ${message}`);
    Promise.resolve()
      .then(() => deliverAlertImpl(message, { event, payload }))
      .catch((err) => log.warn?.(`[agy-identities] failed to queue alert ${event}: ${err?.message || err}`));
  }

  function currentPlan() {
    try {
      const runtime = resolveRuntime();
      if (runtime !== 'antigravity') return resolveAgyReviewerIdentityPlan({ runtime, hqOwner, env });
      const legacy = loadIdentities() || [];
      const raw = loadTokenPools();
      const pools = raw.identity_token_pools === undefined ? {} : raw.identity_token_pools;
      const undeclared = pools && typeof pools === 'object' && !Array.isArray(pools)
        && !Object.hasOwn(pools, 'gemini-reviewer');
      const oauth = readIdentityTokenPools(undeclared ? {} : raw,
        { legacyGeminiHolders: legacy.length ? legacy : undefined });
      const members = oauth.identity_token_pools['gemini-reviewer'];
      const users = members ? members.map(id => oauth.token_accounts[id].holder_user) : (legacy.length ? legacy : [hqOwner]);
      const plan = resolveAgyReviewerIdentityPlan({ identities: users, runtime, hqOwner, env });
      // Antigravity always has one slot per holder, including an owner-only
      // installation. Other runtimes retain their existing broker path.
      plan.multi = true;
      plan.identities = [...new Set(users)].flatMap(user => {
        const refusal = identityRefusal(user, { workerUsers: resolveDispatchWorkerUsers(env) });
        if (refusal) return [];
        const index = members ? users.indexOf(user) : -1;
        return [{ user, hqOwner: user === hqOwner,
          tokenAccountId: members ? members[index] : `agy-${createHash('sha256').update(user).digest('hex').slice(0, 32)}`,
          allowedModels: members ? oauth.token_accounts[members[index]].allowed_models : null }];
      });
      // Fingerprint the validated non-secret declaration. A readiness result
      // from a prior membership/model generation cannot admit new work.
      plan.model = resolveModel();
      plan.generation = createHash('sha256').update(JSON.stringify({ holders: plan.identities, model: plan.model })).digest('hex');
      return plan;
    } catch (error) {
      if (!warnPoolConfigConflict(error, log)) {
        log.warn?.(`[agy-identities] holder declaration unreadable; admission held: ${error.message}`);
      }
      return { multi: true, hqOwner, identities: [], refused: [], generation: 'invalid' };
    }
  }

  function stateFor(identity) {
    let state = states.get(identity.user);
    if (!state) {
      // Fail closed: an added identity is not leased before its first
      // readiness pass, and that pass starts with a survivor check, so a
      // review process left from before a watcher restart keeps it out. The
      // HQ owner starts ready, as it always has.
      state = {
        user: identity.user,
        hqOwner: identity.hqOwner,
        ready: identity.hqOwner,
        reasons: identity.hqOwner ? [] : ['no readiness pass yet'],
        warnings: [],
        initialFailureReasonSets: new Set(),
        needsProbe: false,
        keychainMissing: false,
        probeFailureReason: null,
        draining: !identity.hqOwner,
        drainingSince: identity.hqOwner ? null : now(),
        drainAlertedAt: null,
        adopted: [],
        pendingCleanup: new Set(),
        lease: null,
        releasing: false,
        bootstrapCheckedAt: null,
      };
      states.set(identity.user, state);
    }
    return state;
  }

  function transition(state, ready, reasons = []) {
    const was = state.ready;
    state.ready = ready;
    state.reasons = reasons;
    if (was && !ready) {
      log.warn?.(`[agy-identities] identity=${state.user} isolated: ${reasons.join('; ') || 'readiness failed'}`);
    } else if (!was && ready) {
      log.log?.(`[agy-identities] identity=${state.user} ${state.everReady ? 're-admitted' : 'ready'}`);
    } else if (!ready && !state.hqOwner && !state.everReady) {
      // Added identities start not ready: report each distinct initial failure
      // even without a ready -> not-ready transition, but do not repeat it.
      const reasonSet = JSON.stringify([...new Set(reasons)].sort());
      const seen = state.initialFailureReasonSets;
      if (!seen.has(reasonSet) && seen.size < AGY_INITIAL_FAILURE_LOG_LIMIT) {
        seen.add(reasonSet);
        log.warn?.(`[agy-identities] identity=${state.user} not ready: ${reasons.join('; ') || 'readiness failed'}`);
        if (seen.size === AGY_INITIAL_FAILURE_LOG_LIMIT) {
          log.warn?.(`[agy-identities] identity=${state.user} further distinct readiness failures are not logged until it is first ready`);
        }
      }
    }
    if (ready) {
      state.everReady = true;
      state.initialFailureReasonSets.clear();
    }
  }

  function setDraining(state, draining) {
    if (draining && !state.draining) state.drainingSince = now();
    if (!draining) {
      state.drainingSince = null;
      state.drainAlertedAt = null;
    }
    state.draining = draining;
  }

  // A drain that has not cleared within the alert bound pages the operator:
  // a process that never exits keeps the identity out until someone ends it.
  function maybeAlertDraining(state) {
    if (!state.draining || state.drainingSince === null) return;
    const at = now();
    if (at - state.drainingSince < alertAfterMs) return;
    if (state.drainAlertedAt !== null && at - state.drainAlertedAt < alertAfterMs) return;
    state.drainAlertedAt = at;
    const minutes = Math.round((at - state.drainingSince) / 60_000);
    alert(`agy reviewer identity ${state.user} has not been leasable for ${minutes} min: ${state.reasons.join('; ') || 'draining'}`, {
      event: 'reviewer.agy_identity_draining',
      payload: { user: state.user, minutes, reasons: [...state.reasons] },
    });
  }

  async function maybeAlertIdentityDown(state) {
    const { user, reasons } = state;
    try {
      if (!state.ready && (state.draining || state.adopted.length || state.foreignLease
        || state.releasing || state.pendingRelease || readQuotaCooldownImpl(user)
        || reasons.every(reason => TRANSIENT_IDENTITY_HOLDS.has(reason)))) return;
      const at = now();
      const since = await holderStore.updateOutage(user, row => {
        if (state.ready) {
          row.since = row.alertedAt = null;
          return null;
        }
        row.since ??= at;
        if (at - row.since < IDENTITY_DOWN_AFTER_MS) return null;
        if (row.alertedAt !== null && at - row.alertedAt < IDENTITY_DOWN_REPEAT_MS) return null;
        row.alertedAt = at;
        return row.since;
      });
      if (since === null) return;
      const minutes = Math.floor((at - since) / 60_000);
      const reason = reasons.join('; ');
      const hint = /settings file invalid|\bunreadable\b/i.test(reason)
        ? `\nCheck \`dscl . -read /Users/${user} PrimaryGroupID\` against its group; see RUNBOOK-post-macos-upgrade.md.`
        : '';
      alert(`agy reviewer identity ${user} has been down for ${minutes} min: ${reason}`.slice(0, 200) + hint, {
        event: 'reviewer.agy_identity_down',
        payload: { user, minutes, reason: reason.slice(0, 200) },
      });
    } catch (error) {
      log.warn?.(`[agy-identities] identity=${user} outage tracking failed: ${error.message}`);
    }
  }

  function isolate(state, reasons, { needsProbe = true } = {}) {
    state.needsProbe = state.needsProbe || needsProbe;
    transition(state, false, reasons);
  }

  // An authenticated probe re-admits an identity whose failure the cheap
  // check cannot see (a failed review, a failed bootstrap probe). It runs in
  // the background so a watcher pass never waits for the bounded helper call.
  function startProbe(state) {
    if (probes.has(state.user)) return;
    const probeGeneration = currentPlan().generation;
    const run = holderStore.update(state.user, async row => {
      if (row.lease || row.auth?.retryAt > now()) return;
      let ok = false;
      let reason = 'readiness probe failed';
      try {
        if (state.hqOwner) {
          const result = await checkHqOwnerAuthImpl({ env });
          ok = Boolean(result?.ok);
          if (!ok) reason = `agy auth probe failed (${result?.reason || 'unknown'})`;
        } else {
          const result = await runHelper({ user: state.user, command: AGY_REVIEWER_KEYCHAIN_HELPER, args: ['probe'], timeoutMs: loadAwareTimeoutMs(PROBE_TIMEOUT_MS) });
          const fields = parseHelperKeyValues(result.stdout);
          ok = result.code === 0 && fields['probe.ok'] === 'yes';
          if (!ok) {
            reason = describeFailure('agy authenticated probe', result);
            if (fields['probe.reason']) reason += ` (probe.reason=${fields['probe.reason']})`;
          }
        }
      } catch (err) {
        reason = `readiness probe threw: ${err?.message || err}`;
      }
      if (ok && probeGeneration !== currentPlan().generation) {
        // Authentication succeeded, but cannot attest the new declaration.
        // Keep admission fenced without inventing an authentication failure.
        row.auth = { needsProbe: true, failures: row.auth?.failures || 0, retryAt: 0 };
        state.probeFailureReason = null;
        isolate(state, ['holder declaration changed during authenticated probe']);
      } else if (ok) {
        row.auth = null;
        state.needsProbe = false;
        state.probeFailureReason = null;
        if (!state.checkFailed && !state.draining && state.adopted.length === 0) transition(state, true, []);
      } else {
        const failures = (row.auth?.failures || 0) + 1;
        row.auth = { needsProbe: true, failures, retryAt: now() + Math.min(15 * 60_000, 60_000 * 2 ** Math.min(failures - 1, 4)) };
        state.probeFailureReason = reason;
        transition(state, false, [reason]);
      }
    }).catch(error => transition(state, false, [`holder probe state unreadable: ${error.message}`]))
      .finally(() => probes.delete(state.user));
    probes.set(state.user, run);
  }

  async function checkAddedIdentity(state, requireKeychainItem) {
    const reasons = [];
    const [status, settings] = await Promise.all([
      runHelper({ user: state.user, command: AGY_REVIEWER_KEYCHAIN_HELPER, args: ['status'] }),
      runHelper({ user: state.user, command: AGY_REVIEWER_KEYCHAIN_HELPER, args: ['settings'] }),
    ]);
    if (status.code !== 0) {
      reasons.push(describeFailure('keychain status', status));
    } else {
      const fields = parseHelperKeyValues(status.stdout);
      if (fields['keychain.exists'] !== 'yes') reasons.push('login keychain missing');
      if (Object.prototype.hasOwnProperty.call(fields, 'token.file')) {
        if (fields['token.file'] !== 'ready') {
          reasons.push(`agy token file ${fields['token.file'] || 'unknown'}`);
        } else {
          if (fields['token.owner'] !== 'yes') reasons.push(`agy token owner ${fields['token.owner'] || 'unknown'} (expected yes)`);
          if (fields['token.mode'] !== '600') reasons.push(`agy token mode ${fields['token.mode'] || 'unknown'} (expected 600)`);
        }
        if (fields['home.mode'] !== '700') reasons.push(`agy home mode ${fields['home.mode'] || 'unknown'} (expected 700)`);
        if (requireKeychainItem && fields['keychain.item'] === 'missing') {
          reasons.push('agy keychain item missing');
        } else if (fields['keychain.item'] !== 'readable') {
          log.debug?.(`[agy-identities] identity=${state.user} keychain.item=${fields['keychain.item'] || 'unknown'} (diagnostic only)`);
        }
      } else if (fields['keychain.item'] !== 'readable') {
        // Compatibility with a pinned helper that has not been re-installed.
        reasons.push(`agy keychain item ${fields['keychain.item'] || 'unknown'}`);
      }
      if (fields['settings.valid'] !== 'yes') reasons.push('settings file invalid');
    }
    if (settings.code !== 0) {
      reasons.push(describeFailure('settings', settings));
    } else {
      const drift = agySettingsDrift(referenceSettings(), settingsLines(settings.stdout));
      if (drift.length) reasons.push(`settings drift: ${drift.join('; ')}`);
    }
    return reasons;
  }

  function applyBootstrapRecord(state) {
    const record = readBootstrapRecordImpl(state.user);
    if (!record || record.ready !== false || !record.checkedAt || record.checkedAt === state.bootstrapCheckedAt) return;
    state.bootstrapCheckedAt = record.checkedAt;
    const recordedReasons = Array.isArray(record.reasons) ? record.reasons.map(String) : [];
    // Rolling deploy: an older bootstrap isolated currency alone. Currency is
    // now evaluated above on every pass; retain every other isolation reason.
    const reasons = recordedReasons.filter(reason => !reason.startsWith('currency: '));
    if (recordedReasons.length && !reasons.length) return;
    isolate(state, [`keychain bootstrap isolated it${reasons.length ? `: ${reasons.join('; ')}` : ''}`]);
  }

  // Survivors of a finished review as an added identity: agy killed on a
  // timeout it could not be reached for, or its language server. The HQ owner
  // cannot signal them, so the identity stays unleased until they are gone.
  // Only review processes count (agyReviewSurvivors); the user's system agents
  // do not. An unknown answer counts as busy (fail closed). While one of the
  // pool's own helpers runs as the user the check is deferred to the next
  // readiness pass, because that helper would read as a survivor.
  async function checkDrained(state) {
    if (helpersInFlight.has(state.user)) {
      setDraining(state, true);
      return { drained: false, reason: `a readiness helper is running as ${state.user}; survivor check deferred to the next pass` };
    }
    for (const reviewId of state.pendingCleanup) {
      const cleanup = await cleanupAgyReviewWorkspace({ user: state.user, reviewId, runPinnedImpl: runHelper, log });
      if (!cleanup.ok) {
        setDraining(state, true);
        return { drained: false, reason: `workspace cleanup for ${reviewId} failed; not leased until cleanup succeeds` };
      }
      state.pendingCleanup.delete(reviewId);
    }
    let result;
    try {
      result = await listUserProcessesImpl({ user: state.user });
    } catch (err) {
      result = { ok: false, processes: [], error: err?.message || String(err) };
    }
    const survivors = result?.ok ? agyReviewSurvivors(result.processes || []) : [];
    if (result?.ok && survivors.length === 0) {
      setDraining(state, false);
      return { drained: true, reason: null };
    }
    const reason = result?.ok
      ? `${survivors.length} review process(es) still running as ${state.user} (${survivors.slice(0, 5).map((proc) => `${proc.pid} ${basename(String(proc.comm || '?'))}`).join(', ')}); not leased until they exit`
      : `cannot tell whether review processes still run as ${state.user}: ${result?.error || 'unknown'}`;
    setDraining(state, true);
    return { drained: false, reason };
  }

  // Leases held by reviews this watcher does not hold in memory: the reviewer
  // run records (cli-direct) of reviews still running that carry
  // `subjectContext.agyIdentityLease`. After a watcher bounce those are the
  // reviews the previous watcher leased. A record holds its identity only
  // while adoptedRunLiveness cannot rule its process out: a verified leader,
  // or evidence that cannot be read. A `launching` record (which may have
  // forked before its PGID was written) gets no more than the launch grace
  // that way: past it, without a verified leader, it is settled `failed` and
  // releases its identity, logged once (AGYSTALELAUNCH-01). Null when the
  // records cannot all be read, which callers treat as "every unleased
  // identity may be busy": a damaged record may be the one lease that holds an
  // identity, and its reviewer child can be between extraction and starting
  // agy, where the survivor check sees nothing. The identities stay out until
  // the record is repaired or removed. Reaped records are appended to `reaped`.
  async function leasesFromRunRecords({ reaped = [] } = {}) {
    let records;
    try {
      const scan = readActiveRunRecordsImpl() || [];
      records = Array.isArray(scan) ? scan : (scan.records || []);
      const unreadable = Array.isArray(scan) ? [] : (scan.unreadable || []);
      if (unreadable.length) {
        unreadableRunRecords = unreadable.map((entry) => String(entry?.name || entry));
        log.warn?.(`[agy-identities] unreadable reviewer run record(s) ${unreadableRunRecords.join(', ')}; unleased identities stay out until they are repaired or removed`);
        return null;
      }
      unreadableRunRecords = [];
    } catch (err) {
      unreadableRunRecords = [];
      log.warn?.(`[agy-identities] cannot read reviewer run records: ${err?.message || err}`);
      return null;
    }
    const graceMs = Number.isFinite(launchGraceMs) ? launchGraceMs : loadAwareTimeoutMs(REVIEWER_LAUNCH_GRACE_MS);
    const byUser = new Map();
    for (const record of records) {
      const held = record?.subjectContext?.agyHolderLease || record?.subjectContext?.agyIdentityLease;
      if (!held?.user || !held.reviewId) continue;
      if (states.get(held.user)?.lease?.reviewId === held.reviewId) continue;
      const liveness = await adoptedRunLiveness(record, { isPgidAliveImpl, verifyPgidIdentityImpl, launchGraceMs: graceMs });
      const spawnedMs = Date.parse(record.spawnedAt || '');
      const ageMs = Number.isFinite(spawnedMs) ? now() - spawnedMs : null;
      const sessionUuid = String(record.sessionUuid || '');
      if (record.state === 'launching' && liveness.result !== 'verified' && (ageMs === null || ageMs > graceMs)) {
        const what = `stale launching reviewer run record ${sessionUuid || 'unknown'} (review ${held.reviewId}, age ${formatAgeMs(ageMs)} > launch grace ${formatAgeMs(graceMs)}, ${liveness.result}: ${liveness.detail})`;
        let outcome;
        try {
          outcome = reapStaleLaunchingRecordImpl(record);
        } catch (err) {
          // Unsettled, the record still cannot hold the identity past the
          // grace; the reap retries on the next pass.
          if (!reapFailuresLogged.has(sessionUuid)) {
            reapFailuresLogged.add(sessionUuid);
            log.warn?.(`[agy-identities] identity=${held.user} cannot settle ${what}: ${err?.message || err}; not holding the identity`);
          }
          continue;
        }
        if (outcome?.reaped) {
          reapFailuresLogged.delete(sessionUuid);
          reaped.push({ user: held.user, reviewId: String(held.reviewId), sessionUuid, ageMs, pgid: record.pgid ?? null, liveness: liveness.result });
          log.warn?.(`[agy-identities] identity=${held.user} reaped ${what}; settled failed, identity released`);
          continue;
        }
        // The launch moved on (or the file is gone) since the scan read it;
        // a still-active record is judged afresh on the next pass.
        if (!outcome?.record || !['launching', 'spawned', 'heartbeating'].includes(outcome.record.state)) continue;
      } else if (liveness.result === 'gone' || liveness.result === 'recycled') {
        continue;
      }
      if (!byUser.has(held.user)) byUser.set(held.user, []);
      byUser.get(held.user).push({ reviewId: String(held.reviewId), sessionUuid, state: record.state, ageMs, pgid: record.pgid ?? null, liveness });
    }
    return byUser;
  }

  // Keep an identity out while a review a previous watcher leased on it still
  // runs, and once it has ended do what release() would have: remove its
  // scratch copy, re-probe the identity if the review failed, and check for
  // survivors. Returns true when the identity must stay out this pass.
  async function applyAdoptedLeases(state, running) {
    if (running === null) {
      const which = unreadableRunRecords.length ? ` (unreadable: ${unreadableRunRecords.slice(0, 5).join(', ')})` : '';
      if (!state.lease) transition(state, false, [`cannot read the reviewer run records to tell whether a review from a previous watcher still runs here${which}`]);
      return !state.lease;
    }
    if (running.length) {
      const known = new Set(state.adopted.map((entry) => entry.reviewId));
      for (const entry of running) {
        if (!known.has(entry.reviewId)) {
          const evidence = entry.liveness ? `, state ${entry.state}, age ${formatAgeMs(entry.ageMs)}, ${entry.liveness.result}: ${entry.liveness.detail}` : '';
          log.warn?.(`[agy-identities] identity=${state.user} review ${entry.reviewId} (reviewer session ${entry.sessionUuid || 'unknown'}${evidence}) from a previous watcher still runs; not leased until it ends`);
        }
      }
      state.adopted = running;
      if (!state.hqOwner) setDraining(state, true);
      transition(state, false, running.map((entry) => `review ${entry.reviewId} from a previous watcher still runs as ${state.user}`));
      return true;
    }
    if (state.adopted.length === 0) return false;
    const ended = state.adopted;
    state.adopted = [];
    for (const entry of ended) {
      let record = null;
      try { record = entry.sessionUuid ? readRunRecordImpl(entry.sessionUuid) : null; } catch { record = null; }
      if (record?.state === 'failed') state.needsProbe = true;
      if (!state.hqOwner) {
        const cleanup = await cleanupAgyReviewWorkspace({ user: state.user, reviewId: entry.reviewId, runPinnedImpl: runHelper, log });
        if (!cleanup.ok) state.pendingCleanup.add(entry.reviewId);
      }
    }
    if (!state.hqOwner) setDraining(state, true);
    log.log?.(`[agy-identities] identity=${state.user} review(s) ${ended.map((entry) => entry.reviewId).join(', ')} from a previous watcher ended`);
    return false;
  }

  // One readiness pass. Returns the ready-identity count in multi-identity
  // mode, or null when the pre-CCX-08 path applies. Concurrent callers share
  // the pass in flight.
  function refreshReadiness() {
    if (!readinessInFlight) {
      readinessInFlight = runReadinessPass().finally(() => { readinessInFlight = null; });
    }
    return readinessInFlight;
  }

  async function runReadinessPass() {
    const plan = currentPlan();
    if (!plan.multi) return null;
    for (const refused of plan.refused) {
      const state = stateFor({ user: refused.user, hqOwner: false });
      if (state.ready || state.reasons[0] !== refused.reason) {
        state.ready = false;
        state.reasons = [refused.reason];
        log.error?.(`[agy-identities] identity=${refused.user} ${refused.reason}`);
      }
    }
    const requireKeychainItem = plan.identities.length > 1;
    const runningLeases = await leasesFromRunRecords();
    const warnings = await pinnedCopyWarnings(plan);
    await Promise.all(plan.identities.map(async (identity) => {
      const state = stateFor(identity);
      state.warnings = identity.hqOwner ? [] : warnings;
      if (state.releasing) return;
      if (state.pendingRelease) {
        await release(state.lease, state.pendingRelease);
        if (state.pendingRelease) return;
      }
      try {
        const durable = holderStore.read(state.user);
        state.foreignLease = durable.lease && durable.lease.generation !== state.lease?.generation ? durable.lease : null;
        if (durable.auth?.needsProbe) state.needsProbe = true;
        if (await applyAdoptedLeases(state, runningLeases === null ? null : (runningLeases.get(identity.user) || []))) return;
        if (durable.lease && durable.lease.generation !== state.lease?.generation
          && isLeaseOwnerAliveImpl(durable.lease.ownerPid)) {
          transition(state, false, ['holder leased by another watcher']);
          return;
        }
        if (readQuotaCooldownImpl(identity.user)) return;
        if (!identity.hqOwner) {
          if (state.draining && !state.lease) {
            const { drained, reason } = await checkDrained(state);
            if (!drained) {
              transition(state, false, [reason]);
              return;
            }
          }
          if (state.draining) return;
          applyBootstrapRecord(state);
          let reasons;
          try {
            reasons = await checkAddedIdentity(state, requireKeychainItem);
          } catch (err) {
            reasons = [`readiness check threw: ${err?.message || err}`];
          }
          state.checkFailed = reasons.length > 0;
          if (state.checkFailed) {
            transition(state, false, reasons);
            return;
          }
        }
        if (durable.lease && !state.lease) {
          const reclaimed = await holderStore.update(state.user, async row => {
            if (row.lease && !(await canReclaimHolder(state, row.lease))) return false;
            row.lease = null;
            return true;
          });
          if (!reclaimed) {
            transition(state, false, ['holder occupancy could not be cleared']);
            return;
          }
        }
        if (identity.hqOwner && requireKeychainItem && !state.lease && !state.needsProbe) {
          const keychain = await checkHqOwnerAuthImpl({ env, keychainOnly: true });
          if (state.needsProbe || state.lease || state.releasing || state.pendingRelease) return;
          if (keychain.ok || keychain.reason === 'keychain-missing') {
            state.keychainMissing = !keychain.ok;
          } else {
            log.warn?.(`[agy-identities] identity=${state.user} owner keychain readiness inconclusive (${keychain.reason || 'unknown'})`);
          }
        }
        if (state.needsProbe) {
          // A cheap pass cannot supersede authenticated failure evidence while
          // the durable retry deadline prevents a replacement probe.
          transition(state, false, [state.probeFailureReason || 'authenticated holder probe required']);
          startProbe(state);
          return;
        }
        if (identity.hqOwner && requireKeychainItem && state.keychainMissing) {
          transition(state, false, ['agy owner keychain check failed (keychain-missing)']);
          return;
        }
        transition(state, true, []);
      } catch (error) {
        transition(state, false, [`holder state unreadable: ${error.message}`]);
      } finally {
        maybeAlertDraining(state);
      }
    }));
    if (plan.generation === currentPlan().generation) {
      const states = plan.identities.map(stateFor);
      await Promise.all(states.filter(state => state.ready || states.length > 1).map(maybeAlertIdentityDown));
    }
    lastReadinessAt = now();
    readinessGeneration = plan.generation;
    return readyCount(currentPlan());
  }

  function readinessStale(plan) {
    if (readinessGeneration !== plan.generation || lastReadinessAt === null || now() - lastReadinessAt >= readinessMaxAgeMs) return true;
    return plan.identities.some((identity) => !identity.hqOwner && !states.has(identity.user));
  }

  // Total Gemini capacity: ready identities, leased or not. The dispatch
  // queue subtracts this watcher's in-flight reviews from it, so a caller must
  // not add leased identities on top. A review a previous watcher leased
  // (adopted) unreadies its identity instead, since the queue cannot see it.
  function readyCount(plan = currentPlan()) {
    if (!plan.multi) return null;
    return readyUsers(plan).length;
  }

  function readyUsers(plan = currentPlan()) {
    if (readinessGeneration !== plan.generation) return [];
    return plan.identities.filter(identity => !identity.allowedModels || identity.allowedModels.includes(plan.model))
      .filter((identity) => states.get(identity.user)?.ready && !readQuotaCooldownImpl(identity.user))
      .map((identity) => identity.user);
  }

  async function canReclaimHolder(state, lease) {
    if (isLeaseOwnerAliveImpl(lease.ownerPid)) return false;
    const records = await leasesFromRunRecords();
    if (records === null || records.get(state.user)?.length) return false;
    // The old watcher's in-memory cleanup queue did not survive its exit.
    // Recover it from the durable claim before clearing the cross-watcher fence.
    if (!state.hqOwner) state.pendingCleanup.add(lease.reviewId);
    return state.hqOwner || (await checkDrained(state)).drained;
  }

  async function tryAcquire(plan, { reviewId }) {
    if (readinessGeneration !== plan.generation) return null;
    for (const identity of plan.identities) {
      const state = stateFor(identity);
      if (identity.allowedModels && !identity.allowedModels.includes(plan.model)) continue;
      if (!state.ready || state.lease || state.releasing || state.draining || state.adopted.length || readQuotaCooldownImpl(identity.user)) continue;
      // Reserve locally before awaiting the cross-watcher CAS.
      state.releasing = true;
      try {
        const lease = await holderStore.update(identity.user, async row => {
          if (row.auth?.needsProbe) {
            isolate(state, ['authenticated holder probe required']);
            return null;
          }
          if (row.lease) {
            // A dead watcher can leave a live reviewer. Re-read run/process
            // evidence under the holder lock; heartbeat age grants no release.
            if (!(await canReclaimHolder(state, row.lease))) return null;
          }
          if (currentPlan().generation !== plan.generation || !state.ready || state.needsProbe) return null;
          const receipt = { identity: 'gemini-reviewer', tokenAccountId: identity.tokenAccountId,
            user: identity.user, hqOwner: identity.hqOwner, reviewId,
            generation: randomUUID(), evidenceGeneration: plan.generation, ownerPid: process.pid,
            selectionReason: identity === plan.identities[0] ? 'preferred-ready' : 'fallback-ready' };
          row.lease = receipt;
          return receipt;
        });
        if (lease) { state.lease = lease; state.foreignLease = null; return lease; }
      } catch (error) {
        transition(state, false, [`holder lease unavailable: ${error.message}`]);
      } finally {
        state.releasing = false;
        // Start after update releases the cross-watcher lock.
        if (state.needsProbe && !state.lease && !state.draining && !state.adopted.length) startProbe(state);
      }
    }
    return null;
  }

  // Lease one ready identity, in configured order. The dispatch cap equals
  // the ready count and counts in-flight reviews, so a free identity normally
  // exists; the bounded wait only covers an identity isolated between the
  // cap decision and this spawn. acquire() does not rely on the drain's
  // readiness pass: a dispatch path that never ran one (the pool disabled, a
  // pipeline stage) gets one here.
  async function acquire({ reviewId = `agy-${randomUUID()}` } = {}) {
    assertReviewId(reviewId);
    const existing = [...states.values()].find(state => state.lease?.reviewId === reviewId && !state.releasing && !state.pendingRelease);
    if (existing) return existing.lease;
    const deadline = now() + leaseWaitMs;
    for (;;) {
      const plan = currentPlan();
      if (!plan.multi) return { user: hqOwner, hqOwner: true, reviewId, legacy: true };
      if (readinessStale(plan)) {
        try {
          await refreshReadiness();
        } catch (err) {
          log.warn?.(`[agy-identities] readiness pass before lease failed: ${err?.message || err}`);
        }
      }
      const lease = await tryAcquire(plan, { reviewId });
      if (lease) return lease;
      if (now() >= deadline) return null;
      await sleepImpl(leasePollMs);
    }
  }

  // Release on every exit path. An added identity's scratch copy is removed
  // (idempotent: the reviewer child also cleans up on its own exit paths),
  // an identity with a surviving process drains before its next lease, and a
  // failed review isolates only this identity.
  async function release(lease, { failed = false, reason = '' } = {}) {
    if (!lease || lease.legacy) return;
    const state = states.get(lease.user);
    if (!state || state.lease?.generation !== lease.generation || state.releasing) return;
    // Fence new passes before helper I/O, and retain the local receipt until
    // persistence completes so an already-running pass recognizes our claim.
    state.releasing = true;
    if (!lease.hqOwner) setDraining(state, true);
    let survivors = null;
    let drained = lease.hqOwner;
    try {
      if (!lease.hqOwner) {
        const cleanup = await cleanupAgyReviewWorkspace({ user: lease.user, reviewId: lease.reviewId, runPinnedImpl: runHelper, log });
        if (state && !cleanup.ok) {
          state.pendingCleanup.add(lease.reviewId);
          setDraining(state, true);
          survivors = `workspace cleanup for ${lease.reviewId} failed; not leased until cleanup succeeds`;
        } else if (state) {
          const result = await checkDrained(state);
          drained = result.drained;
          survivors = result.reason;
        }
      }
    } finally {
      let cleared = false;
      try { cleared = await holderStore.update(lease.user, row => {
        if (row.lease?.generation !== lease.generation) return true;
        if (failed) row.auth = { needsProbe: true, failures: 0, retryAt: 0 };
        if (!drained) return false;
        row.lease = null;
        return true;
      }); } catch (error) { log.warn?.(`[agy-identities] holder release persistence failed: ${error.message}`); }
      if (!cleared) {
        state.lease = lease;
        state.pendingRelease = { failed, reason };
        transition(state, false, ['holder release pending']);
      } else { state.lease = null; state.pendingRelease = null; state.foreignLease = null; }
      if (state) state.releasing = false;
      if (state) {
        const reasons = [];
        if (failed) reasons.push(`review ${lease.reviewId} failed${reason ? ` (${reason})` : ''}`);
        if (survivors) reasons.push(survivors);
        if (failed) {
          isolate(state, reasons);
          if (cleared && !state.draining && !state.adopted.length) startProbe(state);
        }
        else if (survivors) transition(state, false, reasons);
      }
    }
  }

  // The drain's view of the Gemini lane: a lane with Gemini work waiting and
  // no ready identity for the alert bound pages the operator. Without this the
  // dispatch cap is 0, no review reaches acquire(), and nothing fails.
  function noteGeminiDemand({ readyIdentities, candidates = 0, requiredSeats = 1 } = {}) {
    if (readyIdentities === null || readyIdentities === undefined) return;
    const at = now();
    if (readyIdentities >= requiredSeats || candidates <= 0) {
      noReadySince = null;
      noReadyAlertedAt = null;
      return;
    }
    if (noReadySince === null) noReadySince = at;
    if (at - noReadySince < alertAfterMs) return;
    if (noReadyAlertedAt !== null && at - noReadyAlertedAt < alertAfterMs) return;
    noReadyAlertedAt = at;
    const minutes = Math.round((at - noReadySince) / 60_000);
    const unready = [...states.values()].filter((state) => !state.ready)
      .map((state) => `${state.user}: ${state.reasons.join('; ') || 'not ready'}`);
    const shortage = readyIdentities === 0 ? 'no ready agy identity' :
      `only ${readyIdentities} ready agy identity seat(s), below the ${requiredSeats} required by every waiting candidate`;
    alert(`the Gemini reviewer lane has had ${shortage} for ${minutes} min with ${candidates} Gemini review(s) waiting (${unready.join(' | ') || 'no identity state yet'})`, {
      event: readyIdentities === 0 ? 'reviewer.agy_identities_none_ready' : 'reviewer.agy_identities_insufficient_capacity',
      payload: { minutes, candidates, readyIdentities, requiredSeats, unready },
    });
  }

  // AGYSTALELAUNCH-01: the watcher's startup reap. The same read and reap as a
  // readiness pass, so a restart clears a stale `launching` hold before the
  // first lease, regardless of the current identity/runtime plan. Persisted
  // holds can outlive that plan. Returns the records it settled.
  async function reapStaleLaunchingRecords() {
    const reaped = [];
    await leasesFromRunRecords({ reaped });
    return reaped;
  }

  async function sweepAll() {
    const plan = currentPlan();
    if (!plan.multi) return [];
    return Promise.all(plan.identities
      .filter((identity) => !identity.hqOwner)
      .map((identity) => sweepAgyReviewWorkspaces({ user: identity.user, runPinnedImpl: runHelper, log })
        .catch((err) => ({ user: identity.user, ok: false, swept: 0, error: err?.message || String(err) }))));
  }

  return {
    plan: currentPlan,
    refreshReadiness,
    refreshReadinessIfStale: () => readinessStale(currentPlan()) ? refreshReadiness() : Promise.resolve(readyCount()),
    readyCount: () => readyCount(),
    readyUsers,
    projection: () => {
      const plan = currentPlan();
      const tokens = plan.identities.map(holder => {
        const state = stateFor(holder);
        const ready = readyUsers(plan).includes(holder.user);
        const active = state.lease || state.adopted.length || state.foreignLease || state.releasing ? 1 : 0;
        const denied = holder.allowedModels && !holder.allowedModels.includes(plan.model);
        const cooled = Boolean(readQuotaCooldownImpl(holder.user));
        const reason = denied ? 'model-denied' : cooled ? 'quota-exhausted'
          : !ready ? 'not-ready' : active ? 'capacity-saturated' : 'ready';
        const component = denied ? 'model' : cooled ? 'quota' : !ready ? 'readiness' : active ? 'capacity' : null;
        return { tokenAccountId: holder.tokenAccountId, brokerProvider: null, holderRef: holder.user,
          capacity: ready ? 1 : 0, active, free: ready && !active ? 1 : 0, held: ready ? 0 : 1,
          reason, component };
      });
      return { identity: 'gemini-reviewer', generation: plan.generation, tokens,
        ...Object.fromEntries(['capacity', 'active', 'free', 'held'].map(key => [key, tokens.reduce((sum, row) => sum + row[key], 0)])) };
    },
    acquire,
    release,
    sweepAll,
    reapStaleLaunchingRecords,
    noteGeminiDemand,
    settleProbes: () => Promise.all([...probes.values()]),
    snapshot: () => [...states.values()].map(({ user, hqOwner: owner, ready, reasons, warnings, needsProbe, draining, adopted, lease }) => ({
      user,
      hqOwner: owner,
      ready,
      reasons: [...reasons],
      warnings: structuredClone(warnings),
      needsProbe,
      draining,
      adoptedReviews: adopted.map((entry) => entry.reviewId),
      leased: Boolean(lease),
    })),
  };
}

// Failure classes that say nothing about the identity that ran the review.
// Provider blips do not justify an auth probe. Quota failures use their
// identity-scoped durable cooldown instead of readiness isolation.
const NON_ISOLATING_FAILURE_CLASSES = new Set([
  'cli-resolution-transient',
  'cancelled',
  'reviewer-stalled',
  'reviewer-timeout',
  'reviewer-chunk-budget-exceeded',
  'stale-review-head',
  'daemon-bounce',
  'cascade',
  'provider-overloaded',
  'quota-exhausted',
]);

// Only a reviewer runtime that hands `subjectContext.agyIdentity` to the
// reviewer child (cli-direct) can run a review as an added identity. The
// agent-runtime adapter rebuilds subjectContext from a fixed field list and its
// router may pick the HQ os-dispatch lane, so it does not advertise this; with
// such a runtime the configured identities are inert and the pre-CCX-08
// HQ-owner path (broker cap, no lease) stays in charge.
function adapterCarriesAgyReviewerIdentity(adapter) {
  try {
    return adapter?.describe?.()?.capabilities?.agyReviewerIdentity === true;
  } catch {
    return false;
  }
}

const inertRuntimeWarned = new Set();
function warnIdentitiesInert(adapter, log) {
  let id = 'unknown';
  try { id = String(adapter?.describe?.()?.id || 'unknown'); } catch { /* keep unknown */ }
  if (inertRuntimeWarned.has(id)) return;
  inertRuntimeWarned.add(id);
  log.warn?.(`[agy-identities] reviewer.gemini.identities is set but reviewer runtime ${id} cannot run a review as an added identity; Gemini reviews on it stay on the HQ owner under the broker cap`);
}

// Wrap a Gemini spawn in a holder lease. Non-Gemini reviews and
// runtimes that cannot carry an added holder call
// `spawnFn(null)` untouched (the pre-CCX-08 path). Otherwise `spawnFn`
// receives `{ user, reviewId }` for an added identity, or null for the HQ
// owner, plus the canonical account/holder receipt for every holder; the
// caller records that in the reviewer run record (subjectContext
// `agyHolderLease`, mirrored into `agyIdentityLease`) for restart recovery. The lease is
// released (scratch cleanup, failure isolation) whether the review succeeds,
// fails, times out or throws.
async function runWithAgyReviewerIdentity({
  reviewerModel,
  adapter = null,
  pool = getAgyReviewerIdentityPool(),
  log = console,
} = {}, spawnFn) {
  if (String(reviewerModel || '').toLowerCase() !== 'gemini' || !pool.plan().multi) {
    return spawnFn(null);
  }
  if (!adapterCarriesAgyReviewerIdentity(adapter)) {
    warnIdentitiesInert(adapter, log);
    return spawnFn(null);
  }
  const lease = await pool.acquire({ reviewId: `agy-${randomUUID()}` });
  if (!lease) {
    const unready = pool.snapshot()
      .filter((state) => !state.ready)
      .map((state) => `${state.user}: ${state.reasons.join('; ') || 'not ready'}`);
    const error = `no ready agy reviewer identity became free to lease${unready.length ? ` (${unready.join(' | ')})` : ''}`;
    log.warn?.(`[agy-identities] ${error}`);
    return { ok: false, failureClass: AGY_IDENTITY_UNAVAILABLE_FAILURE_CLASS, transient: true, error, stderrTail: error };
  }
  if (lease.legacy) return spawnFn(null);
  let failed = true;
  let reason = 'reviewer threw';
  try {
    const result = await spawnFn(
      lease.hqOwner ? null : { user: lease.user, reviewId: lease.reviewId },
      { ...lease },
    );
    failed = !result?.ok && !NON_ISOLATING_FAILURE_CLASSES.has(result?.failureClass);
    reason = result?.failureClass || '';
    return result;
  } catch (error) {
    if (isReviewCliResolutionFailure(error)) {
      failed = false;
      reason = 'cli-resolution-transient';
    }
    throw error;
  } finally {
    await pool.release(lease, { failed, reason });
  }
}

let sharedPool = null;
function getAgyReviewerIdentityPool() {
  if (!sharedPool) sharedPool = createAgyReviewerIdentityPool();
  return sharedPool;
}
function setAgyReviewerIdentityPoolForTests(pool) {
  sharedPool = pool;
}

export {
  AGY_IDENTITY_REVIEW_ID_ENV,
  AGY_IDENTITY_UNAVAILABLE_FAILURE_CLASS,
  AGY_IDENTITY_USER_ENV,
  AGY_INITIAL_FAILURE_LOG_LIMIT,
  AGY_REVIEWER_KEYCHAIN_HELPER,
  AGY_REVIEWER_KEYCHAIN_RELATIVE_PATH,
  AGY_REVIEWER_LIBEXEC_DIR,
  AGY_REVIEWER_PINNED_AGY,
  AGY_REVIEWER_SETTINGS_KEYS,
  AGY_REVIEWER_SUDO,
  AGY_REVIEWER_WORKSPACE_HELPER,
  AgyReviewerIdentityError,
  PINNED_COMMAND_ENV,
  adapterCarriesAgyReviewerIdentity,
  agyReviewSurvivors,
  agySettingsDrift,
  buildPinnedCommand,
  canonicalAgySettings,
  cleanupAgyReviewWorkspace,
  createAgyReviewerIdentityPool,
  extractAgyReviewWorkspace,
  finishAgyIdentityReview,
  getAgyReviewerIdentityPool,
  listUserProcesses,
  parseHelperKeyValues,
  prepareAgyIdentityReview,
  readBootstrapRecord,
  readPinnedCopyWarnings,
  referenceAgySettingsFromEnv,
  resolveAgyReviewIdentityFromEnv,
  resolveAgyReviewerIdentityPlan,
  resolveDispatchWorkerUsers,
  resolveHqOwner,
  runBoundedProcess,
  runWithAgyReviewerIdentity,
  runPinnedCommand,
  setAgyReviewerIdentityPoolForTests,
  sweepAgyReviewWorkspaces,
};

// Use the same configured pool for routing and fallback as for actual leasing.
// Runtimes that cannot carry an identity continue to use the HQ owner.
export function readReviewerGeminiQuotaCooldown({
  rootDir, env = process.env, nowMs = Date.now(), log = console,
  pool = getAgyReviewerIdentityPool(), adapter = null,
}) {
  const plan = pool.plan();
  const identities = plan.multi && adapterCarriesAgyReviewerIdentity(adapter)
    ? plan.identities.map(({ user }) => user) : [plan.hqOwner];
  return readGeminiQuotaCooldownForIdentities({ rootDir, env, nowMs, log, hqOwner: plan.hqOwner, identities });
}

// Routing and leasing must use the same capacity, including identity cooldowns.
// Busy seats still count as available: the dispatch queue owns concurrency.
export async function readReviewerGeminiPoolAvailability({
  pool = getAgyReviewerIdentityPool(), adapter = null,
} = {}) {
  if (!pool.plan().multi || (adapter && !adapterCarriesAgyReviewerIdentity(adapter))) return null;
  await (pool.refreshReadinessIfStale?.() ?? pool.refreshReadiness());
  const ready = pool.readyCount();
  return { available: ready > 0, state: ready > 0 ? 'ok' : 'exhausted', source: 'agy-reviewer-identity-pool' };
}
