import { hasWorkerJobTrailer } from './comment-only-final-round.mjs';
import { provesOrderedPrReplay } from './ama/review-currency.mjs';
import { CI_REGRESSION_FINDING_TITLE } from './ci-regression-finding.mjs';
import { readLivePullRequestIdentity } from './github-pr-identity.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';

const SHA = /^[a-f0-9]{40}$/u;
const TEST_PATH = /^test\/(?:fixtures\/[\w./-]+|[\w./-]+\.test\.[cm]?js)$/u;
const CHANGE_NOTE = /^docs\/changes\/(?!README\.md$)[\w.-]+\.md$/u;

export function canCarryAdvisoryCiSource(job, reply, publication) {
  return Boolean(job.advisoryCiRecovery && !job.closureHandoff
    && job.advisoryCiRecovery.reviewedHeadSha === job.advisoryCiRecovery.failedHeadSha
    && !job.remediationWorker?.originTenureId
    && reply?.outcome === 'completed' && reply.blockers.length === 0
    && !reply.operationalBlockers?.length && !reply.pushback?.length
    && reply.addressed?.some(entry => entry.title === CI_REGRESSION_FINDING_TITLE)
    && !reply.reReview.normalizedFrom
    && publication?.source === 'workspace-worker-job-trailer'
    && publication.reply?.jobId === job.jobId
    && publication.startHead === job.advisoryCiRecovery.failedHeadSha
    && publication.startHead === job.revisionRef);
}

export async function proveAdvisoryCiRepair({ job, reply, publication, lifecycle, ciGate, execFileImpl, log = console }) {
  if (!job.advisoryCiRecovery) return null;
  const refuse = reason => {
    log.warn?.(`[advisory-ci-recovery] ${job.repo}#${job.prNumber} ${job.jobId}: ${reason}`);
    return null;
  };
  if (!canCarryAdvisoryCiSource(job, reply, publication) || !publication.workspaceDir
    || lifecycle?.source !== 'live' || lifecycle.prState !== 'open' || lifecycle.headSha !== publication.headSha
    || ciGate?.headSha !== publication.headSha || !['green', 'pending'].includes(ciGate.state)) {
    return refuse('reply, publication, or live CI does not establish an eligible repair');
  }
  const { failedHeadSha, reviewedHeadSha } = job.advisoryCiRecovery;
  const headSha = publication.headSha;
  if (![failedHeadSha, reviewedHeadSha, headSha].every(sha => SHA.test(sha || ''))) return refuse('invalid head SHA');

  // Use immutable objects in the attested workspace. Only the repair commit
  // can follow the failed head or its exact ordered replay on the new base.
  const git = args => execFileImpl('git', ['--no-replace-objects', '-C', publication.workspaceDir, ...args],
    { encoding: 'utf8', timeout: loadAwareTimeoutMs(5000), maxBuffer: 256 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  let step = 'repair commit read';
  try {
    const commit = await git(['show', '-s', '--format=%P%n%B', headSha]);
    const [parent, ...message] = commit.stdout.split('\n');
    if (!SHA.test(parent) || !hasWorkerJobTrailer(message.join('\n'), job.jobId)) {
      return refuse('repair commit lacks a single parent or matching worker trailer');
    }
    step = 'repair diff read';
    const diff = await git(['diff-tree', '--no-commit-id', '--raw', '--no-renames', '--no-relative',
      '--ignore-submodules=none', '--no-abbrev', '-r', '-z', parent, headSha]);
    const fields = diff.stdout.split('\0');
    if (fields.pop() !== '' || !fields.length || fields.length % 2) return refuse('repair diff is empty or malformed');
    let testChanged = false;
    for (let index = 0; index < fields.length; index += 2) {
      const [entry, path] = fields.slice(index, index + 2);
      if (!/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/u.test(entry)) {
        return refuse('repair diff contains an operation other than modifying a regular file');
      }
      if (TEST_PATH.test(path)) testChanged = true;
      else if (!CHANGE_NOTE.test(path)) return refuse('repair diff exceeds test, fixture, and change note scope');
    }
    if (!testChanged) return refuse('repair diff contains no test or fixture modification');
    if (parent !== failedHeadSha) {
      step = 'live base read';
      const timeoutMs = loadAwareTimeoutMs(5000);
      const live = await readLivePullRequestIdentity(job.repo, job.prNumber,
        { includeBaseSha: true, execFileImpl, timeoutMs, signal: AbortSignal.timeout(timeoutMs) });
      if (live?.prState !== 'open' || live.headSha !== headSha || live.baseBranch !== job.baseBranch
        || !SHA.test(live.baseSha || '')) {
        return refuse('live base is unavailable or the PR head or base branch changed');
      }
      step = 'ordered replay proof';
      if (!await provesOrderedPrReplay({ cwd: publication.workspaceDir,
        reviewedHead: failedHeadSha, currentHead: parent, base: live.baseSha })) {
        return refuse('repair parent lacks an exact ordered replay');
      }
    }
    return { failedHeadSha, reviewedHeadSha, headSha };
  } catch (error) {
    return refuse(`${step} failed (${error.code ?? error.signal ?? error.name})`);
  }
}
