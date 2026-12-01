import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from './kernel/review-findings.mjs';
import { amaReviewerFamilyForLogin } from './ama/reviewer-authority.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
import { withGitHubBudgetScope } from './rate-limit-throttle.mjs';
import { readRequiredScopeEvidence, scopeEvidencePages } from './remediation-scope-ci.mjs';
import { isScopeTestPath, normalizeScopePath as normalize, plausibleScopePath as plausibleProsePath,
  safeScopePath, scopePathTokens } from './remediation-scope-paths.mjs';

export const REMEDIATION_SCOPE_EXCEEDED = 'remediation-scope-exceeded';
export const REMEDIATION_SCOPE_UNPROVEN = 'remediation-scope-unproven';

const scopeUnproven = (reason, cause) => Object.assign(new Error(reason, { cause }), { code: REMEDIATION_SCOPE_UNPROVEN });

const paths = output => output.split('\0').filter(Boolean);
const diff = (git, before, after) => git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', before, after]);
const checkAdmission = item => typeof item?.path === 'string' && isScopeTestPath(item.path)
  && item.source === 'ci' && typeof item.check === 'string' && item.check.trim()
  && ['output', 'failure location'].includes(item.via);

export function findingNamedPaths(body) {
  const findings = [...(parseBlockingFindingsSection(body) ?? []), ...(parseNonBlockingFindingsSection(body) ?? [])];
  const structured = findings.flatMap(({ file, problem, recommendedFix }) => {
    const explicit = [...String(file ?? '').matchAll(/`([^`\r\n]+)`|([^`,;\r\n]+)/gu)]
      .flatMap(([, quoted, unquoted]) => quoted !== undefined ? [normalize(quoted)]
        : unquoted.split(/\s+and\s+/iu).map(normalize).filter(plausibleProsePath));
    const proposed = [...`${problem ?? ''}\n${recommendedFix ?? ''}`.matchAll(/`([^`\s]+)`/gu)]
      .map(([, token]) => normalize(token)).filter(plausibleProsePath);
    // The shipped spec-drift template names the governing doc without backticks.
    const specDrift = [...String(problem ?? '').matchAll(/Contract changed without spec update\. The diff modifies .+? in \S+, but (\S+) was not touched\./gu)]
      .map(([, token]) => normalize(token)).filter(plausibleProsePath);
    return [...explicit, ...proposed, ...specDrift].filter(safeScopePath);
  });
  const prose = scopePathTokens(body).map(normalize).filter(plausibleProsePath);
  const excluded = new Set();
  const sentences = String(body ?? '').split(/[.!?](?=\s|$)|[;\r\n]/u);
  for (const sentence of sentences) {
    const instruction = /\b(?:do not|don['’]t|must not|never)\s+(?:modify|edit|change|touch|update|remove|delete|rename)\b(.*)|\bleave\b(.+?)\bunchanged\b/iu.exec(sentence);
    if (!instruction) continue;
    for (const path of scopePathTokens(instruction[1] ?? instruction[2]).map(normalize)) excluded.add(path);
  }
  return [...new Set([...structured, ...prose])].filter(path => !excluded.has(path));
}

// REST and GraphQL both provide reviews in submission order. A dismissal
// supersedes the older body from its family without granting any paths.
export function latestReviewerFindingPaths(reviews, reviewedHead) {
  const latestByFamily = new Map();
  for (const review of reviews) {
    const family = amaReviewerFamilyForLogin(review?.user?.login ?? review?.author?.login);
    if (family && (review.commit_id ?? review.commit?.oid) === reviewedHead
      && ['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      latestByFamily.set(family, review);
    }
  }
  return [...latestByFamily.values()].filter(review => review.state !== 'DISMISSED')
    .flatMap(review => findingNamedPaths(review.body));
}

// Use the job's captured review, never a path list from the remediation reply.
export function readRemediationJobFindingPaths({ rootDir, jobId, repo, prNumber, previousHead }) {
  if (!/^[a-zA-Z0-9_.-]+$/u.test(jobId ?? '')) throw scopeUnproven('Finding evidence has no valid remediation job ID');
  let job;
  try { job = JSON.parse(readFileSync(join(rootDir, 'data', 'follow-up-jobs', 'in-progress', `${jobId}.json`), 'utf8')); }
  catch (error) {
    const reason = error.code === 'ENOENT' ? 'In-progress remediation job is missing'
      : error instanceof SyntaxError ? 'In-progress remediation job is malformed'
        : `In-progress remediation job is unreadable${/^E[A-Z0-9]+$/u.test(error.code ?? '') ? ` (${error.code})` : ''}`;
    throw scopeUnproven(reason, error);
  }
  if (job?.jobId !== jobId || job.status !== 'in_progress' || job.repo !== repo
    || Number(job.prNumber) !== Number(prNumber) || typeof job.revisionRef !== 'string'
    || job.revisionRef.toLowerCase() !== previousHead?.toLowerCase()
    || typeof job.reviewBody !== 'string' || !job.reviewBody.trim()) {
    throw scopeUnproven('In-progress job does not supply matching review evidence');
  }
  return findingNamedPaths(job.reviewBody);
}

const generatedPairs = new Map([
  ['docs/data-model/catalog.json', /^docs\/data-model\/catalog\.d\//u],
  ['docs/architecture/STATE-MACHINES.md', /(?:^|\/)state-machines\.json$/u],
  ['docs/INDEX.md', /^docs\/(?!INDEX\.md$)/u],
  ['projects/INDEX.md', /^projects\/(?!INDEX\.md$)/u],
]);

export async function validateRemediationScope({ git, base, originalHead, previous = originalHead, candidate,
  originalPaths, candidatePaths, readFindingPaths = () => [], readFailedChecks = () => [] }) {
  if (previous === candidate) return [];
  const bases = new Map();
  const baseAt = head => {
    if (!bases.has(head)) bases.set(head, Promise.resolve(git(['merge-base', base, head])).then(output => output.trim()));
    return bases.get(head);
  };
  const prPathsAt = async head => paths(await diff(git, await baseAt(head), head));
  const allowed = new Set(originalPaths ?? await prPathsAt(originalHead));
  const previousPaths = previous === originalHead ? allowed : new Set(await prPathsAt(previous));
  const prPaths = new Set([...previousPaths, ...(candidatePaths ?? await prPathsAt(candidate))]);
  // Endpoints alone miss paths edited and restored in the outgoing history.
  const changedPaths = new Set(paths(await diff(git, previous, candidate)).filter(path => prPaths.has(path)));
  const outgoingPaths = new Set(paths(await git(['log', '--right-only', '--cherry-pick', '--diff-merges=combined',
    '--format=', '--name-only', '--no-renames', '-z', `${previous}...${candidate}`, '--not', base])));
  // Whole-commit patch IDs can change when a rebase shifts surrounding lines.
  // Omit a transient path only when its ordered edits match the prior history.
  const transientPatch = async (range, path) => (await git(['--literal-pathspecs', 'log', '--full-history',
    '--reverse', '--format=', '--patch', '--unified=0', '--full-index', '--no-color', '--no-renames',
    '--no-ext-diff', '--no-textconv', '--diff-merges=combined', range, '--', path]))
    // Binary summaries need their blob identities; text edits can shift on rebase.
    .replace(/^index [a-f0-9]+\.\.[a-f0-9]+(?: \d+)?\n(?!Binary files )/gmu, '')
    .replace(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@.*$/gmu, '@@ -$1 +$2 @@');
  for (const path of outgoingPaths) {
    if (!prPaths.has(path)) {
      const oldPatch = await transientPatch(`${await baseAt(previous)}..${previous}`, path);
      if (oldPatch && oldPatch === await transientPatch(`${await baseAt(candidate)}..${candidate}`, path)) continue;
    }
    changedPaths.add(path);
  }
  const changed = [...changedPaths].sort();
  const outsideDiff = changed.filter(path => !allowed.has(path));
  if (!outsideDiff.length) return [];
  const tree = (ref, path) => git(['ls-tree', ref, '--', `:(literal)${path}`]);
  const regular = async (ref, path) => /^100644 blob /u.test(await tree(ref, path));
  const pairedFragment = async (path, head) => {
    const fragment = /^((?:.+\/)?changes)\/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\.md$/u.exec(path);
    return fragment && fragment[1] !== 'src/changes' && /^040000 tree /u.test(await tree(base, fragment[1]))
      && !await tree(originalHead, path) && !await tree(base, path) && await regular(head, path);
  };
  for (const path of outsideDiff) {
    if (await pairedFragment(path, candidate)) allowed.add(path);
  }
  const generated = async path => {
    const source = generatedPairs.get(path);
    if (!source || !await regular(base, path) || !await regular(candidate, path)) return false;
    if (changed.some(input => allowed.has(input) && source.test(input))) return true;
    if (previous !== originalHead && previousPaths.has(path)) {
      for (const input of previousPaths) {
        if (source.test(input) && (allowed.has(input) || await pairedFragment(input, previous))) return true;
      }
    }
    return false;
  };
  const unresolved = [];
  for (const path of outsideDiff) {
    if (!allowed.has(path) && !await generated(path)) unresolved.push(path);
  }
  if (!unresolved.length) return [];
  const reviewPaths = new Set((await readFindingPaths()).filter(safeScopePath));
  const admissions = unresolved.filter(path => reviewPaths.has(path)).map(path => ({ path, source: 'review' }));
  for (const path of reviewPaths) allowed.add(path);
  const outsideReview = [];
  for (const path of unresolved) {
    if (!allowed.has(path) && !await generated(path)) outsideReview.push(path);
  }
  const testPaths = outsideReview.filter(isScopeTestPath);
  const existingTests = [];
  for (const path of testPaths) {
    if (/^100(?:644|755) blob /u.test(await tree(base, path))) existingTests.push(path);
  }
  if (existingTests.length) {
    let evidence;
    try { evidence = (await readFailedChecks(existingTests)).filter(checkAdmission); }
    catch (error) { throw scopeUnproven('Required CI evidence unavailable for remediation scope', error); }
    for (const path of existingTests) {
      const match = evidence.find(item => item.path === path);
      if (!match) continue;
      allowed.add(path);
      admissions.push(match);
    }
  }
  const followUps = outsideReview.filter(path => !allowed.has(path));
  if (followUps.length) {
    throw Object.assign(new Error(`Out-of-scope remediation paths: ${followUps.map(path => JSON.stringify(path)).join(', ')}`),
      { code: REMEDIATION_SCOPE_EXCEEDED, followUps });
  }
  return admissions.sort((a, b) => a.path.localeCompare(b.path));
}

export function formatScopeAdmissions(admissions = []) {
  if (!Array.isArray(admissions)) return [];
  const escape = value => value.replace(/[\\`*_{}[\]()#+!<>@|]/gu, '\\$&').replace(/\s+/gu, ' ');
  return admissions.filter(item => item?.source === 'review'
    ? typeof item.path === 'string' && safeScopePath(item.path) : checkAdmission(item))
    .map(({ path, source, check, via }) => {
      const reason = source === 'review' ? 'cited in the final review'
        : `required CI check ${escape(check)} named it in its ${via}`;
      return `- ${escape(path)} — ${reason}`;
    });
}

// The worker-owned sidecar is only a notification. Recompute every public
// claim from the captured review and exact published GitHub objects.
export async function readScopeDisclosure(replyPath, job, headSha, { call: suppliedCall } = {}) {
  if (!replyPath || !/^[a-f0-9]{40}$/iu.test(headSha ?? '')
    || !/^[a-f0-9]{40}$/iu.test(job.revisionRef ?? '')) return [];
  let fd;
  try {
    fd = openSync(`${replyPath}.scope-admissions.json`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return [];
    const evidence = JSON.parse(readFileSync(fd, 'utf8'));
    if (evidence.jobId !== job.jobId || evidence.repo !== job.repo || evidence.prNumber !== Number(job.prNumber)
      || typeof evidence.previousHead !== 'string' || evidence.previousHead.toLowerCase() !== job.revisionRef.toLowerCase()
      || typeof evidence.headSha !== 'string' || evidence.headSha.toLowerCase() !== headSha.toLowerCase()) return [];
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
  const signal = AbortSignal.timeout(15_000);
  const call = suppliedCall ?? (async args => (await execGhWithRetry({ args, signal, retries: 0,
    timeoutMs: 8_000 })).stdout);
  const read = async path => JSON.parse(await call(['api', path]));
  const previous = job.revisionRef.toLowerCase();
  const published = headSha.toLowerCase();
  try {
    return await withGitHubBudgetScope({ urgent: false }, async () => {
      const pr = await read(`repos/${job.repo}/pulls/${job.prNumber}`);
      if (pr.head?.sha !== published || !/^[a-f0-9]{40}$/u.test(pr.base?.sha ?? '') || !pr.base?.ref) return [];
      const comparePaths = async (from, to) => {
        const comparison = await read(`repos/${job.repo}/compare/${from}...${to}`);
        // Both endpoints are immutable SHAs. GitHub caps the file inventory
        // independently of the commit list, which can also be truncated.
        if (comparison.base_commit?.sha !== from || !/^[a-f0-9]{40}$/u.test(comparison.merge_base_commit?.sha ?? '')
          || !Array.isArray(comparison.files) || comparison.files.length >= 300
          || comparison.files.some(file => typeof file.filename !== 'string')) throw new Error('incomplete scope comparison');
        return comparison.files.map(file => file.filename);
      };
      const original = new Set(await comparePaths(pr.base.sha, previous));
      const changed = (await comparePaths(previous, published)).filter(path => !original.has(path) && safeScopePath(path));
      const cited = new Set(findingNamedPaths(job.reviewBody));
      const admissions = changed.filter(path => cited.has(path)).map(path => ({ path, source: 'review' }));
      const tests = changed.filter(path => !cited.has(path) && isScopeTestPath(path));
      if (tests.length) {
        const contents = await read(`repos/${job.repo}/git/trees/${pr.base.sha}?recursive=1`);
        if (contents.truncated !== false || !Array.isArray(contents.tree)) throw new Error('incomplete base tree');
        const baseFiles = new Set(contents.tree.filter(entry => entry.type === 'blob' && /^100(?:644|755)$/u.test(entry.mode))
          .map(entry => entry.path));
        admissions.push(...await readRequiredScopeEvidence({
          repo: job.repo, baseRef: pr.base.ref, heads: [previous, published], paths: tests.filter(path => baseFiles.has(path)), read,
          pages: (path, key) => scopeEvidencePages(call, path, key),
        }));
      }
      return formatScopeAdmissions(admissions.sort((a, b) => a.path.localeCompare(b.path)));
    });
  } catch {
    console.error('remediation scope: daemon disclosure evidence unavailable; no scope admissions disclosed.');
    return [];
  }
}
