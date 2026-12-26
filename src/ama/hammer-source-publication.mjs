import { hasUnknownValidationCheckoutEvidence, readDeferredValidationChecks, readUnknownValidationReceipt,
  unknownDefersToCi, validationCheckFailed } from './local-validation-unknown.mjs';
import { REWRITE_REQUIRES_NATIVE_PUBLICATION } from './hammer-stop-origin.mjs';
import { reportHammerEarlyFailure } from './hammer-terminal-audit.mjs';
import { validationFailureEvidence } from './validation-failure.mjs';
import { conflictPublishBinding } from './hammer-conflict-binding.mjs';
import { hammerGhCall, hammerLocalGit, hammerNetworkCall } from './hammer-api-network.mjs';
import { hammerTokenSession } from '../hammer-token.mjs';
import { proveRebaseResult } from './rebase-result.mjs';
import { latestAuthoritativeReviewInAncestry } from './reviewer-authority.mjs';
import { githubFindingPaths, latestReviewerFindingPaths, observeRemediationScope, scopePublicationCandidate } from '../remediation-scope.mjs';
import { readRemediationScopeBaseline, recordRemediationScopeObservation } from '../remediation-scope-observation.mjs';
import { readRequiredScopeEvidence, scopeEvidencePages } from '../remediation-scope-ci.mjs';
import { withGitHubBudgetScope } from '../rate-limit-throttle.mjs';
import { execGhWithRetry } from '../gh-cli.mjs';
import { saveHammerCandidate } from './hammer-candidate-handoff.mjs';

export const recordHammerScopeObservation = ({ repo, prNumber }, headSha, observation) =>
  recordRemediationScopeObservation({ repo, prNumber, headSha, observation, rootDir: process.env.HAM_ROOT_DIR });

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const git = (...args) => hammerLocalGit(['--no-replace-objects', ...args]).toString().trim();
const refusal = (reason, phaseOutcome = 'source-publication-refused') => Object.assign(new Error(reason), { phaseOutcome });
export const movedPublicationHead = reason => refusal(reason, 'head-changed');

const fetchScopeCommit = commit => hammerNetworkCall('git',
  ['fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin', commit]);

async function ensureReviewedScopeCommit(reviewedHead) {
  const localCommit = () => hammerLocalGit(['--no-replace-objects', 'rev-parse', '--verify', '--quiet', `${reviewedHead}^{commit}`],
    { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  const missingCommit = error => error.status === 1 && !error.signal && !error.killed && !error.code;
  const annotate = error => {
    error.message = `reviewed commit ${reviewedHead} unavailable for remediation scope: ${error.message}`;
    return error;
  };
  try { localCommit(); }
  catch (error) {
    if (!missingCommit(error)) throw error;
    try {
      await fetchScopeCommit(reviewedHead);
    } catch (error) {
      // Keep transport failure classification and its redacted diagnostics.
      throw annotate(error);
    }
    try { localCommit(); }
    catch (error) { throw missingCommit(error) ? annotate(error) : error; }
  }
}

function isAncestor(ancestor, head) {
  try { git('merge-base', '--is-ancestor', ancestor, head); return true; }
  catch (error) {
    if (error.status !== 1 || error.signal || error.killed) throw error;
    return false;
  }
}

export async function readHammerSource(repo, prNumber) {
  if (!hammerTokenSession({ hammerToken: true }).managed) throw refusal('hammer publication credential unavailable');
  const live = JSON.parse(await hammerGhCall(['api', `repos/${repo}/pulls/${prNumber}`]));
  const { ref: branch, sha: previousHead } = live.head ?? {};
  if (!sha(previousHead) || typeof branch !== 'string' || !branch) throw refusal('PR source branch or head unavailable');
  git('check-ref-format', `refs/heads/${branch}`);
  const sourceRepo = live.head?.repo?.full_name;
  return { repo, prNumber, branch, previousHead, baseRef: live.base?.ref, baseSha: live.base?.sha,
    sameRepository: typeof sourceRepo === 'string' && sourceRepo.toLowerCase() === repo.toLowerCase() };
}

export async function checkHammerRemediationScope({ repo, prNumber, baseSha, baseRef, previousHead }, candidate) {
  const originalHead = process.env.HAM_REVIEWED_SHA || previousHead;
  if (!sha(originalHead)) throw refusal('reviewed source head unavailable for remediation scope');
  let base = baseSha;
  if (typeof baseRef === 'string' && baseRef) {
    const ref = `refs/heads/${baseRef}`;
    git('check-ref-format', ref);
    const remote = (await hammerNetworkCall('git', ['ls-remote', '--exit-code', 'origin', ref])).toString().trim();
    const [head, resolvedRef, extra] = remote.split(/\s+/u);
    if (!sha(head) || resolvedRef !== ref || extra !== undefined) throw refusal('PR base unavailable for remediation scope');
    base = head;
    await fetchScopeCommit(base);
  } else {
    if (!sha(base)) throw refusal('PR base unavailable for remediation scope');
    try { git('cat-file', '-e', `${base}^{commit}`); }
    catch { await fetchScopeCommit(base); }
  }
  await ensureReviewedScopeCommit(originalHead);
  const scopeBaseline = readRemediationScopeBaseline({ repo, prNumber, headSha: originalHead, rootDir: process.env.HAM_ROOT_DIR });
  const localGit = (args, overlay) => hammerLocalGit(['--no-replace-objects', ...args],
    { env: { ...process.env, ...overlay } }).toString();
  const readReviews = async () => {
    const pages = JSON.parse(await hammerGhCall(['api', '--paginate', '--slurp',
      `repos/${repo}/pulls/${prNumber}/reviews?per_page=100`]));
    if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw refusal('review evidence unavailable for remediation scope');
    const reviews = pages.flat();
    const applicable = await latestAuthoritativeReviewInAncestry(reviews, originalHead, async (from, to) => {
      return JSON.parse(await hammerGhCall(['api', `repos/${repo}/compare/${from}...${to}`]));
    });
    return [reviews, applicable?.commit_id];
  };
  let reviews;
  const readFindingPaths = async select => {
    const [rows, reviewedHead] = await (reviews ??= readReviews());
    return reviewedHead ? latestReviewerFindingPaths(rows, reviewedHead, select) : [];
  };
  const observe = candidate => observeRemediationScope({ git: localGit,
    base, originalHead, previous: previousHead, candidate, ...scopeBaseline,
    readFindingPaths: () => readFindingPaths(),
    readGitHubFindingPaths: blockingOnly => readFindingPaths(body => githubFindingPaths(body, blockingOnly)),
    readFailedChecks: async paths => {
      const signal = AbortSignal.timeout(15_000);
      const call = async args => (await execGhWithRetry({ args, signal, hammerToken: true,
        timeoutMs: 8_000 })).stdout;
      return withGitHubBudgetScope({ urgent: false }, () => readRequiredScopeEvidence({
        repo, baseRef, heads: [previousHead, candidate], paths,
        read: async path => JSON.parse(await call(['api', path])),
        pages: (path, key) => scopeEvidencePages(call, path, key),
      }));
    },
  });
  return scopePublicationCandidate({ git: localGit, base, previous: previousHead, candidate, observe });
}

// Re-read the local evidence at the write boundary. A stopped runner can
// leave a failed check in its receipt after the initial publication decision.
export function assertHammerSourceValidation(localHead, previousHead,
  { repo = process.env.HAM_REPO, prNumber = process.env.HAM_PR_NUMBER } = {}) {
  const runDir = process.env.HAM_RUN_DIR;
  const validation = readUnknownValidationReceipt(runDir, localHead);
  if (!validation) return;
  let evidence;
  try { evidence = readDeferredValidationChecks(runDir, localHead, validation); }
  catch { if (!validation.localFailureObserved) throw refusal('local validation evidence is unreadable'); }
  if (validation.localFailureObserved || evidence?.checks.some(validationCheckFailed)) {
    reportHammerEarlyFailure('validation-failed', { headSha: previousHead,
      env: { ...process.env, HAM_HELPER_FAILURE_FILE: undefined },
      validationFailure: validationFailureEvidence(evidence, validation.failure) });
    // REDRIVECANDIDATE-01: the redriven hammer starts from this unpublished candidate.
    const kept = saveHammerCandidate({ git: args => git(...args), previousHead, localHead, repo, prNumber,
      rootDir: process.env.HAM_ROOT_DIR });
    if (!kept.saved) process.stderr.write(`HAM candidate not saved (${kept.reason}); the next hammer starts from the live PR head\n`);
    throw refusal('local validation failed', 'validation-failed');
  }
  if (validation.unreadable || !evidence) throw refusal('local validation evidence is unreadable');
  const decision = unknownDefersToCi({ ...validation, checks: evidence.checks,
    cleanCheckout: hasUnknownValidationCheckoutEvidence(validation), forPublication: true });
  if (validation.validation !== 'unknown' || (validation.publishable ?? validation.ciAuthoritative) !== true
    || !decision.publishable) throw refusal('local validation evidence does not permit publication');
}

export async function inspectHammerSource({ branch, previousHead, baseRef, localHead }) {
  if (!sha(localHead) || git('rev-parse', '--verify', 'HEAD^{commit}') !== localHead || git('status', '--porcelain')) {
    throw refusal('local publication head is unavailable, changed or dirty');
  }
  const expectedRebase = process.env.HAM_CLOSE_REBASE_HEAD;
  if (expectedRebase && localHead !== expectedRebase) {
    throw movedPublicationHead('conflict repair head changed before publication');
  }
  if (localHead === previousHead) return 'unchanged';
  const conflict = conflictPublishBinding(process.env.HAM_RUN_DIR, () => localHead);
  if (expectedRebase && !conflict) throw refusal('conflict repair publication binding unavailable');
  if (conflict && (conflict.branch !== branch || conflict.source !== previousHead)) {
    throw movedPublicationHead('PR head or branch moved after conflict repair captured its source');
  }
  await hammerNetworkCall('git', ['fetch', '--no-recurse-submodules', 'origin', previousHead]);
  if (git('rev-parse', '--is-shallow-repository') !== 'false') throw refusal('publication ancestry is incomplete');
  if (isAncestor(localHead, previousHead)) {
    throw movedPublicationHead('PR head descends from the local candidate; preserve the remote commits');
  }
  if (conflict) return 'rewrite';
  if (isAncestor(previousHead, localHead)) return 'fast-forward';
  if (!sha(process.env.HAM_BASE_HEAD)) {
    throw refusal('captured publication source unavailable');
  }
  if (previousHead !== process.env.HAM_BASE_HEAD) {
    throw movedPublicationHead('divergent PR head differs from the captured publication source');
  }
  if (typeof baseRef === 'string' && baseRef) {
    const base = `refs/heads/${baseRef}`;
    git('check-ref-format', base);
    // REST base.sha may predate later main commits. Bind replay to the base
    // branch we actually fetched, without trusting a mutable tracking ref.
    await hammerNetworkCall('git', ['fetch', '--no-tags', '--no-recurse-submodules', 'origin', base]);
    const baseHead = git('rev-parse', '--verify', 'FETCH_HEAD^{commit}');
    const replayBase = git('merge-base', baseHead, localHead);
    if (await proveRebaseResult({ oldHead: previousHead, head: localHead, base: replayBase, git: args => git(...args) })) {
      return 'rewrite';
    }
  }
  throw refusal('local rewrite lacks source-bound rebase proof', REWRITE_REQUIRES_NATIVE_PUBLICATION);
}
