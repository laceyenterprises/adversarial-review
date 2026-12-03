import { hasWorkerJobTrailer } from './comment-only-final-round.mjs';
import { provesOrderedPrReplay } from './ama/review-currency.mjs';
import { CI_REGRESSION_FINDING_TITLE } from './ci-regression-finding.mjs';

const SHA = /^[a-f0-9]{40}$/u;
const TEST_PATH = /^test\/(?:fixtures\/[\w./-]+|[\w./-]+\.test\.[cm]?js)$/u;
const CHANGE_NOTE = /^docs\/changes\/(?!README\.md$)[\w.-]+\.md$/u;

export function canCarryAdvisoryCiSource(job, reply, publication) {
  return Boolean(job.advisoryCiRecovery && !job.closureHandoff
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

export async function proveAdvisoryCiRepair({ job, reply, publication, lifecycle, ciGate, execFileImpl }) {
  if (!canCarryAdvisoryCiSource(job, reply, publication) || !publication.workspaceDir
    || lifecycle?.source !== 'live' || lifecycle.prState !== 'open' || lifecycle.headSha !== publication.headSha
    || ciGate?.headSha !== publication.headSha || !['green', 'pending'].includes(ciGate.state)) return null;
  const { failedHeadSha, reviewedHeadSha } = job.advisoryCiRecovery;
  const headSha = publication.headSha;
  if (![failedHeadSha, reviewedHeadSha, headSha].every(sha => SHA.test(sha || ''))) return null;

  // Use immutable objects in the attested workspace. Only the repair commit
  // can follow the failed head or its exact ordered replay on the new base.
  const git = args => execFileImpl('git', ['--no-replace-objects', '-C', publication.workspaceDir, ...args],
    { encoding: 'utf8', timeout: 5000, maxBuffer: 256 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  try {
    const commit = await git(['show', '-s', '--format=%P%n%B', headSha]);
    const [parent, ...message] = commit.stdout.split('\n');
    if (!SHA.test(parent) || !hasWorkerJobTrailer(message.join('\n'), job.jobId)) return null;
    const diff = await git(['diff-tree', '--no-commit-id', '--raw', '--no-renames', '--no-relative',
      '--ignore-submodules=none', '--no-abbrev', '-r', '-z', parent, headSha]);
    const fields = diff.stdout.split('\0');
    if (fields.pop() !== '' || !fields.length || fields.length % 2) return null;
    let testChanged = false;
    for (let index = 0; index < fields.length; index += 2) {
      const [entry, path] = fields.slice(index, index + 2);
      if (!/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/u.test(entry)) return null;
      if (TEST_PATH.test(path)) testChanged = true;
      else if (!CHANGE_NOTE.test(path)) return null;
    }
    if (!testChanged) return null;
    if (parent !== failedHeadSha) {
      const base = (await git(['rev-parse', '--verify', `refs/remotes/origin/${job.baseBranch}^{commit}`])).stdout.trim();
      if (!SHA.test(base) || !await provesOrderedPrReplay({ cwd: publication.workspaceDir,
        reviewedHead: failedHeadSha, currentHead: parent, base })) return null;
    }
    return { failedHeadSha, reviewedHeadSha, headSha };
  } catch {
    return null;
  }
}
