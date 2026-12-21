import { readDaemonBuildIdentity } from '../daemon-worker-identity.mjs';
import { readDispatchLaunches } from '../dispatch-read-client.mjs';
import { publicGitIdentity } from '../public-git-identity.mjs';
import { HAMMER_WORKER_CLASSES } from './hammer-worker-class.mjs';

// Read the private PR-open completion and the same launch's ticketRef through
// the dispatch read model. The public title and later remediation completions
// cannot attribute the original PR. Return only whether the binding verified.
export async function readPublicHammerPublication({ repo, prNumber, branch }, {
  readOpener = readDaemonBuildIdentity,
  readLaunches = readDispatchLaunches,
  readPublicIdentity = publicGitIdentity,
} = {}) {
  if (!repo || !Number.isSafeInteger(prNumber) || prNumber < 1 || !branch) return null;
  const repoName = repo.toLowerCase();
  const opener = await readOpener({ repo, prNumber });
  const publication = opener?.ok && opener.rows?.[0];
  if (!publication?.launch_request_id || publication.repo?.toLowerCase() !== repoName
      || publication.pr_number !== prNumber || publication.branch !== branch) return null;
  const result = await readLaunches({ launch_request_ids: [publication.launch_request_id] });
  const launch = result?.ok && result.rows?.find(row => row.launch_request_id === publication.launch_request_id);
  if (!launch || launch.identity_ambiguous || launch.ticket_identity?.version !== 1
      || launch.ticket_identity.state !== 'present'
      || typeof launch.ticket_ref !== 'string' || !launch.ticket_ref.trim()
      || ![repoName, repoName.split('/').at(-1)].includes(launch.target_repo?.toLowerCase())
      || launch.tenureId) return null;

  // GitHub links the public Git email to the configured bot login. A HAM App
  // audit is also required because builders can share that attribution.
  const publisherLogins = new Set();
  for (const workerClass of HAMMER_WORKER_CLASSES) {
    try {
      const identity = readPublicIdentity(repo, workerClass);
      if (identity) publisherLogins.add(identity.email.split('@')[0].replace(/^\d+\+/, '').toLowerCase());
    } catch (error) {
      // A deployment can configure only the classes used by its public lane.
      if (error.code !== 'public-identity-refused') throw error;
    }
  }
  return publisherLogins.size ? { ticketVerified: true, publisherLogins: [...publisherLogins] } : null;
}
