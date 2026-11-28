import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from './kernel/review-findings.mjs';

export const REMEDIATION_SCOPE_EXCEEDED = 'remediation-scope-exceeded';

const paths = output => output.split('\0').filter(Boolean);
const diff = (git, before, after) => git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', before, after]);

export function findingNamedPaths(body) {
  const findings = [...(parseBlockingFindingsSection(body) ?? []), ...(parseNonBlockingFindingsSection(body) ?? [])];
  return findings.flatMap(({ file, recommendedFix }) => {
    const cited = String(file ?? '').trim();
    const explicit = cited.startsWith('`') ? [...cited.matchAll(/`([^`\r\n]+)`/gu)].map(match => match[1]) : [cited];
    const proposed = [...String(recommendedFix ?? '').matchAll(/`([^`\s]+\.[^`\s/]+)`/gu)].map(match => match[1]);
    return [...explicit, ...proposed].map(path => path.replace(/:\d+(?:[-–]\d+)?$/u, '').replace(/^\.\//u, ''))
      .filter(path => path && !/[\r\n\0]/u.test(path) && path.split('/').every(part => !['', '.', '..'].includes(part)));
  });
}

// Use the job's captured review, never a path list from the remediation reply.
export function readRemediationJobFindingPaths({ rootDir, jobId, repo, prNumber, previousHead }) {
  if (!/^[a-zA-Z0-9_.-]+$/u.test(jobId ?? '')) return [];
  let job;
  try { job = JSON.parse(readFileSync(join(rootDir, 'data', 'follow-up-jobs', 'in-progress', `${jobId}.json`), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (job.jobId !== jobId || job.status !== 'in_progress' || job.repo !== repo
    || Number(job.prNumber) !== Number(prNumber) || job.revisionRef?.toLowerCase() !== previousHead?.toLowerCase()) return [];
  return findingNamedPaths(job.reviewBody);
}

const generatedPairs = new Map([
  ['docs/data-model/catalog.json', /^docs\/data-model\/catalog\.d\//u],
  ['docs/architecture/STATE-MACHINES.md', /(?:^|\/)state-machines\.json$/u],
  ['docs/INDEX.md', /^docs\/(?!INDEX\.md$)/u],
  ['projects/INDEX.md', /^projects\/(?!INDEX\.md$)/u],
]);

export async function validateRemediationScope({ git, base, originalHead, previous = originalHead, candidate,
  originalPaths, candidatePaths, readFindingPaths = () => [] }) {
  if (previous === candidate) return;
  const prPathsAt = async head => paths(await diff(git, (await git(['merge-base', base, head])).trim(), head));
  const allowed = new Set(originalPaths ?? await prPathsAt(originalHead));
  const prPaths = new Set([...(previous === originalHead ? allowed : await prPathsAt(previous)),
    ...(candidatePaths ?? await prPathsAt(candidate))]);
  // Compare endpoints as well as outgoing commits. The endpoint comparison
  // includes deletions and merge resolutions and ignores inherited base changes.
  const changed = [...new Set([
    ...paths(await diff(git, previous, candidate)).filter(path => prPaths.has(path)),
    ...paths(await git(['log', '--right-only', '--cherry-pick', '--diff-merges=combined',
      '--format=', '--name-only', '--no-renames', '-z', `${previous}...${candidate}`, '--not', base])),
  ])].sort();
  const outsideDiff = changed.filter(path => !allowed.has(path));
  if (!outsideDiff.length) return;
  const tree = (ref, path) => git(['ls-tree', ref, '--', `:(literal)${path}`]);
  const regular = async (ref, path) => /^100644 blob /u.test(await tree(ref, path));
  for (const path of outsideDiff) {
    const fragment = /^((?:.+\/)?changes)\/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\.md$/u.exec(path);
    if (fragment && fragment[1] !== 'src/changes' && /^040000 tree /u.test(await tree(base, fragment[1]))
      && !await tree(previous, path) && await regular(candidate, path)) allowed.add(path);
  }
  const generated = async path => {
    const source = generatedPairs.get(path);
    return source && changed.some(input => allowed.has(input) && source.test(input))
      && await regular(base, path) && await regular(candidate, path);
  };
  const unresolved = [];
  for (const path of outsideDiff) {
    if (!allowed.has(path) && !await generated(path)) unresolved.push(path);
  }
  if (!unresolved.length) return;
  for (const path of await readFindingPaths()) allowed.add(path);
  const followUps = [];
  for (const path of unresolved) {
    if (!allowed.has(path) && !await generated(path)) followUps.push(path);
  }
  if (followUps.length) {
    throw Object.assign(new Error(`Out-of-scope remediation paths: ${followUps.map(path => JSON.stringify(path)).join(', ')}`),
      { code: REMEDIATION_SCOPE_EXCEEDED, followUps });
  }
}
