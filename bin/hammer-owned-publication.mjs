#!/usr/bin/env node
import { lstatSync, rmSync } from 'node:fs';
import { hammerNetworkCall, hammerLocalGit, isTransientHammerNetworkError } from '../src/ama/hammer-api-network.mjs';
import { hammerPublicationFailureReason } from '../src/ama/hammer-api-publish.mjs';
import { withHammerPublication, settleHammerRebasePublication } from '../src/ama/hammer-publication-ownership.mjs';
import { checkHammerRemediationScope, inspectHammerSource, isCustodyPublication, movedPublicationHead, readHammerSource, recordHammerScopeObservation } from '../src/ama/hammer-source-publication.mjs';
import { progressingOperationTimeoutMs } from '../src/load-aware-timeout.mjs';
import { spawnCapturedProcessGroup } from '../src/process-group-spawn.mjs';
import { assertPublicPushIdentity, publicGitIdentity, publicIdentityUnavailable } from '../src/public-git-identity.mjs';
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';
import { proveRebaseResult } from '../src/ama/rebase-result.mjs';
import { hammerTokenSession } from '../src/hammer-token.mjs';
import { readCustodyRedriveIntent } from '../src/ama/custody-redrive.mjs';
import { recordDeferredSourceCandidate, recordDeferredSourceRefusal } from '../src/ama/deferred-source-custody.mjs';
import { REMEDIATION_PROTECTED_PATHS } from '../src/remediation-scope.mjs';
import { recordHammerScopeDisclosure } from '../src/ama/hammer-scope-evidence.mjs';

const [repo, prNumber, mode, headSha, ...args] = process.argv.slice(2);
const git = (args, options) => hammerLocalGit(['--no-replace-objects', ...args], options).toString().trim();
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const diagnostic = error => String(error.stderr ?? '').trim() || error.message;
const custody = mode === 'head' && isCustodyPublication();

function confirmsGitUpdate(output, source, head, ref) {
  if (!source.sameRepository) return false;
  const lines = output.toString().split('\n');
  const destinations = lines.filter(line => line.startsWith('To '));
  const remote = destinations[0]?.match(/^To https:\/\/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
  return destinations.length === 1 && remote?.[1].toLowerCase() === source.repo.toLowerCase()
    && lines.some(line => line.startsWith(` \t${head}:${ref}\t`) || line.startsWith(`+\t${head}:${ref}\t`));
}

try {
  const result = await withHammerPublication({ repo, prNumber }, async (beginMutation, confirmPublication) => {
    if (mode === 'head' && args.length === 2) {
      const [branch, expectedHead] = args;
      if (!/^[a-f0-9]{40}$/.test(expectedHead)) throw new Error('expected Git source head unavailable');
      const source = await readHammerSource(repo, prNumber);
      const ref = `refs/heads/${source.branch}`;
      if (source.branch !== branch) throw movedPublicationHead('PR branch moved before Git publication');
      const remote = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', 'origin', ref])).toString().trim();
      if (remote !== `${source.previousHead}\t${ref}`) throw movedPublicationHead('Git and PR head reads disagree');
      const { previousHead } = source;
      if (previousHead !== expectedHead && previousHead !== headSha) throw movedPublicationHead('PR head moved before Git publication');
      const kind = await inspectHammerSource({ ...source, localHead: headSha });
      if (kind === 'unchanged') return { route: 'unchanged', head: headSha, previousHead };
      const { candidate, observation, ...exclusions } = await checkHammerRemediationScope(source, headSha);
      const { scopeAdmissions } = observation;
      if (source.custody) {
        const live = await readHammerSource(repo, prNumber);
        if (live.previousHead !== expectedHead || live.branch !== branch
          || (kind === 'rewrite' && live.baseRef !== source.baseRef)) {
          throw movedPublicationHead('PR source or base changed before custody publication');
        }
      }
      if (isPublicHygieneRepo(repo)) {
        const baseRef = `refs/heads/${source.baseRef}`;
        git(['check-ref-format', baseRef]);
        const advertised = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', 'origin', baseRef])).toString().trim();
        const [base, advertisedRef] = advertised.split('\t');
        if (!/^[a-f0-9]{40}$/.test(base) || advertisedRef !== baseRef) {
          throw publicIdentityUnavailable('live base revision unavailable');
        }
        await hammerNetworkCall('git', ['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', 'origin', base]);
        await assertPublicPushIdentity({ repo, head: candidate, previousHead, base, git: args =>
          hammerLocalGit(['--no-replace-objects', ...args]) });
      }
      if (candidate !== headSha) {
        if (git(['rev-parse', 'HEAD']) !== headSha || git(['status', '--porcelain'])) {
          throw movedPublicationHead('scratch changed before reduced Git publication');
        }
        git(['reset', '--keep', candidate]);
        // Custody follows the outgoing commit. Only exact-head CI and an
        // independent review can certify the reduced tree.
        if (source.custody && !recordDeferredSourceCandidate(readCustodyRedriveIntent(process.env), candidate, headSha)) {
          throw movedPublicationHead('custody candidate changed before reduced Git publication');
        }
      }
      beginMutation();
      let output;
      try {
        output = await hammerNetworkCall('git', ['push', '--porcelain', `--force-with-lease=${ref}:${expectedHead}`, 'origin', `${candidate}:${ref}`]);
      } catch (error) {
        if (/\[rejected\]\s+\(stale info\)/.test(String(error.stdout))) {
          return { route: 'refused', phaseOutcome: 'head-changed', reason: 'Git exact-head lease refused publication' };
        }
        if (source.custody && /^\!\t[^\n]+\t\[(?:remote )?rejected\]/m.test(String(error.stdout))
          && !isTransientHammerNetworkError('git', error)) {
          return { route: 'refused', phaseOutcome: 'source-publication-refused', reason: 'Git rejected custody publication' };
        }
        throw error;
      }
      if (confirmsGitUpdate(output, source, candidate, ref)) confirmPublication(previousHead, candidate);
      const scopeObservation = recordHammerScopeObservation(source, candidate, observation);
      recordHammerScopeDisclosure(process.env.HAM_RUN_DIR, candidate, scopeAdmissions,
        { ...exclusions, ...(candidate !== headSha && { reducedFrom: headSha }) });
      return { route: 'published', head: candidate, previousHead, ...exclusions,
        ...(scopeObservation && { scopeObservation }), ...(scopeAdmissions?.length && { scopeAdmissions }) };
    }
    if (mode !== 'rebase' || args.length !== 1 || !/^[a-f0-9]{40}$/.test(headSha || '') || !args[0]) {
      throw new Error('invalid owned publication request');
    }
    if (isPublicHygieneRepo(repo)) {
      const identity = publicGitIdentity(repo, process.env.WORKER_CLASS || 'hammer');
      const base = process.env.HAM_PUBLICATION_BASE;
      if (!/^[a-f0-9]{40}$/.test(base || '')) throw publicIdentityUnavailable('captured rebase base unavailable');
      const source = await readHammerSource(repo, prNumber);
      const { branch, baseRef, previousHead } = source;
      const ref = `refs/heads/${branch}`;
      const target = `refs/heads/${baseRef}`;
      git(['check-ref-format', target]);
      const remote = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', 'origin', ref, target])).toString().trim().split('\n');
      if (previousHead !== headSha || !remote.includes(`${headSha}\t${ref}`)) {
        throw movedPublicationHead('PR source moved before rebase');
      }
      if (!remote.includes(`${base}\t${target}`)) {
        throw new Error('public-rebase-base-moved: recapture the PR base before replay');
      }
      if (git(['rev-parse', '--verify', 'HEAD^{commit}']) !== headSha || git(['--no-optional-locks', 'status', '--porcelain'])) {
        throw new Error('local rebase checkout is changed or dirty');
      }
      const fork = git(['merge-base', base, headSha]);
      let head = headSha;
      if (fork !== base) {
        const pushUrl = git(['remote', 'get-url', '--push', '--all', 'origin']);
        if (!pushUrl || pushUrl.includes('\n')) throw new Error('public rebase push destination unavailable');
        const env = { ...process.env, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email,
          GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
        const locks = ['index', 'HEAD', 'ORIG_HEAD'].map(name => ({
          name, path: `${git(['rev-parse', '--git-path', name])}.lock`,
        }));
        const rebasePaths = ['rebase-merge', 'rebase-apply'].map(path => git(['rev-parse', '--git-path', path]));
        const commitCount = Number(git(['rev-list', '--count', '--no-merges', `${fork}..${headSha}`]));
        const deadline = process.env.HAM_REBASE_CI_DEADLINE;
        if (deadline && !/^[1-9][0-9]*$/.test(deadline)) throw new Error('invalid public rebase CI deadline');
        let timeout;
        try {
          // Scale once, within the caller's deadline.
          timeout = progressingOperationTimeoutMs(Math.min(300_000, 30_000 + 1_000 * commitCount), {
            maxMs: 600_000, deadlineMs: deadline ? Number(deadline) * 1_000 : Infinity,
          });
        } catch (error) {
          if (error.code === 'ETIMEDOUT') throw new Error('public-rebase-deadline-expired: no replay time remains');
          throw error;
        }
        if (rebasePaths.some(exists)) throw new Error('local rebase checkout already has a rebase in progress');
        for (const lock of locks) {
          if (exists(lock.path)) throw new Error(`local rebase checkout already has an ${lock.name} lock`);
        }
        try {
          const replay = await spawnCapturedProcessGroup('git', ['--no-replace-objects', '-c', 'commit.gpgsign=false', 'rebase',
            '--no-autostash', '--no-autosquash', '--no-rebase-merges', '--reapply-cherry-picks', '--keep-empty',
            '--empty=keep', '--onto', base, fork, headSha],
          { env, timeout, maxBuffer: 64 * 1024 * 1024, progressTimeout: 0,
            killGraceMs: 1_000, reapGroupOnExit: true, settleAfterKillMs: 2_000 });
          if (replay.abandoned) throw Object.assign(new Error('local rebase output did not close'), { abandoned: true });
        } catch (error) {
          const failure = error.killed || error.runnerKillReason
            ? `local rebase ${error.runnerKillReason || error.message}` : diagnostic(error);
          let conflicted;
          try {
            if (error.abandoned) throw new Error('replay process group did not settle');
            // Only our settled replay can have created these locks: preflight
            // refused existing locks. Include non-timeout kills (e.g. overflow).
            if (error.killed || error.runnerKillReason) {
              for (const lock of locks) rmSync(lock.path, { force: true });
            }
            try {
              if (!error.timedOut) conflicted = git(['ls-files', '--unmerged']);
            } finally {
              if (rebasePaths.some(exists)) {
                git(['rebase', '--abort'], { env });
              }
            }
            const remainingLocks = locks.filter(lock => exists(lock.path)).map(lock => `${lock.name}.lock`);
            if (remainingLocks.length) throw new Error(`remaining locks: ${remainingLocks.join(', ')}`);
            if (rebasePaths.some(exists) || git(['--no-optional-locks', 'status', '--porcelain'])) {
              throw new Error('scratch checkout still has replay state or changes');
            }
            // The timeout can win after Git completes. Recover that clean,
            // settled result just as we do after a proof/publication failure.
            if (git(['rev-parse', '--verify', 'HEAD^{commit}']) !== headSha) {
              git(['checkout', '--detach', headSha], { env });
            }
            if (git(['rev-parse', '--verify', 'HEAD^{commit}']) !== headSha
              || git(['--no-optional-locks', 'status', '--porcelain'])) {
              throw new Error('scratch checkout did not return to the original clean head');
            }
          } catch (cleanupError) {
            throw new Error(`public-rebase-cleanup-failed: ${failure}\nCleanup: ${diagnostic(cleanupError)}`, { cause: error });
          }
          if (error.timedOut) throw new Error(`public-rebase-timeout: ${failure} and restored the scratch checkout`, { cause: error });
          if (conflicted) throw new Error('rebase conflict');
          if (error.killed || error.runnerKillReason) throw new Error(failure, { cause: error });
          throw error;
        }
        try {
          head = git(['rev-parse', 'HEAD']);
          if (!await proveRebaseResult({ oldHead: headSha, head, base, git })) throw new Error('rebase-result-unproven');
          await assertPublicPushIdentity({ repo, head, previousHead: headSha, base, git: args =>
            hammerLocalGit(['--no-replace-objects', ...args]) });
        } catch (error) {
          git(['checkout', '--detach', headSha]);
          throw error;
        }
        beginMutation();
        try {
          const output = await hammerNetworkCall('git', ['push', '--porcelain', `--force-with-lease=${ref}:${headSha}`, 'origin', `${head}:${ref}`]);
          if (confirmsGitUpdate(output, source, head, ref)) confirmPublication(headSha, head);
        } catch (error) {
          // Read back under the ownership barrier. Only our proved candidate
          // can settle the write, and only the original tip permits a retry.
          let advertised;
          try {
            advertised = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', '--', pushUrl, ref])).toString().trim();
          } catch {
            throw new Error('public rebase publication readback unavailable');
          }
          if (advertised === `${head}\t${ref}`) return { head, route: 'published' };
          const [observedHead, observedRef, extra] = advertised.split('\t');
          if (!/^[a-f0-9]{40}$/.test(observedHead) || observedRef !== ref || extra !== undefined) {
            throw new Error('public rebase publication readback unavailable');
          }
          git(['checkout', '--detach', headSha]);
          const publicationError = observedHead === headSha
            ? error : movedPublicationHead('PR source moved during rebase publication');
          return { publicationError, retryablePush: observedHead === headSha && isTransientHammerNetworkError('git', error) };
        }
      }
      return { head, route: head === headSha ? 'unchanged' : 'published' };
    }
    if (!hammerTokenSession({ hammerToken: true }).managed) throw new Error('hammer publication credential unavailable');
    beginMutation();
    const result = JSON.parse(await hammerNetworkCall('gh', ['api', 'graphql',
      '-f', 'query=mutation($id: ID!, $head: GitObjectID!) { updatePullRequestBranch(input: {pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE}) { pullRequest { headRefOid number repository { nameWithOwner } } } }',
      '-f', `id=${args[0]}`, '-f', `head=${headSha}`]));
    const head = await settleHammerRebasePublication({ result, oldHead: headSha, base: process.env.HAM_PUBLICATION_BASE,
      readHead: async () => JSON.parse(await hammerNetworkCall('gh', ['pr', 'view', prNumber, '--repo', repo,
        '--json', 'headRefOid'])).headRefOid,
      fetchHead: head => hammerNetworkCall('git', ['-c', 'fetch.recurseSubmodules=false', 'fetch', '--no-tags', 'origin', head]),
      git: async args => hammerLocalGit(args).toString() });
    const pr = result.data.updatePullRequestBranch.pullRequest;
    const publishedRepo = pr.repository?.nameWithOwner;
    if (!result.errors?.length && pr.number === Number(prNumber)
      && typeof publishedRepo === 'string' && publishedRepo.toLowerCase() === repo.toLowerCase()) {
      confirmPublication(headSha, head);
    }
    return { head, result };
  });
  if (result.publicationError) {
    if (result.retryablePush) process.stderr.write('public-rebase-push-retryable: source checkout restored\n');
    throw result.publicationError;
  }
  process.stdout.write(`${JSON.stringify(result.result ?? result)}\n`);
  if (result.phaseOutcome === 'head-changed') process.exitCode = 20;
} catch (error) {
  const protectedRefusal = [REMEDIATION_PROTECTED_PATHS, 'remediation-empties-pr-diff'].includes(error.code);
  let phaseOutcome = error.gitCredentialRefreshFailed ? 'git-credential-refresh-failed'
    : error.phaseOutcome ?? (custody ? 'publish-head-read-failed' : 'source-publication-refused');
  if (custody && protectedRefusal) {
    phaseOutcome = 'source-publication-refused';
    try {
      const pending = readCustodyRedriveIntent(process.env);
      if (pending.source.redrive.candidate === headSha && recordDeferredSourceRefusal(pending, error.code)) {
        phaseOutcome = 'validation-failed';
      }
    } catch { /* A refusal without a durable custody receipt remains retryable. */ }
  }
  if (mode === 'head') {
    process.stdout.write(`${JSON.stringify({ route: 'refused', phaseOutcome, reason: hammerPublicationFailureReason(error),
      ...(typeof error.code === 'string' && error.code.startsWith('remediation-') && { code: error.code }) })}\n`);
  } else {
    process.stderr.write(`${diagnostic(error)}\n`);
  }
  process.exitCode = error.gitCredentialRefreshFailed ? 76 : phaseOutcome === 'head-changed' ? 20 : 1;
}
