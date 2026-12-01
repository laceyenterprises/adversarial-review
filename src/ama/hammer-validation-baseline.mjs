import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { leaseValidationIdleMs } from './lease-validation.mjs';
import { resolveValidationNode } from './hammer-node-pin.mjs';
import { createValidationScratch, validationScratchEnv } from './hammer-validation-scratch.mjs';
import { fetchHammerPr } from '../hammer-pr-read.mjs';
import { writeFileAtomic } from '../atomic-write.mjs';

const sha = /^[a-f0-9]{40}$/;
const mirrorScript = 'scripts/ci-mirror/run-ci-mirror.py';
const maxDiagnosticBytes = 4 * 1024 * 1024;
const setupFault = /\b(?:ModuleNotFoundError|ImportError|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND|command not found|No such file or directory|Cannot find (?:module|package)|Cannot import name)\b/i;

function git(env, ...args) {
  return execFileSync('git', args, { env, encoding: 'utf8', timeout: 5000,
    killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

async function targetBase(head, capturedBase, env, deadline) {
  if (sha.test(capturedBase || '')) return capturedBase;
  if (!env.HAM_REPO || !env.HAM_PR_NUMBER || Date.now() >= deadline) return null;
  const timeout = Math.max(1, Math.min(20_000, deadline - Date.now()));
  const snapshot = await fetchHammerPr(env.HAM_REPO, env.HAM_PR_NUMBER, { env, withChecks: false, optional: true,
    signal: AbortSignal.timeout(timeout), credentialDeadlineMs: Date.now() + timeout });
  if (snapshot.state !== 'OPEN' || snapshot.number !== Number(env.HAM_PR_NUMBER)
    || !sha.test(snapshot.headRefOid || '') || !sha.test(snapshot.baseRefOid || '')) return null;
  git(env, 'merge-base', '--is-ancestor', snapshot.headRefOid, head);
  return snapshot.baseRefOid;
}

const identity = check => JSON.stringify([check.name, check.cwd, check.commandSha256]);

function failureStatuses(check) {
  if (check.result !== 'fail' || check.socketPathFault || !Array.isArray(check.diagnostics)) return null;
  const statuses = check.diagnostics.map(command => command?.exitStatus);
  // A timeout, signal, missing command, or unreadable command receipt provides
  // no completed failure to compare. Successful phases can precede the failure.
  return statuses.some(status => status > 0)
    && statuses.every(status => Number.isInteger(status) && status >= 0 && status < 124) ? statuses : null;
}

function failureFingerprint(check, statuses, receipt) {
  const hash = createHash('sha256');
  for (const [index, status] of statuses.entries()) {
    if (status === 0) continue;
    const { path, unavailable, truncated } = check.diagnostics[index];
    if (!path || !isAbsolute(path) || dirname(path) !== dirname(receipt) || unavailable || truncated) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      const { size } = stat;
      if (!stat.isFile() || size <= 0 || size > maxDiagnosticBytes) return null;
      const output = Buffer.alloc(size + 1);
      let length = 0;
      while (length < output.length) {
        const count = readSync(fd, output, length, output.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length !== size || setupFault.test(output.toString('utf8', 0, length))) return null;
      hash.update(`${index}:${size}:`).update(output.subarray(0, length));
    } finally {
      closeSync(fd);
    }
  }
  return hash.digest('hex');
}

function settled(check) {
  return ['pass', 'skipped', 'baseline-red'].includes(check.result)
    || (!check.result && check.status === 'ci-covered' && check.reason === 'exact-head-ci-success');
}

export async function compareMirrorFailures({ observed, candidateReceipt, capturedBase, env, node, deadline, execution,
  runBounded }) {
  if (!observed?.perCheck) return null;
  const { head, checks } = observed;
  const counts = new Map();
  for (const check of checks) {
    const key = identity(check);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const failures = new Set(checks.filter(check => failureStatuses(check) && counts.get(identity(check)) === 1));
  if (!failures.size || Date.now() >= deadline) return null;

  let scratch;
  let cleanup;
  let replayStarted = false;
  try {
    const base = await targetBase(head, capturedBase, env, deadline);
    if (!base || Date.now() >= deadline) return null;
    const mergeBase = git(env, 'merge-base', '--all', head, base);
    if (!sha.test(mergeBase)) return null;
    scratch = await createValidationScratch();
    const checkout = join(scratch, 'base');
    const baseEnv = validationScratchEnv(env, scratch);
    for (const key of git(env, 'rev-parse', '--local-env-vars').split('\n')) delete baseEnv[key];
    // Borrow local objects without registering a worktree in the shared gitdir.
    git(baseEnv, 'clone', '--shared', '--no-checkout', '--', git(env, 'rev-parse', '--show-toplevel'), checkout);
    git(baseEnv, '-C', checkout, '-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', mergeBase);
    const cleanBase = () => git(baseEnv, '-C', checkout, 'rev-parse', 'HEAD') === mergeBase
      && git(baseEnv, '-C', checkout, 'status', '--porcelain', '--untracked-files=normal') === '';
    if (!cleanBase()) return null;
    const baseNode = resolveValidationNode(checkout, process.env);
    if (baseNode.reason || baseNode.warning || baseNode.node !== node) return null;
    const plan = join(scratch, 'baseline-plan.json');
    const receipt = join(scratch, 'baseline-receipt.json');
    const baselineChecks = Array.from(failures, ({ name, cwd, commandSha256 }) => ({ name, cwd, commandSha256 }));
    writeFileAtomic(plan, JSON.stringify({ manifests: {}, reason: 'baseline-comparison', baselineChecks }), { mode: 0o600 });
    writeFileAtomic(receipt, JSON.stringify({ schemaVersion: 1, head: mergeBase, checks: [] }), { mode: 0o600 });
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return null;
    replayStarted = true;
    const status = await runBounded(execution.command,
      [execution.args[0], '--baseline', plan, receipt, mirrorScript, ...execution.args.slice(4)],
      { cwd: checkout, env: baseEnv, timeoutMs: remainingMs, idleMs: leaseValidationIdleMs(remainingMs),
        stopOnTimeoutExit: true, reusableControllerChannel: true, confirmDrainOnTimeout: true,
        observeCleanup: result => { cleanup = result; } });
    if (status !== 42 || cleanup?.cleanup !== 'finished' || !cleanBase()) return null;
    const replayed = JSON.parse(readFileSync(receipt, 'utf8'));
    if (replayed.head !== mergeBase || !replayed.perCheck || !Array.isArray(replayed.checks)) return null;
    const classified = checks.map(check => {
      if (!failures.has(check)) return check;
      const matches = replayed.checks.filter(row => identity(row) === identity(check));
      const baseStatuses = matches.length === 1 && failureStatuses(matches[0]);
      const candidateStatuses = failureStatuses(check);
      if (!baseStatuses || JSON.stringify(baseStatuses) !== JSON.stringify(candidateStatuses)) return check;
      const fingerprint = failureFingerprint(check, candidateStatuses, candidateReceipt);
      if (!fingerprint || fingerprint !== failureFingerprint(matches[0], baseStatuses, receipt)) return check;
      return { ...check, status: 'baseline-red', result: 'baseline-red',
        candidate: { result: 'fail', exitStatuses: candidateStatuses },
        base: { head: mergeBase, result: 'fail', exitStatuses: baseStatuses } };
    });
    if (!classified.some(check => check.result === 'baseline-red')) return null;
    return { ...observed, checks: classified, localFailureObserved: classified.some(check => check.result === 'fail'),
      canContinue: classified.length === observed.selectedCheckCount && classified.every(settled) };
  } catch {
    return null;
  } finally {
    if (scratch && (!replayStarted || cleanup?.cleanup === 'finished')) {
      try {
        await rm(scratch, { recursive: true, force: true });
      } catch { /* The existing scratch reaper can reclaim interrupted comparisons. */ }
    }
  }
}
