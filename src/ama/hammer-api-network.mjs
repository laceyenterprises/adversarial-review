import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { execFileSync } from 'node:child_process';
import { isTransientGhError } from '../gh-cli.mjs';
import { meteredExecFileSync } from '../metered-gh.mjs';
import { RATE_LIMIT_LOCK_TIMEOUT } from '../rate-limit-throttle.mjs';
import { factoryCustodyExclusions, requireFactoryCustody } from '../factory-custody.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// CLI subprocess fixtures can replace sleep before the entrypoint loads.
// Explicit per-call sleep injection continues to take precedence.
// Production code must not assign to this test seam: doing so removes the
// transport backoff for every caller in the process.
export const hammerNetworkClock = { sleep: pause };

export function isTransientHammerNetworkError(command, error) {
  if (error?.code === RATE_LIMIT_LOCK_TIMEOUT) {
    // Admission and waiting precede gh execution. Recording can follow a successful mutation.
    return error.rateLimitBridgeAction === 'admit' || error.rateLimitBridgeAction === 'wait';
  }
  return isTransientGhError(error) || (command === 'git'
    && /timed out|TLS|SSL|early EOF|RPC failed|remote end hung up unexpectedly|HTTP.*5\d\d/i.test(String(error.stderr || error.message)));
}

// Git pushes must settle under publication ownership before any retry can
// turn an accepted write into a stale-lease rejection.
export async function hammerNetworkCall(command, args, input, {
  execFileImpl = execFileSync, env = process.env, sleep = ms => hammerNetworkClock.sleep(ms), deadlineMs = Infinity,
  factoryCustodyRepo, pushDestination, beforeFactoryMutation,
} = {}) {
  const git = command === 'git';
  const operation = git && args.find(arg => ['ls-remote', 'fetch', 'push'].includes(arg));
  const factoryCustodyScope = {};
  let mutationError;
  for (let attempt = 0; attempt < 3; attempt++) {
    const budget = git ? loadAwareTimeoutMs(120_000, { maxMs: 360_000 }) : loadAwareTimeoutMs(15_000);
    if (operation === 'push' && Date.now() < deadlineMs) {
      let exclusions;
      if (factoryCustodyRepo) {
        exclusions = factoryCustodyExclusions();
        await requireFactoryCustody(factoryCustodyRepo, 'hammer-pr', { exclusions });
      }
      await requireFactoryCustody(pushDestination, 'hammer-git-push', { fallbackExclusions: exclusions });
    }
    // Charge the custody check to the same deadline as the transport.
    const timeout = Math.min(budget, deadlineMs - Date.now());
    if (timeout <= 0) {
      throw Object.assign(new Error(`${command} ${operation || 'transport'} deadline expired`), { deadlineExpired: true });
    }
    let mutationStarted = false;
    const markMutation = () => {
      beforeFactoryMutation?.();
      mutationStarted = true;
    };
    try {
      if (operation === 'push') markMutation();
      return meteredExecFileSync(execFileImpl, command, args, { input, hammerToken: true, timeout,
        maxBuffer: 64 * 1024 * 1024, env, factoryCustodyRepo,
        ...(!git && { beforeFactoryMutation: markMutation, factoryCustodyScope }) });
    } catch (error) {
      if (error.code === 'FACTORY_CUSTODY_HELD') {
        if (mutationError) throw mutationError;
        if (mutationStarted) throw new Error('Custody held a transport retry after a possible write', { cause: error });
        throw error;
      }
      if (mutationStarted) mutationError = error;
      const backoff = 500 * (2 ** attempt);
      if (operation === 'push' || error.gitCredentialRefreshFailed || !isTransientHammerNetworkError(command, error)
        || attempt === 2 || Date.now() + backoff >= deadlineMs) {
        if (!git) throw error;
        const seconds = Math.ceil(timeout / 1_000);
        const failure = error.code === 'ETIMEDOUT' ? `timed out after ${seconds} s` : `failed (budget ${seconds} s)`;
        throw Object.assign(new Error(`git ${operation || 'transport'} ${failure}`, { cause: error }),
          { code: error.code, stdout: error.stdout, stderr: error.stderr, gitCredentialRefreshFailed: error.gitCredentialRefreshFailed });
      }
      await sleep(backoff);
    }
  }
}

// Fixed-command view of the entitled, metered transport. GitHub callers cannot
// accidentally choose another executable; retry and credential ownership stay
// in the same boundary as Git publication operations.
export const hammerGhCall = hammerNetworkCall.bind(undefined, 'gh');

// Local publication plumbing shares the same unknown-on-error boundary. The
// caller may classify an ancestry result only after a completed Git exit 1.
export function hammerLocalGit(args, { execFileImpl = execFileSync, env = process.env } = {}) {
  return execFileImpl('git', args, { timeout: loadAwareTimeoutMs(30_000),
    maxBuffer: 64 * 1024 * 1024, env, stdio: 'pipe' });
}
