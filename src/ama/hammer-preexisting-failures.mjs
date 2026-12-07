import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, symlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../atomic-write.mjs';
import { leaseValidationIdleMs } from './lease-validation.mjs';
import { createValidationScratch, validationScratchEnv } from './hammer-validation-scratch.mjs';

// HAMBASERED-01: a selected test file that already fails or hangs on the PR's
// merge base is not evidence about the PR. The failing files are replayed one
// at a time on the merge base in a private clone, bounded by the validation
// deadline, and each file's base result is cached by base SHA.
const SHA = /^[a-f0-9]{40}$/;
const TEST_FILE = /^test(?:\/adapters)?\/[\w.-]+\.test\.mjs$/;
const SETUP_FAULT = /\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)|ERR_DLOPEN_FAILED|command not found)\b/;
const RUNNER = 'test/run-tests.mjs';
const DEPENDENCY_INPUTS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml',
  'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', '.npmrc', '.yarnrc.yml'];
const MAX_NAMES = 50;
const CACHE_VERSION = 2;
const MAX_CACHE_BYTES = 1024 * 1024;

export const baseResultsPath = (root, baseSha) => join(root, `validation-base-results-${baseSha}.json`);

function boundedGit(env, timeout, ...args) {
  return execFileSync('git', args, { env, encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function trustedOwner(stat) {
  return stat.uid === process.getuid?.() && (stat.mode & 0o022) === 0;
}

function trustedCachePath(root, baseSha) {
  if (!root) return;
  try {
    const stat = lstatSync(root);
    if (stat.isDirectory() && trustedOwner(stat)) return baseResultsPath(root, baseSha);
  } catch { /* An unavailable cache directory is optional. */ }
}

function readCache(path, baseSha, nodeVersion) {
  if (!path) return {};
  let fd;
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || !trustedOwner(entry)) return {};
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || !trustedOwner(opened) || opened.dev !== entry.dev || opened.ino !== entry.ino
      || opened.size > MAX_CACHE_BYTES) return {};
    const cached = JSON.parse(readFileSync(fd, 'utf8'));
    if (cached?.schemaVersion === CACHE_VERSION && cached.base === baseSha && cached.node === nodeVersion
      && cached.files && typeof cached.files === 'object' && !Array.isArray(cached.files)) return cached.files;
  } catch { /* A missing or damaged cache is recomputed. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return {};
}

// Reuse a confirmed no-progress result only when the current replay can grant
// its full idle window and wouldn't wait longer for progress.
const reusable = (entry, remainingMs, idleMs) => ['pass', 'missing'].includes(entry?.outcome)
  || (entry?.outcome === 'fail' && Array.isArray(entry.failedTests))
  || (entry?.outcome === 'timeout' && remainingMs > idleMs
    && Number.isFinite(entry.idleMs) && idleMs <= entry.idleMs);

const sink = { write() {} };

/**
 * @param {object} options
 * @param {string[]} options.failedFiles   Selected test files that failed on the head.
 * @param {string[]} options.failedTests   The head's failing test names.
 * @param {boolean} [options.attributionIncomplete] Whether the head dropped any failure names or files.
 * @param {string} options.checkout        The PR checkout. It is only read, never written.
 * @param {string} [options.targetBase]    Captured target tip; defaults to origin/main.
 * @param {string} [options.cacheRoot]     Existing run directory holding the per-SHA result files.
 * @returns {Promise<{preexistingFailures: string[], blockingFailures: string[], baseSha?: string, declined?: string}>}
 */
export async function classifyPreexistingFailures({ failedFiles, failedTests, attributionIncomplete, checkout, targetBase, cacheRoot,
  env, node, nodeVersion = '', deadline, runBounded, now = Date.now }) {
  const blocking = (declined, baseSha) => ({ preexistingFailures: [], blockingFailures: [...failedFiles],
    declined, ...(baseSha ? { baseSha } : {}) });
  if (attributionIncomplete || !failedTests?.length || !failedFiles.length
    || !failedFiles.every(file => TEST_FILE.test(file))) return blocking('unattributed-failure');
  if (targetBase !== undefined && !SHA.test(targetBase)) return blocking('target-base-unavailable');
  if (now() >= deadline) return blocking('validation-budget-exhausted');
  let baseSha;
  let scratch;
  let cleanupFinished = true;
  try {
    const gitEnv = { ...env };
    const git = (...args) => {
      const remaining = deadline - now();
      if (remaining <= 0) throw new Error('validation budget exhausted');
      return boundedGit(gitEnv, Math.min(5000, remaining), ...args);
    };
    const localKeys = git('rev-parse', '--local-env-vars').split('\n');
    for (const key of localKeys) delete gitEnv[key];
    baseSha = git('-C', checkout, 'merge-base', 'HEAD', targetBase ?? 'origin/main');
    if (!SHA.test(baseSha)) return blocking('target-base-unavailable');
    if (git('-C', checkout, 'diff', '--name-only', '--no-renames', baseSha, 'HEAD', '--',
      ...DEPENDENCY_INPUTS.map(file => `:(glob)**/${file}`))) return blocking('dependency-inputs-changed', baseSha);
    const cachePath = trustedCachePath(cacheRoot, baseSha);
    const files = readCache(cachePath, baseSha, nodeVersion);
    const idleMs = leaseValidationIdleMs(Infinity);
    const resolved = new Map();
    const pending = [];
    for (const file of failedFiles) {
      if (reusable(files[file], deadline - now(), idleMs)) resolved.set(file, files[file]);
      else pending.push(file);
    }
    if (pending.length) {
      scratch = await createValidationScratch();
      const baseCheckout = join(scratch, 'base');
      const baseEnv = validationScratchEnv(env, scratch);
      for (const key of localKeys) delete baseEnv[key];
      const setup = (...args) => {
        const remaining = deadline - now();
        if (remaining <= 0) throw new Error('validation budget exhausted');
        return boundedGit(baseEnv, remaining, ...args);
      };
      // Borrow local objects without registering a worktree in the shared gitdir.
      setup('clone', '--shared', '--no-checkout', '--', checkout, baseCheckout);
      setup('-C', baseCheckout, '-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', baseSha);
      // The dependencies are the PR checkout's own; the base run only reads them.
      if (existsSync(join(checkout, 'node_modules'))) {
        symlinkSync(join(checkout, 'node_modules'), join(baseCheckout, 'node_modules'));
      }
      for (const file of pending) {
        if (!existsSync(join(baseCheckout, file))) {
          resolved.set(file, { outcome: 'missing' });
          continue;
        }
        const remainingMs = deadline - now();
        if (remainingMs <= 0) return blocking('validation-budget-exhausted', baseSha);
        const names = new Set();
        const partial = { stdout: '', stderr: '' };
        const truncated = { stdout: false, stderr: false };
        let setupFault = false;
        let cleanup;
        const observeLine = (line, stream, complete = true) => {
          setupFault ||= SETUP_FAULT.test(line);
          if (stream !== 'stdout' || !complete) return;
          const name = line.match(/^\s*not ok \d+\s*-\s*(.+)$/)?.[1].trim();
          if (name && name.length <= 240 && names.size < MAX_NAMES) names.add(name);
        };
        const observe = (chunk, stream = 'stdout') => {
          const lines = (partial[stream] + String(chunk)).split(/\r\n?|\n/);
          const tail = lines.pop();
          for (const line of lines) {
            observeLine(line, stream, !truncated[stream]);
            truncated[stream] = false;
          }
          if (tail.length > 8192) {
            setupFault ||= SETUP_FAULT.test(tail);
            truncated[stream] = true;
            partial[stream] = tail.slice(-256);
          } else partial[stream] = tail;
        };
        // The base's own runner, so the file runs in its sandbox exactly as it does in CI.
        const status = await runBounded(node, [RUNNER, file], {
          cwd: baseCheckout, env: baseEnv, timeoutMs: remainingMs, idleMs: Math.max(1, Math.min(idleMs, remainingMs - 1)),
          stdout: sink, stderr: sink, observeOutput: observe, reusableControllerChannel: true,
          confirmDrainOnTimeout: true, observeCleanup: result => { cleanup = result; } });
        if (cleanup?.cleanup !== 'finished') { cleanupFinished = false; break; }
        if (now() >= deadline || (status === 124
          && (remainingMs <= idleMs || cleanup.reason === 'absolute-timeout'))) {
          return blocking('validation-budget-exhausted', baseSha);
        }
        for (const stream of ['stdout', 'stderr']) observeLine(partial[stream], stream, !truncated[stream]);
        if (setupFault) return blocking('replay-setup-fault', baseSha);
        if (status === 0) resolved.set(file, { outcome: 'pass' });
        else if (status === 124 && cleanup.reason === 'no-progress-timeout') {
          resolved.set(file, { outcome: 'timeout', idleMs });
          break;
        } else if (status > 0 && status < 124) {
          resolved.set(file, { outcome: 'fail', failedTests: [...names] });
        } else return blocking('replay-inconclusive', baseSha);
      }
      try {
        if (cachePath) writeFileAtomic(cachePath, JSON.stringify({
          schemaVersion: CACHE_VERSION, base: baseSha, node: nodeVersion,
          files: { ...files, ...Object.fromEntries(resolved) },
        }), { mode: 0o600, overwrite: true });
      } catch { /* An uncached result is recomputed. */ }
    }
    if (!cleanupFinished) return blocking('replay-cleanup-unconfirmed', baseSha);
    if (now() >= deadline) return blocking('validation-budget-exhausted', baseSha);
    const red = failedFiles.filter(file => ['fail', 'timeout'].includes(resolved.get(file)?.outcome));
    // A head failure the base's completed failures do not name is new. A base
    // file that hung cannot name its failures, so it absorbs the remainder.
    const baseNames = new Set(failedFiles.flatMap(file => resolved.get(file)?.failedTests ?? []));
    const hung = red.some(file => resolved.get(file).outcome === 'timeout');
    if (!hung && failedTests.some(name => !baseNames.has(name))) return blocking('failure-absent-on-base', baseSha);
    return { preexistingFailures: red, blockingFailures: failedFiles.filter(file => !red.includes(file)), baseSha };
  } catch {
    return blocking(now() >= deadline ? 'validation-budget-exhausted' : 'base-comparison-failed', baseSha);
  } finally {
    if (scratch && cleanupFinished) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
