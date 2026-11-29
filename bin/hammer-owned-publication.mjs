#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { hammerNetworkCall, hammerLocalGit, isTransientHammerNetworkError } from '../src/ama/hammer-api-network.mjs';
import { hammerPublicationFailureReason } from '../src/ama/hammer-api-publish.mjs';
import { withHammerPublication, settleHammerRebasePublication } from '../src/ama/hammer-publication-ownership.mjs';
import { inspectHammerSource, isCustodyPublication, movedPublicationHead, readHammerSource } from '../src/ama/hammer-source-publication.mjs';
import { assertPublicPushIdentity, publicGitEnvironment, publicGitIdentity, publicIdentityUnavailable, resetPublicRebaseAuthor } from '../src/public-git-identity.mjs';
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';
import { proveRebaseResult } from '../src/ama/rebase-result.mjs';
import { hammerTokenSession } from '../src/hammer-token.mjs';

const [repo, prNumber, mode, headSha, ...args] = process.argv.slice(2);
const git = (args, options) => hammerLocalGit(['--no-replace-objects', ...args], options).toString().trim();
const custody = mode === 'head' && isCustodyPublication();
try {
  const result = await withHammerPublication({ repo, prNumber }, async beginMutation => {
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
        await assertPublicPushIdentity({ repo, head: headSha, previousHead, base, git: args =>
          hammerLocalGit(['--no-replace-objects', ...args]) });
      }
      beginMutation();
      try {
        await hammerNetworkCall('git', ['push', '--porcelain', `--force-with-lease=${ref}:${expectedHead}`, 'origin', `${headSha}:${ref}`]);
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
      return { route: 'published', head: headSha, previousHead };
    }
    if (mode !== 'rebase' || args.length !== 1 || !/^[a-f0-9]{40}$/.test(headSha || '') || !args[0]) {
      throw new Error('invalid owned publication request');
    }
    if (isPublicHygieneRepo(repo)) {
      const identity = publicGitIdentity(repo, process.env.WORKER_CLASS || 'hammer');
      const base = process.env.HAM_PUBLICATION_BASE;
      if (!/^[a-f0-9]{40}$/.test(base || '')) throw publicIdentityUnavailable('captured rebase base unavailable');
      const { branch, baseRef, previousHead } = await readHammerSource(repo, prNumber);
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
      if (git(['rev-parse', '--verify', 'HEAD^{commit}']) !== headSha || git(['status', '--porcelain'])) {
        throw new Error('local rebase checkout is changed or dirty');
      }
      const fork = git(['merge-base', base, headSha]);
      let head = headSha;
      if (fork !== base) {
        const pushUrl = git(['remote', 'get-url', '--push', '--all', 'origin']);
        if (!pushUrl || pushUrl.includes('\n')) throw new Error('public rebase push destination unavailable');
        const env = { ...publicGitEnvironment(identity), GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
        const rebasePaths = ['rebase-merge', 'rebase-apply'].map(path => git(['rev-parse', '--git-path', path]));
        if (rebasePaths.some(existsSync)) throw new Error('local rebase checkout already has a rebase in progress');
        try {
          git(['-c', 'commit.gpgsign=false', 'rebase', '--no-autostash', '--no-autosquash', '--no-rebase-merges',
            '--reapply-cherry-picks', '--keep-empty', '--empty=keep', '--exec', resetPublicRebaseAuthor, '--onto', base, fork, headSha], { env });
        } catch (error) {
          // Only abort a rebase this invocation started. The scratch must be
          // restored before the separate conflict owner checks out the source.
          let conflicted;
          try {
            conflicted = git(['ls-files', '--unmerged']);
          } finally {
            if (rebasePaths.some(existsSync)) git(['rebase', '--abort'], { env });
          }
          if (git(['rev-parse', '--verify', 'HEAD^{commit}']) !== headSha || git(['status', '--porcelain'])) {
            throw new Error('local rebase failure left the scratch checkout changed');
          }
          if (error.code === 'ETIMEDOUT') throw new Error('local rebase timed out after restoring the scratch checkout');
          if (conflicted) throw new Error('rebase conflict');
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
          await hammerNetworkCall('git', ['push', '--porcelain', `--force-with-lease=${ref}:${headSha}`, 'origin', `${head}:${ref}`]);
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
      '-f', 'query=mutation($id: ID!, $head: GitObjectID!) { updatePullRequestBranch(input: {pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE}) { pullRequest { headRefOid } } }',
      '-f', `id=${args[0]}`, '-f', `head=${headSha}`]));
    const head = await settleHammerRebasePublication({ result, oldHead: headSha, base: process.env.HAM_PUBLICATION_BASE,
      readHead: async () => JSON.parse(await hammerNetworkCall('gh', ['pr', 'view', prNumber, '--repo', repo,
        '--json', 'headRefOid'])).headRefOid,
      fetchHead: head => hammerNetworkCall('git', ['-c', 'fetch.recurseSubmodules=false', 'fetch', '--no-tags', 'origin', head]),
      git: async args => hammerLocalGit(args).toString() });
    return { head, result };
  });
  if (result.publicationError) {
    if (result.retryablePush) process.stderr.write('public-rebase-push-retryable: source checkout restored\n');
    throw result.publicationError;
  }
  process.stdout.write(`${JSON.stringify(result.result ?? result)}\n`);
  if (result.phaseOutcome === 'head-changed') process.exitCode = 20;
} catch (error) {
  const phaseOutcome = error.gitCredentialRefreshFailed ? 'git-credential-refresh-failed'
    : error.phaseOutcome ?? (custody ? 'publish-head-read-failed' : 'source-publication-refused');
  if (mode === 'head') {
    process.stdout.write(`${JSON.stringify({ route: 'refused', phaseOutcome, reason: hammerPublicationFailureReason(error) })}\n`);
  } else {
    process.stderr.write(`${String(error.stderr ?? '').trim() || error.message}\n`);
  }
  process.exitCode = error.gitCredentialRefreshFailed ? 76 : phaseOutcome === 'head-changed' ? 20 : 1;
}
