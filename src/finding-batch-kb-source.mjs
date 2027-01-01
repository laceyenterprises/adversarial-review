import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployCheckoutFromReviewModule } from './deploy-checkout-path.mjs';
import { execGhWithRetry, isTransientGhError } from './gh-cli.mjs';

const moduleRoot = fileURLToPath(new URL('../', import.meta.url));

// Existing hold reason for a KB write whose source agent cannot be attributed.
export const KB_SOURCE_HOLD = 'batch-kb-source-agent-unattributable';
const isCommitSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);

// Dispatch's repo-level preflight uses the short repo slug and permittedRepos.
export function kbRepoSlug(ref) {
  return ref.trim().toLowerCase().replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, '')
    .replace(/\.git$/, '').split('/').at(-1);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readFindingBatchKbPolicy(env) {
  try {
    const checkout = env.HQ_REPO_ROOT?.trim() || env.AGENT_OS_ROOT?.trim()
      || env.AGENT_OS_DEPLOY_CHECKOUT?.trim() || deployCheckoutFromReviewModule(moduleRoot);
    if (!checkout) return null;
    const content = readFileSync(join(checkout, 'modules/worker-pool/kb-repos.json'), 'utf8');
    const { repos, sourceAgents, interactiveSourceAgent } = JSON.parse(content);
    if (!isObject(repos) || !isObject(sourceAgents)) return null;
    const agents = new Map();
    for (const [agent, entry] of Object.entries(sourceAgents)) {
      const key = agent.trim().toLowerCase();
      if (!key || agents.has(key) || !Array.isArray(entry?.permittedRepos)) return null;
      agents.set(key, { agent, repos: new Set(entry.permittedRepos.map(kbRepoSlug)) });
    }
    return {
      hash: createHash('sha256').update(content).digest('hex'),
      repos: new Set(Object.keys(repos).map(kbRepoSlug)),
      agents,
      interactiveSourceAgent: typeof interactiveSourceAgent === 'string' ? interactiveSourceAgent.trim() || null : null,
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
  const paragraphs = message.trimEnd().replace(/\r?\n(?:[ \t]*\r?\n)?\(cherry picked from commit [a-f0-9]{40}\)$/i, '')
    .trimEnd().split(/\r?\n[ \t]*\r?\n/);
  if (paragraphs.length < 2) return null;
  const footer = paragraphs.at(-1).split(/\r?\n/);
  if (!/^[A-Za-z0-9-]+:/.test(footer[0])
    || !footer.every(line => /^[A-Za-z0-9-]+:|^[ \t]+\S/.test(line))) return null;
  if (footer.some((line, i) => /^KB-Source-Agent:/i.test(line) && /^[ \t]/.test(footer[i + 1] || ''))) return null;
  const values = footer.filter(line => /^KB-Source-Agent:/i.test(line))
    .map(line => line.slice('KB-Source-Agent:'.length).trim().toLowerCase());
  return values.length === 1 && values[0] ? values[0] : null;
}

const commitFields = '{sha, parents: [.parents[].sha], commit: {message: .commit.message}}';

async function readCommitLines(read, endpoint, selector, fields = commitFields) {
  const stdout = await read(endpoint, '--paginate', '--jq', `${selector} | ${fields} | @json`);
  const commits = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  if (!commits.every(commit => isCommitSha(commit?.sha)
    && typeof commit.commit?.message === 'string'
    && (commit.parents === undefined || Array.isArray(commit.parents)))
    || new Set(commits.map(commit => commit.sha.toLowerCase())).size !== commits.length) {
    throw Error('malformed commit listing');
  }
  return commits;
}

async function readPrCommits(read, repo, prNumber, heads, readPr) {
  const pr = `repos/${repo}/pulls/${prNumber}`;
  const commits = await readCommitLines(read, `${pr}/commits?per_page=100`, '.[]');
  const listed = new Set(commits.map(commit => commit.sha.toLowerCase()));
  if (commits.length < 250 || [...heads].every(head => listed.has(head))) return commits;

  const { base, head } = await readPr();
  if (!isCommitSha(base?.sha) || !isCommitSha(head?.sha)) throw Error('malformed pull request refs');
  const expanded = await readCommitLines(read,
    `repos/${repo}/compare/${base.sha}...${head.sha}?per_page=100`, '.commits[]');
  const expandedPrefix = new Set(expanded.slice(0, commits.length).map(commit => commit.sha.toLowerCase()));
  if (expanded.at(-1)?.sha.toLowerCase() !== head.sha.toLowerCase()
    || [...listed].some(sha => !expandedPrefix.has(sha))) {
    throw Error('comparison does not extend the pull request commit listing');
  }
  return expanded;
}

async function readReviewedCommits(read, repo, readPr, reviewedHead) {
  const { base } = await readPr();
  if (!isCommitSha(base?.sha)) throw Error('malformed pull request base');
  const commits = await readCommitLines(read, `repos/${repo}/compare/${base.sha}...${reviewedHead}?per_page=100`,
    '.total_commits as $total | .commits[]', `${commitFields} + {total: $total}`);
  if (commits.at(-1)?.sha.toLowerCase() !== reviewedHead
    || !commits.every(commit => commit.total === commits.length && commit.parents?.every(isCommitSha))) {
    throw Error('incomplete or malformed reviewed head comparison');
  }
  return commits;
}

export async function findingBatchKbSource({ policy, repo, sources, env, execFileImpl, signal, logger }) {
  const slug = kbRepoSlug(repo);
  if (!policy?.repos.has(slug)) return {};
  const read = async (...args) => (await execGhWithRetry({
    execFileImpl, env, signal, log: logger, timeoutMs: 15_000, args: ['api', ...args],
  })).stdout;
  const heads = new Map();
  for (const { prNumber, headSha } of sources) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1 || !isCommitSha(headSha)) {
      return { detail: 'missing reviewed PR or head' };
    }
    if (!heads.has(prNumber)) heads.set(prNumber, new Set());
    heads.get(prNumber).add(headSha.toLowerCase());
  }

  let agent;
  for (const [prNumber, reviewedHeads] of heads) {
    let pr;
    const readPr = async () => pr ??= JSON.parse(await read(`repos/${repo}/pulls/${prNumber}`));
    let commits;
    try {
      commits = await readPrCommits(read, repo, prNumber, reviewedHeads, readPr);
    } catch {
      return { deferred: `source PR #${prNumber} commit read unavailable or malformed` };
    }
    const positions = new Map(commits.map((commit, index) => [commit.sha.toLowerCase(), index]));
    const reviewedIndex = Math.max(-1, ...[...reviewedHeads].map(head => positions.get(head) ?? -1));
    const selected = new Map(commits.slice(0, reviewedIndex + 1).map(commit => [commit.sha.toLowerCase(), commit]));
    try {
      for (const head of reviewedHeads) {
        if (positions.has(head)) continue;
        for (const commit of await readReviewedCommits(read, repo, readPr, head)) {
          selected.set(commit.sha.toLowerCase(), commit);
        }
      }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        return { deferred: `source PR #${prNumber} reviewed ancestry read aborted` };
      }
      if (isTransientGhError(error) || error?.budgetDeferred || error?.authOutage) {
        return { deferred: `source PR #${prNumber} reviewed ancestry read unavailable` };
      }
      return { detail: `source PR #${prNumber} commits do not match the reviewed head`, recheck: true };
    }
    const reviewedCommits = [...selected.values()].filter(commit => !(commit.parents?.length > 1));
    if (!reviewedCommits.length) return { detail: `source PR #${prNumber} has no reviewed non-merge commits` };
    const attributed = reviewedCommits.map(commit => ({ sha: commit.sha,
      source: commitSourceAgent(commit.commit.message) }));
    const missingCommits = attributed.filter(commit => !commit.source).map(commit => commit.sha);
    if (missingCommits.length) return { missingCommits,
      detail: `source PR #${prNumber} has a missing or conflicting KB-Source-Agent trailer` };
    for (const { source } of attributed) {
      if (agent && agent !== source) return { detail: 'KB-Source-Agent trailers disagree across source commits' };
      agent = source;
    }
  }
  if (!agent) return { detail: 'no source commit attribution' };
  const permitted = policy.agents.get(agent);
  if (!permitted?.repos.has(slug)) return { detail: 'KB-Source-Agent is not permitted by repository policy' };
  return { agent: permitted.agent };
}
