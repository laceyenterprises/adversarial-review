import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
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
const MAX_NAMES = 50;
const CACHE_VERSION = 1;

export const baseResultsPath = (root, baseSha) => join(root, `validation-base-results-${baseSha}.json`);

function boundedGit(env, timeout, ...args) {
  return execFileSync('git', args, { env, encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function readCache(path, baseSha, nodeVersion) {
  try {
    const cached = JSON.parse(readFileSync(path, 'utf8'));
    if (cached?.schemaVersion === CACHE_VERSION && cached.base === baseSha && cached.node === nodeVersion
      && cached.files && typeof cached.files === 'object') return cached.files;
  } catch { /* A missing or damaged cache is recomputed. */ }
  return {};
}

// A completed base outcome is reusable. A timeout only says the budget was too
// small, so it answers only calls that cannot grant a larger one.
const reusable = (entry, budgetMs) => ['pass', 'fail', 'missing'].includes(entry?.outcome)
  || (entry?.outcome === 'timeout' && Number.isFinite(entry.budgetMs) && budgetMs <= entry.budgetMs);

const sink = { write() {} };

/**
 * @param {object} options
 * @param {string[]} options.failedFiles   Selected test files that failed on the head.
 * @param {string[]} [options.failedTests] The head's failing test names; empty when unknown or truncated.
 * @param {string} options.checkout        The PR checkout. It is only read, never written.
 * @param {string} [options.targetBase]    Captured target tip; defaults to origin/main.
 * @param {string} options.cacheRoot       Existing directory holding the per-SHA result files.
 * @returns {Promise<{preexistingFailures: string[], blockingFailures: string[], baseSha?: string, declined?: string}>}
 */
export async function classifyPreexistingFailures({ failedFiles, failedTests = [], checkout, targetBase, cacheRoot,
  env, node, nodeVersion = '', deadline, runBounded, now = Date.now }) {
  const blocking = (declined, baseSha) => ({ preexistingFailures: [], blockingFailures: [...failedFiles],
    declined, ...(baseSha ? { baseSha } : {}) });
  if (!failedFiles.length || !failedFiles.every(file => TEST_FILE.test(file))) return blocking('unattributed-failure');
  if (now() >= deadline) return blocking('validation-budget-exhausted');
  let baseSha;
  let scratch;
  let cleanupFinished = true;
  try {
    const gitEnv = { ...env };
    const localKeys = boundedGit(gitEnv, 5000, 'rev-parse', '--local-env-vars').split('\n');
    for (const key of localKeys) delete gitEnv[key];
    const target = SHA.test(targetBase || '') ? targetBase : 'origin/main';
    baseSha = boundedGit(gitEnv, 5000, '-C', checkout, 'merge-base', 'HEAD', target);
    if (!SHA.test(baseSha)) return blocking('target-base-unavailable');
    const cachePath = baseResultsPath(cacheRoot, baseSha);
    const files = readCache(cachePath, baseSha, nodeVersion);
    const pending = failedFiles.filter(file => !reusable(files[file], deadline - now()));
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
        if (!existsSync(join(baseCheckout, file))) { files[file] = { outcome: 'missing' }; continue; }
        const remainingMs = deadline - now();
        if (remainingMs <= 0) break;
        const names = new Set();
        let output = '';
        let partial = '';
        let cleanup;
        const observe = chunk => {
          const text = String(chunk);
          output = (output + text).slice(-8192);
          const lines = (partial + text).split(/\r\n?|\n/);
          partial = lines.pop().slice(0, 8192);
          for (const line of lines) {
            const tap = line.match(/^\s*not ok \d+(?:\s*-\s*(.+))?/);
            if (tap?.[1] && names.size < MAX_NAMES) names.add(tap[1].slice(0, 240));
          }
        };
        // The base's own runner, so the file runs in its sandbox exactly as it does in CI.
        const status = await runBounded(node, [RUNNER, file], {
          cwd: baseCheckout, env: baseEnv, timeoutMs: remainingMs, idleMs: leaseValidationIdleMs(remainingMs),
          stdout: sink, stderr: sink, observeOutput: observe, reusableControllerChannel: true,
          confirmDrainOnTimeout: true, observeCleanup: result => { cleanup = result; } });
        if (cleanup?.cleanup !== 'finished') { cleanupFinished = false; break; }
        if (status === 0) files[file] = { outcome: 'pass' };
        else if (status === 124) { files[file] = { outcome: 'timeout', budgetMs: remainingMs }; break; }
        // A setup fault says nothing about whether the file is red on the base.
        else if (status > 0 && status < 124 && !SETUP_FAULT.test(output)) {
          files[file] = { outcome: 'fail', failedTests: [...names] };
        } else break;
      }
      try {
        writeFileAtomic(cachePath, JSON.stringify({ schemaVersion: CACHE_VERSION, base: baseSha, node: nodeVersion, files }),
          { mode: 0o600, overwrite: true });
      } catch { /* An uncached result is recomputed. */ }
    }
    if (!cleanupFinished) return blocking('replay-cleanup-unconfirmed', baseSha);
    const red = failedFiles.filter(file => ['fail', 'timeout'].includes(files[file]?.outcome));
    // A head failure the base's completed failures do not name is new. A base
    // file that hung cannot name its failures, so it absorbs the remainder.
    const baseNames = new Set(failedFiles.flatMap(file => files[file]?.failedTests ?? []));
    const hung = failedFiles.some(file => files[file]?.outcome === 'timeout');
    if (!hung && failedTests.some(name => !baseNames.has(name))) return blocking('failure-absent-on-base', baseSha);
    return { preexistingFailures: red, blockingFailures: failedFiles.filter(file => !red.includes(file)), baseSha };
  } catch {
    return blocking(now() >= deadline ? 'validation-budget-exhausted' : 'base-comparison-failed', baseSha);
  } finally {
    if (scratch && cleanupFinished) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
