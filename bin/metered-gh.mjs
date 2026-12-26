#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { meteredExecFile } from '../src/metered-gh.mjs';
import { recordHammerPhase } from '../src/ama/hammer-outcome.mjs';
import { reportHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { REWRITE_REQUIRES_NATIVE_PUBLICATION } from '../src/ama/hammer-stop-origin.mjs';
import { reportHammerProgress } from '../src/ama/hammer-progress.mjs';
import { awaitThrottleIfNeeded, recordResponseRateLimit, recordRateLimitedCall, withGitHubBudgetScope, isGitHubRateLimitError, rateLimitErrorObservation, RATE_LIMIT_LOCK_TIMEOUT, RATE_LIMIT_LOCK_TIMEOUT_EXIT_STATUS } from '../src/rate-limit-throttle.mjs';

function prOperation(argv) {
  // Skip repository options without mistaking option values or another
  // command's positional arguments for a PR subcommand.
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '-R' || arg === '--repo') index += 2;
    else if (arg.startsWith('--repo=') || (arg.startsWith('-R') && arg.length > 2)) index += 1;
    else break;
  }
  return argv[index] === 'pr' ? argv[index + 1] : undefined;
}
const isPrMerge = argv => prOperation(argv) === 'merge';

// These helpers carry writer credentials. Head mutations belong to the native
// publisher, which binds the source and records the run's publication receipt.
const localOrReadGit = new Set([
  'add', 'blame', 'branch', 'cat-file', 'check-ref-format', 'checkout', 'commit', 'diff', 'diff-tree',
  'fetch', 'for-each-ref', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'merge-base', 'rebase', 'reset', 'rev-list',
  'rev-parse', 'show', 'show-ref', 'status', 'switch',
]);
function allowedHammerGit(argv) {
  let index = 0;
  while (index < argv.length) {
    if (['-C', '--git-dir', '--work-tree'].includes(argv[index])) index += 2;
    else if (/^--(?:git-dir=|work-tree=|no-replace-objects$|no-optional-locks$|no-pager$)/.test(argv[index])) index++;
    else break;
  }
  return localOrReadGit.has(argv[index]) || (argv[index] === 'submodule' && ['status', 'update'].includes(argv[index + 1]));
}

function allowedHammerGh(argv) {
  if (['view', 'list', 'checks', 'diff', 'comment', 'merge'].includes(prOperation(argv))) return true;
  const [command, ...args] = argv;
  if (command !== 'api') return false;
  if (args.join('\0') === ['graphql', '-f', 'query={ viewer { login databaseId } }', '--jq', '.data.viewer'].join('\0')) return true;
  if (args.length === 5 && args[0] === '--method' && args[1] === 'PATCH'
    && /^repos\/[\w.-]+\/[\w.-]+\/issues\/comments\/\d+$/.test(args[2])) {
    return args[3] === '-f' && args[4].startsWith('body=');
  }
  const endpoints = args.filter(arg => !['--paginate', '--slurp'].includes(arg));
  return endpoints.length === 1 && /^repos\/[\w.-]+\/[\w.-]+\//.test(endpoints[0]);
}

const [action, ...args] = process.argv.slice(2);
if (action === 'wait' || action === 'record' || action === 'limited' || action === 'admit') {
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    // Every bridge action takes an array. Admission returns one result object,
    // so reject unsupported batches before processing anything or emitting output.
    if (!Array.isArray(payload) || (action === 'admit' && payload.length !== 1)) {
      process.stderr.write(`${action} requires ${action === 'admit' ? 'exactly one payload item' : 'an array payload'}\n`);
      process.exitCode = 1;
    } else {
      const recorded = [];
      for (const item of payload) {
        if (action === 'admit') {
          try {
            await withGitHubBudgetScope({}, () => awaitThrottleIfNeeded(item.resource, item.credential));
            process.stdout.write(JSON.stringify({ deferred: false }));
          } catch (err) {
            if (!err.budgetDeferred) throw err;
            process.stdout.write(JSON.stringify({ deferred: true, observation: err.observation }));
          }
        } else if (action === 'wait') await awaitThrottleIfNeeded(item.resource || item, item.credential);
        else if (action === 'limited') await recordRateLimitedCall(item.resource || item, item.credential);
        else recorded.push(await recordResponseRateLimit(item));
      }
      if (action === 'record') process.stdout.write(JSON.stringify(recorded));
    }
  } catch (error) {
    if (error.code !== RATE_LIMIT_LOCK_TIMEOUT) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = RATE_LIMIT_LOCK_TIMEOUT_EXIT_STATUS;
  }
} else if ((action === 'exec-git' && !allowedHammerGit(args)) || (action === 'exec-hammer' && !allowedHammerGh(args))) {
  const reason = REWRITE_REQUIRES_NATIVE_PUBLICATION;
  try { recordHammerPhase(reason); } catch { process.stderr.write('HAM phase receipt unavailable\n'); }
  reportHammerEarlyFailure(reason);
  process.stderr.write(`${reason}: use hammer-close.sh to publish a source-proven head.\n`);
  process.exitCode = 77;
} else if (['exec', 'exec-hammer', 'exec-git', 'exec-collector-read'].includes(action)) {
  const collectorRead = action === 'exec-collector-read';
  const hammerMerge = action === 'exec-hammer' && isPrMerge(args);
  const writerEvidence = hammerMerge && process.env.HAM_MERGE_TRANSPORT_EVIDENCE;
  const forcedRefresh = hammerMerge && process.env.HAM_MERGE_FORCE_CREDENTIAL_REFRESH === '1';
  delete process.env.HAM_MERGE_TRANSPORT_EVIDENCE;
  let spawnedAt;
  function recordWriterEvidence(value) {
    if (writerEvidence) {
      try { writeFileSync(writerEvidence, JSON.stringify({ value, spawnedAt }), { mode: 0o600 }); }
      catch { /* Missing evidence leaves the writer outcome unknown. */ }
    }
  }
  let authRejected = false;
  let terminationSignal;
  let terminationTimer;
  const execute = (command, argv, options) => new Promise((resolve, reject) => {
    const child = execFile(command, argv, options, (err, stdout, stderr) => {
      for (const [signal, cancel] of cancellations) process.removeListener(signal, cancel);
      clearTimeout(terminationTimer);
      // A normal gh exit with the explicit HTTP rejection is separate from
      // preparation failures and interrupted or otherwise ambiguous transport.
      authRejected = hammerMerge && spawnedAt !== undefined && err?.code === 1 && !stdout.trim()
        && /(?:^|\n)HTTP(?:\/\S+)? 401:?[ \t]+(?:Bad credentials|Unauthorized)(?:[ \t]+\(https:\/\/[^\r\n]+\))?$/im.test(stderr.trimEnd());
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (hammerMerge && command === 'gh' && isPrMerge(argv)) {
      child.once('spawn', () => {
        spawnedAt = performance.timeOrigin + performance.now();
        recordWriterEvidence('transport');
        reportHammerProgress('merge-attempted');
      });
    }
    const cancellations = ['SIGTERM', 'SIGINT'].map(signal => [signal, () => {
      // Preserve the interruption cause even though cleanup escalates to SIGKILL.
      terminationSignal ||= signal;
      child.kill(action === 'exec-git' ? signal : 'SIGKILL');
      // Finish Git cleanup before the bounded shell's five-second escalation.
      if (action === 'exec-git' && !terminationTimer) terminationTimer = setTimeout(() => child.kill('SIGKILL'), 4000);
    }]);
    for (const [signal, cancel] of cancellations) process.on(signal, cancel);
  });
  try {
    if (collectorRead && (!['list', 'view', 'checks'].includes(prOperation(args)) || !process.env.GH_TOKEN)) {
      throw new Error('collector GitHub read requires an explicit credential and supported read operation');
    }
    const result = await meteredExecFile(execute, action === 'exec-git' ? 'git' : 'gh', args, {
      ...(['exec-hammer', 'exec-git'].includes(action) ? { hammerToken: true } : {}),
      ...(collectorRead ? { repoCredentialResolved: true } : {}),
      // A new mutation requires fresh GitHub readback from the close procedure.
      ...(hammerMerge ? { retryAuthFailure: false,
        forceCredentialRefresh: forcedRefresh } : {}),
      // The bounded shell fetch owns its load-aware deadline and TERM cleanup.
      timeout: action === 'exec-git' && process.env.HAM_GIT_SYNC_BOUNDED === '1' ? 0 : 30_000,
      killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
  } catch (err) {
    if (hammerMerge && !terminationSignal && !err.signal) {
      if (spawnedAt === undefined) recordWriterEvidence('not-spawned');
      else if (authRejected) recordWriterEvidence(forcedRefresh ? 'refreshed-credential-rejected' : 'stale-credential-rejected');
    }
    process.stdout.write(err.stdout || '');
    process.stderr.write(err.stderr || (hammerMerge
      ? `gh pr merge did not return a usable result (${err.signal || err.code || err.status || 'unknown'}).\n`
      : err.message || ''));
    if (isGitHubRateLimitError(err)) {
      // Only transport evidence emits this protocol line; command prose cannot.
      process.stderr.write(`\ngithub-rate-limit: ${err.githubRateLimitKind || rateLimitErrorObservation(err)?.kind || 'deferred'}\n`);
    }
    const signalNumber = constants.signals[terminationSignal || err.signal];
    process.exitCode = signalNumber ? 128 + signalNumber : Number.isInteger(err.code) ? err.code : Number.isInteger(err.status) ? err.status : 1;
  }
} else {
  process.stderr.write('usage: metered-gh.mjs exec|exec-hammer <gh arguments> | exec-git <git arguments>\n');
  process.exitCode = 64;
}
