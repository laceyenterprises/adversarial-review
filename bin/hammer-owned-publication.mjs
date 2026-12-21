#!/usr/bin/env node
import { lstatSync, rmSync } from 'node:fs';
import { hammerNetworkCall, hammerLocalGit, hammerNetworkClock, isTransientHammerNetworkError } from '../src/ama/hammer-api-network.mjs';
import { hammerPublicationFailureOutcome, hammerPublicationFailureReason } from '../src/ama/hammer-api-publish.mjs';
import { withHammerPublication, settleHammerRebasePublication } from '../src/ama/hammer-publication-ownership.mjs';
import { assertHammerSourceValidation, checkHammerRemediationScope, inspectHammerSource, movedPublicationHead, readHammerSource, recordHammerScopeObservation } from '../src/ama/hammer-source-publication.mjs';
import { progressingOperationTimeoutMs } from '../src/load-aware-timeout.mjs';
import { spawnCapturedProcessGroup } from '../src/process-group-spawn.mjs';
import { assertPublicPushIdentity, publicGitIdentity, publicIdentityUnavailable } from '../src/public-git-identity.mjs';
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';
import { proveRebaseResult } from '../src/ama/rebase-result.mjs';
import { hammerTokenSession } from '../src/hammer-token.mjs';
import { recordHammerScopeDisclosure } from '../src/ama/hammer-scope-evidence.mjs';

const [repo, prNumber, mode, headSha, ...args] = process.argv.slice(2);
const git = (args, options) => hammerLocalGit(['--no-replace-objects', ...args], options).toString().trim();
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const diagnostic = error => String(error.stderr ?? '').trim() || error.message;
const stalePush = error => /\[rejected\]\s+\(stale info\)/.test(String(error.stdout));
const rejectedPush = error => /\t\[(?:remote )?rejected\](?:\s|$)/m.test(String(error.stdout));
function remoteLeaseRace(error, ref, expected) {
  if (!rejectedPush(error)) return false;
  // The server can lose the compare-and-swap after the client accepted the lease.
  const prefix = `cannot lock ref '${ref}': is at `;
  return String(error.stderr ?? '').split('\n').some(line => {
    const start = line.indexOf(prefix);
    if (start < 0) return false;
    const [observed, prior] = line.slice(start + prefix.length).trim().split(' but expected ');
    return /^[a-f0-9]{40}$/.test(observed) && observed !== expected && prior === expected;
  });
}

function isSourceDestination(url, source) {
  const destination = url.replace(/^workerpush::/, '');
  // Git drops the helper prefix and SSH user from destinations in porcelain output.
  const match = destination.match(/^(?:https:\/\/(?:[^@/\\\s?#]+@)?github\.com\/|ssh:\/\/(?:git@)?github\.com\/|(?:git@)?github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
  return source.sameRepository && match?.[1].toLowerCase() === source.repo.toLowerCase();
}

function readbackFailure(message, error, pushError) {
  const failure = new Error(`${message}${hammerPublicationFailureReason(error)}`);
  const credentialFailure = error.gitCredentialRefreshFailed ? error : pushError;
  if (credentialFailure.gitCredentialRefreshFailed) {
    failure.gitCredentialRefreshFailed = true;
    failure.code = credentialFailure.code;
  }
  return failure;
}

function confirmsGitUpdate(output, source, head, ref) {
  const lines = output.toString().split('\n');
  const destinations = lines.filter(line => line.startsWith('To '));
  return destinations.length === 1 && isSourceDestination(destinations[0].slice(3), source)
    && lines.some(line => line.startsWith(` \t${head}:${ref}\t`) || line.startsWith(`+\t${head}:${ref}\t`));
}

function publicationPushUrl() {
  const url = git(['remote', 'get-url', '--push', '--all', 'origin']);
  if (!url || url.includes('\n')) throw new Error('Git push destination unavailable');
  return url;
}

async function readPushedHead(url, ref, options) {
  const advertised = (await hammerNetworkCall('git', ['ls-remote', '--', url, ref], undefined, options)).toString().trim();
  if (!advertised) return null;
  const [head, observedRef, extra] = advertised.split('\t');
  if (!/^[a-f0-9]{40}$/.test(head) || observedRef !== ref || extra !== undefined) {
    throw new Error('Git push destination returned an invalid ref');
  }
  return head;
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
      assertHammerSourceValidation(headSha, previousHead, source);
      if (candidate !== headSha) {
        if (git(['rev-parse', 'HEAD']) !== headSha || git(['status', '--porcelain'])) {
          throw movedPublicationHead('scratch changed before reduced Git publication');
        }
        git(['reset', '--keep', candidate]);
      }
      const pushUrl = publicationPushUrl();
      let confirmed;
      const pushArgs = ['push', '--porcelain', `--force-with-lease=${ref}:${expectedHead}`, 'origin', `${candidate}:${ref}`];
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const output = await hammerNetworkCall('git', pushArgs, undefined,
            { factoryCustodyRepo: repo, pushDestination: pushUrl, beforeFactoryMutation: beginMutation });
          confirmed = isSourceDestination(pushUrl, source) && confirmsGitUpdate(output, source, candidate, ref);
          break;
        } catch (error) {
          if (error.code === 'FACTORY_CUSTODY_HELD') {
            if (candidate !== headSha) git(['reset', '--keep', headSha]);
            throw error;
          }
          if (stalePush(error) || remoteLeaseRace(error, ref, expectedHead)) {
            return { route: 'refused', phaseOutcome: 'head-changed', reason: 'Git exact-head lease refused publication' };
          }
          if (rejectedPush(error)) return { publicationError: error };
          let observed;
          try {
            observed = await readPushedHead(pushUrl, ref);
          } catch (readError) {
            const detail = error.gitCredentialRefreshFailed ? hammerPublicationFailureReason(error) : error.message;
            throw readbackFailure(`${detail}; readback unavailable: `, readError, error);
          }
          if (observed === candidate) {
            confirmed = isSourceDestination(pushUrl, source);
            break;
          }
          if (error.gitCredentialRefreshFailed) return { publicationError: error };
          if (observed !== expectedHead) {
            return { publicationError: movedPublicationHead('PR source moved during Git publication') };
          }
          if (attempt === 2 || !isTransientHammerNetworkError('git', error.cause)) {
            error.message += '; the expected head is still advertised';
            return { publicationError: error };
          }
          await hammerNetworkClock.sleep(500 * (2 ** attempt));
        }
      }
      if (confirmed) confirmPublication(previousHead, candidate);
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
      const deadline = process.env.HAM_REBASE_CI_DEADLINE;
      if (deadline && !/^[1-9][0-9]*$/.test(deadline)) throw new Error('invalid public rebase CI deadline');
      const networkOptions = { deadlineMs: deadline ? Number(deadline) * 1_000 : Infinity };
      const source = await readHammerSource(repo, prNumber);
      const { branch, baseRef, previousHead } = source;
      const ref = `refs/heads/${branch}`;
      const target = `refs/heads/${baseRef}`;
      git(['check-ref-format', target]);
      const remote = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', 'origin', ref, target],
        undefined, networkOptions)).toString().trim().split('\n');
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
        const pushUrl = publicationPushUrl();
        const env = { ...process.env, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email,
          GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
        const locks = ['index', 'HEAD', 'ORIG_HEAD'].map(name => ({
          name, path: `${git(['rev-parse', '--git-path', name])}.lock`,
        }));
        const rebasePaths = ['rebase-merge', 'rebase-apply'].map(path => git(['rev-parse', '--git-path', path]));
        const commitCount = Number(git(['rev-list', '--count', '--no-merges', `${fork}..${headSha}`]));
        let timeout;
        try {
          // Scale once, within the caller's deadline.
          timeout = progressingOperationTimeoutMs(Math.min(300_000, 30_000 + 1_000 * commitCount), {
            maxMs: 600_000, deadlineMs: networkOptions.deadlineMs,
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
        try {
          const output = await hammerNetworkCall('git', ['push', '--porcelain', `--force-with-lease=${ref}:${headSha}`, 'origin', `${head}:${ref}`],
            undefined, { ...networkOptions, factoryCustodyRepo: repo, pushDestination: pushUrl, beforeFactoryMutation: beginMutation });
          if (isSourceDestination(pushUrl, source) && confirmsGitUpdate(output, source, head, ref)) {
            confirmPublication(headSha, head);
          }
        } catch (error) {
          if (error.code === 'FACTORY_CUSTODY_HELD') {
            git(['checkout', '--detach', headSha]);
            throw error;
          }
          const stale = stalePush(error) || remoteLeaseRace(error, ref, headSha);
          if (error.deadlineExpired || stale || rejectedPush(error)) {
            git(['checkout', '--detach', headSha]);
            return { publicationError: stale ? movedPublicationHead('Git exact-head lease refused publication') : error };
          }
          // A credential-helper diagnostic alone does not establish the ref's state.
          let observedHead;
          try {
            observedHead = await readPushedHead(pushUrl, ref, networkOptions);
          } catch (readError) {
            const detail = error.gitCredentialRefreshFailed ? `${hammerPublicationFailureReason(error)}; ` : '';
            throw readbackFailure(`public rebase publication readback unavailable: ${detail}`, readError, error);
          }
          if (observedHead === head) {
            if (isSourceDestination(pushUrl, source)) confirmPublication(headSha, head);
            return { head, route: 'published' };
          }
          git(['checkout', '--detach', headSha]);
          if (error.gitCredentialRefreshFailed) return { publicationError: error };
          if (observedHead === headSha) error.message += '; the expected head is still advertised';
          const publicationError = observedHead === headSha
            ? error : movedPublicationHead('PR source moved during rebase publication');
          return { publicationError, retryablePush: observedHead === headSha && isTransientHammerNetworkError('git', error.cause) };
        }
      }
      return { head, route: head === headSha ? 'unchanged' : 'published' };
    }
    if (!hammerTokenSession({ hammerToken: true }).managed) throw new Error('hammer publication credential unavailable');
    const result = JSON.parse(await hammerNetworkCall('gh', ['api', 'graphql',
      '-f', 'query=mutation($id: ID!, $head: GitObjectID!) { updatePullRequestBranch(input: {pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE}) { pullRequest { headRefOid number repository { nameWithOwner } } } }',
      '-f', `id=${args[0]}`, '-f', `head=${headSha}`], undefined, { factoryCustodyRepo: repo, beforeFactoryMutation: beginMutation }));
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
  const held = error.code === 'FACTORY_CUSTODY_HELD';
  const phaseOutcome = held ? 'factory-custody-held' : hammerPublicationFailureOutcome(error);
  if (held) {
    process.stdout.write(`${JSON.stringify({ route: 'held', phaseOutcome, reason: error.message })}\n`);
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 75;
  } else {
    if (mode === 'head') {
      process.stdout.write(`${JSON.stringify({ route: 'refused', phaseOutcome, reason: hammerPublicationFailureReason(error),
        ...(typeof error.code === 'string' && error.code.startsWith('remediation-') && { code: error.code }) })}\n`);
    } else {
      const detail = diagnostic(error);
      if (error.cause && error.message.startsWith('git ') && detail !== error.message) process.stderr.write(`${error.message}\n`);
      process.stderr.write(`${error.deadlineExpired ? 'public-rebase-deadline-expired: ' : ''}${detail}\n`);
    }
    process.exitCode = error.gitCredentialRefreshFailed ? 76 : phaseOutcome === 'head-changed' ? 20 : 1;
  }
}
