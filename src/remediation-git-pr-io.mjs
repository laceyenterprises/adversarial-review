import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { FACTORY_CUSTODY_HOLD } from './factory-custody.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import { OWNER_AUTH_HOLD, ownerAuthHold, selectRemediationReadRoute } from './remediation-owner-auth.mjs';
// Remediation git & PR I/O helpers.
//
// Extracted from follow-up-remediation.mjs (ARC-19 wave3). This is a
// self-contained leaf holding the transport-level git/GitHub helpers the
// remediation orchestration depends on:
//   - PR branch-metadata resolution (fetch base/head refs via the REST pulls
//     endpoint and hydrate them onto the durable job record);
//   - transient-retry wrappers for network-bound git/gh commands;
//   - workspace git-state inspection + reset;
//   - the branch-contamination cherry audit that proves a remediated branch
//     carries no already-upstream commits before a rereview.
//
// It imports only node: builtins and ./follow-up-jobs.mjs and MUST NOT import
// ./follow-up-remediation.mjs (that would create a cycle — the monolith imports
// this module, not the other way around). `sleep`, `execFileAsync`, and the
// retry-delay constant are behavior-preserving private copies of trivial
// primitives that also exist in the monolith, per the established
// remediation-oss-readiness.mjs / fast-merge-processing.mjs precedent.

import { execFile } from 'node:child_process';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { writeFollowUpJob } from './follow-up-jobs.mjs';

const execFileAsync = promisify(execFile);

const WORKSPACE_GIT_RETRY_DELAYS_MS = [250, 750];

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function normalizeBaseBranch(baseBranch) {
  if (typeof baseBranch !== 'string') return null;
  const trimmed = baseBranch.trim();
  return trimmed || null;
}

function normalizePrHeadRef(branch) {
  if (typeof branch !== 'string') return null;
  const trimmed = branch.trim();
  return trimmed || null;
}

// Normalize a PR number to a positive integer before it is interpolated into a
// REST path. A corrupt or malformed durable job must fail fast with a clear
// error rather than build a wrong/misleading `gh api repos/.../pulls/<x>` path.
// Mirrors the same-named helper in github-api.mjs / adversarial-gate-status.mjs.
function normalizePrNumber(prNumber) {
  const normalized = Number(String(prNumber ?? '').trim());
  if (!Number.isInteger(normalized) || normalized <= 0) {
    throw new TypeError(`Invalid GitHub PR number: ${prNumber}`);
  }
  return normalized;
}

function isTransientWorkspaceNetworkError(err) {
  if (err?.abandoned || err?.aborted || err?.budgetDeferred || (err?.killed && !err?.timedOut)) return false;
  const code = String(err?.code || '').toUpperCase();
  if (['EAGAIN', 'EBUSY', 'EIO', 'EMFILE', 'ENFILE', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED'].includes(code)) return true;
  const detail = [err?.message, err?.stdout, err?.stderr].filter(Boolean).join('\n');
  return /(?:could not resolve host|failed to connect|connection (?:reset|timed out)|connection refused|network is unreachable|operation timed out|timed out|timeout|TLS|SSL|HTTP 5\d\d|The requested URL returned error: 5\d\d|remote end hung up unexpectedly|early EOF|RPC failed|temporary failure|temporarily unavailable|resource temporarily unavailable|input\/output error|i\/o error)/i.test(detail);
}

// An EXPIRED credential is not a network blip, so it never matched the
// transient set above and the push threw on the first try with no re-mint.
// That is how a full remediation round gets burned: the worker inherits a
// GitHub App installation token at spawn (~36 min TTL on this host), the round
// runs longer than the remaining life, and the push at the very END fails
// `push-auth-invalid` with the work committed but unpushed. Observed on
// adversarial-review#1076: job 04:03:48Z -> 04:43:42Z against a token that
// expired 04:21:46Z.
//
// The `gh` path already solves this (see isGhAuthFailure / remintGhAuth in
// gh-cli.mjs); the raw-git path did not. Same detection vocabulary, plus the
// git-specific strings, so the two stay in step.
function isWorkspaceAuthFailure(err) {
  const detail = [err?.message, err?.stdout, err?.stderr].filter(Boolean).join('\n');
  if (!detail) return false;
  return /\bbad credentials\b/i.test(detail)
    || /\bhttp\s*401\b/i.test(detail)
    || /\breturned error:\s*401\b/i.test(detail)
    || /\b401\b[^\n]*\bunauthorized\b/i.test(detail)
    || /\bunauthorized\b[^\n]*\b401\b/i.test(detail)
    || /\brequires authentication\b/i.test(detail)
    || /\bauthentication (?:failed|required)\b/i.test(detail)
    || /\btoken (?:has )?expired\b/i.test(detail)
    || /\binvalid username or (?:password|token)\b/i.test(detail)
    || /\bcould not read (?:Username|Password)\b/i.test(detail)
    || /\bterminal prompts disabled\b/i.test(detail);
}

function isWorkspaceAccessFailure(err) {
  const detail = [err?.message, err?.stdout, err?.stderr].filter(Boolean).join('\n');
  return /\b(?:HTTP[\s/]|returned error:\s*)(?:403|404)\b|repository not found|permission[^\n]*\bdenied|access denied|certificate (?:verification failed|problem)/i.test(detail);
}

// The useful auth text is almost always on stderr, not message, so an operator
// reading only err.message would see "push failed" and nothing about why.
function workspaceAuthDetail(err) {
  const detail = [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\n').trim();
  const line = detail.split(/\r?\n/).find((candidate) => isWorkspaceAuthFailure({ message: candidate }));
  return (line || detail.split(/\r?\n/)[0] || '').trim().slice(0, 200);
}

// Force a fresh installation token into env and hand back a rebuilt credential
// env. Returns null when no NEW credential landed -- retrying with the same
// rejected token is pointless, so a broker that is off or down short-circuits
// straight to the auth error (the same reasoning as gh-cli.mjs).
async function defaultRefreshWorkspaceAuthEnv({
  env,
  repo,
  log,
  refreshFollowUpGithubTokenImpl,
  resolveRemediationPushTokenIdentityImpl,
  withGhGitCredentialEnvImpl,
} = {}) {
  const baseEnv = env ?? process.env;
  let refreshFollowUpGithubToken = refreshFollowUpGithubTokenImpl;
  let resolveRemediationPushTokenIdentity = resolveRemediationPushTokenIdentityImpl;
  let withGhGitCredentialEnv = withGhGitCredentialEnvImpl;
  if (!refreshFollowUpGithubToken || !resolveRemediationPushTokenIdentity || !withGhGitCredentialEnv) {
    const [brokerRefresh, workflowPushCapability] = await Promise.all([
      import('./reviewer-broker-refresh.mjs'),
      import('./remediation-workflow-push-capability.mjs'),
    ]);
    refreshFollowUpGithubToken ||= brokerRefresh.refreshFollowUpGithubToken;
    resolveRemediationPushTokenIdentity ||= workflowPushCapability.resolveRemediationPushTokenIdentity;
    withGhGitCredentialEnv ||= workflowPushCapability.withGhGitCredentialEnv;
  }

  const selectedCredential = resolveRemediationPushTokenIdentity(baseEnv);
  if (selectedCredential?.configured) {
    return {
      refreshed: false,
      detail: `configured remediation push token ${selectedCredential.envName || 'unknown'} was selected; rotate that token or update its broker-managed source`,
      env: null,
    };
  }

  const summary = await refreshFollowUpGithubToken({ env: baseEnv, repo, log, force: true });
  if (summary?.refreshed !== true) {
    return { refreshed: false, detail: summary?.skipped || summary?.failed || 'unknown', env: null };
  }
  // Rebuild rather than reuse: withGhGitCredentialEnv snapshots the token into
  // the returned object, so the env captured before the round started still
  // carries the DEAD token even after a successful re-mint.
  return { refreshed: true, detail: `role=${summary.role ?? 'unknown'}`, env: withGhGitCredentialEnv(baseEnv) };
}

async function runWorkspaceNetworkCommandWithTransientRetry({
  execFileImpl,
  command,
  args,
  repo,
  options,
  retryDelaysMs = WORKSPACE_GIT_RETRY_DELAYS_MS,
  retryBudgetMs,
  beforeAttempt,
  refreshAuthEnvImpl = defaultRefreshWorkspaceAuthEnv,
  log = console,
}) {
  const delays = [0, ...retryDelaysMs];
  const deadline = retryBudgetMs === undefined ? Infinity : performance.now() + retryBudgetMs;
  let activeOptions = options;
  // One re-mint per call. A second rejection after a genuinely NEW credential
  // is a real authorization problem, not an expiry, and must surface.
  let remintAttempted = false;
  let skipNextDelay = false;
  let lastError = null;
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (skipNextDelay) {
      skipNextDelay = false;
    } else if (delays[attempt] > 0) {
      if (performance.now() + delays[attempt] >= deadline) throw lastError;
      await sleep(delays[attempt]);
    }
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) {
      throw lastError ?? Object.assign(new Error('Workspace network read budget expired.'), { code: 'ETIMEDOUT' });
    }
    if (beforeAttempt) await beforeAttempt();
    try {
      const attemptOptions = Number.isFinite(remainingMs)
        ? { ...activeOptions, timeout: Math.min(activeOptions?.timeout ?? Infinity, remainingMs) }
        : activeOptions;
      return await meteredExecFile(execFileImpl, command, args, attemptOptions);
    } catch (err) {
      lastError = err;

      if (isWorkspaceAuthFailure(err) && !remintAttempted) {
        if (!refreshAuthEnvImpl) throw err;
        remintAttempted = true;
        let refresh = null;
        try {
          refresh = await refreshAuthEnvImpl({ env: activeOptions?.env, repo, log });
        } catch (refreshErr) {
          err.message = `${err.message}\n[remediation-git] ${command} was rejected by GitHub authentication (${workspaceAuthDetail(err)}); credential re-mint threw: ${refreshErr?.message || refreshErr}`;
          throw err;
        }
        if (refresh?.refreshed === true && refresh.env) {
          log?.log?.(
            `[remediation-git] ${command} was rejected by GitHub authentication; retrying once with a freshly minted credential (${refresh.detail})`
          );
          activeOptions = { ...activeOptions, env: refresh.env };
          // Retry immediately: the credential changed, so a backoff would only
          // burn more of the new token's life.
          skipNextDelay = true;
          attempt -= 1;
          continue;
        }
        err.message = `${err.message}\n[remediation-git] ${command} was rejected by GitHub authentication (${workspaceAuthDetail(err)}) and no new credential could be minted (${refresh?.detail || 'unknown'}); the work is committed locally but unpushed.`;
        throw err;
      }

      if (isWorkspaceAuthFailure(err) && remintAttempted) {
        // Rejected again with a credential we know is NEW. That is an
        // authorization problem (missing scope / revoked install / wrong
        // account), not an expiry, and no amount of re-minting will fix it.
        err.message = `${err.message}\n[remediation-git] ${command} was still rejected by GitHub authentication (${workspaceAuthDetail(err)}) AFTER a fresh credential was minted; this is an authorization problem, not an expired token.`;
        throw err;
      }

      if (isWorkspaceAccessFailure(err) || !isTransientWorkspaceNetworkError(err) || attempt === delays.length - 1) {
        throw err;
      }
    }
  }
  throw lastError;
}

async function runWorkspaceGitWithTransientRetry(args, {
  execFileImpl,
  repo,
  options,
  retryDelaysMs = WORKSPACE_GIT_RETRY_DELAYS_MS,
  ownerRoute,
  beforeAttempt,
}) {
  const run = () => runWorkspaceNetworkCommandWithTransientRetry({
    execFileImpl,
    command: 'git',
    args,
    repo,
    options: ownerRoute ? { ...options, env: ownerRoute.gitEnv } : options,
    retryDelaysMs,
    beforeAttempt,
    ...(ownerRoute && { refreshAuthEnvImpl: async () => ({ refreshed: false, detail: 'owner route rejected' }) }),
  });
  return ownerRoute ? ownerRoute.run(run) : run();
}

async function fetchPRBranchMetadata({
  repo,
  prNumber,
  execFileImpl = execFileAsync,
  env = process.env,
  ownerRoute,
} = {}) {
  // Resolve PR branch metadata via the REST pulls endpoint instead of
  // `gh pr view --json` (which goes through GraphQL). GraphQL and REST have
  // SEPARATE rate-limit pools; during a heavy throughput push the shared user
  // token's GraphQL budget gets exhausted first, and a GraphQL-based lookup
  // here then fails with "API rate limit already exceeded", wedging every
  // remediation spawn. REST (`gh api repos/{owner}/{repo}/pulls/{n}`) draws
  // from the core pool, which has far more headroom. base.ref / head.ref are
  // first-class fields on the REST PR object.
  const [owner, repoName] = String(repo).split('/');
  if (!owner || !repoName) {
    throw new Error(`Invalid repo slug: ${repo}`);
  }
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const run = () => runWorkspaceNetworkCommandWithTransientRetry({
    execFileImpl,
    command: 'gh',
    repo,
    args: ['api', `repos/${owner}/${repoName}/pulls/${normalizedPrNumber}`],
    options: { env: ownerRoute?.ghEnv ?? env, timeout: loadAwareTimeoutMs(8000), maxBuffer: 2 * 1024 * 1024 },
    ...(ownerRoute && { refreshAuthEnvImpl: async () => ({ refreshed: false, detail: 'owner route rejected' }) }),
  });
  const { stdout } = await (ownerRoute ? ownerRoute.run(run) : run());
  const parsed = JSON.parse(String(stdout || '{}'));
  const baseBranch = normalizeBaseBranch(parsed?.base?.ref);
  if (!baseBranch) {
    throw new Error(`Could not resolve baseRefName for ${repo}#${prNumber}`);
  }
  const branch = normalizePrHeadRef(parsed?.head?.ref);
  // head.repo.full_name lets callers tell same-repo PRs (push-back works
  // against origin) from fork PRs (head branch is not on origin).
  const headRepo = parsed?.head?.repo?.full_name || null;
  return { baseBranch, branch, headRepo, defaultBranch: parsed?.base?.repo?.default_branch || null };
}

async function ensureJobBranchMetadata({
  job,
  jobPath,
  requireBranch = false,
  execFileImpl = execFileAsync,
  env = process.env,
  ownerRoute,
} = {}) {
  const existing = normalizeBaseBranch(job?.baseBranch);
  const existingBranch = normalizePrHeadRef(job?.branch);
  if (!ownerRoute && existing && (!requireBranch || existingBranch)) {
    return {
      job: {
        ...job,
        baseBranch: existing,
        branch: existingBranch || null,
      },
      baseBranch: existing,
      branch: existingBranch,
      hydrated: false,
    };
  }

  let metadata;
  try {
    metadata = await fetchPRBranchMetadata({
      repo: job?.repo,
      prNumber: job?.prNumber,
      execFileImpl,
      env,
      ownerRoute,
    });
  } catch (err) {
    err.isBaseBranchResolutionError = true;
    throw err;
  }
  if (ownerRoute && (!metadata.branch || metadata.headRepo?.toLowerCase() !== job.repo.toLowerCase())) {
    throw ownerAuthHold(job.repo, 'same-repository PR branch', 'fork or missing head repository');
  }
  const baseBranch = ownerRoute ? metadata.baseBranch : existing || metadata.baseBranch;
  const branch = ownerRoute ? metadata.branch : existingBranch || metadata.branch;
  if (requireBranch && !branch) {
    const err = new Error(`Could not resolve headRefName for ${job?.repo}#${job?.prNumber}`);
    err.isBaseBranchResolutionError = true;
    throw err;
  }
  const nextJob = {
    ...job,
    baseBranch,
    branch: branch || null,
  };
  if (jobPath) {
    writeFollowUpJob(jobPath, nextJob);
  }
  // Persisted bases may be configured defaults from recovered jobs. Only this
  // read's base is evidence for the stacked-base guard's no-read shortcut.
  return { job: nextJob, baseBranch, branch, liveBaseBranch: metadata.baseBranch,
    defaultBranch: metadata.defaultBranch, hydrated: true };
}

async function ensureJobBaseBranch({
  job,
  jobPath,
  execFileImpl = execFileAsync,
} = {}) {
  const resolved = await ensureJobBranchMetadata({
    job,
    jobPath,
    requireBranch: false,
    execFileImpl,
  });
  return { job: resolved.job, baseBranch: resolved.baseBranch, hydrated: resolved.hydrated };
}

function requireJobBaseBranch(job) {
  const baseBranch = normalizeBaseBranch(job?.baseBranch);
  if (!baseBranch) {
    throw new Error(`baseBranch is required for ${job?.repo || 'unknown'}#${job?.prNumber || 'unknown'} follow-up job`);
  }
  return baseBranch;
}

function normalizeGitHubRepo(value) {
  return String(value ?? '')
    .trim()
    .replace(/^git@github\.com:/i, '')
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+/, '');
}

async function inspectWorkspaceState({ workspaceDir, expectedRepo, allowDirty = false, execFileImpl = execFileAsync }) {
  if (!existsSync(join(workspaceDir, '.git'))) {
    return { reset: false, reason: 'missing' };
  }

  try {
    const [{ stdout: remoteUrl }, { stdout: statusOutput }] = await Promise.all([
      execFileImpl('git', ['config', '--get', 'remote.origin.url'], {
        cwd: workspaceDir,
        maxBuffer: 10 * 1024 * 1024,
      }),
      execFileImpl('git', ['status', '--short'], {
        cwd: workspaceDir,
        maxBuffer: 10 * 1024 * 1024,
      }),
    ]);

    const actualRepo = normalizeGitHubRepo(remoteUrl);
    if (actualRepo !== expectedRepo) {
      return { reset: true, reason: 'repo-mismatch', actualRepo };
    }

    if (String(statusOutput || '').trim()) {
      return { reset: !allowDirty, reason: 'dirty-worktree', actualRepo };
    }

    return { reset: false, reason: 'valid', actualRepo };
  } catch (err) {
    return { reset: true, reason: 'invalid-workspace', error: err.message };
  }
}

function resetWorkspaceDir(workspaceDir) {
  rmSync(workspaceDir, { recursive: true, force: true });
}

function preserveInvalidResumeWorkspace({ workspaceDir, workspaceRootDir = dirname(workspaceDir), jobId, reason, log }) {
  if (!existsSync(workspaceDir)) return;
  const backupDir = join(workspaceRootDir, `${jobId}.resume-backup-${Date.now()}-${process.pid}`);
  renameSync(workspaceDir, backupDir);
  log.warn?.(`[follow-up-remediation] resume validation failed (${reason}); preserved workspace at ${backupDir}; preparing a fresh checkout`);
}

async function inspectWorkspaceForRetry({ workspaceDir, workspaceRootDir, jobId, expectedRepo, retryHistory, execFileImpl, log }) {
  const retry = retryHistory.at(-1)?.retryMetadata;
  const resumeEligible = ((retry?.code === 'worker-killed-resume'
    || (retry?.code === 'credential-refresh-unavailable' && retry.resumeWorkspace === true))
    && Boolean(retryHistory.at(-1)?.worker?.workspaceDir))
    || (retry?.code === FACTORY_CUSTODY_HOLD && retry.resumeWorkspace === true && retry.workspaceDir === workspaceDir);
  const workspaceState = await inspectWorkspaceState({ workspaceDir, expectedRepo, allowDirty: resumeEligible, execFileImpl });
  if (resumeEligible && workspaceState.reason === 'missing') {
    log.warn?.(`[follow-up-remediation] resume workspace missing at ${workspaceDir}; preparing a fresh checkout`);
  }
  if (workspaceState.reset) {
    if (resumeEligible) preserveInvalidResumeWorkspace({ workspaceDir, workspaceRootDir, jobId, reason: workspaceState.reason, log });
    else resetWorkspaceDir(workspaceDir);
  }
  return { workspaceState, resumeEligible };
}

async function checkoutWorkspaceForRemediation({
  workspaceDir, workspaceRootDir = dirname(workspaceDir), job, repo, baseBranch, headRef, headRepo,
  resumeRequested, fetchEnv, ownerRoute, execFileImpl = execFileAsync, log = console,
}) {
  if ((headRepo && headRepo.toLowerCase() !== repo.toLowerCase()) || !headRef) {
    if (ownerRoute) throw ownerAuthHold(repo, 'same-repository PR branch', 'fork or missing head repository');
    if (resumeRequested) {
      throw new Error(`resume-impossible: fork or missing PR head cannot safely reuse the preserved workspace at ${workspaceDir}`);
    }
    await runWorkspaceNetworkCommandWithTransientRetry({
      execFileImpl, command: 'gh', repo, args: ['pr', 'checkout', String(job.prNumber)],
      options: { cwd: workspaceDir, maxBuffer: 10 * 1024 * 1024 },
    });
    return { resumed: false, resumePatchPath: null };
  }
  await runWorkspaceGitWithTransientRetry(['-C', workspaceDir, 'remote', 'set-branches', '--add', 'origin', headRef], {
    execFileImpl, options: { maxBuffer: 1 * 1024 * 1024 },
  });
  const fetchRefs = [`+refs/heads/${headRef}:refs/remotes/origin/${headRef}`];
  if (baseBranch !== headRef) fetchRefs.push(`+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`);
  const fetchOptions = { execFileImpl, repo, ownerRoute, options: { maxBuffer: 10 * 1024 * 1024, env: fetchEnv } };
  const remote = ownerRoute?.url ?? 'origin';
  const fetchArgs = ['-C', workspaceDir, 'fetch', ...(ownerRoute ? ['--no-recurse-submodules'] : []), remote];
  try {
    await runWorkspaceGitWithTransientRetry([...fetchArgs, ...fetchRefs], fetchOptions);
  } catch (err) {
    const detail = [err?.message, err?.stderr].filter(Boolean).join('\n');
    if (fetchRefs.length < 2 || !/(?:couldn.t find remote ref|remote ref .+ not found)/i.test(detail)) throw err;
    log.warn?.(`[follow-up-remediation] base branch disappeared during fetch repo=${repo} branch=${baseBranch}; fetching PR head only`);
    await runWorkspaceGitWithTransientRetry([...fetchArgs, fetchRefs[0]], fetchOptions);
  }
  if (!resumeRequested) {
    await runWorkspaceGitWithTransientRetry(['-C', workspaceDir, 'checkout', '-B', headRef, `origin/${headRef}`], {
      execFileImpl, options: { maxBuffer: 10 * 1024 * 1024 },
    });
    return { resumed: false, resumePatchPath: null };
  }
  let branch;
  try {
    branch = (await execFileImpl('git', ['-C', workspaceDir, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  } catch {
    throw new Error(`resume-impossible: workspace HEAD is detached or unreadable; workspace preserved at ${workspaceDir}`);
  }
  if (branch !== headRef) throw new Error(`resume-impossible: workspace branch ${branch} differs from PR branch ${headRef}; workspace preserved at ${workspaceDir}`);
  try {
    await execFileImpl('git', ['-C', workspaceDir, 'merge-base', '--is-ancestor', `origin/${headRef}`, 'HEAD']);
  } catch {
    throw new Error(`resume-impossible: PR head is not an ancestor of the preserved workspace; workspace preserved at ${workspaceDir}`);
  }
  let patch;
  try {
    patch = (await execFileImpl('git', ['-C', workspaceDir, 'diff', '--binary', 'HEAD'], {
      maxBuffer: 20 * 1024 * 1024,
    })).stdout;
  } catch {
    throw new Error(`resume-impossible: workspace diff is unreadable; workspace preserved at ${workspaceDir}`);
  }
  const resumePatchPath = patch ? join(workspaceRootDir, `${job.jobId}.resume.patch`) : null;
  if (resumePatchPath) writeFileSync(resumePatchPath, patch);
  return { resumed: true, resumePatchPath };
}

async function inspectLostRemediationWorkspace({ workspaceDir, job, execFileImpl = execFileAsync }) {
  if (!workspaceDir || !existsSync(join(workspaceDir, '.git'))) {
    return { resumeImpossible: 'workspace-unavailable' };
  }
  try {
    const [statusResult, commitsResult] = await Promise.all([
      execFileImpl('git', ['-C', workspaceDir, 'status', '--porcelain', '--untracked-files=all']),
      execFileImpl('git', ['-C', workspaceDir, 'rev-list', '--count', 'HEAD', '--not', '--remotes=origin']),
    ]);
    const changed = String(statusResult.stdout || '').split('\n').some((line) =>
      line && !line.includes('.adversarial-follow-up/'));
    const localCommits = Number(commitsResult.stdout || 0);
    if (!changed && localCommits <= 0) return { resumeImpossible: 'workspace-has-no-commits-or-edits' };
    const patch = (await execFileImpl('git', ['-C', workspaceDir, 'diff', '--binary', 'HEAD'], {
      maxBuffer: 20 * 1024 * 1024,
    })).stdout;
    const resumePatchPath = patch ? join(dirname(workspaceDir), `${job.jobId}.resume.patch`) : null;
    if (resumePatchPath) writeFileSync(resumePatchPath, patch);
    return { changed, localCommits, resumePatchPath, resumeImpossible: null };
  } catch (err) {
    return { resumeImpossible: `workspace-inspection-failed: ${err.message}` };
  }
}

/**
 * Audit a remediation workspace for branch contamination — commits on HEAD
 * that are patch-equivalent to commits already on `origin/<baseBranch>`.
 *
 * A remediation worker is supposed to rebase against a freshly-fetched
 * `origin/<base>` before remediating; git's cherry-pick detection drops
 * commits whose patch matches upstream. Workers that rebase against a
 * stale local ref, skip the fetch, or apply commits manually can produce
 * a branch whose log shows already-merged commits as if they were the
 * PR's own work — which then confuses the next adversarial reviewer pass
 * because it reviews the entire `origin/<base>...HEAD` diff.
 *
 * This audit runs `git fetch --prune origin <baseBranch>` to refresh the
 * upstream ref, then uses `git cherry origin/<baseBranch> HEAD` to flag
 * every commit on HEAD whose patch already lives upstream. `git cherry`
 * emits only right-side commits and prefixes patch-equivalent ones with
 * `-`, which makes it safe to parse directly. This audit is load-bearing:
 * reconcile must fail closed when fetch/cherry cannot prove cleanliness.
 *
 * Returns `{ suspect: [{ sha, subject }, ...], error: <message|null> }`.
 * Callers use either a non-empty `suspect` list or a non-null `error` to
 * refuse the rereview request and surface a durable failure to the operator.
 */
async function auditWorkspaceForContamination({
  workspaceDir,
  baseBranch,
  repo,
  reviewerRole,
  reviewerModel,
  execFileImpl = execFileAsync,
}) {
  const resolvedBaseBranch = normalizeBaseBranch(baseBranch);
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    return { suspect: [], error: 'no workspaceDir provided' };
  }
  if (!resolvedBaseBranch) {
    return { suspect: [], error: 'baseBranch is required for branch-contamination audit' };
  }
  if (!existsSync(join(workspaceDir, '.git'))) {
    return { suspect: [], error: 'workspace has no .git' };
  }

  try {
    const ownerRoute = await selectRemediationReadRoute({ repo, reviewerRole, reviewerModel });
    const fetchArgs = ownerRoute
      ? ['--no-recurse-submodules', ownerRoute.url, `+refs/heads/${resolvedBaseBranch}:refs/remotes/origin/${resolvedBaseBranch}`]
      : ['--prune', 'origin', resolvedBaseBranch];
    const fetch = () => execFileImpl('git', ['-C', workspaceDir, 'fetch', ...fetchArgs], {
      maxBuffer: 10 * 1024 * 1024, ...(ownerRoute && { env: ownerRoute.gitEnv }),
    });
    await (ownerRoute ? ownerRoute.run(fetch) : fetch());
  } catch (err) {
    if (err.code === OWNER_AUTH_HOLD) return { suspect: [], error: err.message,
      ownerAuthHold: { code: err.code, owner: err.owner, capability: err.capability, reason: err.reason } };
    return { suspect: [], error: `git fetch origin ${resolvedBaseBranch} failed: ${err.message}` };
  }

  let stdout = '';
  try {
    const result = await execFileImpl('git', [
      '-C', workspaceDir,
      'cherry',
      `origin/${resolvedBaseBranch}`,
      'HEAD',
    ], { maxBuffer: 10 * 1024 * 1024 });
    stdout = String(result.stdout || '');
  } catch (err) {
    return { suspect: [], error: `git cherry origin/${resolvedBaseBranch} HEAD failed: ${err.message}` };
  }

  const suspectShas = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([+-])\s+([0-9a-f]{7,40})(?:\s|$)/i);
    if (!match || match[1] !== '-') continue;
    suspectShas.push(match[2]);
  }
  if (suspectShas.length === 0) {
    return { suspect: [], error: null };
  }

  try {
    const result = await execFileImpl('git', [
      '-C', workspaceDir,
      'show',
      '--quiet',
      '--format=%H\x1f%s',
      ...suspectShas,
    ], { maxBuffer: 10 * 1024 * 1024 });
    const suspect = String(result.stdout || '')
      .split('\n')
      .map((rawLine) => rawLine.trim())
      .filter(Boolean)
      .map((line) => {
        const fieldSep = line.indexOf('\x1f');
        const sha = fieldSep >= 0 ? line.slice(0, fieldSep) : line;
        const subject = fieldSep >= 0 ? line.slice(fieldSep + 1) : '';
        return sha ? { sha, subject } : null;
      })
      .filter(Boolean);
    return { suspect, error: null };
  } catch (err) {
    return {
      suspect: suspectShas.map((sha) => ({ sha, subject: '' })),
      error: `git show subject lookup failed: ${err.message}`,
    };
  }
}

export {
  defaultRefreshWorkspaceAuthEnv,
  isWorkspaceAccessFailure,
  isWorkspaceAuthFailure,
  fetchPRBranchMetadata,
  ensureJobBranchMetadata,
  ensureJobBaseBranch,
  requireJobBaseBranch,
  runWorkspaceNetworkCommandWithTransientRetry,
  runWorkspaceGitWithTransientRetry,
  inspectWorkspaceState,
  inspectWorkspaceForRetry,
  checkoutWorkspaceForRemediation,
  inspectLostRemediationWorkspace,
  preserveInvalidResumeWorkspace,
  resetWorkspaceDir,
  auditWorkspaceForContamination,
};
