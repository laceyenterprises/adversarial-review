import { FACTORY_CUSTODY_HOLD, factoryCustodyEnabled, factoryCustodyExclusions, requireFactoryCustody } from './factory-custody.mjs';
import { assertPublicPushIdentity, publicGitEnvironment, publicGitIdentity, publicIdentityRefused } from './public-git-identity.mjs';
import { isPublicHygieneRepo } from './public-hygiene.mjs';
import { runWorkspaceGitWithTransientRetry } from './remediation-git-pr-io.mjs';
import { isWorkflowPath, withGhGitCredentialEnv } from './remediation-workflow-push-capability.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { OWNER_AUTH_HOLD, selectRemediationPushRoute } from './remediation-owner-auth.mjs';
import { redactGithubAuthRecoveryDetail } from './remediation-publication-diagnostics.mjs';
// OSS-readiness remediation subsystem.
//
// Owns the OSS-readiness apply, commit, publication and rollback operations.
// The follow-up orchestrator decides when to call these operations and owns the
// job lifecycle. Git transport and credential handling use shared helpers.

import { execFile } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// Behavior-preserving default for the injected `workerTrailerClass` parameter.
// The canonical constant REMEDIATION_WORKER_TRAILER_CLASS lives in
// follow-up-remediation.mjs (shared with the prompt/dispatch paths). The real
// remediation call site passes workerTrailerClass explicitly
// (remediationWorkerTrailerClass(workerClass)); this literal only backs direct
// callers that omit it.
const DEFAULT_REMEDIATION_WORKER_TRAILER_CLASS = 'codex-remediation';

const OSS_READINESS_AUDIT_CHECK_NAME = 'oss-readiness-audit';
const OSS_READINESS_BASELINE_PATH = 'scripts/oss-readiness-category-baseline.json';
const OSS_READINESS_APPLY_SCRIPT_ENV = 'OSS_READINESS_APPLY_SCRIPT';
const OSS_READINESS_SCRIPT_TIMEOUT_MS = 60 * 1000;
const OSS_READINESS_APPLY_SCRIPT_CANDIDATES = [
  ['agent-os', 'scripts', 'audit-oss-readiness-hardcodes.py'],
  ['..', 'agent-os', 'scripts', 'audit-oss-readiness-hardcodes.py'],
  ['..', '..', 'agent-os', 'scripts', 'audit-oss-readiness-hardcodes.py'],
];

function collectOssReadinessEvidenceStrings(value, depth = 0) {
  if (value === null || value === undefined || depth > 8) return [];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) {
    return value.flatMap((entry) => collectOssReadinessEvidenceStrings(entry, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) => [
      String(key),
      ...collectOssReadinessEvidenceStrings(entry, depth + 1),
    ]);
  }
  return [];
}

function jobHasOssReadinessAuditFailure(job) {
  const structuredHaystack = [
    job?.ciFailures,
    job?.statusCheckRollup,
    job?.checkRuns,
    job?.checks,
    job?.workflowFailures,
    job?.failingChecks,
    job?.gateFailures,
  ].flatMap((entry) => collectOssReadinessEvidenceStrings(entry));
  if (structuredHaystack.some((entry) => String(entry || '').includes(OSS_READINESS_AUDIT_CHECK_NAME))) {
    return true;
  }

  const failureLinePattern = new RegExp(
    `\\b${OSS_READINESS_AUDIT_CHECK_NAME}\\b[^\\n]*(?:fail(?:ed|ure|ing)?|red|unsuccessful)|(?:fail(?:ed|ure|ing)?|red|unsuccessful)[^\\n]*\\b${OSS_READINESS_AUDIT_CHECK_NAME}\\b`,
    'i'
  );
  return [
    job?.ciFailureSummary,
    job?.reviewSummary,
    job?.reviewBody,
  ].some((entry) => failureLinePattern.test(String(entry || '')));
}

function resolveOssReadinessApplyScript({ rootDir = ROOT, env = process.env } = {}) {
  const override = typeof env?.[OSS_READINESS_APPLY_SCRIPT_ENV] === 'string'
    ? env[OSS_READINESS_APPLY_SCRIPT_ENV].trim()
    : '';
  if (override) {
    return isAbsolute(override) ? override : resolve(rootDir, override);
  }

  const candidates = [
    ...OSS_READINESS_APPLY_SCRIPT_CANDIDATES.map((parts) => resolve(rootDir, ...parts)),
  ];
  return candidates.find((candidate) => existsSync(candidate)) || candidates[0];
}

function ossReadinessNeedsOperatorMessage(result) {
  const text = [
    result?.stdout,
    result?.stderr,
    result?.error,
  ].filter(Boolean).join('\n');
  if (
    /\bratchet\s+baseline\s+bump(?:\s+is)?\s+(?:required|needed)\b/i.test(text)
    || /\bbaseline\s+bump(?:\s+is)?\s+(?:required|needed)\b/i.test(text)
    || /\brequires?\s+(?:a\s+)?(?:ratchet\s+)?baseline\s+bump\b/i.test(text)
  ) {
    return 'oss-readiness --apply reported that a ratchet baseline bump is required; operator approval is required.';
  }
  return null;
}

async function collectOssReadinessWorkspaceDiff({ workspaceDir, execFileImpl = execFileAsync } = {}) {
  const { stdout: status } = await execFileImpl(
    'git',
    ['-C', workspaceDir, 'status', '--porcelain', '-z', '--untracked-files=all'],
    { maxBuffer: 2 * 1024 * 1024 }
  );
  const records = String(status || '').split('\0').filter(Boolean);
  const changedFiles = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record.length < 4) continue;
    const statusCode = record.slice(0, 2);
    const pathText = record.slice(3);
    if (pathText) changedFiles.push(pathText);
    if (statusCode[0] === 'R' || statusCode[1] === 'R' || statusCode[0] === 'C' || statusCode[1] === 'C') {
      i += 1;
    }
  }
  await execFileImpl('git', ['-C', workspaceDir, 'add', '--intent-to-add', '--all'], {
    maxBuffer: 2 * 1024 * 1024,
  });
  const { stdout: diff } = await execFileImpl('git', ['-C', workspaceDir, 'diff', 'HEAD', '--'], {
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    changedFiles,
    diff: String(diff || ''),
  };
}

async function resetOssReadinessWorkspace({ workspaceDir, execFileImpl = execFileAsync } = {}) {
  await execFileImpl('git', ['-C', workspaceDir, 'reset', '--hard'], {
    maxBuffer: 2 * 1024 * 1024,
  });
  await execFileImpl('git', ['-C', workspaceDir, 'clean', '-fd'], {
    maxBuffer: 2 * 1024 * 1024,
  });
}

async function rollbackOssReadinessLocalCommit({
  workspaceDir,
  commitSha,
  execFileImpl = execFileAsync,
} = {}) {
  const evidence = {
    attempted: true,
    ok: false,
    commitSha: commitSha || null,
  };
  try {
    const { stdout: headOut } = await execFileImpl('git', ['-C', workspaceDir, 'rev-parse', 'HEAD'], {
      maxBuffer: 1 * 1024 * 1024,
    });
    const headSha = String(headOut || '').trim();
    evidence.headBeforeRollback = headSha || null;
    if (commitSha && headSha && headSha !== commitSha) {
      return {
        ...evidence,
        attempted: false,
        reason: 'head-mismatch',
      };
    }
    await execFileImpl('git', ['-C', workspaceDir, 'reset', '--hard', 'HEAD~1'], {
      maxBuffer: 2 * 1024 * 1024,
    });
    await execFileImpl('git', ['-C', workspaceDir, 'clean', '-fd'], {
      maxBuffer: 2 * 1024 * 1024,
    });
    return {
      ...evidence,
      ok: true,
    };
  } catch (err) {
    return {
      ...evidence,
      error: err?.message || String(err),
    };
  }
}

async function runOssReadinessAuditGate({ workspaceDir, scriptPath, execFileImpl = execFileAsync } = {}) {
  try {
    const result = await execFileImpl(scriptPath, [], {
      cwd: workspaceDir,
      maxBuffer: 20 * 1024 * 1024,
      timeout: loadAwareTimeoutMs(OSS_READINESS_SCRIPT_TIMEOUT_MS),
    });
    return {
      ok: true,
      stdout: String(result?.stdout || ''),
      stderr: String(result?.stderr || ''),
    };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || ''),
      error: err?.message || String(err),
    };
  }
}

async function applyOssReadinessRemediation({
  rootDir = ROOT,
  job,
  workspaceDir,
  workerClass,
  workerTrailerClass = DEFAULT_REMEDIATION_WORKER_TRAILER_CLASS,
  env = process.env,
  execFileImpl = execFileAsync,
  now = () => new Date().toISOString(),
} = {}) {
  if (!jobHasOssReadinessAuditFailure(job)) {
    return { attempted: false, reason: 'no-oss-readiness-audit-failure' };
  }
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('workspaceDir is required for oss-readiness --apply remediation');
  }

  const scriptPath = resolveOssReadinessApplyScript({ rootDir, env });
  const startedAt = now();
  let applyResult;
  try {
    try {
      applyResult = await execFileImpl(scriptPath, ['--apply'], {
        cwd: workspaceDir,
        maxBuffer: 20 * 1024 * 1024,
        timeout: loadAwareTimeoutMs(OSS_READINESS_SCRIPT_TIMEOUT_MS),
      });
    } catch (err) {
      const failed = {
        attempted: true,
        ok: false,
        scriptPath,
        startedAt,
        finishedAt: now(),
        stdout: String(err?.stdout || ''),
        stderr: String(err?.stderr || ''),
        error: err?.message || String(err),
      };
      const needsOperator = ossReadinessNeedsOperatorMessage(failed);
      const out = new Error(needsOperator || `oss-readiness --apply failed: ${failed.error}`);
      out.code = needsOperator ? 'oss-readiness-baseline-operator-required' : 'oss-readiness-apply-failed';
      out.isOssReadinessApplyError = true;
      out.ossReadinessApply = { ...failed, needsOperatorApproval: Boolean(needsOperator) };
      throw out;
    }

    const diff = await collectOssReadinessWorkspaceDiff({ workspaceDir, execFileImpl });
    if (diff.changedFiles.includes(OSS_READINESS_BASELINE_PATH)) {
      const out = new Error('oss-readiness --apply attempted to modify scripts/oss-readiness-category-baseline.json; operator approval is required for ratchet baseline changes.');
      out.code = 'oss-readiness-baseline-modified';
      out.isOssReadinessApplyError = true;
      out.ossReadinessApply = {
        attempted: true,
        ok: false,
        scriptPath,
        startedAt,
        finishedAt: now(),
        stdout: String(applyResult?.stdout || ''),
        stderr: String(applyResult?.stderr || ''),
        changedFiles: diff.changedFiles,
        diff: diff.diff,
        needsOperatorApproval: true,
      };
      throw out;
    }

    const gate = await runOssReadinessAuditGate({ workspaceDir, scriptPath, execFileImpl });
    const evidence = {
      attempted: true,
      ok: gate.ok,
      scriptPath,
      startedAt,
      finishedAt: now(),
      stdout: String(applyResult?.stdout || ''),
      stderr: String(applyResult?.stderr || ''),
      changedFiles: diff.changedFiles,
      diff: diff.diff,
      gate,
    };
    if (!gate.ok) {
      const needsOperator = ossReadinessNeedsOperatorMessage(gate);
      const out = new Error(needsOperator || 'oss-readiness --apply completed but oss-readiness-audit still fails.');
      out.code = needsOperator ? 'oss-readiness-baseline-operator-required' : 'oss-readiness-apply-unresolved';
      out.isOssReadinessApplyError = true;
      out.ossReadinessApply = { ...evidence, needsOperatorApproval: Boolean(needsOperator) };
      throw out;
    }

    if (diff.changedFiles.length > 0) {
      const identity = publicGitIdentity(job?.repo, workerClass);
      await execFileImpl('git', ['-C', workspaceDir, 'add', '--all'], {
        maxBuffer: 2 * 1024 * 1024,
      });
      await execFileImpl('git', ['-C', workspaceDir, 'commit', '-m', 'Apply oss-readiness remediation'], {
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...env,
          ...(identity && publicGitEnvironment(identity, env)),
          WORKER_CLASS: workerTrailerClass,
          WORKER_JOB_ID: job?.jobId || '',
          WORKER_RUN_AT: now(),
        },
      });
      const { stdout: commitSha } = await execFileImpl('git', ['-C', workspaceDir, 'rev-parse', 'HEAD'], {
        maxBuffer: 1 * 1024 * 1024,
      });
      evidence.commitSha = String(commitSha || '').trim() || null;
    } else {
      evidence.commitSha = null;
    }

    return evidence;
  } catch (err) {
    try {
      await resetOssReadinessWorkspace({ workspaceDir, execFileImpl });
      err.ossReadinessWorkspaceReset = true;
      if (err.ossReadinessApply && typeof err.ossReadinessApply === 'object') {
        err.ossReadinessApply.ossReadinessWorkspaceReset = true;
      }
    } catch (resetErr) {
      err.ossReadinessWorkspaceReset = false;
      err.ossReadinessWorkspaceResetError = resetErr?.message || String(resetErr);
      if (err.ossReadinessApply && typeof err.ossReadinessApply === 'object') {
        err.ossReadinessApply.ossReadinessWorkspaceReset = false;
        err.ossReadinessApply.ossReadinessWorkspaceResetError = err.ossReadinessWorkspaceResetError;
      }
    }
    throw err;
  }
}

async function resolveOssReadinessRemediationPushTarget({
  workspaceDir,
  branch,
  execFileImpl = execFileAsync,
} = {}) {
  const fallbackBranch = String(branch || '').trim();
  const { stdout: localBranchOut } = await execFileImpl(
    'git',
    ['-C', workspaceDir, 'symbolic-ref', '--quiet', '--short', 'HEAD'],
    { maxBuffer: 1 * 1024 * 1024 }
  );
  const localBranch = String(localBranchOut || '').trim();
  if (!localBranch) {
    throw new Error('Cannot push oss-readiness remediation from a detached HEAD');
  }

  const { stdout: remoteOut } = await execFileImpl(
    'git',
    ['-C', workspaceDir, 'config', '--get', `branch.${localBranch}.remote`],
    { maxBuffer: 1 * 1024 * 1024 }
  );
  const remote = String(remoteOut || '').trim();
  if (!remote) {
    throw new Error(`Cannot resolve tracking remote for ${localBranch}; refusing to push oss-readiness remediation`);
  }

  let mergeRef = '';
  try {
    const { stdout } = await execFileImpl(
      'git',
      ['-C', workspaceDir, 'config', '--get', `branch.${localBranch}.merge`],
      { maxBuffer: 1 * 1024 * 1024 }
    );
    mergeRef = String(stdout || '').trim();
  } catch {
    mergeRef = '';
  }

  const remoteBranch = mergeRef.startsWith('refs/heads/')
    ? mergeRef.slice('refs/heads/'.length)
    : fallbackBranch;
  if (!remoteBranch) {
    throw new Error(`Cannot resolve tracking branch for ${localBranch}; refusing to push oss-readiness remediation`);
  }
  return {
    remote,
    ref: `refs/heads/${remoteBranch}`,
  };
}

async function pushOssReadinessRemediationCommit({
  workspaceDir,
  commitSha,
  repo,
  branch,
  env = process.env,
  execFileImpl = execFileAsync,
  ownerRoute,
} = {}) {
  const targetBranch = String(branch || '').trim();
  if (!targetBranch) {
    throw new Error('PR head branch is required to push oss-readiness remediation before HQ dispatch');
  }
  const pushTarget = await resolveOssReadinessRemediationPushTarget({
    workspaceDir,
    branch: targetBranch,
    execFileImpl,
  });
  let destination = ownerRoute?.url ?? pushTarget.remote;
  const options = { maxBuffer: 10 * 1024 * 1024, env: withGhGitCredentialEnv(env) };
  const networkGit = (args, { beforeAttempt, ...overrides } = {}) => runWorkspaceGitWithTransientRetry(['-C', workspaceDir, ...args],
    { execFileImpl, repo, ownerRoute, options: { ...options, ...overrides }, beforeAttempt });
  let scope = factoryCustodyExclusions(env);
  const checkCustody = async (target, surface) => {
    try { await requireFactoryCustody(target, surface, { env, exclusions: scope }); }
    catch (error) {
      if (error.code === 'FACTORY_CUSTODY_HELD') error.code = FACTORY_CUSTODY_HOLD;
      throw error;
    }
  };
  if (scope === null) await checkCustody(repo, 'remediation-oss-readiness-pr');
  let refspec = `HEAD:${pushTarget.ref}`;
  let lease = [];
  if (isPublicHygieneRepo(repo)) {
    const git = async args => (await execFileImpl('git', ['--no-replace-objects', '-C', workspaceDir, ...args],
      { env, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
    destination = ownerRoute?.url ?? (await git(['remote', 'get-url', '--push', '--all', pushTarget.remote])).trim();
    if (!destination || destination.includes('\n')) throw new Error('ambiguous push URL');
    const { stdout } = await networkGit(['ls-remote', '--exit-code', '--', destination, pushTarget.ref], { timeout: 30_000 });
    const [previousHead, ref, extra] = stdout.trim().split('\t');
    if (!/^[a-f0-9]{40}$/.test(previousHead) || ref !== pushTarget.ref || extra !== undefined) {
      throw new Error('invalid remote advertisement');
    }
    try {
      await git(['merge-base', '--is-ancestor', previousHead, commitSha]);
    } catch (error) {
      if (error.code !== 1 || error.signal || error.killed) throw error;
      throw publicIdentityRefused('the destination branch is not an ancestor of the candidate');
    }
    await assertPublicPushIdentity({ repo, head: commitSha, previousHead, base: previousHead, git });
    refspec = `${commitSha}:${pushTarget.ref}`;
    lease = [`--force-with-lease=${pushTarget.ref}:${previousHead}`, '--'];
  }
  const checkPushCustody = async () => {
    scope = factoryCustodyExclusions(env, scope);
    if (!factoryCustodyEnabled(scope)) return;
    await checkCustody(repo, 'remediation-oss-readiness-pr');
    const urls = (destination === pushTarget.remote ?
      (await execFileImpl('git', ['-C', workspaceDir, 'remote', 'get-url', '--push', '--all', destination], options)).stdout.trim()
      : destination).split('\n');
    for (const url of urls) {
      scope = factoryCustodyExclusions(env, scope);
      await checkCustody(url, 'remediation-oss-readiness-push');
    }
  };
  await networkGit(['push', ...lease, destination, refspec], { beforeAttempt: checkPushCustody });
  return {
    ok: true,
    remote: pushTarget.remote,
    refspec,
  };
}

async function prepareOssReadinessPublication({
  rootDir, job, workspaceDir, workspaceResumed, retainedApply, workerClass, workerTrailerClass,
  env, execFileImpl, now, publish, ownerPushRoute, artifactDir,
}) {
  const tip = retainedApply && workspaceResumed
    ? (await execFileImpl('git', ['-C', workspaceDir, 'rev-parse', '--verify', 'HEAD^{commit}'])).stdout.trim()
    : null;
  let apply = retainedApply && tip === retainedApply.commitSha
    ? { attempted: true, ok: true, ...retainedApply }
    : await applyOssReadinessRemediation({ rootDir, job, workspaceDir, workerClass, workerTrailerClass, env, execFileImpl, now });
  const writeEvidence = () => {
    if (apply.attempted) writeFileSync(join(artifactDir, 'oss-readiness-apply.json'), `${JSON.stringify(apply, null, 2)}\n`, 'utf8');
  };
  writeEvidence();
  if (!publish || !apply.commitSha) return apply;

  try {
    const ownerRoute = ownerPushRoute && apply.changedFiles.some(isWorkflowPath)
      ? await selectRemediationPushRoute({ repo: job.repo, workerClass, requiresWorkflowPush: true, env, execFileImpl })
      : ownerPushRoute;
    apply.push = await pushOssReadinessRemediationCommit({
      workspaceDir, commitSha: apply.commitSha, repo: job.repo, branch: job.branch, env, execFileImpl, ownerRoute,
    });
    writeEvidence();
    return apply;
  } catch (error) {
    if (error.code === FACTORY_CUSTODY_HOLD) {
      apply.push = { ok: false, reason: error.code, factoryCustody: error.factoryCustody };
      writeEvidence();
      return apply;
    }
    if (error.code === OWNER_AUTH_HOLD) {
      error.unpublishedWork = { jobId: job.jobId, commitSha: apply.commitSha, workspaceDir,
        liveHeadSha: job.revisionRef, publicationReason: OWNER_AUTH_HOLD };
      throw error;
    }
    const rollback = await rollbackOssReadinessLocalCommit({ workspaceDir, commitSha: apply.commitSha, execFileImpl });
    apply = { ...apply, ok: false, needsOperatorApproval: false, pushRollback: rollback,
      push: { ok: false, error: redactGithubAuthRecoveryDetail(error?.message || String(error)) } };
    writeEvidence();
    throw Object.assign(error, { code: 'oss-readiness-push-failed', isOssReadinessApplyError: true, ossReadinessApply: apply });
  }
}

export {
  OSS_READINESS_APPLY_SCRIPT_ENV,
  OSS_READINESS_AUDIT_CHECK_NAME,
  applyOssReadinessRemediation,
  jobHasOssReadinessAuditFailure,
  prepareOssReadinessPublication,
  pushOssReadinessRemediationCommit,
  resolveOssReadinessApplyScript,
  rollbackOssReadinessLocalCommit,
};
