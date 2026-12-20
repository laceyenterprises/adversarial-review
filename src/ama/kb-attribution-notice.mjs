import { execGhWithRetry } from '../gh-cli.mjs';
import { filterGitHubBody } from '../github-outbound-body.mjs';
import { tryAcquireCloserIntentLock } from './pre-receipt-intent.mjs';

export const KB_ATTRIBUTION_ALERT = 'ama_closer.kb_attribution_refused';

export async function reportKbAttributionRefusal({ rootDir, repo, prNumber, headSha, route,
  env, signal, execFileImpl, deliverAlertImpl, logger }) {
  const warn = (surface, error) => logger.warn?.(`[ama-closer] KB attribution ${surface} for ${repo}#${prNumber}@${headSha}: ${error.message}`);
  const commits = route.missingCommits || [];
  const payload = { repo, prNumber, headSha, detail: route.detail, commits };
  const summary = `Review findings will not be auto-remediated for ${repo}#${prNumber} at ${headSha}. ${route.detail}.`;
  const reportAlert = async () => {
    try {
      await deliverAlertImpl(`${summary}${commits.length ? ` Affected commits: ${commits.join(', ')}` : ''}`,
        { event: KB_ATTRIBUTION_ALERT, env, payload });
    } catch (error) { warn('alert failed', error); }
  };
  const reportComment = async () => {
    try {
      const release = tryAcquireCloserIntentLock(rootDir, { repo, prNumber });
      if (!release) return;
      try {
        const read = async args => (await execGhWithRetry({ execFileImpl, args, env, signal, retries: 0 })).stdout;
        const endpoint = `repos/${repo}/issues/${prNumber}/comments`;
        const marker = `<!-- hq:kb-attribution-refused:${headSha} -->`;
        const comments = await read(['api', `${endpoint}?per_page=100`, '--paginate', '--jq', '.[].body | @json']);
        if (comments.trim().split('\n').filter(Boolean).some(line => JSON.parse(line)?.split('\n').includes(marker))) return;
        const live = JSON.parse(await read(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,headRefOid,baseRefName']));
        if (live.state !== 'OPEN' || live.headRefOid !== headSha || !live.baseRefName) return;
        const agent = route.interactiveSourceAgent || '<permitted-source-agent>';
        const body = [marker, '', summary, '',
          ...(commits.length ? ['Commits missing a valid `KB-Source-Agent` trailer:', ...commits.map(sha => `- \`${sha}\``), ''] : []),
          'If every PR commit belongs to the same authorized source, re-stamp the branch from a clean checkout. For an interactive PR use the policy’s interactive source agent where permitted. Replace `PR_BASE` with the PR base branch and confirm `KB_AGENT` before running. Correct duplicate or conflicting trailers individually first:', '',
          '```bash',
          `KB_AGENT=${shellQuote(agent)}; export KB_AGENT`,
          `PR_BASE=${shellQuote(live.baseRefName)}`,
          'git fetch origin "$PR_BASE"',
          `git rebase --rebase-merges --exec 'git log -1 --format=%B | git interpret-trailers --if-exists replace --trailer "KB-Source-Agent: $KB_AGENT" | git commit --amend -F -' "origin/$PR_BASE"`,
          `git push --force-with-lease="$(git symbolic-ref HEAD):${headSha}" origin HEAD`,
          '```', '', 'A rewritten head needs a fresh review.',
        ].join('\n');
        await read(['api', endpoint, '--method', 'POST', '-f',
          `body=${filterGitHubBody(body, { repo, reviewerHeadSha: headSha })}`]);
      } finally { release(); }
    } catch (error) { warn('comment failed', error); }
  };
  await Promise.all([reportAlert(), reportComment()]);
}

const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
