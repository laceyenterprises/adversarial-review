import { listFollowUpJobsInDir } from '../follow-up-jobs.mjs';

// Honor custody for jobs already on disk when the final round was retired.
export function finalFixAllQueueOwner(rootDir, { repo, prNumber }) {
  return ['pending', 'inProgress'].flatMap(status =>
    listFollowUpJobsInDir(rootDir, status, { repo, prNumber, caseInsensitiveRepo: true }))
    .map(entry => entry.job).find(job => job.closureHandoff?.reason === 'final-fix-all'
      && job.repo.toLowerCase() === repo.toLowerCase() && Number(job.prNumber) === Number(prNumber)) || null;
}
