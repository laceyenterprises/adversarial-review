// CONFLICTSUBMODULE-01: after a conflict replay, each populated submodule whose
// gitlink the replay moved is checked out at that gitlink before validation and
// publication. Everything is synthetic: local repositories under a scratch
// directory, the shipped conflict-repair script and the real publication check.
// Only the GitHub/credential process boundary is stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hammerBootstrapInputs } from './helpers/hammer-bootstrap-inputs.mjs';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(join(root, path), 'utf8');
const template = read('templates/hammer-prompt.md');
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const SHA = 'a'.repeat(40);

const fakeNode = realNode => `#!/bin/bash
path="$1"; shift
case "$(basename "$path")" in
  hammer-helper-step.mjs) shift 4; exec "$@" ;;
  metered-gh.mjs) [ "$1" = exec-git ] || exit 97; shift; exec git "$@" ;;
  hammer-pr-read.mjs)
    case " $* " in
      *' baseRefName '*) echo main ;;
      *' headRefName '*) echo author ;;
      *) exit 97 ;;
    esac ;;
  load-aware-timeout.mjs) echo 30 ;;
  hammer-terminal-audit.mjs) : ;;
  *) exec ${shellQuote(realNode)} "$path" "$@" ;;
esac
`;

// A superproject with two submodules. The base branch moves both gitlinks to a
// commit the submodule repository holds only under a hidden ref; the PR branch
// changes an ordinary file (or, with moveBase false, so does the base).
function fixture(t, { moveBase = true, advanceAuthor = false, stopForConflict = false,
  commitLocal = 'fetch', populateIdle = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'conflictsubmodule-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeBin = join(dir, 'fake-bin');
  const run = join(dir, 'run');
  const log = join(dir, 'events.log');
  mkdirSync(fakeBin); mkdirSync(run, { mode: 0o700 });
  writeFileSync(join(dir, 'gitconfig'), '');
  const env = {
    PATH: `${fakeBin}:/usr/bin:/bin`, HOME: dir, TMPDIR: run, FIXTURE_LOG: log,
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
    GIT_AUTHOR_NAME: 'Fixture Author', GIT_AUTHOR_EMAIL: 'author@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture Author', GIT_COMMITTER_EMAIL: 'author@example.invalid',
    HAM_UPDATE_BRANCH_RETRY_CAP: '1',
  };
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  // Record each top-level submodule command, and whether the publication
  // binding that authorizes validation already exists when it runs.
  writeFileSync(join(fakeBin, 'git'), `#!/bin/sh
if [ "$1" = submodule ]; then
  if [ -f "${run}/conflict-repair-publish.env" ]; then bound=bound; else bound=unbound; fi
  printf 'git-submodule %s [%s]\\n' "$*" "$bound" >> "$FIXTURE_LOG"
fi
exec ${shellQuote(realGit)} "$@"
`, { mode: 0o755 });
  writeFileSync(join(fakeBin, 'node'), fakeNode(process.execPath), { mode: 0o755 });
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();

  const subsrc = join(dir, 'subsrc');
  git(dir, 'init', '-q', '-b', 'main', subsrc);
  git(subsrc, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  writeFileSync(join(subsrc, 'f.txt'), 'one\n');
  git(subsrc, 'add', 'f.txt');
  git(subsrc, 'commit', '-qm', 'Synthetic submodule one');
  const first = git(subsrc, 'rev-parse', 'HEAD');
  git(subsrc, 'checkout', '-q', '--detach');
  writeFileSync(join(subsrc, 'f.txt'), 'two\n');
  git(subsrc, 'commit', '-qam', 'Synthetic submodule two');
  const moved = git(subsrc, 'rev-parse', 'HEAD');
  git(subsrc, 'update-ref', 'refs/hidden/moved', moved);
  git(subsrc, 'checkout', '-q', 'main');

  const author = join(dir, 'author');
  git(dir, 'init', '-q', '-b', 'main', author);
  writeFileSync(join(author, 'example.txt'), 'one\n');
  writeFileSync(join(author, '.gitmodules'), ['first', 'idle'].map(path =>
    `[submodule "${path}"]\n\tpath = ${path}\n\turl = ${subsrc}\n`).join(''));
  git(author, 'add', '.');
  for (const path of ['first', 'idle']) git(author, 'update-index', '--add', '--cacheinfo', `160000,${first},${path}`);
  git(author, 'commit', '-qm', 'Synthetic base');
  git(author, 'checkout', '-qb', 'author');
  writeFileSync(join(author, 'author.txt'), 'author\n');
  git(author, 'add', 'author.txt');
  git(author, 'commit', '-qm', 'Synthetic author change');
  const reviewed = git(author, 'rev-parse', 'HEAD');
  git(author, 'checkout', '-q', 'main');
  if (moveBase) {
    for (const path of ['first', 'idle']) git(author, 'update-index', '--cacheinfo', `160000,${moved},${path}`);
  } else {
    writeFileSync(join(author, 'example.txt'), 'one upstream\n');
    git(author, 'add', 'example.txt');
  }
  git(author, 'commit', '-qm', 'Synthetic upstream change');
  const base = git(author, 'rev-parse', 'HEAD');
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(author, 'push', '-q', origin, 'main', 'author');
  let fetched = reviewed;
  if (advanceAuthor) {
    git(author, 'checkout', '-q', 'author');
    git(author, 'update-index', '--cacheinfo', `160000,${moved},first`);
    if (stopForConflict) {
      writeFileSync(join(author, 'example.txt'), 'one author\n');
      git(author, 'add', 'example.txt');
    }
    git(author, 'commit', '-qm', 'Synthetic PR advance');
    fetched = git(author, 'rev-parse', 'HEAD');
    git(author, 'push', '-q', origin, 'author');
  }

  git(dir, 'clone', '-q', origin, 'clone');
  const clone = join(dir, 'clone');
  git(clone, 'remote', 'set-url', 'origin', 'git@github.com:fixture/repo.git');
  git(clone, 'config', `url.${origin}.insteadOf`, 'git@github.com:fixture/repo.git');
  const work = join(dir, 'work');
  git(clone, 'worktree', 'add', '-qb', 'author', work, reviewed);
  git(work, 'update-ref', 'refs/remotes/origin/main', `${base}^`);

  // The hammer workspace: `first` is populated at the reviewed gitlink, and
  // every submodule is configured update = none.
  git(work, 'submodule', 'update', '--init', '--', 'first');
  if (populateIdle) git(work, 'submodule', 'update', '--init', '--', 'idle');
  for (const path of ['first', 'idle']) git(work, 'config', `submodule.${path}.update`, 'none');
  const firstDir = join(work, 'first');
  if (commitLocal === 'fetch') git(firstDir, 'fetch', '-q', subsrc, 'refs/hidden/moved');
  if (commitLocal === 'unreachable') git(firstDir, 'remote', 'set-url', 'origin', join(dir, 'missing-remote'));

  rmSync(log, { force: true }); // the setup's own submodule commands are not under test
  const bound = { ROOT_DIR: root, RUN_DIR: run, HQ_ROOT: join(dir, 'hq'), REPO: 'fixture/repo', PR_NUMBER: '42',
    PR_URL: 'https://github.com/fixture/repo/pull/42', REVIEWED_SHA: reviewed, TARGET_REMEDIATION_SHA: reviewed,
    RISK_CLASS: 'low', MERGE_METHOD: 'squash', HQ_OWNER: 'fixture', AUDIT_PATH: join(run, 'audit.json'),
    REVIEWER: 'synthetic-reviewer', AMA_TRAILERS_SHELL: "''" };
  mkdirSync(bound.HQ_ROOT);
  writeFileSync(join(run, 'inputs.sh'), hammerBootstrapInputs(bound));
  writeFileSync(join(run, 'base-head'), reviewed);
  const command = template.match(/^\/bin\/bash "<<ROOT_DIR>>\/bin\/hammer-conflict-repair\.sh" "<<RUN_DIR>>\/inputs\.sh"$/m)[0]
    .replace(/<<([A-Z_]+)>>/g, (_, key) => bound[key]);
  const repair = ({ resume = false } = {}) => spawnSync('/bin/bash', ['-c', resume ? `${command} --continue` : command], {
    cwd: work, encoding: 'utf8', timeout: 60_000, env: { ...env, HAM_NODE_BIN: join(fakeBin, 'node') },
  });
  const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(line => line && !line.startsWith('git-submodule submodule status')) : []);
  // The real publication check, in its own process at the worktree.
  const inspect = (localHead, previousHead = localHead) => {
    const script = `const { inspectHammerSource } = await import(${JSON.stringify(`file://${root}/src/ama/hammer-source-publication.mjs`)});
try {
  console.log(JSON.stringify({ ok: await inspectHammerSource({ branch: 'author', previousHead: ${JSON.stringify(previousHead)}, baseRef: 'main', localHead: ${JSON.stringify(localHead)} }) }));
} catch (error) { console.log(JSON.stringify({ refused: error.message, phaseOutcome: error.phaseOutcome })); }`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: work, encoding: 'utf8', timeout: 30_000, env: { ...env, HAM_RUN_DIR: run, HAM_ROOT_DIR: root } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').pop());
  };
  return { dir, run, work, firstDir, idleDir: join(work, 'idle'), first, moved, reviewed, fetched, base, git, repair, events, inspect, env };
}

const submoduleLine = (f, path) => f.git(f.work, 'submodule', 'status').split('\n').find(line => line.slice(1).split(' ')[1] === path);

test('without the fix a plain update skips an update = none submodule, exits 0 and leaves publication dirty', t => {
  const f = fixture(t);
  f.git(f.work, 'rebase', '-q', f.base);
  const head = f.git(f.work, 'rev-parse', 'HEAD');
  const plain = spawnSync('git', ['submodule', 'update', '--recursive'], { cwd: f.work, encoding: 'utf8', env: f.env });
  assert.equal(plain.status, 0);
  assert.match(plain.stderr, /Skipping submodule 'first'/);
  assert.match(submoduleLine(f, 'first'), /^\+/);
  assert.match(f.git(f.work, 'status', '--porcelain'), /^ M first$/m);
  assert.deepEqual(f.inspect(head), { refused: 'local publication head is unavailable, changed or dirty', phaseOutcome: 'source-publication-refused' });
});

for (const commitLocal of ['fetch', 'remote']) {
  test(`a populated update = none submodule the replay moved is checked out at the new gitlink (commit ${commitLocal === 'fetch' ? 'already local' : 'fetched by the bounded step'})`, t => {
    const f = fixture(t, { commitLocal });
    const result = f.repair();
    assert.equal(result.status, 0, result.stderr);
    const head = f.git(f.work, 'rev-parse', 'HEAD');
    assert.equal(f.git(f.work, 'rev-parse', 'HEAD^'), f.base);
    assert.equal(f.git(f.work, 'rev-parse', 'HEAD:first'), f.moved);
    assert.equal(f.git(f.firstDir, 'rev-parse', 'HEAD'), f.moved);
    assert.match(submoduleLine(f, 'first'), /^ /);
    assert.equal(f.git(f.work, 'status', '--porcelain'), '');
    assert.deepEqual(f.inspect(head), { ok: 'unchanged' });
    // The explicit mode overrides update = none for exactly the changed, populated path.
    assert.deepEqual(f.events().map(line => line.replace(/ \[\w+\]$/, '')),
      ['git-submodule submodule update --checkout --recursive -- first']);
  });
}

test('an unpopulated submodule is left untouched', t => {
  const f = fixture(t);
  assert.deepEqual(readdirSync(f.idleDir), []);
  const result = f.repair();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(f.idleDir), [], 'no checkout was created');
  assert.equal(f.git(f.work, 'rev-parse', 'HEAD:idle'), f.moved);
  assert.ok(f.events().every(line => !line.includes('idle')), f.events().join('\n'));
  assert.equal(f.git(f.work, 'status', '--porcelain'), '');
});

test('a populated submodule is checked out when it is one of several changed gitlinks', t => {
  const f = fixture(t, { populateIdle: true });
  f.git(f.idleDir, 'fetch', '-q', join(f.dir, 'subsrc'), 'refs/hidden/moved');
  const result = f.repair();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.events().map(line => line.replace(/ \[\w+\]$/, '')),
    ['git-submodule submodule update --checkout --recursive -- first idle']);
  assert.equal(f.git(f.work, 'status', '--porcelain'), '');
});

test('with no gitlink change no submodule command runs', t => {
  const f = fixture(t, { moveBase: false });
  const result = f.repair();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.git(f.work, 'rev-parse', 'HEAD^'), f.base);
  assert.deepEqual(f.events(), []);
  assert.equal(f.git(f.firstDir, 'rev-parse', 'HEAD'), f.first, 'the checkout was not moved');
});

for (const stopForConflict of [false, true]) {
  test(`a fetched PR advance syncs a populated gitlink ${stopForConflict ? 'on --continue' : 'after a clean replay'}`, t => {
    const f = fixture(t, { moveBase: false, advanceAuthor: true, stopForConflict });
    assert.equal(f.git(f.work, 'rev-parse', 'HEAD'), f.reviewed);
    assert.equal(f.git(f.firstDir, 'rev-parse', 'HEAD'), f.first);
    let result = f.repair();
    if (stopForConflict) {
      assert.equal(result.status, 22, result.stderr);
      writeFileSync(join(f.work, 'example.txt'), 'one upstream and author\n');
      f.git(f.work, 'add', 'example.txt');
      f.git(f.work, 'rebase', '--continue');
      result = f.repair({ resume: true });
    }
    assert.equal(result.status, 0, result.stderr);
    const head = f.git(f.work, 'rev-parse', 'HEAD');
    assert.equal(f.git(f.work, 'rev-parse', 'HEAD:first'), f.moved);
    assert.equal(f.git(f.firstDir, 'rev-parse', 'HEAD'), f.moved);
    assert.equal(f.git(f.work, 'status', '--porcelain'), '');
    assert.deepEqual(f.inspect(head, f.fetched), { ok: 'rewrite' });
    assert.equal(f.inspect(head, f.reviewed).phaseOutcome, 'head-changed');
    assert.deepEqual(f.events(), ['git-submodule submodule update --checkout --recursive -- first [unbound]']);
  });
}

test('a commit that cannot be checked out stops with conflict-submodule-sync-failed', t => {
  const f = fixture(t, { commitLocal: 'unreachable' });
  const result = f.repair();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /conflict-submodule-sync-failed/);
  assert.equal(existsSync(join(f.run, 'conflict-repair-publish.env')), false, 'publication is never authorized');
});

test('the checkout runs before the publication binding that authorizes validation', t => {
  const f = fixture(t);
  const result = f.repair();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.events(), ['git-submodule submodule update --checkout --recursive -- first [unbound]']);
  assert.ok(existsSync(join(f.run, 'conflict-repair-publish.env')));
});

test('publication still refuses an uncommitted file or a submodule that differs for another reason', t => {
  const f = fixture(t);
  assert.equal(f.repair().status, 0);
  const head = f.git(f.work, 'rev-parse', 'HEAD');
  assert.deepEqual(f.inspect(head), { ok: 'unchanged' });

  writeFileSync(join(f.work, 'example.txt'), 'uncommitted\n');
  assert.equal(f.inspect(head).phaseOutcome, 'source-publication-refused');
  f.git(f.work, 'checkout', '--', 'example.txt');
  assert.deepEqual(f.inspect(head), { ok: 'unchanged' });

  f.git(f.firstDir, 'checkout', '-q', f.first);
  assert.match(f.git(f.work, 'status', '--porcelain'), /^ M first$/m);
  assert.deepEqual(f.inspect(head), { refused: 'local publication head is unavailable, changed or dirty', phaseOutcome: 'source-publication-refused' });
});

test('every post-replay sync site uses the one shared helper, and the rendered copy matches it', () => {
  const helperText = name => {
    const text = read(name);
    return text.slice(text.indexOf('# CONFLICTSUBMODULE-01: after a replay'), text.indexOf('\n}\n', text.indexOf('ham_sync_replayed_submodules() {')) + 3);
  };
  assert.equal(helperText('bin/hammer-verify-head.sh'), helperText('bin/hammer-shell-helpers.sh'));
  for (const site of ['bin/hammer-close-controller.sh', 'bin/hammer-conflict-repair.sh', 'bin/hammer-verify-head.sh']) {
    const text = read(site);
    assert.match(text, /ham_sync_replayed_submodules /, site);
    assert.doesNotMatch(text, /git submodule update --recursive|exec-git submodule update --recursive/, site);
  }
});
