import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployCheckoutFromReviewModule } from './deploy-checkout-path.mjs';
import { execGhWithRetry } from './gh-cli.mjs';

const moduleRoot = fileURLToPath(new URL('../', import.meta.url));
const isCommitSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);

// Dispatch's repo-level preflight uses the short repo slug and permittedRepos.
function kbRepoSlug(ref) {
  return ref.trim().toLowerCase().replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, '')
    .replace(/\.git$/, '').split('/').at(-1);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readFindingBatchKbPolicy(env) {
  try {
    const checkout = env.HQ_REPO_ROOT?.trim() || env.AGENT_OS_ROOT?.trim()
      || env.AGENT_OS_DEPLOY_CHECKOUT?.trim() || deployCheckoutFromReviewModule(moduleRoot);
    if (!checkout) return null;
    const { repos, sourceAgents } = JSON.parse(readFileSync(join(checkout, 'modules/worker-pool/kb-repos.json'), 'utf8'));
    if (!isObject(repos) || !isObject(sourceAgents)) return null;
    return {
      repos: new Set(Object.keys(repos).map(kbRepoSlug)),
      agents: new Map(Object.entries(sourceAgents).map(([agent, entry]) => {
        if (!Array.isArray(entry?.permittedRepos)) throw Error('invalid permittedRepos');
        return [agent.trim().toLowerCase(), new Set(entry.permittedRepos.map(kbRepoSlug))];
      })),
    };
  } catch {
    // Standalone installs may have no checkout. Dispatch still enforces its
    // own policy, and its attribution refusal becomes a visible batch hold.
    return null;
  }
}

function commitSourceAgent(message) {
  if (typeof message !== 'string') return null;
  // The KB commit path writes a separate, contiguous trailer paragraph.
  const paragraphs = message.trimEnd().split(/\r?\n[ \t]*\r?\n/);
  if (paragraphs.length < 2) return null;
  const footer = paragraphs.at(-1).split(/\r?\n/);
  if (!footer.every(line => /^[A-Za-z0-9-]+:/.test(line))) return null;
  const values = footer.filter(line => /^KB-Source-Agent:/i.test(line))
    .map(line => line.slice('KB-Source-Agent:'.length).trim().toLowerCase());
  return new Set(values).size === 1 && values[0] ? values[0] : null;
}

export async function findingBatchKbSource({ policy, repo, sources, env, execFileImpl, logger }) {
  const slug = kbRepoSlug(repo);
  if (!policy?.repos.has(slug)) return {};
  const heads = new Map();
  for (const { prNumber, headSha } of sources) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1 || !isCommitSha(headSha)) {
      return { detail: 'missing reviewed PR or head' };
    }
    const head = headSha.toLowerCase();
    if (heads.has(prNumber) && heads.get(prNumber) !== head) return { detail: 'reviewed heads disagree for a source PR' };
    heads.set(prNumber, head);
  }

  let agent;
  for (const [prNumber, head] of heads) {
    let commits;
    try {
      const { stdout } = await execGhWithRetry({ execFileImpl, env, log: logger, timeoutMs: 15_000,
        args: ['api', `repos/${repo}/pulls/${prNumber}/commits?per_page=100`, '--paginate', '--slurp'] });
      const pages = JSON.parse(stdout);
      if (Array.isArray(pages) && pages.every(Array.isArray)) commits = pages.flat();
    } catch {
      return { detail: `source PR #${prNumber} commit read failed` };
    }
    // Reject partial or drifted results. A current PR head cannot stand in
    // for the commit that was actually reviewed.
    if (!commits?.every(commit => isCommitSha(commit?.sha))
      || commits.at(-1)?.sha.toLowerCase() !== head
      || new Set(commits.map(commit => commit.sha.toLowerCase())).size !== commits.length) {
      return { detail: `source PR #${prNumber} commits do not match the reviewed head` };
    }
    for (const commit of commits) {
      const source = commitSourceAgent(commit.commit?.message);
      if (!source) return { detail: `source PR #${prNumber} has a missing or conflicting KB-Source-Agent trailer` };
      if (agent && agent !== source) return { detail: 'KB-Source-Agent trailers disagree across source commits' };
      agent = source;
    }
  }
  if (!agent) return { detail: 'no source commit attribution' };
  if (!policy.agents.get(agent)?.has(slug)) return { detail: 'KB-Source-Agent is not permitted by repository policy' };
  return { agent };
}
