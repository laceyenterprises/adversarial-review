import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from './kernel/review-findings.mjs';
import { amaReviewerFamilyForLogin } from './ama/reviewer-authority.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
import { withGitHubBudgetScope } from './rate-limit-throttle.mjs';
import { readRequiredScopeEvidence, scopeEvidencePages } from './remediation-scope-ci.mjs';
import { isScopeTestPath, normalizeScopePath as normalize, plausibleScopePath as plausibleProsePath,
  safeScopePath, scopePathTokens } from './remediation-scope-paths.mjs';

export const REMEDIATION_PROTECTED_PATHS = 'remediation-protected-paths';
export const REMEDIATION_SCOPE_UNPROVEN = 'remediation-scope-unproven';
export const REMEDIATION_SCOPE_OBSERVED = 'remediation-scope-observed';
const ROOT = fileURLToPath(new URL('../', import.meta.url));

export const remediationScopeStateDir = (env, rootDir) =>
  env.ADVERSARIAL_REVIEW_STATE_DIR?.trim() || join(rootDir?.trim() ? rootDir : ROOT, 'data');

const scopeUnproven = (reason, cause) => Object.assign(new Error(reason, { cause }), { code: REMEDIATION_SCOPE_UNPROVEN });

const paths = output => output.split('\0').filter(Boolean);
const diff = (git, before, after) => git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', before, after]);

export async function scopePublicationCandidate({ git, base, previous, candidate, observe }) {
  try {
    return { candidate, observation: await observe(candidate) };
  } catch (error) {
    if (error.code !== REMEDIATION_PROTECTED_PATHS) throw error;
    // Reduction builds one child of the previous head. Rewritten candidates
    // must keep their new base and be repaired before publication.
    try { await git(['merge-base', '--is-ancestor', previous, candidate]); }
    catch { throw error; }
    const excludedProtectedPaths = error.protectedPaths;
    const excluded = new Set(excludedProtectedPaths);
    const restore = paths(await diff(git, previous, candidate)).filter(path => excluded.has(path));
    const directory = mkdtempSync(join(tmpdir(), 'remediation-index-'));
    try {
      const index = { GIT_INDEX_FILE: join(directory, 'index') };
      await git(['read-tree', candidate], index);
      if (restore.length) {
        await git(['--literal-pathspecs', 'restore', '--staged', '--ignore-skip-worktree-bits',
          `--source=${previous}`, '--', ...restore], index);
      }
      const tree = (await git(['write-tree'], index)).trim();
      if (tree === (await git(['rev-parse', `${previous}^{tree}`])).trim()) {
        throw Object.assign(error, { reducedCandidateEmpty: true });
      }
      // Refuse file/directory collisions that would discard other changes.
      if (paths(await diff(git, candidate, tree)).some(path => !excluded.has(path))
        || paths(await diff(git, previous, tree)).some(path => excluded.has(path))) {
        throw scopeUnproven('Protected paths cannot be restored without changing other candidate paths', error);
      }
      const [name, email, authorDate, committer, committerEmail, committerDate, message] =
        (await git(['log', '-1', '--no-show-signature', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B%x00', candidate])).split('\0');
      const messagePath = join(directory, 'message');
      writeFileSync(messagePath, `${message}${message.endsWith('\n') ? '' : '\n'}\nExcluded-Protected-Paths: ${JSON.stringify(excludedProtectedPaths)}\n`);
      candidate = (await git(['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', previous, '-F', messagePath], {
        GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: authorDate,
        GIT_COMMITTER_NAME: committer, GIT_COMMITTER_EMAIL: committerEmail, GIT_COMMITTER_DATE: committerDate,
      })).trim();
      const anchor = (await git(['merge-base', base, candidate])).trim();
      if (!await diff(git, base, candidate) || !await diff(git, anchor, candidate)) {
        throw Object.assign(new Error('The reduced remediation candidate would empty the PR diff.'),
          { code: 'remediation-empties-pr-diff', phaseOutcome: 'validation-failed' });
      }
      const observation = await observe(candidate);
      return { candidate, observation: { ...observation, excludedProtectedPaths },
        excludedProtectedPaths, followUps: excludedProtectedPaths };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}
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
export function latestReviewerFindingPaths(reviews, reviewedHead, readPaths = findingNamedPaths) {
  const latestByFamily = new Map();
  for (const review of reviews) {
    const family = amaReviewerFamilyForLogin(review?.user?.login ?? review?.author?.login);
    if (family && (review.commit_id ?? review.commit?.oid) === reviewedHead
      && ['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      latestByFamily.set(family, review);
    }
  }
  return [...latestByFamily.values()].filter(review => review.state !== 'DISMISSED')
    .flatMap(review => readPaths(review.body));
}

const githubPath = path => /^\.github\//iu.test(path);
export const githubFindingPaths = (body, blockingOnly) =>
  [...(parseBlockingFindingsSection(body) ?? []), ...(blockingOnly ? [] : parseNonBlockingFindingsSection(body) ?? [])]
    .flatMap(({ file }) => scopePathTokens(file).map(normalize).filter(githubPath));

async function addsCiSurface(git, previous, candidate, path) {
  const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/iu.test(path);
  if (!workflow && !/^\.github\/(?:.+\/)?action\.ya?ml$/iu.test(path)) return false;
  const read = async ref => {
    const entry = await git(['ls-tree', ref, '--', `:(literal)${path}`]);
    if (!entry) return {};
    const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/u.exec(entry)?.[1];
    if (!blob) return null;
    const text = await git(['cat-file', 'blob', blob]);
    try { return load(text) ?? {}; }
    catch (error) { if (error.name === 'YAMLException') return null; throw error; }
  };
  const after = await read(candidate), before = await read(previous);
  if (after === null || before === null) return true;
  const withoutName = value => {
    const fields = { ...value };
    delete fields.name;
    return fields;
  };
  const execution = (value, { keepName = false } = {}) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const fields = keepName ? { ...value } : withoutName(value);
    if (Array.isArray(fields.steps)) {
      fields.steps = fields.steps.map(step => step && typeof step === 'object' && !Array.isArray(step)
        ? withoutName(step) : step);
    }
    return fields;
  };
  const workflowExecution = (value) => {
    const fields = execution(value);
    if (fields?.jobs && typeof fields.jobs === 'object' && !Array.isArray(fields.jobs)) {
      fields.jobs = Object.fromEntries(Object.entries(fields.jobs).map(([id, job]) => [id, execution(job, { keepName: true })]));
    }
    return fields;
  };
  const actionExecution = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const fields = withoutName(value);
    for (const key of ['description', 'author', 'branding']) delete fields[key];
    if (Object.hasOwn(fields, 'runs')) fields.runs = execution(fields.runs);
    return fields;
  };
  const project = workflow ? workflowExecution : actionExecution;
  return !isDeepStrictEqual(project(after), project(before));
}

async function replayScopeBase(git, previousBase, candidateBase, previous) {
  let output;
  try {
    output = await git(['merge-tree', '--write-tree', '--name-only', '-z',
      `--merge-base=${previousBase}`, candidateBase, previous]);
  } catch (error) {
    if ((error.status ?? error.code) !== 1 || !error.stdout) {
      throw scopeUnproven('Workflow scope replay unavailable', error);
    }
    output = error.stdout.toString();
  }
  const records = output.split('\0');
  const tree = records.shift();
  const end = records.indexOf('');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(tree) || end < 0) {
    throw scopeUnproven('Workflow scope replay did not return a Git tree');
  }
  return { tree, conflicts: records.slice(0, end) };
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
  const blob = await git(['cat-file', 'blob', `${ref}:${path}`]);
  if (blob === undefined) return undefined;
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

export async function observeRemediationScope({ git, base, originalHead, previous = originalHead, candidate,
  originalPaths, candidatePaths, previouslyObservedPaths = [], historyIncomplete = false,
  readFindingPaths = () => [], readGitHubFindingPaths, readFailedChecks = () => [] }) {
  const bases = new Map();
  const baseAt = head => {
    if (!bases.has(head)) bases.set(head, Promise.resolve(git(['merge-base', base, head])).then(output => output.trim()));
    return bases.get(head);
  };
  const prPathsAt = async head => paths(await diff(git, await baseAt(head), head));
  const observed = new Set(previouslyObservedPaths);
  const originalDiff = originalPaths ?? await prPathsAt(originalHead);
  const original = originalDiff.filter(path => !observed.has(path));
  const observation = { event: REMEDIATION_SCOPE_OBSERVED, outsideDiff: [], admissions: [], originalPaths: original,
    ...(historyIncomplete && { historyIncomplete }) };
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
  let githubNetChanges = netChangedPaths;
  let githubBefore = previous;
  let githubConflicts = [];
  const githubConflict = path => githubConflicts.some(conflict =>
    conflict === path || path.startsWith(`${conflict}/`) || conflict.startsWith(`${path}/`));
  if (readGitHubFindingPaths && [...prPaths, ...changedPaths].some(githubPath)) {
    const previousBase = await baseAt(previous), candidateBase = await baseAt(candidate);
    if (previousBase !== candidateBase) {
      // Replay the previous PR on the candidate's base before attributing
      // workflow differences. Conflicted paths still need review evidence.
      const { tree, conflicts } = await replayScopeBase(git, previousBase, candidateBase, previous);
      githubBefore = tree;
      githubConflicts = conflicts;
      githubNetChanges = new Set(paths(await diff(git, tree, candidate)));
      for (const path of [...changedPaths].filter(githubPath)) {
        if (githubNetChanges.has(path) || githubConflict(path)) continue;
        if (outgoingPaths.has(path)) {
          const oldPatch = await transientPatch(`${previousBase}..${previous}`, path);
          if (!oldPatch || oldPatch !== await transientPatch(`${candidateBase}..${candidate}`, path)) continue;
        }
        changedPaths.delete(path);
      }
      for (const path of githubNetChanges) if (githubPath(path)) changedPaths.add(path);
      for (const path of prPaths) if (githubPath(path) && githubConflict(path)) changedPaths.add(path);
    }
  }
  const changed = [...changedPaths].sort();
  // Report historical edits. Only net changes explain sibling outputs or
  // state-machine declarations.
  const evidenceChanges = changed.filter(path => netChangedPaths.has(path));
  const outsideDiff = changed.filter(path => !allowed.has(path));
  const outsideProtected = outsideDiff.filter(path =>
    githubPath(path) || /^(?:\.githooks\/|scripts\/|package(?:-lock)?\.json$|\.gitleaks\.toml$|test\/run-tests\.mjs$)/iu.test(path));
  const githubChanges = readGitHubFindingPaths ? changed.filter(path => allowed.has(path) && githubPath(path)) : [];
  const blockingCitations = githubChanges.length ? new Set(await readGitHubFindingPaths(true)) : new Set();
  for (const path of githubChanges) {
    const conflicted = githubConflict(path);
    if (!blockingCitations.has(path) && (conflicted || githubNetChanges.has(path))
      && await addsCiSurface(git, conflicted ? previous : githubBefore, candidate, path)) {
      const reason = conflicted ? 'Conflicted CI surface requires a blocking finding' : 'CI surface changed without a blocking finding';
      throw Object.assign(new Error(`${reason} citing ${JSON.stringify(path)}`),
        { code: 'remediation-ci-surface-added-without-citing-finding', phaseOutcome: 'validation-failed' });
    }
  }
  const citations = githubChanges.some(path => !blockingCitations.has(path))
    ? new Set(await readGitHubFindingPaths(false)) : blockingCitations;
  const protectedPaths = outsideProtected.concat(githubChanges.filter(path => !citations.has(path)));
  if (protectedPaths.length) {
    throw Object.assign(new Error(`Protected remediation paths: ${protectedPaths.map(path => JSON.stringify(path)).join(', ')}`),
      { code: REMEDIATION_PROTECTED_PATHS, phaseOutcome: 'validation-failed', protectedPaths });
  }
  if (!outsideDiff.length) return observation;
  const admissions = new Map();
  const prBackedAdmissions = new Map();
  const scopeAdmissions = [];
  const companionGit = async args => {
    try {
      return await git(args);
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError || error instanceof ReferenceError) throw error;
      if (!observation.evidenceUnavailable?.includes('companion')) {
        warnUnavailableScopeEvidence('companion', error?.cause ?? error);
        (observation.evidenceUnavailable ??= []).push('companion');
      }
      return undefined;
    }
  };
  await describeScope({ git: companionGit, base, originalHead, previous, candidate,
    candidatePrPaths, previousPaths, changed, evidenceChanges, allowed, outsideDiff, observation,
    readFindingPaths, readFailedChecks, admissions, prBackedAdmissions, scopeAdmissions });
  scopeAdmissions.sort((a, b) => a.path.localeCompare(b.path));
  return { ...observation, outsideDiff, ...(scopeAdmissions.length && { scopeAdmissions }),
    admissions: [...admissions.values(), ...prBackedAdmissions.values(), ...scopeAdmissions] };
}

function warnUnavailableScopeEvidence(source, error) {
  if (error instanceof TypeError || error instanceof ReferenceError) throw error;
  const category = [error?.code, error?.name].find(value => typeof value === 'string' && /^[a-z0-9_-]+$/iu.test(value));
  console.warn(`${REMEDIATION_SCOPE_OBSERVED}: ${source} evidence unavailable (${category ?? 'read-failed'})`);
}

async function describeScope({ git, base, originalHead, previous, candidate, candidatePrPaths, previousPaths,
  changed, evidenceChanges, allowed, outsideDiff, observation, readFindingPaths, readFailedChecks,
  admissions, prBackedAdmissions, scopeAdmissions }) {
  const tree = (ref, path) => git(['ls-tree', ref, '--', `:(literal)${path}`]);
  const regular = async (ref, path) => /^100(?:644|755) blob /u.test(await tree(ref, path));
  const pairedFragment = async (path, head) => {
    const fragment = /^((?:.+\/)?changes)\/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\.md$/u.exec(path);
    return fragment && fragment[1] !== 'src/changes' && /^040000 tree /u.test(await tree(base, fragment[1]))
      && await tree(originalHead, path) === '' && await tree(base, path) === '' && await regular(head, path);
  };
  const admit = (path, kind, evidencePath) => {
    prBackedAdmissions.delete(path);
    admissions.set(path, { path, kind, evidencePath });
  };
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
      warnUnavailableScopeEvidence('reviewer finding', error);
      (observation.evidenceUnavailable ??= []).push('reviewer finding');
      findingPaths = [];
    }
    const reviewPaths = new Set(findingPaths.filter(safeScopePath));
    for (const path of followUps.filter(candidatePath => reviewPaths.has(candidatePath))) {
      scopeAdmissions.push({ path, source: 'review' });
    }
    for (const path of reviewPaths) allowed.add(path);
    followUps = await admitCompanions();
  }
  const testPaths = followUps.filter(isScopeTestPath);
  const existingTests = [];
  for (const path of testPaths) {
    if (/^100(?:644|755) blob /u.test(await tree(base, path))) existingTests.push(path);
  }
  if (existingTests.length) {
    let evidence;
    try { evidence = (await readFailedChecks(existingTests)).filter(checkAdmission); }
    catch (error) {
      warnUnavailableScopeEvidence('required CI', error);
      (observation.evidenceUnavailable ??= []).push('required CI');
      evidence = [];
    }
    for (const path of existingTests) {
      const match = evidence.find(item => item.path === path);
      if (!match) continue;
      allowed.add(path);
      scopeAdmissions.push(match);
    }
  }
  if (existingTests.length) await admitCompanions();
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
