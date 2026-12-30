#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { meteredExecFile } from '../src/metered-gh.mjs';
import { PR_METADATA_WRITE_REFUSED, REWRITE_REQUIRES_NATIVE_PUBLICATION } from '../src/ama/hammer-stop-origin.mjs';
import { reportHammerProgress } from '../src/ama/hammer-progress.mjs';
import { awaitThrottleIfNeeded, recordResponseRateLimit, recordRateLimitedCall, withGitHubBudgetScope, isGitHubRateLimitError, rateLimitErrorObservation, RATE_LIMIT_LOCK_TIMEOUT, RATE_LIMIT_LOCK_TIMEOUT_EXIT_STATUS } from '../src/rate-limit-throttle.mjs';

function ghCommand(argv) {
  // Skip repository options without mistaking option values or another
  // command's positional arguments for a PR subcommand.
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '-R' || arg === '--repo') index += 2;
    else if (arg.startsWith('--repo=') || (arg.startsWith('-R') && arg.length > 2)) index += 1;
    else break;
  }
  return argv.slice(index);
}
function prOperation(argv) {
  const [command, operation] = ghCommand(argv);
  return command === 'pr' ? operation : undefined;
}
const isPrMerge = argv => prOperation(argv) === 'merge';

// These helpers carry writer credentials. Head mutations belong to the native
// publisher, which binds the source and records the run's publication receipt.
const localOrReadGit = new Set([
  'add', 'apply', 'blame', 'branch', 'cat-file', 'check-attr', 'check-ignore', 'check-ref-format',
  'checkout', 'cherry', 'cherry-pick', 'clean', 'commit', 'describe', 'diff', 'diff-files', 'diff-index', 'diff-tree',
  'fetch', 'for-each-ref', 'grep', 'init', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'merge', 'merge-base',
  'mv', 'pull', 'rebase', 'reflog', 'reset', 'restore', 'rev-list', 'rev-parse', 'revert', 'rm', 'shortlog', 'show',
  'show-ref', 'stash', 'status', 'switch', 'symbolic-ref', 'tag', 'update-index', 'worktree',
]);
const gitValueOptions = new Set(['-C', '--git-dir', '--work-tree', '--namespace']);
const gitPresentationConfig = /^(?:core\.quotepath|color\.[a-z]+|diff\.colorMoved)=/i;
const gitCommandOptions = ['--exec', '--upload-pack', '--receive-pack', '--open-files-in-pager'];
function allowedHammerGit(argv) {
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (gitValueOptions.has(arg) || (arg === '-c' && gitPresentationConfig.test(argv[index + 1] || ''))) index += 2;
    else if (/^--(?:(?:git-dir|work-tree|namespace)=|(?:no-replace-objects|no-optional-locks|no-pager|bare|literal-pathspecs|glob-pathspecs|noglob-pathspecs|icase-pathspecs)$)/.test(arg)) index++;
    else break;
  }
  const [command, ...args] = argv.slice(index);
  for (const arg of args) {
    if (arg === '--') break;
    const option = arg.split('=')[0];
    if ((option.startsWith('--') && option.length > 2 && gitCommandOptions.some(name => name.startsWith(option)))
      || (command === 'rebase' && /^-[^-]*x/.test(arg))
      || (command === 'grep' && /^-[^-]*O/.test(arg))) return false;
  }
  return localOrReadGit.has(command)
    || (command === 'submodule' && ['status', 'update'].includes(args[0]))
    || (command === 'remote' && (args.length === 0 || ['get-url', 'show'].includes(args[0])
      || (args.length === 1 && ['-v', '--verbose'].includes(args[0]))));
}

const ghOperations = {
  run: ['view', 'list', 'download'],
  workflow: ['view', 'list'],
  repo: ['view', 'list'],
  issue: ['view', 'list', 'status'],
  release: ['view', 'list', 'download'],
  search: ['code', 'commits', 'issues', 'prs', 'repos'],
  pr: ['view', 'list', 'checks', 'diff', 'status', 'comment', 'merge'],
};
const apiReadFlags = /^(?:--(?:paginate|slurp|include|silent|verbose)|-i+)(?:=[^=]*)?$/;
const apiValueFlags = new Set(['--cache', '--header', '--hostname', '--jq', '--template', '--preview', '-H', '-q', '-t', '-p']);
const apiBodyFlags = new Set(['--field', '--raw-field', '--input', '-F', '-f']);
// The Issues endpoint also accepts title and body changes for pull requests.
const apiMetadataPath = /^repos\/(?!\.+\/)(?:[\w.-]+|\{owner\}|:owner)\/(?!\.+\/)(?:[\w.-]+|\{repo\}|:repo)\/(?:pulls|issues)\/\d+$/;
function hammerGhRefusal(argv) {
  const rewrite = REWRITE_REQUIRES_NATIVE_PUBLICATION;
  const [command, ...args] = ghCommand(argv);
  if (['pr', 'issue'].includes(command) && ghCommand(args)[0] === 'edit') return PR_METADATA_WRITE_REFUSED;
  if (command !== 'api') return Object.hasOwn(ghOperations, command) && ghOperations[command].includes(args[0]) ? null : rewrite;
  if (args.join('\0') === ['graphql', '-f', 'query={ viewer { login databaseId } }', '--jq', '.data.viewer'].join('\0')) return null;
  if (args.length === 5 && args[0] === '--method' && args[1] === 'PATCH'
    && /^repos\/(?!\.+\/)[\w.-]+\/(?!\.+\/)[\w.-]+\/issues\/comments\/\d+$/.test(args[2])) {
    return args[3] === '-f' && args[4].startsWith('body=') ? null : rewrite;
  }
  let endpoint;
  let hasBody = false;
  let method;
  let hasNonGet = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') {
      if (endpoint === undefined && index === args.length - 2) endpoint = args[index + 1];
      else if (index !== args.length - 1) return rewrite;
      break;
    }
    if (apiReadFlags.test(arg)) continue;
    const match = /^(--[^=]+)(?:=(.*))?$|^-i*([HqtpXFf])(.*)$/s.exec(arg);
    const flag = match?.[3] ? `-${match[3]}` : match?.[1];
    if (apiValueFlags.has(flag) || apiBodyFlags.has(flag) || ['--method', '-X'].includes(flag)) {
      if (match[4]?.startsWith('=')) return rewrite;
      const value = match[2] ?? (match[4] || args[++index]);
      if (value === undefined) return rewrite;
      if (apiBodyFlags.has(flag)) hasBody = true;
      if (['--method', '-X'].includes(flag)) {
        method = value.toUpperCase();
        hasNonGet ||= method !== 'GET';
      }
    } else if (arg.startsWith('-') || endpoint !== undefined) return rewrite;
    else endpoint = arg;
  }
  const path = endpoint?.replace(/^\//, '').split('?')[0];
  const requestMethod = method ?? (hasBody ? 'POST' : 'GET');
  if (['PATCH', 'POST'].includes(requestMethod) && apiMetadataPath.test(path)) {
    return PR_METADATA_WRITE_REFUSED;
  }
  return endpoint && path !== 'graphql' && !hasNonGet && (method === 'GET' || !hasBody) ? null : rewrite;
}

const [action, ...args] = process.argv.slice(2);
const refusal = action === 'exec-hammer' ? hammerGhRefusal(args)
  : action === 'exec-git' && !allowedHammerGit(args) ? REWRITE_REQUIRES_NATIVE_PUBLICATION : null;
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
} else if (refusal) {
  // The caller can recover by using the publisher. A helper refusal is not a
  // controller decision and must leave its phase and terminal audit alone.
  const guidance = refusal === PR_METADATA_WRITE_REFUSED
    ? 'the hammer cannot edit a PR\'s title or description. Under non-strict policy, defer the finding with editKind "defer" and a reason. '
      + 'Publish the file fixes with hammer-close.sh and name the finding in the closing status. '
      + `Under strict policy, publish verified file fixes with hammer-close.sh before stopping with ${PR_METADATA_WRITE_REFUSED}.`
    : 'use hammer-close.sh to publish a source-proven head.';
  process.stderr.write(`${refusal}: ${guidance}\n`);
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
