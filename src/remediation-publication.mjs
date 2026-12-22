import { FACTORY_CUSTODY_HOLD, factoryCustodyEnabled, factoryCustodyExclusions, requireFactoryCustody } from './factory-custody.mjs';
import { assertPublicPushIdentity } from './public-git-identity.mjs';
import { recordWorkspaceRewrite } from './branch-rewrite-receipt.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
// REMLABEL-01: the remediation publisher owns the final diff check and push.
import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { resolveAgentOsPython } from './agent-os-python.mjs';
import { spawnCapturedProcessGroup } from './process-group-spawn.mjs';
import { fetchPRBranchMetadata, isWorkspaceAccessFailure, isWorkspaceAuthFailure,
  runWorkspaceNetworkCommandWithTransientRetry } from './remediation-git-pr-io.mjs';
import { checkRemediationPublication } from './remediation-publication-checks.mjs';
import { REMEDIATION_PROTECTED_PATHS, observeRemediationScope, scopePublicationCandidate } from './remediation-scope.mjs';
import { readRemediationScopeBaseline, recordRemediationScopeObservation } from './remediation-scope-observation.mjs';
import { readRequiredScopeEvidence, scopeEvidencePages } from './remediation-scope-ci.mjs';
import { withGitHubBudgetScope } from './rate-limit-throttle.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import { credentialBrokerReady, credentialRefreshUnavailable, credentialRefreshNeedsBrokerEvidence,
  CREDENTIAL_REFRESH_UNAVAILABLE } from './remediation-credential-broker.mjs';
import { OWNER_AUTH_HOLD, ownerAuthHold, remediationOwner, selectRemediationReadRoute, selectRemediationPushRoute } from './remediation-owner-auth.mjs';
import { publicationPushDiagnostic } from './remediation-publication-diagnostics.mjs';
import { managedPublicationPin, PUBLICATION_HEAD_MOVED } from './remediation-managed-publication.mjs';
import { envKeys } from './env-keys.mjs';

const SHA = /^[a-f0-9]{40}$/i;
const FAST_MIRROR_BUDGET_SECONDS = 45;
export const PUBLICATION_AUTH_REJECTED = 'remediation-publication-auth-rejected';
export const PUBLICATION_STALE_LEASE = 'remediation-publication-stale-lease';

export async function runRemediationPublicationCommand(command, args, { cwd, env, timeout, maxBuffer, signal } = {}) {
  signal?.throwIfAborted();
  const result = await spawnCapturedProcessGroup(command, args, {
    cwd, env, timeout, maxBuffer, signal, progressTimeout: 0, reapGroupOnExit: true,
    // The focused test runner gets five seconds to terminate its own group.
    killGraceMs: 10_000, settleAfterKillMs: 2_000,
  });
  if (result.abandoned) {
    throw Object.assign(new Error('Publication command output did not close after exit.'), { abandoned: true });
  }
  return result;
}

const REFUSAL_FINDINGS = new Map([
  [PUBLICATION_AUTH_REJECTED, 'GitHub rejected the guarded publisher credentials.'],
  [OWNER_AUTH_HOLD, 'The guarded publisher could not prove an authorized GitHub owner route.'],
  [CREDENTIAL_REFRESH_UNAVAILABLE, 'The guarded publisher could not refresh its GitHub credential through the broker.'],
  [FACTORY_CUSTODY_HOLD, 'Repository custody deferred publication. The local commit was retained.'],
  [PUBLICATION_STALE_LEASE, 'The guarded publisher lease did not match the remote PR head.'],
  ['remediation-empties-pr-diff', 'The guarded publisher refused to empty the PR diff or restore every originally changed file to base.'],
  ['public-identity-refused', 'The guarded publisher found an outgoing commit without configured bot attribution.'],
  [REMEDIATION_PROTECTED_PATHS, 'The guarded publisher refused edits to protected paths outside the original PR diff.'],
  [PUBLICATION_HEAD_MOVED, 'The local head moved during guarded publication validation.'],
]);

export function publicationBlocker({ code, localCommit, expectedRemoteSha }) {
  if (typeof localCommit === 'string') localCommit = localCommit.toLowerCase();
  if (typeof expectedRemoteSha === 'string') expectedRemoteSha = expectedRemoteSha.toLowerCase();
  return {
    title: 'guarded-publication-refused',
    code,
    finding: REFUSAL_FINDINGS.get(code) || 'The guarded publisher could not prove publication.',
    reasoning: 'The guarded publication attempt did not report success.',
    ...(SHA.test(localCommit || '') && { commitSha: localCommit }),
    ...(SHA.test(expectedRemoteSha || '') && { expectedRemoteSha }),
  };
}

function publicationAuthError(error) {
  if (error.code === OWNER_AUTH_HOLD || error.budgetDeferred || error.signal || error.killed || !isWorkspaceAuthFailure(error)) return error;
  return Object.assign(new Error('GitHub rejected the guarded publisher credentials.'), { code: PUBLICATION_AUTH_REJECTED });
}

function defaultPushCommand(env) {
  for (const directory of (env.PATH ?? process.env.PATH ?? '').split(delimiter)) {
    try {
      const command = resolve(directory || '.', 'git-safe');
      accessSync(command, constants.X_OK);
      return command;
    } catch { /* Try the next PATH entry; plain git is supported without the shim. */ }
  }
  return 'git';
}

export async function publishRemediation({ workspaceDir = process.cwd(), baseBranch, previousHead,
  branch, repo, prNumber, expectedRemoteSha = previousHead, signal,
  // Offline fixtures can inject command results. Production callers use the managed runner.
  execFileImpl = (command, args, options) => runRemediationPublicationCommand(command, args, { signal, ...options }),
  pushCommand, pushTimeoutMs, env = process.env, credentialBrokerReadyImpl = credentialBrokerReady,
  workerClass, reviewerRole, reviewerModel, requiresWorkflowPush = false, expectedCandidate, readFindingPaths, onCandidate,
  ownerTokens, selectReadRoute = selectRemediationReadRoute, selectPushRoute = selectRemediationPushRoute } = {}) {
  if (typeof previousHead === 'string') previousHead = previousHead.toLowerCase();
  if (typeof expectedRemoteSha === 'string') expectedRemoteSha = expectedRemoteSha.toLowerCase();
  if (typeof expectedCandidate === 'string') expectedCandidate = expectedCandidate.toLowerCase();
  const unproven = () => Object.assign(new Error('Remediation publication requires the repository, previous head, PR branch and exact remote lease.'), { code: 'remediation-publication-unproven' });
  if (typeof baseBranch !== 'string' || !baseBranch.trim()
    || !SHA.test(previousHead || '') || !SHA.test(expectedRemoteSha || '')) throw unproven();
  if (typeof repo !== 'string' || !repo.trim()) throw unproven();
  if (((typeof branch !== 'string' || !branch.trim()) && !prNumber)
    || (expectedCandidate && !SHA.test(expectedCandidate))) throw unproven();
  let custodyScope = factoryCustodyExclusions(env);
  if (custodyScope === null) {
    try { await requireFactoryCustody(repo, 'remediation-pr-publication', { env, exclusions: custodyScope, signal }); }
    catch (error) {
      if (error.code === 'FACTORY_CUSTODY_HELD') error.code = FACTORY_CUSTODY_HOLD;
      throw error;
    }
  }
  const git = async (args, overlay) => (await execFileImpl('git', ['--no-replace-objects', '-C', workspaceDir, ...args],
    { env: overlay ? { ...env, ...overlay } : env, timeout: loadAwareTimeoutMs(30_000), maxBuffer: 16 * 1024 * 1024 })).stdout.replace(/\n$/, '');
  let candidate = await git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (expectedCandidate && candidate !== expectedCandidate) throw unproven();
  // Scope and restoration checks use paths relative to the worktree root.
  workspaceDir = await git(['rev-parse', '--show-toplevel']);
  const routed = remediationOwner(repo, ownerTokens);
  const ownerReadRoute = routed ? await selectReadRoute({ repo, reviewerRole, reviewerModel, env, tokens: ownerTokens }) : null;
  if (routed || typeof branch !== 'string' || !branch.trim()) {
    if (!repo || !prNumber) throw unproven();
    try {
      const metadata = await fetchPRBranchMetadata({ repo, prNumber, execFileImpl, env, ownerRoute: ownerReadRoute });
      if (routed && (metadata.headRepo?.toLowerCase() !== repo.toLowerCase()
        || (branch?.trim() && branch.trim() !== metadata.branch))) {
        throw ownerAuthHold(repo, 'same-repository PR branch', 'live PR branch identity differs');
      }
      if (routed && metadata.baseBranch !== baseBranch) throw unproven();
      branch = metadata.branch;
    }
    catch (error) {
      const refusal = publicationAuthError(error);
      if (refusal !== error || error.code === OWNER_AUTH_HOLD || error.budgetDeferred) throw refusal;
      throw unproven();
    }
  }
  if (typeof branch !== 'string' || !branch.trim()) throw unproven();
  branch = branch.trim();
  await git(['check-ref-format', `refs/heads/${baseBranch}`]);
  await git(['check-ref-format', `refs/heads/${branch}`]);
  const remoteRef = `refs/heads/${branch}`;
  const staleLease = () => Object.assign(new Error('The guarded publisher lease did not match the remote PR head.'),
    { code: PUBLICATION_STALE_LEASE });
  const readRemoteUrl = ownerReadRoute?.url ?? 'origin';
  const gitRead = (args, maxBuffer, boundRetries = false) => {
    const timeout = loadAwareTimeoutMs(30_000);
    const run = () => runWorkspaceNetworkCommandWithTransientRetry({ execFileImpl, command: 'git',
      args: ['--no-replace-objects', '-C', workspaceDir, ...args],
      options: { env: ownerReadRoute?.gitEnv ?? env, timeout, maxBuffer },
      ...(boundRetries && { retryBudgetMs: timeout }),
      // The selected owner and credential are fixed for the publication.
      refreshAuthEnvImpl: null,
    });
    return ownerReadRoute ? ownerReadRoute.run(run) : run();
  };
  // Refresh the actual target branch; never compare against a stale worker base.
  try {
    await gitRead(['fetch', '--no-recurse-submodules', '--no-tags', readRemoteUrl,
      `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`], 16 * 1024 * 1024);
  } catch (error) { throw publicationAuthError(error); }
  if (expectedRemoteSha !== previousHead) {
    try { await git(['cat-file', '-e', `${expectedRemoteSha}^{commit}`]); }
    catch {
      let advertised;
      try {
        ({ stdout: advertised } = await gitRead(['ls-remote', '--refs', readRemoteUrl, remoteRef], 1024 * 1024, true));
      } catch (error) { throw publicationAuthError(error); }
      if (!advertised.split(/\r?\n/u).includes(`${expectedRemoteSha}\t${remoteRef}`)) throw staleLease();
      try {
        await gitRead(['fetch', '--no-recurse-submodules', '--no-tags', '--refmap=', readRemoteUrl, remoteRef], 16 * 1024 * 1024, true);
      } catch (error) { throw publicationAuthError(error); }
      if (await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']) !== expectedRemoteSha) throw staleLease();
    }
  }
  const base = await git(['rev-parse', '--verify', `refs/remotes/origin/${baseBranch}^{commit}`]);
  let gitlinkReceipt;
  if (repo?.toLowerCase().endsWith('/agent-os') && env.AGENT_OS_DEPLOY_CHECKOUT) {
    const helper = join(env.AGENT_OS_DEPLOY_CHECKOUT, 'modules/worker-pool/lib/python/cwp_dispatch/gitlink_repair.py');
    if (existsSync(helper)) {
      const runtime = resolveAgentOsPython({ env });
      const { stdout } = await execFileImpl(runtime.python, ['-IB', helper, base, '--expect-head', candidate],
        { env: runtime.env, cwd: workspaceDir, timeout: loadAwareTimeoutMs(60_000), signal });
      const lines = stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
      if (lines.length) {
        gitlinkReceipt = lines.map(line => {
          const record = JSON.parse(line);
          if (!record || typeof record !== 'object' || Array.isArray(record)) {
            throw new Error('Gitlink repair receipt must contain JSON objects');
          }
          return record;
        });
        candidate = await git(['rev-parse', '--verify', 'HEAD^{commit}']);
      }
    }
  }
  try {
    await assertPublicPushIdentity({ repo, head: candidate, previousHead: expectedRemoteSha, base, git });
  } catch (error) {
    if (error.code === 'public-identity-unavailable') {
      error.code = 'remediation-publication-unproven';
    }
    throw error;
  }
  const anchor = await git(['merge-base', base, previousHead]);
  const paths = (await git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', anchor, previousHead]))
    .split('\0').filter(Boolean);
  const scopeBaseline = readRemediationScopeBaseline({ repo, prNumber, headSha: previousHead, env });
  const observed = new Set(scopeBaseline.previouslyObservedPaths);
  const originalPaths = paths.filter(path => !observed.has(path));
  const sourceCandidate = candidate;
  const observe = candidate => observeRemediationScope({ git, base, originalHead: previousHead, previous: expectedRemoteSha,
    candidate, originalPaths: paths, ...scopeBaseline, readFindingPaths,
    readFailedChecks: async testPaths => {
      if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) throw new Error('invalid repository for required checks');
      const deadline = AbortSignal.timeout(15_000);
      const readSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const call = async args => {
        readSignal.throwIfAborted();
        const { stdout } = await meteredExecFile(execFileImpl, 'gh', args, { env: ownerReadRoute?.ghEnv ?? env,
          repoCredentialResolved: true, timeout: 8_000, maxBuffer: 4 * 1024 * 1024, signal: readSignal });
        return stdout;
      };
      return withGitHubBudgetScope({ urgent: false }, () => readRequiredScopeEvidence({
        repo, baseRef: baseBranch, heads: [expectedRemoteSha, candidate], paths: testPaths,
        read: async path => JSON.parse(await call(['api', path])),
        pages: (path, key) => scopeEvidencePages(call, path, key),
      }));
    },
  });
  const { candidate: scopedCandidate, observation: scope, ...exclusions } =
    await scopePublicationCandidate({ git, base, previous: expectedRemoteSha, candidate, observe });
  candidate = scopedCandidate;
  const remaining = await git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', base, candidate]);
  const originalRemaining = originalPaths.length ? await git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z',
    base, candidate, '--', ...originalPaths.map(path => `:(literal)${path}`)]) : '';
  const prAnchor = await git(['merge-base', base, candidate]);
  const prDiff = await git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', prAnchor, candidate]);
  const changedPaths = prDiff.split('\0').filter(Boolean);
  if (!remaining || !prDiff || (originalPaths.length && !originalRemaining)) {
    throw Object.assign(new Error('Remediation publication refused: the result empties the PR diff or restores every originally changed file to base. The previous remote head is retained.'),
      { code: 'remediation-empties-pr-diff', previousHead, candidate });
  }
  const outgoingWorkflowPaths = routed ? await git(['log', '--format=', '--name-only', '--no-renames', '-z',
    `${expectedRemoteSha}..${candidate}`, '--', '.github/workflows/']) : '';
  if (!exclusions.excludedProtectedPaths) {
    await checkRemediationPublication({ workspaceDir, candidate, paths: changedPaths, git, execFileImpl, env });
  }
  const headMoved = () => Object.assign(new Error('Remediation head moved during publication validation.'),
    { code: PUBLICATION_HEAD_MOVED });
  if (await git(['rev-parse', 'HEAD']) !== sourceCandidate) throw headMoved();
  // Pin the inspected commit as well as the expected old remote head. Neither
  // a concurrent local checkout nor a competing branch push can swap the result.
  const credentialUnavailable = () => Object.assign(
    new Error('Credential broker refresh unavailable; local commit retained for publication recovery.'),
    { code: CREDENTIAL_REFRESH_UNAVAILABLE, candidate, previousHead });
  const unconfirmedPush = (message, cause) => Object.assign(new Error(message, { cause }),
    { code: 'remediation-publication-unproven' });
  const command = pushCommand ?? defaultPushCommand(env);
  const managedPin = await managedPublicationPin({ workspaceDir, repo, prNumber, branch, expectedRemoteSha,
    candidate, command, env, execFileImpl });
  const resolvePushRoute = () => selectPushRoute({ repo, workerClass, env, execFileImpl, tokens: ownerTokens,
    requiresWorkflowPush: Boolean(requiresWorkflowPush || outgoingWorkflowPaths.trim()
      || changedPaths.some(path => /^\.github\/workflows\//i.test(path))) });
  let pushRoute = routed ? await resolvePushRoute() : null;
  if (exclusions.excludedProtectedPaths) {
    if (await git(['rev-parse', 'HEAD']) !== sourceCandidate) throw headMoved();
    await git(['reset', '--keep', candidate]);
    try {
      await checkRemediationPublication({ workspaceDir, candidate, paths: changedPaths, git, execFileImpl, env });
      if (await git(['rev-parse', 'HEAD']) !== candidate) throw headMoved();
    } catch (error) {
      // Only restore our own checkout. Preserve a concurrent edit or move.
      if (await git(['rev-parse', 'HEAD']).catch(() => null) === candidate) {
        try { await git(['reset', '--keep', sourceCandidate]); }
        catch (restoreError) {
          onCandidate?.(candidate);
          throw new AggregateError([error, restoreError], 'Reduced candidate validation failed and checkout restoration was refused.');
        }
      }
      throw error;
    }
    onCandidate?.(candidate);
  }
  let diagnostic;
  let pushError;
  let credentialRetried = false;
  const transportRetryRefused = () => managedPin && pushError
    && !pushError.killed && !pushError.signal && !pushError.abandoned
    && /^\[git-safe\] worker publication refused: PR-update candidate or destination changed during transport retry$/mu.test(pushError.stderr || '');
  const attemptPush = () => {
    diagnostic = undefined;
    pushError = undefined;
    const push = async () => {
      const activeEnv = pushRoute?.gitEnv ?? env;
      if (managedPin && pushRoute) {
        const { stdout } = await execFileImpl('git', ['-C', workspaceDir, 'remote', 'get-url', '--push', '--all', 'origin'],
          { env: activeEnv, timeout: loadAwareTimeoutMs(15_000), maxBuffer: 1024 * 1024 });
        // The owner installation header is scoped to this concrete HTTPS URL.
        if (stdout.trim() !== pushRoute.url) {
          throw ownerAuthHold(repo, pushRoute.capability, 'registered origin does not use the selected owner push route');
        }
      }
      try {
        custodyScope = factoryCustodyExclusions(env, custodyScope);
        if (factoryCustodyEnabled(custodyScope)) {
          await requireFactoryCustody(repo, 'remediation-pr-publication', { env, exclusions: custodyScope, signal });
          const destination = !managedPin && pushRoute?.url ? pushRoute.url :
            (await execFileImpl('git', ['-C', workspaceDir, 'remote', 'get-url', '--push', '--all', 'origin'],
              { env: activeEnv, timeout: loadAwareTimeoutMs(15_000), maxBuffer: 1024 * 1024 })).stdout.trim();
          for (const url of destination.split('\n')) {
            custodyScope = factoryCustodyExclusions(env, custodyScope);
            await requireFactoryCustody(url, 'remediation-push', { env, exclusions: custodyScope, signal });
          }
        }
        await execFileImpl(command, [...(managedPin ? ['--no-replace-objects'] : []), '-C', workspaceDir, 'push',
          `--force-with-lease=${remoteRef}:${expectedRemoteSha}`, managedPin ? 'origin' : pushRoute?.url ?? 'origin',
          `${managedPin ? 'HEAD' : candidate}:${remoteRef}`],
        {
          // Scoped owner routes already carry an installation credential and own its refresh.
          env: { ...activeEnv, ...managedPin, ...(pushRoute && { HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: '' }),
            PPH_SKIP: '0', PPH_WORKER_FAST_ONLY: '1', PPH_STRICT: '1',
            PPH_TOTAL_BUDGET_SECONDS: String(FAST_MIRROR_BUDGET_SECONDS) },
          timeout: pushTimeoutMs ?? loadAwareTimeoutMs(120_000) + FAST_MIRROR_BUDGET_SECONDS * 1000,
          maxBuffer: 4 * 1024 * 1024,
        });
      } catch (error) {
        if (error.code === 'FACTORY_CUSTODY_HELD') throw Object.assign(error, { code: FACTORY_CUSTODY_HOLD });
        pushError = error;
        if (managedPin && !error.killed && !error.signal && !error.abandoned
          && !transportRetryRefused()
          && (/^(?:remediation-publication-head-moved:|\[git-safe\] local head moved before guarded push\.)/mu.test(error.stderr || '')
            || (/\[git-safe\] invalid pinned branch publication plan\./u.test(error.stderr || '')
              && await git(['rev-parse', 'HEAD']).catch(() => candidate) !== candidate))) {
          throw headMoved();
        }
        if (error.killed || error.signal || error.abandoned) {
          diagnostic = publicationPushDiagnostic({ exitCode: error.exitCode }, { credentialRetried });
          const reason = error.runnerKillReason ?? (error.signal ? `received ${error.signal}` : 'output was incomplete');
          throw unconfirmedPush(`Guarded push ${reason}; verify the live destination before recovery.`, error);
        }
        const secrets = envKeys(activeEnv)
          .filter(key => /(?:^|_)(?:(?:GH|GITHUB)(?:_[A-Z0-9]+)*|REMEDIATION_PUSH)_TOKEN$/u.test(key))
          .map(key => activeEnv[key]);
        diagnostic = publicationPushDiagnostic(error, {
          credentialRetried, secrets: [...secrets, pushRoute?.ghEnv?.GH_TOKEN],
        });
        throw error;
      }
    };
    return pushRoute ? pushRoute.run(push) : push();
  };

  const refreshPushCredential = async () => {
    signal?.throwIfAborted();
    // Entitled git-safe refreshes inside the shim. Other ambient routes
    // have no repository-scoped mint here, and must retain their identity.
    if (!pushRoute) return false;
    const nextRoute = await resolvePushRoute();
    const nextToken = nextRoute?.ghEnv?.GH_TOKEN;
    if (!nextToken || nextToken === pushRoute.ghEnv?.GH_TOKEN || nextRoute.url !== pushRoute.url
      || nextRoute.provider !== pushRoute.provider || nextRoute.capability !== pushRoute.capability) return false;
    pushRoute = nextRoute;
    return true;
  };
  const pushStaleLease = () => /\[rejected\][^\n]*\(stale info\)/iu.test(pushError?.stderr || '')
    || String(pushError?.stdout || '').split(/\r?\n/u)
      .includes(`!\t${candidate}:${remoteRef}\t[rejected] (stale info)`)
    || (managedPin && /^\[git-safe\] PR [\w.-]+\/[\w.-]+#\d+ head changed; refresh ownership$/mu.test(pushError?.stderr || ''));
  const remoteDestinationRows = stdout => String(stdout ?? '').split(/\r?\n/u)
    .filter(line => line.split('\t')[1] === remoteRef);
  const preflightRefused = () => managedPin
    && /^\[git-safe\] guarded push preflight refused\./mu.test(pushError?.stderr || '');

  try {
    try { await attemptPush(); }
    catch (error) {
      const cannotRetry = error.budgetDeferred || error.code === FACTORY_CUSTODY_HOLD
        || error.code === 'remediation-publication-unproven' || error.code === PUBLICATION_HEAD_MOVED
        || transportRetryRefused() || pushStaleLease()
        || credentialRefreshUnavailable(error) || credentialRefreshNeedsBrokerEvidence(error)
        || diagnostic?.authRefusal !== 'authentication' || diagnostic.credentialRetried;
      if (cannotRetry) throw error;
      const refreshed = await refreshPushCredential().catch(() => false);
      signal?.throwIfAborted();
      if (!refreshed) throw error;
      credentialRetried = true;
      await attemptPush();
    }
  } catch (error) {
    if (error.code === FACTORY_CUSTODY_HOLD) throw error;
    const withDiagnostic = refusal => Object.assign(refusal, { pushDiagnostic: diagnostic });
    const retryRefused = transportRetryRefused();
    if (!retryRefused && error.code !== 'remediation-publication-unproven' && pushStaleLease()) {
      throw withDiagnostic(staleLease());
    }
    if (error.code === PUBLICATION_HEAD_MOVED) throw withDiagnostic(error);
    if (exclusions.excludedProtectedPaths && /\b(?:commits? must have verified signatures?|signed commits? (?:are|is) required)\b/iu
      .test(error.stderr || '')) {
      throw withDiagnostic(Object.assign(new Error('GitHub requires signed commits for this reduced publication.'),
        { code: 'remediation-publication-signature-required' }));
    }
    if (retryRefused || (preflightRefused() && !diagnostic?.authRefusal)) {
      // A changed destination can explain either refusal. An earlier
      // transport attempt may have landed, so the candidate alone is not proof.
      const observed = await gitRead(['ls-remote', '--refs', readRemoteUrl, remoteRef], 1024 * 1024, true)
        .catch(() => null);
      signal?.throwIfAborted();
      if (observed) {
        const rows = remoteDestinationRows(observed.stdout);
        const head = rows.length === 1 ? rows[0].split('\t')[0] : null;
        if (rows.length === 0 || (SHA.test(head || '') && head !== expectedRemoteSha && head !== candidate)) {
          throw withDiagnostic(staleLease());
        }
      }
      if (retryRefused) {
        throw withDiagnostic(unconfirmedPush('Guarded transport retry was refused; publication requires independent confirmation.', error));
      }
    }
    if (!routed && (credentialRefreshUnavailable(error)
      || (credentialRefreshNeedsBrokerEvidence(error) && !(await credentialBrokerReadyImpl({ env })).ready))) {
      throw withDiagnostic(credentialUnavailable());
    }
    // Ambiguous shim refresh diagnostics cannot be promoted to a broker outage.
    if (credentialRefreshNeedsBrokerEvidence(error)) throw withDiagnostic(error);
    if (diagnostic?.authRefusal && !error.budgetDeferred && error.code !== OWNER_AUTH_HOLD
      && error.code !== 'remediation-publication-unproven') {
      const finding = diagnostic.authRefusal === 'permission'
        ? 'GitHub refused the guarded push under its permission or branch rules.'
        : REFUSAL_FINDINGS.get(PUBLICATION_AUTH_REJECTED);
      throw withDiagnostic(Object.assign(new Error(finding), { code: PUBLICATION_AUTH_REJECTED }));
    }
    throw withDiagnostic(publicationAuthError(error));
  }
  // An interrupted push can update the remote before its result is lost. Leave
  // recovery to authoritative observation; never retry the write here. A
  // successful command still needs evidence at the exact destination ref.
  let remoteResult;
  try {
    remoteResult = await gitRead(['ls-remote', '--refs', readRemoteUrl, remoteRef], 1024 * 1024, true);
  } catch (error) {
    // A push may already have landed. Keep the outer unproven code so a
    // verification auth refusal cannot trigger credential recovery's write.
    const refusal = publicationAuthError(error);
    if (refusal.code === PUBLICATION_AUTH_REJECTED) {
      throw unconfirmedPush('Guarded push returned successfully, but its destination credentials were rejected.', refusal);
    }
    if (error.code === OWNER_AUTH_HOLD || isWorkspaceAccessFailure(error)) {
      throw unconfirmedPush('Guarded push returned successfully, but access to its live destination was refused.', error);
    }
    throw unconfirmedPush('Guarded push returned successfully, but its live destination could not be read.', error);
  }
  // ls-remote patterns can also return refs whose tail matches the requested ref.
  const exact = remoteDestinationRows(remoteResult.stdout);
  if (exact.length !== 1 || exact[0] !== `${candidate}\t${remoteRef}`) {
    throw unconfirmedPush('Guarded push returned successfully, but its exact commit was not observed at the live destination.');
  }
  const { scopeAdmissions } = scope;
  const scopeObservation = recordRemediationScopeObservation({ repo, prNumber, headSha: candidate, observation: scope, env });
  const receipt = await recordWorkspaceRewrite({ git, branch,
    oldHead: expectedRemoteSha, newHead: candidate, actor: 'review-service:remediation', env,
    repository: routed ? `github.com/${repo.toLowerCase()}` : null });
  return { published: true, headSha: candidate, previousHead, ...receipt, ...exclusions, ...(gitlinkReceipt && { gitlinkReceipt }),
    ...(scopeObservation && { scopeObservation }), ...(scopeAdmissions?.length && { scopeAdmissions }) };
}
