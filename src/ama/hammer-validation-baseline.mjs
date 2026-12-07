import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { leaseValidationIdleMs } from './lease-validation.mjs';
import { resolveValidationNode } from './hammer-node-pin.mjs';
import { createValidationScratch, validationScratchEnv } from './hammer-validation-scratch.mjs';
import { fetchHammerPr } from '../hammer-pr-read.mjs';
import { writeFileAtomic } from '../atomic-write.mjs';

const sha = /^[a-f0-9]{40}$/;
const mirrorScript = 'scripts/ci-mirror/run-ci-mirror.py';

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

const exitStatuses = check => (check.diagnostics ?? []).map(command => command.exitStatus).filter(Number.isInteger);

function settled(check) {
  return ['pass', 'skipped', 'baseline-red'].includes(check.result)
    || (!check.result && check.status === 'ci-covered' && check.reason === 'exact-head-ci-success');
}

export async function compareMirrorFailures({ observed, capturedBase, env, node, deadline, execution,
  prepareReplay, deferReplay, runBounded }) {
  if (!observed?.perCheck) return null;
  const { head, checks } = observed;
  const counts = new Map();
  for (const check of checks) {
    const key = identity(check);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const failures = new Set(checks.filter(check => check.result === 'fail' && counts.get(identity(check)) === 1));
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
  const exhausted = () => inconclusive('validation-budget-exceeded', 124);
  if (Date.now() >= deadline) return exhausted();

  let scratch;
  let cleanup;
  let replayStarted = false;
  let phase = 'resolve-target-base';
  try {
    const base = await targetBase(head, capturedBase, env, deadline);
    if (Date.now() >= deadline) return exhausted();
    if (!base) return decline('target-base-unavailable');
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
    const baselineChecks = Array.from(failures, ({ name, cwd, commandSha256 }) => ({ name, cwd, commandSha256 }));
    writeFileAtomic(plan, JSON.stringify({ manifests: {}, reason: 'baseline-comparison', baselineChecks }), { mode: 0o600 });
    writeFileAtomic(receipt, JSON.stringify({ schemaVersion: 1, head: base, checks: [] }), { mode: 0o600 });
    if (Date.now() >= deadline) return exhausted();
    if (!prepareReplay()) return decline('candidate-receipt-unavailable');
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return exhausted();
    const readReplay = () => {
      try {
        const replayed = JSON.parse(readFileSync(receipt, 'utf8'));
        if (replayed.head === base && replayed.perCheck && Array.isArray(replayed.checks)) return replayed.checks;
      } catch { /* An interrupted replay may lack check evidence. */ }
      return [];
    };
    const deferUnlessBasePassed = (reason, status) => {
      if (readReplay().some(check => check.result === 'pass' && baselineChecks.some(row => identity(check) === identity(row)))) {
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
          if (status === 125 || ['absolute-timeout', 'no-progress-timeout', 'child-check-timeout'].includes(reason)) {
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
      if (!failures.has(check)) return check;
      const matches = replayed.filter(row => identity(row) === identity(check));
      if (matches.length !== 1 || matches[0].result !== 'fail') return check;
      return { ...check, status: 'baseline-red', result: 'baseline-red',
        candidate: { result: 'fail', exitStatuses: exitStatuses(check) },
        base: { head: base, result: 'fail', exitStatuses: exitStatuses(matches[0]) } };
    });
    if (!classified.some(check => check.result === 'baseline-red')) return decline('no-matching-failure-evidence');
    return { ...observed, baseSha: base, checks: classified, localFailureObserved: classified.some(check => check.result === 'fail'),
      canContinue: classified.length === observed.selectedCheckCount && classified.every(settled) };
  } catch {
    return Date.now() >= deadline && !replayStarted ? exhausted() : decline(`${phase}-failed`);
  } finally {
    if (scratch && (!replayStarted || cleanup?.cleanup === 'finished')) {
      try {
        await rm(scratch, { recursive: true, force: true });
      } catch { /* The existing scratch reaper can reclaim interrupted comparisons. */ }
    }
  }
}
