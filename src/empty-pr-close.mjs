import { externalContributionBlockForPr } from './watcher-title-guardrails.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import { filterGitHubBody } from './github-outbound-body.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isOperatorHeld } from './operator-hold-labels.mjs';
const execFileAsync = promisify(execFile);
const EMPTY_PR_CLOSE_TIMEOUT_MS = 15_000;
export const EMPTY_PR_COMMENT = 'Closing this pull request because its diff against the current base is empty; there is no change left to review or merge.';

// Read live PR metadata, prove an empty base/head diff, and recheck the head
// before closing. Only an initial metadata failure allows independent admission
// evidence. Once empty-diff verification starts, failures retain retry custody.
export async function closeEmptyPullRequest({ repo, prNumber, headSha,
  execFileImpl = execFileAsync, logger = console, env = process.env, withApiTelemetry = (_category, _context, fn) => fn() }) {
  if (!/^[a-f0-9]{40}$/.test(headSha || '')) return { closed: false };
  const requestedTimeout = Number(env.ADVERSARIAL_EMPTY_PR_CLOSE_TIMEOUT_MS);
  const timeout = loadAwareTimeoutMs(Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout : EMPTY_PR_CLOSE_TIMEOUT_MS);
  const call = (args, decode = result => result) => withApiTelemetry(
    args[0] === 'api' ? (args[1].includes('/compare/') ? 'diff_fetch' : 'pr_view') : 'other',
    { repo, prNumber },
    async () => decode(await meteredExecFile(execFileImpl, 'gh', args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 })),
  );
  const api = (path, stage) => call(['api', path], ({ stdout }) => {
    if (!stdout?.trim()) throw new Error(`${stage} returned empty stdout`);
    try {
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(`${stage} returned invalid JSON`, { cause: error });
    }
  });
  let closed = false;
  let initialMetadataFailed = true;
  try {
    const path = `repos/${repo}/pulls/${prNumber}`;
    const pr = await api(path, 'initial PR metadata');
    if (!['open', 'closed'].includes(pr?.state)) throw new Error('initial PR metadata missing state');
    if (pr.state === 'closed') return { closed: false, terminal: true };
    const external = externalContributionBlockForPr(repo, pr);
    if (external) return { closed: false, reason: external };
    if (!/^[a-f0-9]{40}$/.test(pr.head?.sha || '')) throw new Error('initial PR metadata missing valid head');
    if (pr.head.sha !== headSha) return { closed: false, reason: 'head-changed' };
    if (!Number.isInteger(pr.changed_files) || pr.changed_files < 0) throw new Error('initial PR metadata missing valid changed-file count');
    initialMetadataFailed = false;
    if (pr.draft === true) return { closed: false, draft: true };
    if (pr.changed_files > 0) return { closed: false, nonempty: true };
    if (isOperatorHeld(pr.labels)) return { closed: false };
    if (pr.draft !== false || !Array.isArray(pr.labels)
      || !/^[a-f0-9]{40}$/.test(pr.base?.sha || '')) return { closed: false, reason: 'unverified' };
    const diff = await api(`repos/${repo}/compare/${pr.base.sha}...${headSha}`, 'base/head compare');
    if (!Array.isArray(diff?.files) || diff.files.length !== 0) return { closed: false, reason: 'unverified' };
    const fresh = await api(path, 'final PR metadata');
    if (fresh?.state === 'closed') return { closed: false, terminal: true };
    if (fresh?.head?.sha && fresh.head.sha !== headSha) return { closed: false, reason: 'head-changed' };
    if (fresh?.state !== 'open' || fresh.head?.sha !== headSha
      || fresh.base?.sha !== pr.base.sha || fresh.changed_files !== 0) return { closed: false, reason: 'unverified' };
    if (fresh.draft === true) return { closed: false, draft: true };
    if (isOperatorHeld(fresh.labels)) return { closed: false };
    if (fresh.draft !== false || !Array.isArray(fresh.labels)) return { closed: false, reason: 'unverified' };
    // Closing first means a retry after transport failure cannot duplicate the comment.
    await call(['pr', 'close', String(prNumber), '--repo', repo]);
    closed = true;
    await call(['pr', 'comment', String(prNumber), '--repo', repo, '--body', filterGitHubBody(EMPTY_PR_COMMENT, { repo })]);
    return { closed: true, reason: 'empty-diff' };
  } catch (error) {
    logger.warn?.(`[watcher] empty-diff close deferred for ${repo} PR ${prNumber}: ${error.message}`);
    return { closed, initialMetadataFailed, reason: closed ? 'closed-comment-failed' : 'read-or-close-failed' };
  }
}
