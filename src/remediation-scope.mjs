import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from './kernel/review-findings.mjs';
import { amaReviewerFamilyForLogin } from './ama/reviewer-authority.mjs';

export const REMEDIATION_SCOPE_EXCEEDED = 'remediation-scope-exceeded';
export const REMEDIATION_SCOPE_UNPROVEN = 'remediation-scope-unproven';
export const REMEDIATION_SCOPE_OBSERVED = 'remediation-scope-observed';
const ROOT = fileURLToPath(new URL('../', import.meta.url));

export const remediationScopeStateDir = (env, rootDir = ROOT) =>
  env.ADVERSARIAL_REVIEW_STATE_DIR?.trim() || join(rootDir, 'data');

export function remediationScopeEnforced(env = process.env) {
  let policy;
  try {
    policy = JSON.parse(readFileSync(join(remediationScopeStateDir(env, env.HAM_ROOT_DIR), 'remediation-scope.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw scopeUnproven('Cannot read the remediation scope policy', error);
  }
  if (typeof policy?.enforced !== 'boolean' || Object.keys(policy).length !== 1) {
    throw scopeUnproven('Remediation scope policy must contain a single boolean enforced field');
  }
  return policy.enforced;
}

const scopeUnproven = (reason, cause) => Object.assign(new Error(reason, { cause }), { code: REMEDIATION_SCOPE_UNPROVEN });

const paths = output => output.split('\0').filter(Boolean);
const diff = (git, before, after) => git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', before, after]);

export function findingNamedPaths(body) {
  const findings = [...(parseBlockingFindingsSection(body) ?? []), ...(parseNonBlockingFindingsSection(body) ?? [])];
  const normalize = path => path.trim().replace(/:\d+(?:[-–]\d+)?$/u, '').replace(/^\.\//u, '');
  const plausibleProsePath = path => /^[\w.@+-]+(?:\/[\w.@+-]+)+$/u.test(path)
    || /^[\w.+-]+\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|bash|fish|ps1|sql|vue|svelte|css|scss|html|svg|md|mdx|rst|txt|jsonc?|ya?ml|toml|ini|xml|csv|lock)$/iu.test(path);
  return findings.flatMap(({ file, problem, recommendedFix }) => {
    const explicit = [...String(file ?? '').matchAll(/`([^`\r\n]+)`|([^`,;\r\n]+)/gu)]
      .flatMap(([, quoted, unquoted]) => quoted !== undefined ? [normalize(quoted)]
        : unquoted.split(/\s+and\s+/iu).map(normalize).filter(plausibleProsePath));
    const proposed = [...`${problem ?? ''}\n${recommendedFix ?? ''}`.matchAll(/`([^`\s]+)`/gu)]
      .map(([, token]) => normalize(token)).filter(plausibleProsePath);
    // The shipped spec-drift template names the governing doc without backticks.
    const specDrift = [...String(problem ?? '').matchAll(/Contract changed without spec update\. The diff modifies .+? in \S+, but (\S+) was not touched\./gu)]
      .map(([, token]) => normalize(token)).filter(plausibleProsePath);
    return [...explicit, ...proposed, ...specDrift].filter(path => path && !/^\.github\//iu.test(path)
      && !/[\r\n\0]/u.test(path) && path.split('/').every(part => !['', '.', '..'].includes(part)));
  });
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

const stateMachineIndex = 'docs/architecture/STATE-MACHINES.md';
export const declarationRefreshScope = 'An existing `state-machines.json` may be refreshed when its base names an in-scope producer still changed in the PR.\nThe publisher can also admit the existing paired index at `' + stateMachineIndex + '`.';

const generatedPairs = new Map([
  ['docs/data-model/catalog.json', /^docs\/data-model\/catalog\.d\//u],
  [stateMachineIndex, /(?:^|\/)state-machines\.json$/u],
  ['docs/INDEX.md', /^docs\/(?!INDEX\.md$)/u],
  ['projects/INDEX.md', /^projects\/(?!INDEX\.md$)/u],
]);

async function readDeclaration(git, ref, path) {
  let blob;
  try {
    blob = await git(['cat-file', 'blob', `${ref}:${path}`]);
  } catch (error) {
    throw scopeUnproven(`Cannot read state-machine declaration ${path} at ${ref}`, error);
  }
  try {
    return JSON.parse(blob);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

function declarationProducers(declaration, path, directory) {
  const producers = new Set();
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) return producers;
  const addProducer = source => {
    if (typeof source === 'string' && source.includes('/')
      && !source.includes('\\') && source.split('/').every(part => part && part !== '.' && part !== '..')) {
      producers.add(source);
    }
  };
  const machines = [...Object.values(declaration), ...(Array.isArray(declaration.objects) ? declaration.objects : [])];
  for (const machine of machines) {
    if (!machine || typeof machine !== 'object' || Array.isArray(machine)) continue;
    if (typeof machine.source === 'string' && machine.source.startsWith(directory)) addProducer(machine.source);
    addProducer(machine.codeSource);
    if (Array.isArray(machine.codeSources)) {
      for (const source of machine.codeSources) addProducer(source);
    }
    if (Array.isArray(machine.transitions)) {
      for (const transition of machine.transitions) addProducer(transition?.codeSource);
    }
  }
  producers.delete(path);
  return producers;
}

async function generatedSiblingEvidence(path, { changed, inScope, regular, base, candidate }) {
  const directory = posix.dirname(path);
  // Trust the repository's directory naming convention, including executable
  // outputs; no generator manifest or generated-content marker is required.
  if (posix.basename(directory) !== 'generated') return;
  if (!await regular(base, path) || !await regular(candidate, path)) return;
  for (const input of changed) {
    if (input !== path && inScope(input) && posix.dirname(input) === directory && await regular(candidate, input)) {
      return input;
    }
  }
}

export async function validateRemediationScope({ git, base, originalHead, previous = originalHead, candidate,
  originalPaths, candidatePaths, previouslyObservedPaths = [], readFindingPaths = () => [], enforce = true }) {
  if (previous === candidate && enforce) return;
  const bases = new Map();
  const baseAt = head => {
    if (!bases.has(head)) bases.set(head, Promise.resolve(git(['merge-base', base, head])).then(output => output.trim()));
    return bases.get(head);
  };
  const prPathsAt = async head => paths(await diff(git, await baseAt(head), head));
  const observed = new Set(previouslyObservedPaths);
  const originalDiff = originalPaths ?? await prPathsAt(originalHead);
  const original = originalDiff.filter(path => !observed.has(path));
  const observation = { event: REMEDIATION_SCOPE_OBSERVED, outsideDiff: [], admissions: [], originalPaths: original };
  if (previous === candidate) return observation;
  const allowed = new Set(original);
  const previousPaths = new Set(previous === originalHead ? originalDiff : await prPathsAt(previous));
  const candidatePrPaths = new Set(candidatePaths ?? await prPathsAt(candidate));
  const prPaths = new Set([...previousPaths, ...candidatePrPaths]);
  // Endpoints alone miss paths edited and restored in the outgoing history.
  const netChangedPaths = new Set(paths(await diff(git, previous, candidate)));
  const changedPaths = new Set([...netChangedPaths].filter(path => prPaths.has(path)));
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
  // Historical edits remain subject to scope checks, but edits restored at the
  // tip cannot justify sibling outputs or state-machine declarations.
  const evidenceChanges = changed.filter(path => netChangedPaths.has(path));
  // A mode change must also check observed paths that remain in the PR tree.
  const carriedPaths = enforce ? [...observed].filter(path => candidatePrPaths.has(path)) : [];
  const scopePaths = new Set([...changed, ...carriedPaths]);
  const outsideDiff = [...scopePaths].filter(path => !allowed.has(path)).sort();
  if (!outsideDiff.length) return enforce ? undefined : observation;
  const refuse = followUps => Object.assign(
    new Error(`Out-of-scope remediation paths: ${followUps.map(path => JSON.stringify(path)).join(', ')}`),
    { code: REMEDIATION_SCOPE_EXCEEDED, followUps });
  const protectedPaths = outsideDiff.filter(path =>
    /^(?:\.github\/|\.githooks\/|scripts\/|package(?:-lock)?\.json$|\.gitleaks\.toml$|test\/run-tests\.mjs$)/iu.test(path));
  if (!enforce && protectedPaths.length) throw refuse(protectedPaths);
  const tree = (ref, path) => git(['ls-tree', ref, '--', `:(literal)${path}`]);
  const regular = async (ref, path) => /^100(?:644|755) blob /u.test(await tree(ref, path));
  const pairedFragment = async (path, head) => {
    const fragment = /^((?:.+\/)?changes)\/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\.md$/u.exec(path);
    return fragment && fragment[1] !== 'src/changes' && /^040000 tree /u.test(await tree(base, fragment[1]))
      && !await tree(originalHead, path) && !await tree(base, path) && await regular(head, path);
  };
  const admissions = new Map();
  const admit = (path, kind, evidencePath) => admissions.set(path, { path, kind, evidencePath });
  const inScope = path => allowed.has(path) || admissions.has(path);
  for (const path of outsideDiff) {
    if (await pairedFragment(path, candidate)) {
      allowed.add(path);
      admit(path, 'paired-fragment', path.slice(0, path.lastIndexOf('/')));
    }
  }
  const declarations = new Map();
  for (const path of outsideDiff) {
    if (!/(?:^|\/)state-machines\.json$/u.test(path)) continue;
    declarations.set(path, null);
    if (await regular(base, path) && await regular(candidate, path)
      && await readDeclaration(git, candidate, path) !== undefined) {
      const directory = path.slice(0, path.lastIndexOf('/') + 1);
      declarations.set(path, { directory });
    }
  }
  const generated = async (path, declarationAdmissions = admissions) => {
    const source = generatedPairs.get(path);
    if (!source || !await regular(base, path) || !await regular(candidate, path)) return;
    const input = changed.find(input => source.test(input) && (allowed.has(input)
      || (path === stateMachineIndex && declarationAdmissions.get(input)?.kind === 'state-machine-declaration')));
    if (input) return input;
    if (previous !== originalHead && previousPaths.has(path)) {
      for (const input of previousPaths) {
        if (source.test(input) && (allowed.has(input) || await pairedFragment(input, previous))) return input;
      }
    }
  };
  const prBackedAdmissions = new Map();
  const admitCompanions = async () => {
    // An admission can supply evidence for a later pass, regardless of sort order.
    let previousSize;
    do {
      previousSize = admissions.size;
      for (const path of outsideDiff) {
        if (inScope(path)) continue;
        const declaration = declarations.get(path);
        if (declaration === null) continue;
        const evidencePath = declaration ? evidenceChanges.find(input => input !== path && input.startsWith(declaration.directory)
            // Root declarations need direct PR/finding evidence, not a companion
            // that this validator admitted (fragments and generated indexes).
            && (declaration.directory === '' ? allowed.has(input) && !admissions.has(input)
              : inScope(input))) : await generated(path);
        if (evidencePath) {
          admit(path, declaration ? 'state-machine-declaration' : 'generated', evidencePath);
          continue;
        }
        const sibling = await generatedSiblingEvidence(path, { changed: evidenceChanges, inScope, regular, base, candidate });
        if (sibling) admit(path, 'generated-sibling', sibling);
      }
    } while (admissions.size > previousSize);
    // PR producer evidence extends scope only to the declaration and its paired index.
    prBackedAdmissions.clear();
    for (const [path, declaration] of declarations) {
      if (!declaration || inScope(path)) continue;
      // Ordinary directory evidence needs no producer proof from the base blob.
      declaration.prProducers ??= [...declarationProducers(await readDeclaration(git, base, path), path, declaration.directory)]
        .filter(input => candidatePrPaths.has(input));
      const evidencePath = declaration.prProducers.find(input => allowed.has(input) && !admissions.has(input));
      if (evidencePath) prBackedAdmissions.set(path, { path, kind: 'state-machine-declaration', evidencePath });
    }
    if (prBackedAdmissions.size && outsideDiff.includes(stateMachineIndex) && !inScope(stateMachineIndex)) {
      const evidencePath = await generated(stateMachineIndex, prBackedAdmissions);
      if (evidencePath) prBackedAdmissions.set(stateMachineIndex, { path: stateMachineIndex, kind: 'generated', evidencePath });
    }
    return outsideDiff.filter(path => !inScope(path) && !prBackedAdmissions.has(path));
  };
  let followUps = await admitCompanions();
  if (followUps.length) {
    let findingPaths;
    try { findingPaths = await readFindingPaths(); }
    catch (error) {
      if (enforce) throw error;
      console.warn(`${REMEDIATION_SCOPE_OBSERVED}: reviewer finding evidence unavailable`);
      findingPaths = [];
    }
    for (const path of findingPaths) allowed.add(path);
    followUps = await admitCompanions();
  }
  if (enforce && (followUps.length || protectedPaths.length)) {
    throw refuse([...new Set([...followUps, ...protectedPaths])].sort());
  }
  const companionAdmissions = [...admissions.values(), ...prBackedAdmissions.values()];
  if (!enforce) return { ...observation, outsideDiff, admissions: companionAdmissions };
  if (companionAdmissions.length) {
    console.error(JSON.stringify({ event: 'remediation-scope-companions', admissions: companionAdmissions }));
  }
}
