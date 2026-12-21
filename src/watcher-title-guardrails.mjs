import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { meteredExecFile } from './metered-gh.mjs';
import { readFileSync } from 'node:fs';
import { prTrustEvidence, resolveTrustedIdentityAllowlist } from './untrusted-pr-gate.mjs';
import { TAG_PREFIXES } from './pr-title-tagging.mjs';
import { routePR as routeSubjectPR } from './adapters/subject/github-pr/routing.mjs';

const execFileAsync = promisify(execFile);
let watcherConfig;
function readWatcherConfig() {
  if (watcherConfig) return watcherConfig;
  try {
    watcherConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    watcherConfig = {};
  }
  return watcherConfig;
}

const REQUIRED_PREFIXES = Object.values(TAG_PREFIXES);

const EXTERNAL_CONTRIBUTION_LABEL = 'external-contribution';
const EXTERNAL_REVIEW_REQUEST_LABEL = 'agent-review';

const MALFORMED_TITLE_COMMENT_HEADER = '## Adversarial Review Trigger Failure';

function externalContributionsEnabled(config, repository) {
  const key = String(repository || '').toLowerCase();
  return Object.entries(config.externalContributions ?? {}).some(
    ([repo, enabled]) => enabled === true && repo.toLowerCase() === key,
  );
}

function externalAuthorBlockReason(pr, fleetIdentities) {
  const { authorLogin } = prTrustEvidence(null, pr);
  if (!authorLogin || !fleetIdentities.size) return 'external-author-unverified';
  return fleetIdentities.has(authorLogin) ? null : 'external-contribution';
}

// Used by independent closure paths that can encounter pre-existing review rows.
function externalContributionBlockForPr(repo, pr, { config, fleetIdentities } = {}) {
  config ??= readWatcherConfig();
  if (!externalContributionsEnabled(config, repo)) return null;
  return externalAuthorBlockReason(pr, fleetIdentities ?? resolveTrustedIdentityAllowlist());
}

async function externalContributionBlockReason(repo, prNumber, {
  config = readWatcherConfig(), fleetIdentities, execFileImpl = execFileAsync, env = process.env,
  timeoutMs = 10_000, signal,
  repoCredentialResolved = false,
} = {}) {
  if (!externalContributionsEnabled(config, repo)) return null;
  if (!Number.isSafeInteger(Number(prNumber)) || Number(prNumber) < 1 || timeoutMs <= 0) return 'external-author-unverified';
  try {
    const { stdout } = await meteredExecFile(execFileImpl, 'gh', ['api', `repos/${repo}/pulls/${Number(prNumber)}`, '--jq', '{user}'], {
      timeout: timeoutMs, maxBuffer: 64 * 1024, env, signal, repoCredentialResolved,
    });
    return externalContributionBlockForPr(repo, JSON.parse(stdout), { config, fleetIdentities });
  } catch {
    return 'external-author-unverified';
  }
}

function routePR(prTitle, subject = null, options = {}) {
  const route = routeSubjectPR(prTitle, subject, options);
  if (!route) return null;
  return {
    tag: route.tag,
    reviewerModel: route.reviewerModel,
    botTokenEnv: route.botTokenEnv,
  };
}
function escapeForInlineCode(input) {
  return String(input ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\r?\n/g, ' ');
}

function buildMalformedTitleFailureComment({ prTitle }) {
  const escapedTitle = escapeForInlineCode(prTitle);
  return [
    MALFORMED_TITLE_COMMENT_HEADER,
    '',
    `This PR title does not start with a required reviewer tag prefix: ${REQUIRED_PREFIXES.join(', ')}.`,
    '',
    `Current title: \`${escapedTitle}\``,
    '',
    'Adversarial review did not trigger because the title tag must be present at PR creation time.',
    'If this PR was already recorded as malformed, retitling may not retrigger adversarial review.',
    'Safe recovery path: open a new PR with the correct creation-time tag.',
  ].join('\n');
}

export {
  EXTERNAL_CONTRIBUTION_LABEL,
  EXTERNAL_REVIEW_REQUEST_LABEL,
  MALFORMED_TITLE_COMMENT_HEADER,
  REQUIRED_PREFIXES,
  buildMalformedTitleFailureComment,
  externalContributionBlockReason,
  externalAuthorBlockReason,
  externalContributionBlockForPr,
  externalContributionsEnabled,
  routePR,
};
