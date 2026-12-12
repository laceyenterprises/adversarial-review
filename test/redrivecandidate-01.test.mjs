import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyHammerCandidate, discardHammerCandidates, hammerCandidateSaved, saveHammerCandidate } from '../src/ama/hammer-candidate-handoff.mjs';
import { priorValidationFailureContext } from '../src/ama/validation-failure.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const candidateCli = join(repoRoot, 'bin/hammer-candidate.mjs');
const publication = join(repoRoot, 'src/ama/hammer-source-publication.mjs');
const REPO = 'fixture/repo', PR = 7;
const gitEnv = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();

test('candidate lookup and discard decline nullish targets', () => {
  assert.equal(hammerCandidateSaved(undefined), false);
  assert.doesNotThrow(() => discardHammerCandidates(null));
});

// One "previous worker slot" holding an unpublished candidate over the PR head,
// and a fresh "next slot" cloned at that head, as a re-driven hammer would get.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'redrive-candidate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin'), first = join(dir, 'slot-1'), root = join(dir, 'ar-root'), run = join(dir, 'run');
  git(dir, 'init', '-q', '-b', 'main', origin);
  writeFileSync(join(origin, 'a.txt'), 'base\n');
  git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'base');
  const head = git(origin, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', origin, first);
  writeFileSync(join(first, 'a.txt'), 'repaired\n');
  git(first, 'commit', '-qam', 'repair findings');
  const candidate = git(first, 'rev-parse', 'HEAD');
  const env = { ...gitEnv, HAM_ROOT_DIR: root, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR), HAM_BASE_HEAD: head };
  const nextSlot = () => { const slot = mkdtempSync(join(dir, 'slot-')); git(dir, 'clone', '-q', origin, slot); return slot; };
  // The previous run's canonical validation failed on its own candidate.
  const stop = ({ explicitTarget = true, extraEnv = {} } = {}) => {
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, `validation-deferred-${candidate}.json`), JSON.stringify({ schemaVersion: 1, head: candidate,
      validation: 'unknown', localFailureObserved: true, failure: { tests: ['inventory contract'], outputTail: 'x' } }));
    return spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { assertHammerSourceValidation } from ${JSON.stringify(publication)};
       try { assertHammerSourceValidation(${JSON.stringify(candidate)}, ${JSON.stringify(head)}${explicitTarget
        ? `, ${JSON.stringify({ repo: REPO, prNumber: PR })}` : ''}); }
       catch (error) { console.log(error.phaseOutcome); }`],
    { cwd: first, env: { ...env, HAM_RUN_DIR: run, HAM_HQ_ROOT: join(dir, 'hq'), ...extraEnv }, encoding: 'utf8' });
  };
  const apply = (cwd, extra = {}) => spawnSync(process.execPath, [candidateCli, 'apply'], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const target = { repo: REPO, prNumber: PR, rootDir: root, env };
  return { dir, origin, first, root, head, candidate, stop, apply, nextSlot, target,
    saved: sha => hammerCandidateSaved({ ...target, headSha: sha ?? head }) };
}

test('a validation-failed stop persists the unpublished candidate keyed by PR head', t => {
  const f = fixture(t);
  assert.equal(f.saved(), false);
  const result = f.stop();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /validation-failed/);
  assert.equal(f.saved(), true);
  assert.equal(f.saved('b'.repeat(40)), false);
});

test('publication validation uses the hammer target when the third argument is omitted', t => {
  const f = fixture(t);
  const result = f.stop({ explicitTarget: false });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /validation-failed/);
  assert.equal(f.saved(), true);
});

test('missing publication target reports the failed save without creating a bucket', t => {
  const f = fixture(t);
  const result = f.stop({ explicitTarget: false, extraEnv: { HAM_REPO: undefined, HAM_PR_NUMBER: undefined } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /validation-failed/);
  assert.match(result.stderr, /HAM candidate not saved \(missing-target\)/);
  assert.equal(existsSync(join(f.root, 'data', 'hammer-candidates')), false);
});

test('invalid targets fail closed for all candidate operations', t => {
  const f = fixture(t);
  const unexpectedGit = () => assert.fail('invalid target reached Git');
  for (const invalid of [{ repo: undefined }, { repo: ' ' }, { prNumber: undefined },
    { prNumber: '7x' }, { prNumber: 0 }, { prNumber: 1.5 }]) {
    const target = { ...f.target, ...invalid, git: unexpectedGit, headSha: f.head };
    assert.deepEqual(saveHammerCandidate({ ...target, previousHead: f.head, localHead: f.candidate }),
      { saved: false, reason: 'missing-target' });
    assert.deepEqual(applyHammerCandidate(target), { applied: false, reason: null });
    assert.equal(hammerCandidateSaved(target), false);
    discardHammerCandidates(target);
  }
  assert.equal(existsSync(join(f.root, 'data', 'hammer-candidates')), false);
});

test('saving a candidate reports multiline Git stderr', t => {
  const f = fixture(t);
  const result = saveHammerCandidate({ ...f.target, previousHead: f.head, localHead: f.candidate,
    git: args => {
      if (args[0] !== 'bundle') return git(f.first, ...args);
      throw Object.assign(new Error('Command failed: git bundle create'), {
        stderr: Buffer.from('error: could not write bundle\nfatal: disk full\n'),
      });
    } });
  assert.deepEqual(result, { saved: false, reason: 'save-failed: error: could not write bundle | fatal: disk full' });
});

test('a same-head re-drive starts from the saved candidate', t => {
  const f = fixture(t);
  f.stop();
  const slot = f.nextSlot();
  assert.equal(git(slot, 'rev-parse', 'HEAD'), f.head);
  const result = f.apply(slot);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`HAM candidate: applied ${f.candidate}`));
  assert.equal(git(slot, 'rev-parse', 'HEAD'), f.candidate);
  assert.equal(git(slot, 'status', '--porcelain'), '');
  assert.equal(git(slot, 'rev-parse', 'HEAD^'), f.head);
  // A bootstrap restarted after applying keeps the applied candidate.
  assert.match(f.apply(slot).stdout, /applied/);
});

test('a moved PR head ignores the candidate and drops it', t => {
  const f = fixture(t);
  f.stop();
  const slot = f.nextSlot();
  writeFileSync(join(slot, 'b.txt'), 'someone else\n');
  git(slot, 'add', '.'); git(slot, 'commit', '-qm', 'author push');
  const moved = git(slot, 'rev-parse', 'HEAD');
  const result = f.apply(slot, { HAM_BASE_HEAD: moved });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /not applied \(pr-head-moved\)/);
  assert.equal(git(slot, 'rev-parse', 'HEAD'), moved);
  assert.equal(f.saved(), false);
});

test('invalid heads leave saved candidates in place', t => {
  const f = fixture(t);
  f.stop();
  const slot = f.nextSlot();
  for (const head of [undefined, '../other']) {
    assert.match(f.apply(slot, { HAM_BASE_HEAD: head }).stdout, /not applied \(invalid-head\)/);
    assert.equal(f.saved(), true);
  }
  assert.equal(git(slot, 'rev-parse', 'HEAD'), f.head);
});

test('interrupted saves are pruned without reporting a moved head', t => {
  const f = fixture(t);
  f.stop();
  const dir = join(f.root, 'data', 'hammer-candidates');
  const [pr] = readdirSync(dir);
  const bundle = join(dir, pr, `${f.head}.bundle`);
  const temp = `${bundle}.123.tmp`;
  rmSync(bundle);
  writeFileSync(temp, '');
  assert.equal(f.apply(f.nextSlot()).stdout, '');
  assert.equal(existsSync(temp), false);
});

test('a corrupt candidate falls back to a fresh start and is deleted', t => {
  const f = fixture(t);
  f.stop();
  const dir = join(f.root, 'data', 'hammer-candidates');
  const [pr] = readdirSync(dir);
  const bundle = join(dir, pr, `${f.head}.bundle`);
  writeFileSync(bundle, 'corrupt bundle\n');
  const slot = f.nextSlot();
  const result = f.apply(slot);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /HAM candidate: not applied \(candidate-unreadable: error: .+does not look like a .+ bundle file/);
  assert.equal(git(slot, 'rev-parse', 'HEAD'), f.head);
  assert.equal(git(slot, 'status', '--porcelain'), '');
  assert.equal(existsSync(bundle), false);
});

test('Git worktree failures retain the bundle for another attempt', t => {
  const f = fixture(t);
  f.stop();
  const slot = f.nextSlot();
  for (const command of ['rev-parse', 'status', 'merge']) {
    const result = applyHammerCandidate({ ...f.target, headSha: f.head,
      git: args => {
        if (args[0] !== command) return git(slot, ...args);
        throw new Error(`Command failed: git ${command}\nfatal: worktree fixture failure`);
      } });
    assert.deepEqual(result, { applied: false, reason: `worktree-error: Command failed: git ${command} | fatal: worktree fixture failure` });
    assert.equal(f.saved(), true);
    assert.equal(git(slot, 'rev-parse', 'HEAD'), f.head);
  }
  assert.match(f.apply(slot).stdout, /applied/);
});

test('a worktree that is not at the PR head, or is dirty, is left alone', t => {
  const f = fixture(t);
  f.stop();
  const slot = f.nextSlot();
  writeFileSync(join(slot, 'a.txt'), 'local edit\n');
  assert.match(f.apply(slot).stdout, /not applied \(worktree-dirty\)/);
  assert.equal(git(slot, 'rev-parse', 'HEAD'), f.head);
  assert.equal(f.saved(), true);
});

test('no saved candidate prints nothing, and discard removes the saved one', t => {
  const f = fixture(t);
  const slot = f.nextSlot();
  assert.equal(f.apply(slot).stdout, '');
  f.stop();
  discardHammerCandidates(f.target);
  assert.equal(f.saved(), false);
  assert.equal(f.apply(slot).stdout, '');
});

test('a discard filesystem error identifies the failing operation', t => {
  const f = fixture(t);
  const failDiscard = join(f.dir, 'fail-discard.mjs');
  writeFileSync(failDiscard, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const remove = fs.rmSync;
fs.rmSync = (path, ...args) => {
  if (String(path).includes('/hammer-candidates/')) throw new Error('synthetic permission failure');
  return remove(path, ...args);
};
syncBuiltinESMExports();
`);
  const result = spawnSync(process.execPath, ['--import', failDiscard, candidateCli, 'discard'], {
    env: { ...gitEnv, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR), HAM_ROOT_DIR: f.root },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /HAM candidate: discard failed \(synthetic permission failure\)/);
});

test('the prompt names the failure and says repairs are already applied only when a candidate is saved', () => {
  const audit = { attempts: [{ reason: 'validation-failed',
    validationFailure: { testNames: ['inventory contract'], outputTail: 'mismatch' } }] };
  const fresh = priorValidationFailureContext(audit);
  assert.match(fresh, /Start from the live PR head/);
  assert.doesNotMatch(fresh, /already in this worktree/);
  const redrive = priorValidationFailureContext(audit, { candidateSaved: true });
  assert.match(redrive, /already in this worktree/);
  assert.match(redrive, /Fix only the validation failure below/);
  assert.match(redrive, /rebase, validate, publish, merge/);
  assert.match(redrive, /inventory contract/);
});
