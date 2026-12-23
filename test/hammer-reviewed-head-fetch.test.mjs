import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const scopeModule = new URL('../src/ama/hammer-source-publication.mjs', import.meta.url).href;
const publicationModule = new URL('../src/ama/hammer-api-publish.mjs', import.meta.url).href;
const fetchArgs = ['fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin'];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-reviewed-head-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin.git');
  const author = join(dir, 'author');
  const closer = join(dir, 'closer');
  const bin = join(dir, 'bin');
  const commands = join(dir, 'git.log');
  const env = { PATH: process.env.PATH, TMPDIR: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const gitAt = (cwd, ...args) => execFileSync('git', args,
    { cwd, env, encoding: 'utf8', stdio: 'pipe', timeout: 10_000 }).trim();
  const commit = (cwd, path, text) => {
    writeFileSync(join(cwd, path), `${text}\n`);
    gitAt(cwd, 'add', path);
    gitAt(cwd, 'commit', '-m', text);
    return gitAt(cwd, 'rev-parse', 'HEAD');
  };
  gitAt(dir, 'init', '--bare', origin);
  gitAt(dir, 'init', '-b', 'main', author);
  commit(author, 'base.md', 'initial base');
  gitAt(author, 'switch', '-c', 'feature');
  const reviewed = commit(author, 'feature.md', 'reviewed patch');
  gitAt(author, 'remote', 'add', 'origin', origin);
  gitAt(author, 'push', 'origin', 'feature');
  gitAt(author, 'switch', 'main');
  const baseSha = commit(author, 'base.md', 'advanced base');
  gitAt(author, 'switch', 'feature');
  gitAt(author, 'rebase', 'main');
  commit(author, 'after-review.md', 'post-review change');
  gitAt(author, 'push', '--force', 'origin', 'feature');
  gitAt(dir, 'clone', '--single-branch', '--branch', 'feature', pathToFileURL(origin).href, closer);
  const previousHead = gitAt(closer, 'rev-parse', 'HEAD');
  const candidate = commit(closer, 'feature.md', 'repair reviewed patch');
  assert.notEqual(previousHead, reviewed);
  assert.throws(() => gitAt(closer, 'cat-file', '-e', `${reviewed}^{commit}`));

  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  writeFileSync(join(bin, 'git'), `#!/bin/sh
printf '%s\n' "$*" >> "$FIXTURE_GIT_LOG"
if [ "\${FIXTURE_SCOPE_PROBE_ERROR:-}" = 1 ] && [ "$2" = rev-parse ] && [ "$4" = --quiet ]; then
  echo 'fixture local Git failure' >&2
  exit 128
fi
if [ "\${FIXTURE_SCOPE_EMPTY_FETCH:-}" = 1 ] && [ "$1" = fetch ]; then
  exit 0
fi
PATH="\${PATH#*:}" exec git "$@"
`, { mode: 0o755 });
  const check = (pin = reviewed, overlay = {}) => {
    writeFileSync(commands, '');
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { checkHammerRemediationScope } from ${JSON.stringify(scopeModule)};
      import { hammerPublicationFailureOutcome, hammerPublicationFailureReason } from ${JSON.stringify(publicationModule)};
      try {
        console.log(JSON.stringify(await checkHammerRemediationScope(${JSON.stringify({
          repo: 'fixture/repo', prNumber: 1, baseSha, previousHead,
        })}, ${JSON.stringify(candidate)})));
      } catch (error) {
        console.log(JSON.stringify({ outcome: hammerPublicationFailureOutcome(error), reason: hammerPublicationFailureReason(error) }));
      }
    `], { cwd: closer, env: { ...env, PATH: `${bin}:${env.PATH}`, HAM_REVIEWED_SHA: pin,
      HAM_ROOT_DIR: dir, FIXTURE_GIT_LOG: commands, ...overlay }, encoding: 'utf8', stdio: 'pipe', timeout: 15_000 });
    return JSON.parse(output);
  };
  return { reviewed, candidate, check, gitAt, closer, origin,
    fetches: () => readFileSync(commands, 'utf8').split('\n').filter(line => line.startsWith('fetch ')) };
}

test('scope recovers the reviewed commit missing after a force-pushed rebase', t => {
  const f = fixture(t);
  const result = f.check();
  assert.equal(result.candidate, f.candidate, result.reason);
  assert.deepEqual(result.observation.originalPaths, ['feature.md']);
  assert.deepEqual(f.fetches(), [[...fetchArgs, f.reviewed].join(' ')]);
});

test('scope uses the local reviewed commit without a network fetch', t => {
  const f = fixture(t);
  f.gitAt(f.closer, ...fetchArgs, f.reviewed);
  const result = f.check();
  assert.equal(result.candidate, f.candidate, result.reason);
  assert.deepEqual(result.observation.originalPaths, ['feature.md']);
  assert.deepEqual(f.fetches(), []);
});

test('scope refuses and names the reviewed SHA when origin cannot serve it', t => {
  const f = fixture(t);
  f.gitAt(f.closer, 'remote', 'set-url', 'origin', pathToFileURL(f.origin + '-without-review').href);
  f.gitAt(f.closer, 'init', '--bare', f.origin + '-without-review');
  f.gitAt(f.closer, 'push', 'origin', 'refs/remotes/origin/feature:refs/heads/feature');
  const result = f.check();
  assert.equal(result.outcome, 'source-publication-refused');
  assert.match(result.reason, new RegExp(`reviewed commit ${f.reviewed} unavailable`));
  assert.deepEqual(f.fetches(), [[...fetchArgs, f.reviewed].join(' ')]);
});

test('scope names the reviewed SHA when fetch exits successfully without a commit', t => {
  const f = fixture(t);
  const result = f.check(f.reviewed, { FIXTURE_SCOPE_EMPTY_FETCH: '1' });
  assert.equal(result.outcome, 'source-publication-refused');
  assert.match(result.reason, new RegExp(`reviewed commit ${f.reviewed} unavailable`));
});

test('scope refuses a malformed reviewed pin without a network fetch', t => {
  const f = fixture(t);
  const result = f.check('refs/heads/feature');
  assert.equal(result.outcome, 'source-publication-refused');
  assert.match(result.reason, /reviewed source head unavailable/);
  assert.deepEqual(f.fetches(), []);
});

test('local reviewed-object probe faults keep their diagnostic and do not fetch', t => {
  const f = fixture(t);
  const result = f.check(f.reviewed, { FIXTURE_SCOPE_PROBE_ERROR: '1' });
  assert.equal(result.outcome, 'source-publication-refused');
  assert.match(result.reason, /fixture local Git failure/);
  assert.doesNotMatch(result.reason, /unavailable for remediation scope/);
  assert.deepEqual(f.fetches(), []);
});
