import { execFileSync } from 'node:child_process';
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

function boundedGit(env, timeout, ...args) {
  return execFileSync('git', args, { env, encoding: 'utf8', timeout,
    killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

const git = (env, ...args) => boundedGit(env, 5000, ...args);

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
  const statuses = Array.from(check.diagnostics, command => command?.exitStatus);
  return statuses.some(status => status > 0)
    && statuses.every(status => Number.isInteger(status) && status >= 0 && status < 124) ? statuses : null;
}

function completedFailureDiagnostic({ path, unavailable, truncated }, receipt) {
  if (typeof path !== 'string' || !isAbsolute(path) || dirname(path) !== dirname(receipt) || unavailable || truncated) return false;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxDiagnosticBytes) return false;
    const output = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < output.length) {
      const count = readSync(fd, output, length, output.length - length, null);
      if (count === 0) break;
      length += count;
    }
    return length === stat.size && !setupFault.test(output.toString('utf8', 0, length));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function settled(check) {
  return ['pass', 'skipped', 'warn', 'baseline-red'].includes(check.result)
    || (!check.result && check.status === 'ci-covered' && check.reason === 'exact-head-ci-success');
}

export async function compareMirrorFailures({ observed, candidateReceipt, capturedBase, env, node, deadline, execution,
  prepareReplay, deferReplay, runBounded }) {
  if (!observed?.perCheck) return null;
  const { head, checks } = observed;
  const counts = new Map();
  for (const check of checks) {
    const key = identity(check);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const failures = new Map();
  for (const check of checks) {
    const statuses = failureStatuses(check);
    if (statuses && counts.get(identity(check)) === 1
      && statuses.every((status, i) => status === 0 || completedFailureDiagnostic(check.diagnostics[i], candidateReceipt))) {
      failures.set(check, statuses);
    }
  }
  if (!failures.size) return null;
  const decline = reason => {
    console.error(`hammer-validate: target-base comparison declined (${reason})`);
    return null;
  };
  const inconclusive = (reason, status) => {
    const provisional = checks.map(check => {
      if (!failures.has(check)) return check;
      const { failure, ...row } = check;
      return { ...row, result: 'inconclusive', ...(failure && { provisionalFailure: failure }) };
    });
    deferReplay(reason, status, { ...observed, checks: provisional });
    return null;
  };
  if (Date.now() >= deadline) return decline('validation-budget-exhausted');

  let scratch;
  let cleanup;
  let replayStarted = false;
  let phase = 'resolve-target-base';
  try {
    const base = await targetBase(head, capturedBase, env, deadline);
    if (!base) return decline('target-base-unavailable');
    if (Date.now() >= deadline) return decline('validation-budget-exhausted');
    const candidateCheckout = git(env, 'rev-parse', '--show-toplevel');
    phase = 'prepare-base-checkout';
    scratch = await createValidationScratch();
    const checkout = join(scratch, 'base');
    const baseEnv = validationScratchEnv(env, scratch);
    for (const key of git(env, 'rev-parse', '--local-env-vars').split('\n')) delete baseEnv[key];
    const setupGit = (...args) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('validation budget exhausted');
      return boundedGit(baseEnv, remaining, ...args);
    };
    // Borrow local objects without registering a worktree in the shared gitdir.
    setupGit('clone', '--shared', '--no-checkout', '--', candidateCheckout, checkout);
    setupGit('-C', checkout, '-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', base);
    const cleanBase = () => git(baseEnv, '-C', checkout, 'rev-parse', 'HEAD') === base
      && git(baseEnv, '-C', checkout, 'status', '--porcelain', '--untracked-files=normal') === '';
    if (!cleanBase()) return decline('base-checkout-changed');
    const baseNode = resolveValidationNode(checkout, process.env);
    if (baseNode.reason || baseNode.warning || baseNode.node !== node) return decline('base-node-mismatch');
    const plan = join(scratch, 'baseline-plan.json');
    const receipt = join(scratch, 'baseline-receipt.json');
    const baselineChecks = Array.from(failures.keys(), ({ name, cwd, commandSha256 }) => ({ name, cwd, commandSha256 }));
    writeFileAtomic(plan, JSON.stringify({ manifests: {}, reason: 'baseline-comparison', baselineChecks }), { mode: 0o600 });
    writeFileAtomic(receipt, JSON.stringify({ schemaVersion: 1, head: base, checks: [] }), { mode: 0o600 });
    if (Date.now() >= deadline) return decline('validation-budget-exhausted');
    if (!prepareReplay()) return decline('candidate-receipt-unavailable');
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return decline('validation-budget-exhausted');
    const readReplay = () => {
      try {
        const replayed = JSON.parse(readFileSync(receipt, 'utf8'));
        if (replayed.head === base && replayed.perCheck && Array.isArray(replayed.checks)) return replayed.checks;
      } catch { /* An interrupted replay may lack check evidence. */ }
      return [];
    };
    const deferUnlessBasePassed = (reason, status) => {
      if (readReplay().some(check => ['pass', 'warn', 'skipped'].includes(check.result)
        && baselineChecks.some(row => identity(check) === identity(row)))) {
        return decline('base-checks-passed');
      }
      return inconclusive(reason, status);
    };
    phase = 'replay-base-checks';
    replayStarted = true;
    const status = await runBounded(execution.command,
      [execution.args[0], '--baseline', plan, receipt, execution.mirror ? execution.args[3] : mirrorScript,
        ...execution.args.slice(4)],
      { cwd: checkout, env: baseEnv, timeoutMs: remainingMs, idleMs: leaseValidationIdleMs(remainingMs),
        stopOnTimeoutExit: true, reusableControllerChannel: true, confirmDrainOnTimeout: true,
        // Record the deferral before the controller can stop this validator.
        observeStop: (reason, status) => {
          if (!reason?.startsWith('canceled:')
            && (status === 125 || ['absolute-timeout', 'no-progress-timeout', 'child-check-timeout'].includes(reason))) {
            deferUnlessBasePassed(reason, status);
          }
        },
        observeCleanup: result => { cleanup = result; } });
    if (cleanup?.reason?.startsWith('canceled:')) return null;
    if (cleanup?.cleanup !== 'finished') return deferUnlessBasePassed('validation-drain-unconfirmed', 125);
    if (status === 124) return deferUnlessBasePassed('child-check-timeout', status);
    if (status !== 42) return decline(status === 0 ? 'base-checks-passed' : `base-status-${status}`);
    if (!cleanBase()) return decline('base-checkout-changed');
    phase = 'read-base-evidence';
    const replayed = readReplay();
    if (!replayed.length) return decline('base-evidence-unavailable');
    const classified = checks.map(check => {
      const candidateStatuses = failures.get(check);
      if (!candidateStatuses) return check;
      const matches = replayed.filter(row => identity(row) === identity(check));
      const baseStatuses = matches.length === 1 ? failureStatuses(matches[0]) : null;
      if (!baseStatuses || baseStatuses.length !== candidateStatuses.length
        || !baseStatuses.every((status, i) => (status === 0) === (candidateStatuses[i] === 0)
          && (status === 0 || completedFailureDiagnostic(matches[0].diagnostics[i], receipt)))) return check;
      return { ...check, status: 'baseline-red', result: 'baseline-red',
        candidate: { result: 'fail', exitStatuses: candidateStatuses },
        base: { head: base, result: 'fail', exitStatuses: baseStatuses } };
    });
    if (!classified.some(check => check.result === 'baseline-red')) return decline('no-matching-failure-evidence');
    return { ...observed, baseSha: base, checks: classified, localFailureObserved: classified.some(check => check.result === 'fail'),
      canContinue: classified.length === observed.selectedCheckCount && classified.every(settled) };
  } catch {
    return decline(`${phase}-failed`);
  } finally {
    if (scratch && (!replayStarted || cleanup?.cleanup === 'finished')) {
      try {
        await rm(scratch, { recursive: true, force: true });
      } catch { /* The existing scratch reaper can reclaim interrupted comparisons. */ }
    }
  }
}
