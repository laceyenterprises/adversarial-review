import { allowFixtureCustody } from './helpers/local-github-remote.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyGithubAuthOperationalBlocker, extractCommitShaFromOperationalBlocker, preserveUnpushedCommit, recoverGithubAuthOperationalBlocker, retryGithubAuthPushOnce } from '../src/github-auth-recovery.mjs';
import { reconcileFollowUpJob } from '../src/follow-up-remediation.mjs';
import { claimNextFollowUpJob, createFollowUpJob, markFollowUpJobSpawned } from '../src/follow-up-jobs.mjs';
import { observeRemediationScope } from '../src/remediation-scope.mjs';
import { withoutConfigSchemaDiagnostics } from './helpers/config-schema-diagnostic.mjs';

const execFileAsync = promisify(execFile);
const scopeCompanion = fileURLToPath(new URL('../bin/remediation-scope-check.mjs', import.meta.url));
const oldHead = 'a'.repeat(40);
const fixedHead = 'b'.repeat(40);
const quiet = { log() {}, warn() {}, error() {} };

for (const { name, output = 'a/generated/y.sh', changeSibling = true, finding = false,
  declaration = false,
  sibling = declaration ? 'a/generated/state-machines.json' : 'a/generated/x.json',
  newOutput = false, unexplained = false, revertSibling = false,
  outputEdit = 'update', symlinkSibling = false, baseSymlinkOutput = false } of [
  { name: 'admits an existing executable output beside a changed in-scope file' },
  { name: 'admits an output beside a changed finding-named file', finding: true },
  { name: 'admits an output beside a newly admitted declaration', declaration: true, output: 'a/generated/00-output.sh' },
  { name: 'reports an unexplained output in another generated directory', output: 'b/generated/y.sh', unexplained: true },
  { name: 'reports an unexplained output in a nested directory', output: 'a/generated/nested/y.sh', unexplained: true },
  { name: 'reports an unexplained output beside an unchanged in-scope file', changeSibling: false, unexplained: true },
  { name: 'reports an unexplained output beside an edited then restored in-scope file', revertSibling: true, unexplained: true },
  { name: 'reports a new output beside a changed in-scope file', newOutput: true, unexplained: true },
  { name: 'reports a deleted output', outputEdit: 'delete', unexplained: true },
  { name: 'reports an unexplained output replaced by a symlink', outputEdit: 'symlink', unexplained: true },
  { name: 'reports an unexplained output that was a symlink at base', baseSymlinkOutput: true, unexplained: true },
  { name: 'reports an unexplained output beside a symlinked sibling', symlinkSibling: true, unexplained: true },
  { name: 'admits a repo-root generated output', sibling: 'generated/x.json', output: 'generated/y.sh' },
]) {
  test(`generated sibling scope ${name}`, async t => {
    const topicFile = declaration ? 'a/generated/source/feature.txt' : finding ? 'feature.txt' : sibling;
    const f = scopeRepository(t, {
      baseFiles: { [sibling]: '{"version":0}\n', ...(!newOutput && { [output]: 'VERSION=0\n' }) },
      topicFiles: { [topicFile]: '{"version":1}\n' },
      executable: newOutput ? [] : [output],
      symlinks: baseSymlinkOutput ? { [output]: 'missing-target' } : {},
    });
    if (baseSymlinkOutput) rmSync(join(f.work, output));
    f.writeFiles({
      [output]: 'VERSION=2\n',
      ...(changeSibling && { [sibling]: '{"version":2}\n' }),
      ...(declaration && { [topicFile]: 'fixture producer correction\n' }),
    });
    if (outputEdit !== 'update') {
      f.git('rm', '-f', '--', output);
      if (outputEdit === 'symlink') {
        symlinkSync('missing-target', join(f.work, output));
        f.git('add', '--', output);
      }
    }
    if (symlinkSibling) {
      rmSync(join(f.work, sibling));
      symlinkSync('missing-target', join(f.work, sibling));
      f.git('add', '--', sibling);
    }
    f.git('commit', '-m', 'Regenerate fixture outputs');
    if (revertSibling) {
      f.git('restore', '--source', f.previousHead, '--staged', '--worktree', '--', sibling);
      f.git('commit', '-m', 'Restore fixture sibling');
    }
    let readFindings = false;
    const check = () => observeRemediationScope({ git: args => f.git(...args),
      base: f.git('rev-parse', 'main'), originalHead: f.previousHead, candidate: f.git('rev-parse', 'HEAD'),
      readFindingPaths: () => {
        readFindings = true;
        return finding ? [sibling] : [];
      } });
    const { outsideDiff, admissions } = await check();
    assert.ok(outsideDiff.includes(output));
    if (unexplained) {
      assert.deepEqual(admissions, []);
      assert.deepEqual(outsideDiff, [output]);
    } else {
      assert.equal(readFindings, finding);
      assert.deepEqual(admissions.filter(item => item.source !== 'review'), [
        ...(declaration ? [{ path: sibling, kind: 'state-machine-declaration', evidencePath: topicFile }] : []),
        { path: output, kind: 'generated-sibling', evidencePath: sibling },
      ]);
    }
  });
}

function fixture(t, { paths = '.github/workflows/repair.yml\0', remote, headBefore = oldHead, headAfter = fixedHead,
  brokerFails = false, pushFails = false, failDiff = false, killSwitch = false, headReads = [],
  scopePaths = paths } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wfdrift-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ['modules/worker-pool/lib/hq-gh.sh',
    'modules/worker-pool/lib/shims/gh', 'modules/worker-pool/bin/git-safe']) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  const adapterPath = join(root, 'github-adapter');
  const mintEvents = join(root, 'mint-events');
  const mintCount = () => existsSync(mintEvents) ? readFileSync(mintEvents, 'utf8').trim().split('\n').length : 0;
  writeFileSync(adapterPath, `#!/bin/sh
[ "$*" = 'token --role merge-agent --repo laceyenterprises/repo' ] || exit 1
[ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ] || exit 2
printf '%s\\n' mint >> "${mintEvents}"
printf '%s\\n' '${brokerFails ? '{"ok":false,"code":"broker-unreachable"}'
    : '{"ok":true,"access_token":"ghs_fixture-scoped-token","provider":"github-app-merge-agent"}'}'
exit ${brokerFails ? 75 : 0}
`, { mode: 0o700 });
  const configPath = join(root, 'config.yaml');
  writeFileSync(configPath, 'version: 1\n');
  const env = { HQ_REPO_ROOT: root, GHA_ADAPTER_BIN: adapterPath, AGENT_OS_CONFIG_PATH: configPath, AGENT_OS_ROOT: root,
    ADVERSARIAL_REVIEW_STATE_DIR: join(dirname(configPath), 'state'),
    GH_TOKEN: 'physical-harness-token', WORKER_CLASS: 'codex',
    ...(killSwitch ? { ADVERSARIAL_REMEDIATION_WORKFLOW_PUSH_ESCALATE_TO_MERGE_AGENT: 'false' } : {}) };
  const calls = [];
  let observedHead = remote || headBefore;
  const args = { workspaceDir: '/fixture/workspace', branch: 'feature', workerClass: 'codex',
    repo: 'laceyenterprises/repo', prNumber: 42, commitSha: headAfter, expectedRemoteSha: headBefore,
    requiresWorkflowPush: true, jobId: 'fixture-job', env, retryDelaysMs: [], log: quiet,
    sleepImpl: async (ms) => { calls.push({ type: 'sleep', ms }); },
    execFileImpl: async (command, argv, options) => {
      calls.push({ type: command, argv, env: options?.env });
      if (command === 'git' && argv.includes('log')) {
        if (failDiff) throw new Error('missing commit object');
        if (argv.includes('--patch')) return { stdout: '' };
        return { stdout: argv.includes('--name-only') && !argv.includes('.github/workflows/') ? scopePaths : paths };
      }
      if (command === 'git' && (argv.includes('rev-parse') || argv.includes('merge-base'))) return { stdout: 'c'.repeat(40) };
      if (command === 'git' && argv.includes('check-ref-format')) return { stdout: '' };
      if (command === 'git' && argv.includes('diff')) {
        return { stdout: argv.includes(headBefore) && argv.includes(headAfter) ? scopePaths : paths };
      }
      if (command === 'git' && argv.includes('ls-tree')) return { stdout: '' };
      if (command === 'gh') {
        const read = headReads.length ? headReads.shift() : observedHead;
        if (read instanceof Error) throw read;
        return { stdout: read + '\n' };
      }
      if (command === 'bash') {
        assert.equal(options.env.WORKER_CLASS, 'merge-agent');
        assert.equal(options.env.GH_TOKEN, 'ghs_fixture-scoped-token');
        assert.equal(options.env.MERGE_AGENT_GH_TOKEN, 'ghs_fixture-scoped-token');
        assert.equal(options.env.MERGE_AGENT_BROKER_REQUIRED, '1');
        assert.equal(options.env.OAUTH_BROKER_MERGE_AGENT_PROVIDER, 'github-app-merge-agent');
        assert.equal(options.env.PUSH_REMOTE, 'https://github.com/laceyenterprises/repo.git');
        assert.equal(options.env.EXPECTED_REMOTE_SHA, headBefore);
        assert.match(argv[1], /--force-with-lease/);
        observedHead = headAfter;
        const transcript = '   ' + headBefore.slice(0, 7) + '..' + headAfter.slice(0, 7) + ' fixture -> feature\n';
        if (pushFails) throw Object.assign(new Error('secondary transport rejected'), { stderr: transcript + 'stale info' });
        return { stdout: '', stderr: transcript };
      }
      throw new Error('Unexpected fixture command: ' + command);
    },
  };
  return { args, calls, env, mintCount };
}

function scopeRepository(t, { baseFiles, topicFiles, executable = [], symlinks = {} }) {
  const work = mkdtempSync(join(tmpdir(), 'remediation-scope-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const configPath = join(work, 'config.yaml');
  writeFileSync(configPath, 'version: 1\n');
  const env = { ...process.env, AGENT_OS_CONFIG_PATH: configPath, AGENT_OS_ROOT: work,
    ADVERSARIAL_REVIEW_STATE_DIR: join(dirname(configPath), 'state'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture Author', GIT_AUTHOR_EMAIL: 'author@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture Author', GIT_COMMITTER_EMAIL: 'author@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const writeFiles = files => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), content);
      git('add', '--', path);
    }
  };
  git('init', '-b', 'main');
  git('config', 'core.hooksPath', '/dev/null');
  writeFiles(baseFiles);
  for (const path of executable) {
    chmodSync(join(work, path), 0o755);
    git('update-index', '--chmod=+x', '--', path);
  }
  for (const [path, target] of Object.entries(symlinks)) {
    rmSync(join(work, path));
    symlinkSync(target, join(work, path));
    git('add', '--', path);
  }
  git('commit', '--allow-empty', '-m', 'Create fixture base');
  git('checkout', '-b', 'topic');
  writeFiles(topicFiles);
  git('commit', '-m', 'Create fixture producer');
  return { work, git, writeFiles, env, previousHead: git('rev-parse', 'HEAD') };
}

test('scope requires an exact finding for ordinary edits to an in-scope GitHub file', async t => {
  const path = '.github/workflows/x.yml';
  const f = scopeRepository(t, { baseFiles: { 'feature.txt': 'base' },
    topicFiles: { [path]: 'name: Tests\njobs:\n  test:\n    steps:\n      - run: npm test\n' } });
  f.writeFiles({ [path]: 'name: Unit tests\njobs:\n  test:\n    steps:\n      - name: Run unit tests\n        run: npm test\n' });
  f.git('commit', '-m', 'Rename workflow');
  const check = (citedPaths, blockingPaths = []) => observeRemediationScope({ git: args => f.git(...args),
    base: f.git('rev-parse', 'main'), originalHead: f.previousHead, candidate: f.git('rev-parse', 'HEAD'),
    readGitHubFindingPaths: blockingOnly => blockingOnly ? blockingPaths : citedPaths });
  await assert.rejects(check([]), { code: 'remediation-protected-paths', protectedPaths: [path] });
  await assert.rejects(check(['.github/workflows/y.yml']), { code: 'remediation-protected-paths' });
  assert.deepEqual((await check([path])).outsideDiff, []);

  const original = readFileSync(join(f.work, path), 'utf8');
  f.writeFiles({ [path]: original.replace('npm test', 'npm run verify') });
  f.git('commit', '-m', 'Replace a command without adding steps');
  await assert.rejects(check([path]), { code: 'remediation-ci-surface-added-without-citing-finding' });
  assert.deepEqual((await check([path], [path])).outsideDiff, []);

  f.writeFiles({ [path]: `${original}  lint:\n    steps:\n      - run: npm run lint\n` });
  f.git('commit', '-m', 'Add lint job');
  await assert.rejects(check([path]), { code: 'remediation-ci-surface-added-without-citing-finding' });
  assert.deepEqual((await check([path], [path])).outsideDiff, []);
});

test('scope requires a blocking citation for job deletion, execution inputs and Docker action changes', async t => {
  const workflow = '.github/workflows/x.yml';
  const action = '.github/actions/x/action.yml';
  const jobs = 'jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/github-script@v7\n        with:\n          script: core.info("test")\n';
  const docker = 'name: Fixture\nruns:\n  using: docker\n  image: docker://alpine:3\n  args: [first]\n';
  const f = scopeRepository(t, { baseFiles: {}, topicFiles: { [workflow]: jobs, [action]: docker } });
  for (const [path, text] of [[workflow, 'jobs: {}\n'],
    [workflow, jobs.replace('    runs-on:', '    name: New required context\n    runs-on:')],
    [workflow, jobs.replace('core.info("test")', 'core.info("changed")')],
    [workflow, jobs.replace('ubuntu-latest', 'ubuntu-24.04')],
    [action, docker.replace('alpine:3', 'alpine:3.21')], [action, docker.replace('first', 'second')]]) {
    f.git('reset', '--hard', f.previousHead);
    f.writeFiles({ [path]: text });
    f.git('commit', '-m', 'Change CI execution');
    const check = blocking => observeRemediationScope({ git: args => f.git(...args),
      base: f.git('rev-parse', 'main'), originalHead: f.previousHead, candidate: f.git('rev-parse', 'HEAD'),
      readGitHubFindingPaths: blockingOnly => !blockingOnly || blocking ? [path] : [] });
    await assert.rejects(check(false), { code: 'remediation-ci-surface-added-without-citing-finding' });
    assert.deepEqual((await check(true)).outsideDiff, []);
  }
});

for (const conflict of [false, true]) {
  test(`scope attributes rebased workflow steps to the base ${conflict ? 'after an unrelated conflict' : 'on a clean rebase'}`, async t => {
    const path = '.github/workflows/x.yml';
    const workflow = 'name: Tests\n\non: push\n\njobs:\n  test:\n    steps:\n      - run: npm test\n';
    const feature = 'feature.txt';
    const f = scopeRepository(t, { baseFiles: { [path]: workflow, [feature]: 'original\n' },
      topicFiles: { [path]: workflow.replace('Tests', 'Unit tests'), [feature]: 'topic\n' } });
    f.git('checkout', 'main');
    f.writeFiles({ [path]: `${workflow}      - run: npm run lint\n`, ...(conflict && { [feature]: 'base\n' }) });
    f.git('commit', '-m', 'Add a base workflow step');
    f.git('checkout', 'topic');
    if (conflict) {
      assert.throws(() => f.git('rebase', 'main'), /CONFLICT|could not apply/u);
      f.writeFiles({ [feature]: 'resolved\n' });
      f.git('-c', 'core.editor=true', 'rebase', '--continue');
    } else {
      f.git('rebase', 'main');
    }

    let reads = 0;
    const check = () => observeRemediationScope({ git: args => f.git(...args),
      base: f.git('rev-parse', 'main'), originalHead: f.previousHead, candidate: f.git('rev-parse', 'HEAD'),
      readGitHubFindingPaths: () => { reads++; return []; } });
    assert.deepEqual((await check()).outsideDiff, []);
    assert.equal(reads, 0);

    const rebasedWorkflow = readFileSync(join(f.work, path), 'utf8');
    f.writeFiles({ [path]: `${rebasedWorkflow}      - run: npm run typecheck\n` });
    f.git('commit', '-m', 'Add a candidate workflow step');
    await assert.rejects(check(), { code: 'remediation-ci-surface-added-without-citing-finding' });
  });
}

const moduleDeclaration = 'modules/sample/state-machines.json';
const rootDeclaration = 'state-machines.json';
const stateIndex = 'docs/architecture/STATE-MACHINES.md';

const priorProducer = 'modules/sample/src/producer.mjs';
for (const { name, producer = priorProducer, sources = { objects: [{ codeSources: [producer] }] },
  baseSources = sources,
  declaration = moduleDeclaration, topicPath = producer, index = false, sibling, malformed = false,
  unreadable, changeProducer = false, restore = false, unexplained = [], unproven = Boolean(unreadable) } of [
  { name: 'uses a producer listed in codeSources', index: true },
  { name: 'uses a transition codeSource on a root declaration', declaration: rootDeclaration,
    sources: { objects: [{ transitions: [{ codeSource: priorProducer }] }] } },
  { name: 'uses a source under the declaration directory', sources: { machine: { source: priorProducer } } },
  { name: 'reports a source outside the declaration directory', producer: 'src/other.mjs',
    sources: { machine: { source: 'src/other.mjs' } }, unexplained: [moduleDeclaration] },
  { name: 'reports the declaration when the only PR change is an undeclared path in the same directory',
    topicPath: 'modules/sample/src/other.mjs', unexplained: [moduleDeclaration] },
  { name: 'reports an unparseable candidate declaration even with a changed producer',
    malformed: true, unexplained: [moduleDeclaration] },
  { name: 'reports the declaration when the candidate read fails despite in-directory evidence',
    unreadable: 'candidate', changeProducer: true },
  { name: 'uses directory evidence without reading the base blob',
    unreadable: 'base', changeProducer: true, unproven: false },
  { name: 'reports the declaration when the required base read fails', unreadable: 'base' },
  { name: 'ignores a transition source field on a root declaration',
    declaration: rootDeclaration, sources: { objects: [{ transitions: [{ source: priorProducer }] }] },
    unexplained: [rootDeclaration] },
  { name: 'ignores a bare module producer name', producer: 'producer.mjs', unexplained: [moduleDeclaration] },
  { name: 'reports paths with candidate-only codeSources evidence for a declaration and its index',
    producer: 'src/other.mjs', baseSources: {}, index: true, unexplained: [stateIndex, moduleDeclaration] },
  { name: 'reports paths with candidate-only codeSource evidence from outside the declaration directory',
    producer: 'src/other.mjs', baseSources: {},
    sources: { objects: [{ transitions: [{ codeSource: 'src/other.mjs' }] }] }, unexplained: [moduleDeclaration] },
  { name: 'reports the declaration with a producer restored to base', producer: 'src/other.mjs',
    restore: true, unexplained: [moduleDeclaration] },
  { name: 'does not authorize another output through the refreshed declaration',
    declaration: 'generated/state-machines.json', sibling: 'generated/other.txt', unexplained: ['generated/other.txt'] },
]) {
  test(`declaration refresh ${name}`, async t => {
    const originalSource = 'export const state = "pending";\n';
    const declarationText = (entries, fingerprint) => `${JSON.stringify({ ...entries, sourceProjectionSha256: {
      [producer]: fingerprint,
    } })}\n`;
    const f = scopeRepository(t, {
      baseFiles: { [producer]: originalSource, [declaration]: declarationText(baseSources, 'old'),
        ...(index && { [stateIndex]: '# States\n' }), ...(sibling && { [sibling]: 'old\n' }) },
      topicFiles: { [topicPath]: 'export const state = "complete";\n' },
    });
    f.writeFiles({ [declaration]: malformed ? '{\n' : declarationText(sources, 'new'),
      ...(changeProducer && { [producer]: 'export const state = "settled";\n' }),
      ...(restore && { [producer]: originalSource }),
      ...(index && { [stateIndex]: '# States\n\nComplete\n' }),
      ...(sibling && { [sibling]: 'new\n' }) });
    f.git('commit', '-m', 'Refresh fixture state companions');
    const base = f.git('rev-parse', 'main');
    const candidate = f.git('rev-parse', 'HEAD');
    const unreadableRef = { base, candidate }[unreadable];
    const readError = new Error('Fixture blob read failed');
    let threwReadError = false;
    const check = () => observeRemediationScope({
      git: args => {
        if (args[0] === 'cat-file' && args[2] === `${unreadableRef}:${declaration}`) {
          threwReadError = true;
          throw readError;
        }
        return f.git(...args);
      },
      base, originalHead: f.previousHead, candidate,
    });
    const { outsideDiff, admissions, evidenceUnavailable } = await check();
    assert.equal(threwReadError, unproven);
    assert.deepEqual(evidenceUnavailable, unproven ? ['companion'] : undefined);
    if (unproven || unexplained.length) {
      assert.deepEqual(outsideDiff.filter(path => !admissions.some(item => item.path === path)), unproven ? [declaration] : unexplained);
    } else {
      assert.deepEqual(admissions, [
        { path: declaration, kind: 'state-machine-declaration', evidencePath: producer },
        ...(index ? [{ path: stateIndex, kind: 'generated', evidencePath: declaration }] : []),
      ]);
    }
  });
}

test('generated sibling scope admits an ancestor declaration and its state index transitively', async t => {
  const sibling = 'modules/sample/generated/z-source.json';
  const output = 'modules/sample/generated/00-output.sh';
  const f = scopeRepository(t, {
    baseFiles: { [sibling]: '{}\n', [output]: 'VERSION=0\n',
      [moduleDeclaration]: '{}\n', [stateIndex]: '# States\n' },
    topicFiles: { [sibling]: '{"version":1}\n' },
    executable: [output],
  });
  f.writeFiles({ [sibling]: '{"version":2}\n', [output]: 'VERSION=2\n',
    [moduleDeclaration]: '{"state":"complete"}\n', [stateIndex]: '# States\n\nComplete\n' });
  f.git('commit', '-m', 'Regenerate fixture state companions');
  const { admissions } = await observeRemediationScope({ git: args => f.git(...args), base: f.git('rev-parse', 'main'),
    originalHead: f.previousHead, candidate: f.git('rev-parse', 'HEAD') });
  assert.deepEqual(admissions, [
    { path: output, kind: 'generated-sibling', evidencePath: sibling },
    { path: moduleDeclaration, kind: 'state-machine-declaration', evidencePath: output },
    { path: stateIndex, kind: 'generated', evidencePath: moduleDeclaration },
  ]);
});

for (const { name, declaration = moduleDeclaration, producer = 'modules/sample/src/producer.mjs',
  generated = false, changeProducer = true, unexplained = [], evidencePath = producer,
  fragment = null, declarationEdit = 'update', unrelated = false, executable = [],
  findingOnly = false, revertProducer = false } of [
  { name: 'module declaration follows a scoped producer' },
  { name: 'sibling declaration is unexplained despite a shared directory prefix',
    declaration: 'modules/sample-other/state-machines.json', unexplained: ['modules/sample-other/state-machines.json'] },
  { name: 'an unchanged scoped producer cannot support a declaration', changeProducer: false, unexplained: [moduleDeclaration] },
  { name: 'an edited then restored producer cannot support a declaration', revertProducer: true, unexplained: [moduleDeclaration] },
  { name: 'generated state index follows an admitted module declaration', generated: true },
  { name: 'an admitted declaration does not open unrelated paths', unrelated: true, unexplained: ['outside.txt'] },
  { name: 'root declaration follows a scoped src producer', declaration: rootDeclaration, producer: 'src/producer.mjs' },
  { name: 'root declaration and generated state index cannot admit each other',
    declaration: rootDeclaration, generated: true, changeProducer: false, unexplained: [stateIndex, rootDeclaration] },
  { name: 'a paired fragment can support a declaration', changeProducer: false,
    fragment: 'modules/sample/changes/SAMPLE-01.md', evidencePath: 'modules/sample/changes/SAMPLE-01.md' },
  { name: 'a paired root fragment cannot support a root declaration', declaration: rootDeclaration,
    changeProducer: false, fragment: 'docs/changes/SAMPLE-01.md', generated: true,
    unexplained: [stateIndex, rootDeclaration] },
  { name: 'executable declarations and generated indexes are regular files', generated: true,
    executable: [moduleDeclaration, stateIndex] },
  { name: 'a reviewer-named producer supports a declaration on the second pass', findingOnly: true },
  { name: 'a new declaration is unexplained', declarationEdit: 'add', unexplained: [moduleDeclaration] },
  { name: 'a deleted declaration is unexplained', declarationEdit: 'delete', unexplained: [moduleDeclaration] },
  { name: 'a declaration replaced by a symlink is unexplained', declarationEdit: 'symlink', unexplained: [moduleDeclaration] },
]) {
  test(`remediation scope: ${name}`, t => {
    const f = scopeRepository(t, {
      baseFiles: {
        ...(declarationEdit !== 'add' && { [declaration]: '{}\n' }),
        ...(generated && { [stateIndex]: '# Fixture state machines\n' }),
        ...(fragment && { [`${dirname(fragment)}/README.md`]: '# Fixture changes\n' }),
        ...(findingOnly && { [producer]: 'export const state = "pending";\n' }),
      },
      topicFiles: findingOnly ? { 'original.txt': 'Original PR change\n' }
        : { [producer]: 'export const state = "pending";\n' },
      executable,
    });
    f.writeFiles({
      ...(changeProducer && { [producer]: 'export const state = "complete";\n' }),
      ...(generated && { [stateIndex]: '# Fixture state machines\n\nComplete\n' }),
      ...(fragment && { [fragment]: 'Update fixture state.\n' }),
      ...(unrelated && { 'outside.txt': 'Unrelated fixture change\n' }),
    });
    if (['delete', 'symlink'].includes(declarationEdit)) {
      f.git('rm', '--', declaration);
      if (declarationEdit === 'symlink') {
        symlinkSync('README.md', join(f.work, declaration));
        f.git('add', '--', declaration);
      }
    } else {
      f.writeFiles({ [declaration]: '{"state":"complete"}\n' });
    }
    f.git('commit', '-m', 'Update fixture');
    if (revertProducer) {
      f.git('restore', '--source', f.previousHead, '--staged', '--worktree', '--', producer);
      f.git('commit', '-m', 'Restore fixture producer');
    }
    const reviews = findingOnly ? [{ user: { login: 'lacey-claude-reviewer' },
      commit_id: f.previousHead, state: 'COMMENTED',
      body: `## Non-blocking issues\n- **Producer state**\n  - **File:** \`${producer}\`\n  - **Problem:** Update the producer state.\n` }] : [];
    const result = spawnSync(process.execPath, [
      scopeCompanion,
      f.git('rev-parse', 'main'), f.previousHead, f.git('rev-parse', 'HEAD'),
    ], { cwd: f.work, env: f.env, input: JSON.stringify(reviews), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(result.stdout, '', `Expected a scope observation for ${declaration}`);
    const { outsideDiff, admissions } = JSON.parse(result.stdout);
    if (unexplained.length) {
      assert.deepEqual(outsideDiff.filter(path => !admissions.some(item => item.path === path)), unexplained);
    } else {
      assert.deepEqual(admissions.filter(item => item.source !== 'review'), [
        ...(fragment ? [{ path: fragment, kind: 'paired-fragment', evidencePath: dirname(fragment) }] : []),
        { path: declaration, kind: 'state-machine-declaration', evidencePath },
        ...(generated ? [{ path: stateIndex, kind: 'generated', evidencePath: declaration }] : []),
      ]);
    }
  });
}

test('native scope companion exits successfully with empty stdout for an in-diff repair', t => {
  const f = scopeRepository(t, {
    baseFiles: { 'feature.txt': 'base\n' },
    topicFiles: { 'feature.txt': 'feature\n' },
  });
  f.writeFiles({ 'feature.txt': 'corrected feature\n' });
  f.git('commit', '-m', 'Repair the original PR path');
  const result = spawnSync(process.execPath, [
    scopeCompanion,
    f.git('rev-parse', 'main'), f.previousHead, f.git('rev-parse', 'HEAD'),
  ], { cwd: f.work, env: f.env, input: '[]', encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(withoutConfigSchemaDiagnostics(result.stderr), '');
});

for (const changeRoot of [false, true]) {
  test(`remediation scope: previous-head generated evidence ${changeRoot ? 'cannot support a root declaration' : 'admits its index'}`, async t => {
    const fragment = 'docs/changes/SAMPLE-01.md';
    const index = 'docs/INDEX.md';
    const f = scopeRepository(t, {
      baseFiles: { [rootDeclaration]: '{}\n', [index]: '# Docs\n',
        'docs/changes/README.md': '# Changes\n' },
      topicFiles: { 'src/producer.mjs': 'export const state = "pending";\n' },
    });
    f.writeFiles({ [fragment]: 'Previous remediation note\n', [index]: '# Docs\n\nPrevious\n' });
    f.git('commit', '-m', 'Previous remediation');
    const previous = f.git('rev-parse', 'HEAD');
    // The prior fragment is unchanged here: only previousPaths can support index.
    f.writeFiles({ [index]: '# Docs\n\nRegenerated\n',
      ...(changeRoot && { [rootDeclaration]: '{"state":"complete"}\n' }) });
    f.git('commit', '-m', 'Regenerate index');
    const validate = () => observeRemediationScope({
      base: f.git('rev-parse', 'main'), originalHead: f.previousHead, previous,
      candidate: f.git('rev-parse', 'HEAD'), readFindingPaths: () => [],
      git: async args => (await execFileAsync('git', args, { cwd: f.work, env: f.env })).stdout,
    });
    const { outsideDiff, admissions } = await validate();
    assert.deepEqual(outsideDiff.filter(path => !admissions.some(item => item.path === path)), changeRoot ? [rootDeclaration] : []);
    assert.deepEqual(admissions, [{ path: index, kind: 'generated', evidencePath: fragment }]);
  });
}

test('WFDRIFT-01: an explicit late workflow denial is a bounded recovery candidate', () => {
  const result = classifyGithubAuthOperationalBlocker({ title: 'github-auth',
    reasoning: 'GitHub rejected updating .github/workflows/repo-guards.yml without workflows permission.' });
  assert.equal(result.kind, 'workflow-push-candidate');
  assert.equal(classifyGithubAuthOperationalBlocker({ category: 'github-auth',
    detail: "refusing to update workflow 'repair.yml' without 'workflows' permission" }).kind, 'workflow-push-candidate');
  assert.equal(classifyGithubAuthOperationalBlocker({ category: 'github-auth',
    detail: 'workflow scope was verified, but the token expired' }).kind, 'recoverable');
  for (const reason of ['403 forbidden', 'revoked entitlement', 'contents permission denied',
    'revoked entitlement and missing workflows permission']) {
    assert.equal(classifyGithubAuthOperationalBlocker({ category: 'github-auth', detail: reason }).kind, 'terminal');
  }
});

test('HOLDERPROOF-01: workflow receipt follows explicit push destination despite a fork origin', async t => {
  const { args, calls, env } = fixture(t);
  env.HQ_ROOT = env.HQ_REPO_ROOT;
  const execute = args.execFileImpl;
  args.execFileImpl = async (command, argv, options) => {
    if (command === 'git' && argv.includes('merge-base')) {
      throw Object.assign(new Error('not ancestor'), { code: 1 });
    }
    if (command === 'git' && argv.includes('remote')) {
      return { stdout: 'git@github.com:contributor/repo.git\n' };
    }
    return execute(command, argv, options);
  };
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  const push = calls.find(call => call.type === 'bash');
  assert.equal(push.env.PUSH_REMOTE, 'https://github.com/laceyenterprises/repo.git');
  assert.match(push.argv[1], /"\$PUSH_REMOTE" "\$COMMIT_SHA:refs\/heads\/\$TARGET_BRANCH"/);
  const row = JSON.parse(readFileSync(result.rewriteReceipt, 'utf8'));
  assert.equal(row.repo, 'github.com/laceyenterprises/repo');
  assert.equal(row.oldHead, oldHead);
  assert.equal(row.newHead, fixedHead);
  assert.equal(existsSync(join(env.HQ_ROOT, 'dispatch/branch-rewrites/github.com%2Fcontributor%2Frepo')), false);
  t.diagnostic(`push=${push.env.PUSH_REMOTE}; receipt.repo=${row.repo}; fork receipt absent`);
});

test('WFDRIFT-01: preflight retries transient head reads with bounded backoff', async (t) => {
  const { args, calls } = fixture(t, { headReads: [new Error('TLS handshake timeout'),
    new Error('HTTP 503 service unavailable'), oldHead] });
  args.retryDelaysMs = [1, 2];
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.deepEqual(calls.filter((call) => call.type === 'sleep').map((call) => call.ms), [1, 2]);
  assert.equal(calls.filter((call) => call.type === 'gh').length, 4);
  assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
});

test('WFDRIFT-01: exhausted and permanent preflight failures never push', async (t) => {
  for (const [headReads, expectedReads] of [
    [Array.from({ length: 3 }, () => new Error('connection reset')), 3],
    [[new Error('HTTP 403 forbidden')], 1],
    [['unreadable'], 1],
  ]) {
    const { args, calls } = fixture(t, { headReads });
    args.retryDelaysMs = [1, 2];
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.reason, 'workflow-push-remote-head-unproven');
    assert.equal(result.pushed, false);
    assert.equal(calls.filter((call) => call.type === 'gh').length, expectedReads);
    assert.equal(calls.filter((call) => call.type === 'bash').length, 0);
  }
});

test('WFDRIFT-01: verification retries stale and transient reads without losing native update proof', async (t) => {
  for (const pushFails of [false, true]) {
    const { args, calls } = fixture(t, { pushFails,
      headReads: [oldHead, new Error('TLS handshake timeout'), oldHead, fixedHead] });
    args.retryDelaysMs = [1, 2];
    let recorded = null;
    args.recordNativePublicationImpl = (proof) => {
      assert.equal(calls.filter((call) => call.type === 'gh').length, 1);
      assert.equal(proof.method, 'git-update');
      recorded = proof;
    };
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.pushed, true);
    assert.equal(result.nativePublicationReceipt.headSha, fixedHead);
    assert.equal(result.nativePublicationReceipt.method, 'git-update-and-live-pr-head');
    assert.deepEqual(result.pendingNativePublication, recorded);
    assert.deepEqual(calls.filter((call) => call.type === 'sleep').map((call) => call.ms), [1, 2]);
    assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
  }
});

test('WFDRIFT-01: exhausted verification resumes from retained proof without another push', async (t) => {
  for (const verificationRead of [oldHead, new Error('HTTP 503 service unavailable')]) {
    const { args, calls } = fixture(t, { headReads: [oldHead,
      verificationRead, verificationRead, verificationRead] });
    args.retryDelaysMs = [1, 2];
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.pushed, false);
    assert.equal(result.retryLater, true);
    assert.equal(result.nativePublicationReceipt, undefined);
    assert.equal(result.pendingNativePublication.headSha, fixedHead);
    const resumed = await retryGithubAuthPushOnce({ ...args,
      pendingNativePublication: JSON.parse(JSON.stringify(result.pendingNativePublication)) });
    assert.equal(resumed.pushed, true);
    assert.equal(resumed.nativePublicationReceipt.headSha, fixedHead);
    assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
  }
});

for (const [reviewCase, scopeReviewBody] of [
  ['captured review text', '## Non-blocking issues\n- None.'],
  ['a null review body', null],
]) test(`native publication resume records scope on the verified head with ${reviewCase}`, async t => {
  const { args, calls, env } = fixture(t, { scopePaths: '.github/workflows/repair.yml\0outside.txt\0',
    headReads: [oldHead, oldHead, oldHead, oldHead] });
  args.retryDelaysMs = [1, 2];
  Object.assign(args, { baseBranch: 'main', fallbackRemoteSha: oldHead, scopeReviewBody });
  const first = await retryGithubAuthPushOnce(args);
  assert.equal(first.pushed, false);
  assert.deepEqual(first.pendingNativePublication.scopeObservation.outsideDiff, ['outside.txt']);
  assert.equal(first.pendingNativePublication.scopeObservation.evidenceUnavailable, undefined);
  assert.equal(calls.filter(call => call.type === 'bash').length, 1);
  const resumed = await retryGithubAuthPushOnce({ ...args, pendingNativePublication: first.pendingNativePublication });
  assert.equal(resumed.pushed, true);
  assert.equal(resumed.scopeObservation.headSha, fixedHead);
  assert.deepEqual(resumed.scopeObservation.outsideDiff, ['outside.txt']);
  const { formatRemediationScopeObservation } = await import('../src/remediation-scope-observation.mjs');
  assert.match(formatRemediationScopeObservation({ env, repo: args.repo, prNumber: args.prNumber, headSha: fixedHead }), /"outside\.txt"/u);
  assert.equal(calls.filter(call => call.type === 'bash').length, 1);
});

test('legacy native proof still verifies an already attempted workflow publication', async t => {
  const workflow = '.github/workflows/repair.yml';
  const { args, calls } = fixture(t, { paths: `${workflow}\0`, scopePaths: `${workflow}\0`,
    headReads: [fixedHead] });
  const execute = args.execFileImpl;
  args.execFileImpl = (command, argv, options) => command === 'git' && argv.includes('diff')
    && argv.at(-1) === oldHead ? { stdout: 'feature.txt\0' } : execute(command, argv, options);
  Object.assign(args, { baseBranch: 'main', fallbackRemoteSha: oldHead,
    scopeReviewBody: `## Blocking issues\n- Repair \`${workflow}\`.\n`,
    pendingNativePublication: { schemaVersion: 1, source: 'native-workflow-publisher', method: 'git-update',
      jobId: args.jobId, repo: args.repo, prNumber: args.prNumber, branch: args.branch,
      expectedRemoteSha: oldHead, headSha: fixedHead, observedAt: new Date().toISOString() } });
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.equal(result.nativePublicationReceipt.headSha, fixedHead);
  assert.equal(calls.some(call => call.type === 'bash'), false);
});

test('auth recovery refuses out-of-diff workflow paths before minting or pushing', async t => {
  const workflow = '.github/workflows/repair.yml';
  const { args, calls, mintCount } = fixture(t, { paths: `${workflow}\0`, scopePaths: `${workflow}\0` });
  const execute = args.execFileImpl;
  args.execFileImpl = (command, argv, options) => command === 'git' && argv.includes('diff')
    && argv.at(-1) === oldHead ? { stdout: 'feature.txt\0' } : execute(command, argv, options);
  Object.assign(args, { baseBranch: 'main', fallbackRemoteSha: oldHead, scopeReviewBody: '## Non-blocking issues\n- None.' });
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, false);
  assert.equal(result.reason, 'remediation-protected-paths');
  assert.equal(mintCount(), 0);
  assert.equal(calls.some(call => call.type === 'bash'), false);
});

for (const kind of ['rewrite', 'forward', 'storage-error', 'legacy']) test(`HOLDERPROOF-01: reconciliation reuses receipt evidence: ${kind}`, async t => {
  const { args, calls, env } = fixture(t, { headReads: kind === 'legacy' ? [oldHead, fixedHead] : [oldHead, oldHead, oldHead, fixedHead] });
  env.HQ_ROOT = env.HQ_REPO_ROOT;
  if (kind === 'storage-error') writeFileSync(join(env.HQ_ROOT, 'dispatch'), 'blocked');
  const execute = args.execFileImpl;
  let ancestryReads = 0, recorded = null;
  args.execFileImpl = async (command, argv, options) => {
    if (command === 'git' && argv.includes('merge-base')) {
      ancestryReads++;
      if (kind === 'forward') return { stdout: '' };
      throw Object.assign(new Error('not ancestor'), { code: 1 });
    }
    return execute(command, argv, options);
  };
  args.recordNativePublicationImpl = proof => { recorded = JSON.parse(JSON.stringify(proof)); };
  const initial = kind === 'legacy' ? { pendingNativePublication: {
    schemaVersion: 1, source: 'native-workflow-publisher', method: 'git-update', jobId: args.jobId,
    repo: args.repo, prNumber: args.prNumber, branch: args.branch, expectedRemoteSha: oldHead,
    headSha: fixedHead, observedAt: new Date().toISOString(),
  } } : await retryGithubAuthPushOnce(args);
  const pending = initial.pendingNativePublication;
  const unconfirmed = await retryGithubAuthPushOnce({ ...args, pendingNativePublication: JSON.parse(JSON.stringify(pending)) });
  assert.equal(unconfirmed.pushed, false);
  const resumed = await retryGithubAuthPushOnce({ ...args, pendingNativePublication: JSON.parse(JSON.stringify(recorded)) });
  assert.equal(resumed.pushed, true);
  assert.equal(ancestryReads, 1);
  assert.equal(calls.filter(call => call.type === 'bash').length, kind === 'legacy' ? 0 : 1);
  assert.deepEqual(resumed.pendingNativePublication.rewriteEvidence, recorded.rewriteEvidence);
  if (kind === 'storage-error') assert.equal(resumed.rewriteReceiptError.repo, 'github.com/laceyenterprises/repo');
  else if (kind === 'forward') assert.deepEqual(recorded.rewriteEvidence, {});
  else assert.equal(resumed.rewriteReceipt, recorded.rewriteEvidence.rewriteReceipt);
});

test('WFDRIFT-01: permanent verification errors and expired holds retain proof without active retries', async (t) => {
  for (const verificationRead of [new Error('HTTP 403 forbidden'), oldHead]) {
    const headReads = [oldHead, verificationRead];
    const { args, calls } = fixture(t, { headReads });
    const first = await retryGithubAuthPushOnce(args);
    const pending = { ...first.pendingNativePublication, observedAt: '2020-01-01T00:00:00.000Z' };
    headReads.push(verificationRead);
    const result = await retryGithubAuthPushOnce({ ...args, pendingNativePublication: pending });
    assert.equal(result.pushed, false);
    assert.equal(result.retryLater, false);
    assert.deepEqual(result.pendingNativePublication, pending);
    assert.equal(result.nativePublicationReceipt, undefined);
    const resumed = await retryGithubAuthPushOnce({ ...args, pendingNativePublication: pending });
    assert.equal(resumed.pushed, true);
    assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
  }
});

test('WFDRIFT-01: retained native evidence must match the full recovery identity', async (t) => {
  const f = fixture(t);
  const initial = await retryGithubAuthPushOnce(f.args);
  for (const changed of [{ schemaVersion: 2 }, { source: 'operator' }, { method: 'unknown' },
    { jobId: 'other-job' }, { repo: 'other/repo' }, { prNumber: 43 }, { branch: 'other' },
    { expectedRemoteSha: 'c'.repeat(40) }, { headSha: 'c'.repeat(40) }, { observedAt: 'invalid' }]) {
    const { args, calls } = fixture(t, { remote: fixedHead });
    const result = await retryGithubAuthPushOnce({ ...args,
      pendingNativePublication: { ...initial.pendingNativePublication, ...changed } });
    assert.equal(result.pushed, false);
    assert.equal(result.reason, 'already-published');
    assert.equal(result.nativePublicationReceipt, undefined);
    assert.equal(calls.filter((call) => call.type === 'bash').length, 0);
  }
});

test('WFDRIFT-01: successful push exit without a native transcript never creates publication proof', async (t) => {
  for (const liveHead of [oldHead, fixedHead]) {
    const { args } = fixture(t, { headReads: [oldHead, liveHead] });
    const mocked = args.execFileImpl;
    args.execFileImpl = async (command, argv, options) => {
      const result = await mocked(command, argv, options);
      return command === 'bash' ? { stdout: '', stderr: '' } : result;
    };
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.pushed, false);
    assert.equal(result.nativePublicationReceipt, undefined);
    assert.equal(result.pendingNativePublication, undefined);
    assert.equal(result.alreadyPublished, liveHead === fixedHead ? true : undefined);
  }
});

test('WFDRIFT-01: daemon persists update proof and resumes verification on the next reconcile tick', async (t) => {
  const { env, calls, args } = fixture(t, { headReads: [oldHead,
    ...Array.from({ length: 3 }, () => new Error('TLS handshake timeout'))] });
  const rootDir = env.HQ_REPO_ROOT;
  const stamp = new Date().toISOString();
  createFollowUpJob({ branch: 'fixture/remediation', rootDir, repo: args.repo, prNumber: args.prNumber, reviewerModel: 'claude',
    reviewBody: '## Blocking Issues\n- None.\n\n## Verdict\nRequest changes', reviewPostedAt: stamp });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: stamp, launcherPid: process.pid });
  const workspaceDir = join(rootDir, 'data/follow-up-jobs/workspaces', claimed.job.jobId);
  mkdirSync(workspaceDir, { recursive: true });
  const outputPath = join(workspaceDir, 'last-message.md');
  const replyPath = join(rootDir, 'hq/dispatch/remediation-replies', claimed.job.jobId, 'remediation-reply.json');
  mkdirSync(join(replyPath, '..'), { recursive: true });
  writeFileSync(outputPath, 'GitHub denied the workflow push.\n');
  const reply = { kind: 'adversarial-review-remediation-reply', schemaVersion: 1,
    jobId: claimed.job.jobId, repo: args.repo, prNumber: args.prNumber, outcome: 'blocked',
    summary: 'Workflow push denied.', validation: [], addressed: [], pushback: [], blockers: [],
    operationalBlockers: [{ title: 'github-auth', finding: 'GitHub rejected the workflow without workflows permission.',
      reasoning: 'The physical worker credential cannot publish workflows.',
      commitSha: fixedHead, expectedRemoteSha: oldHead }], reReview: { requested: false, reason: null } };
  writeFileSync(replyPath, JSON.stringify(reply));
  const spawned = markFollowUpJobSpawned({ jobPath: claimed.jobPath, spawnedAt: stamp,
    worker: { model: 'codex', processId: 9004, state: 'spawned', workspaceDir: relative(rootDir, workspaceDir),
      outputPath: relative(rootDir, outputPath), replyPath, logPath: relative(rootDir, join(workspaceDir, 'worker.log')) } });
  const job = { ...spawned.job, branch: args.branch, revisionRef: oldHead };
  writeFileSync(claimed.jobPath, JSON.stringify(job));
  const testEnv = { HQ_REPO_ROOT: rootDir, HQ_ROOT: join(rootDir, 'hq'),
    // The fixture may live under the real deployment's owned TMPDIR. Its fake
    // deployment must stay separate from the fixture's mutable workspace.
    AGENT_OS_DEPLOY_CHECKOUT: join(rootDir, 'deploy'),
    GHA_ADAPTER_BIN: env.GHA_ADAPTER_BIN,
    ADVERSARIAL_REMEDIATION_WORKFLOW_PUSH_ESCALATE_TO_MERGE_AGENT: 'true' };
  const previousEnv = Object.fromEntries(Object.keys(testEnv).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  allowFixtureCustody(testEnv.AGENT_OS_DEPLOY_CHECKOUT);
  Object.assign(process.env, testEnv);
  let rereviews = 0;
  const reconcile = (currentJob) => reconcileFollowUpJob({ rootDir, job: currentJob,
    jobPath: claimed.jobPath, isWorkerRunning: () => false,
    resolvePRLifecycleImpl: async () => null, postCommentImpl: async () => ({ posted: true }),
    requestRereviewWakeImpl: () => ({ requested: true }),
    requestReviewRereviewImpl: () => {
      rereviews += 1;
      return { triggered: true, status: 'pending' };
    },
    execFileImpl: async (command, argv, options) => {
      if (command === 'git' && ['cat-file', 'update-ref', 'bundle'].some(subcommand => argv.includes(subcommand))) {
        return { stdout: '' };
      }
      if (command === 'gh' && calls.filter((call) => call.type === 'gh').length > 0) {
        const persisted = JSON.parse(readFileSync(claimed.jobPath, 'utf8'));
        assert.equal(persisted.operationalBlockerRecovery.retry.pendingNativePublication.headSha, fixedHead);
        assert.equal(persisted.operationalBlockerRecovery.retry.nativePublicationReceipt, undefined);
      }
      return args.execFileImpl(command, argv, options);
    }, log: quiet,
  });
  const first = await reconcile(job);
  assert.equal(first.action, 'active', first.reason);
  assert.equal(first.reason, 'workflow-publication-verification-pending');
  assert.equal(rereviews, 0);
  const persisted = JSON.parse(readFileSync(claimed.jobPath, 'utf8'));
  assert.equal(persisted.status, 'in_progress');
  assert.deepEqual(persisted.remediationPlan, job.remediationPlan);
  assert.equal(persisted.operationalBlockerRecovery.retry.pushed, false);
  const result = await reconcile(persisted);
  assert.equal(result.action, 'completed');
  assert.equal(result.job.operationalBlockerRecovery.retry.pushed, true);
  assert.equal(result.job.operationalBlockerRecovery.retry.nativePublicationReceipt.headSha, fixedHead);
  assert.equal(rereviews, 1);
  assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
  assert.deepEqual(JSON.parse(readFileSync(replyPath, 'utf8')), reply);
});

test('WFDRIFT-01: outgoing workflow commits choose scoped transport despite stale job paths', async (t) => {
  const { args, calls, env } = fixture(t);
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.equal(result.workflowPush.source, 'workspace-commits');
  assert.equal(result.workflowPush.provider, 'github-app-merge-agent');
  assert.ok(calls.find((call) => call.type === 'git' && call.argv.includes(oldHead + '..' + fixedHead)));
  assert.equal(env.GH_TOKEN, 'physical-harness-token');
  assert.equal(env.WORKER_CLASS, 'codex');
  assert.equal(JSON.stringify(result).includes('fixture-scoped-token'), false);
});

test('WFDRIFT-01: uncertain, empty, malformed or unrelated outgoing paths never mint or push', async (t) => {
  for (const options of [{ failDiff: true }, { paths: '' }, { paths: 'src/code.mjs\0' },
    { paths: '.github/workflows/repair.yml' }, { killSwitch: true }]) {
    const { args, calls, mintCount } = fixture(t, options);
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.pushed, false);
    assert.equal(mintCount(), 0);
    assert.equal(calls.some((call) => call.type === 'bash'), false);
  }
});

test('WFDRIFT-01: broker uncertainty withholds publication', async (t) => {
  const { args, calls, mintCount } = fixture(t, { brokerFails: true });
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, false);
  assert.equal(mintCount(), 1);
  assert.equal(calls.some((call) => call.type === 'bash'), false);
});

test('WFDRIFT-01: existing target never claims a new push and moved heads never publish', async (t) => {
  for (const remote of [fixedHead, 'c'.repeat(40)]) {
    const { args, calls } = fixture(t, { remote });
    const result = await retryGithubAuthPushOnce(args);
    assert.equal(result.pushed, false);
    assert.equal(result.reason, remote === fixedHead ? 'already-published' : 'pr-head-moved');
    assert.equal(calls.some((call) => call.type === 'bash'), false);
  }
});

test('WFDRIFT-01: ambiguous push failure requires a fresh exact target read', async (t) => {
  const { args, calls } = fixture(t, { pushFails: true });
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.equal(result.reason, 'push-succeeded-remote-confirmed');
  assert.equal(calls.filter((call) => call.type === 'bash').length, 1);
  assert.equal(calls.filter((call) => call.type === 'gh').length, 2);
});

test('WFDRIFT-01: ordinary auth recovery preserves the physical entitlement', async (t) => {
  const { args, calls } = fixture(t);
  const configPath = args.env.AGENT_OS_CONFIG_PATH;
  writeFileSync(configPath, 'version: 1\nfactory_custody:\n  excluded_repositories: [laceyenterprises/other]\n');
  const priorConfig = process.env.AGENT_OS_CONFIG_PATH;
  process.env.AGENT_OS_CONFIG_PATH = configPath;
  t.after(() => {
    if (priorConfig === undefined) delete process.env.AGENT_OS_CONFIG_PATH;
    else process.env.AGENT_OS_CONFIG_PATH = priorConfig;
  });
  args.requiresWorkflowPush = false;
  args.env.WORKFLOW_PUSH_SCOPED = '1';
  args.execFileImpl = async (command, argv, options) => {
    calls.push({ type: command });
    if (command === 'git') {
      if (argv.includes('get-url')) return { stdout: 'https://github.com/laceyenterprises/repo.git\n' };
      assert.deepEqual(argv.slice(-4), ['merge-base', '--is-ancestor', oldHead, fixedHead]);
      return { stdout: '' };
    }
    assert.equal(command, 'bash');
    assert.equal(options.env.WORKER_CLASS, 'codex');
    assert.equal(options.env.WORKFLOW_PUSH_SCOPED, '0');
    assert.equal(options.env.PUSH_REMOTE, 'origin');
    return { stdout: '' };
  };
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.equal(calls.filter(call => call.type === 'bash').length, 1);
  assert.equal(calls.filter(call => call.type === 'git').length, 2);
  assert.equal(calls.length, 3);
});

test('WFDRIFT-01: native Git history retains an intermediate workflow edit reverted at the tip', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'wfdrift-git-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(['init']);
  git(['config', 'user.name', 'Fixture Worker']);
  git(['config', 'user.email', 'fixture@example.com']);
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git(['add', '.']); git(['commit', '-m', 'base']);
  const headBefore = git(['rev-parse', 'HEAD']);
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/repair.yml'), 'name: fixture\n');
  git(['add', '.']); git(['commit', '-m', 'workflow repair']);
  git(['rm', '.github/workflows/repair.yml']); git(['commit', '-m', 'reverted repair']);
  const headAfter = git(['rev-parse', 'HEAD']);
  const { args, mintCount } = fixture(t, { headBefore, headAfter });
  args.workspaceDir = repo;
  const mocked = args.execFileImpl;
  args.execFileImpl = (command, argv, options) => command === 'git'
    ? execFileAsync(command, argv, options) : mocked(command, argv, options);
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.deepEqual(result.workflowPush.paths, ['.github/workflows/repair.yml']);
  assert.equal(mintCount(), 1);
});


test('WFDRIFT-01: native ownership guard is scoped to the workspace across preservation and history reads', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'wfdrift-trusted-git-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(['init', '-b', 'feature']); git(['config', 'user.name', 'Fixture Worker']);
  git(['config', 'user.email', 'fixture@example.com']);
  writeFileSync(join(repo, 'base'), 'base\n'); git(['add', '.']); git(['commit', '-m', 'base']);
  const headBefore = git(['rev-parse', 'HEAD']);
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/repair.yml'), 'name: fixture\n');
  git(['add', '.']); git(['commit', '-m', 'workflow repair']);
  const headAfter = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/feature', headBefore]);
  git(['replace', headAfter, headBefore]);
  const guardEnv = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '0' };
  await assert.rejects(execFileAsync('git', ['-C', repo, 'cat-file', '-e', headAfter + '^{commit}'],
    { env: guardEnv, timeout: 15000 }), /dubious ownership|unsafe repository/i);
  const rawCalls = [];
  const nativeGit = (command, argv, options = {}) => {
    rawCalls.push(argv);
    return execFileAsync(command, argv, { ...options, env: guardEnv });
  };
  const preserved = await preserveUnpushedCommit({ hqRoot: join(repo, 'hq'), workspaceDir: repo,
    repo: 'laceyenterprises/repo', prNumber: 42, jobId: 'fixture-job', commitSha: headAfter,
    observedAt: '2026-10-09T03:15:00.000Z', execFileImpl: nativeGit });
  assert.equal(preserved.preserved, true);
  assert.match((await execFileAsync('git', ['bundle', 'list-heads', preserved.path])).stdout, new RegExp(headAfter));
  const { args } = fixture(t, { headBefore, headAfter });
  const mocked = args.execFileImpl;
  args.workspaceDir = repo; args.branch = ''; args.expectedRemoteSha = null;
  args.execFileImpl = (command, argv, options) => command === 'git'
    ? nativeGit(command, argv, options) : mocked(command, argv, options);
  const recovered = await retryGithubAuthPushOnce(args);
  assert.equal(recovered.pushed, true);
  assert.deepEqual(recovered.workflowPush.paths, ['.github/workflows/repair.yml'],
    'replacement refs cannot hide actual outgoing workflow history');
  assert.equal(rawCalls.length, 9, 'cat-file, two update-ref, two bundle, log, two rev-parse and receipt ancestry');
  assert.ok(rawCalls.some(argv => argv.includes('merge-base') && argv.includes('--is-ancestor')));
  for (const argv of rawCalls) {
    assert.ok(argv.includes('--no-replace-objects'));
    assert.ok(argv.includes('safe.directory=' + resolve(repo)));
    assert.equal(argv.includes('safe.directory=*'), false);
  }
});

test('WFDRIFT-01: authentic localized Git suffix never relaxes native publication proof', async (t) => {
  const { args } = fixture(t);
  const mocked = args.execFileImpl;
  args.execFileImpl = async (command, argv, options) => {
    const result = await mocked(command, argv, options);
    // The phrase is Git's French gettext translation. The installed Git's
    // native forced-push line remained English; this is a refusal fixture.
    return command === 'bash' ? { stdout: '', stderr: ' + ' + oldHead.slice(0, 7) + '...'
      + fixedHead.slice(0, 7) + ' fixture -> feature (mise à jour forcée)\n' } : result;
  };
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, false);
  assert.equal(result.reason, 'publication-observed-without-native-update-proof');
  assert.equal(result.nativePublicationReceipt, undefined);
});

test('WFDRIFT-01: scoped push shell never reselects physical credentials', async (t) => {
  const { args, env, mintCount } = fixture(t);
  const marker = join(env.HQ_REPO_ROOT, 'shell-marker');
  const shim = join(env.HQ_REPO_ROOT, 'modules/worker-pool/bin/git-safe');
  writeFileSync(shim, '#!/bin/sh\n[ "$GH_TOKEN" = ghs_fixture-scoped-token ] || exit 71\n[ "$WORKER_CLASS" = merge-agent ] || exit 72\n[ "$GIT_CONFIG_VALUE_1" = "!gh auth git-credential" ] || exit 73\n[ "$LC_ALL:$LANG:$LANGUAGE" = C:C:C ] || exit 75\ntouch "$SHELL_MARKER"\necho "$EXPECTED_REMOTE_SHA..$COMMIT_SHA fixture -> $TARGET_BRANCH" >&2\n');
  chmodSync(shim, 0o755);
  writeFileSync(join(env.HQ_REPO_ROOT, 'modules/worker-pool/lib/hq-gh.sh'), 'exit 74\n');
  args.env = { ...env, SHELL_MARKER: marker, LC_ALL: 'fr_FR.UTF-8',
    LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr', LC_MESSAGES: 'fr_FR.UTF-8' };
  const mocked = args.execFileImpl;
  args.execFileImpl = async (command, argv, options) => {
    const result = await mocked(command, argv, options);
    return command === 'bash' ? execFileAsync(command, argv, options) : result;
  };
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, true);
  assert.equal(existsSync(marker), true);
  assert.equal(args.env.LC_ALL, 'fr_FR.UTF-8', 'publisher locale is isolated from its parent');
  assert.equal(mintCount(), 1);
});

test('WFDRIFT-01: reconcile preserves bundle, final-round suppression and the 2/2 cap', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'wfdrift-reconcile-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(['init']); git(['config', 'user.name', 'Fixture Worker']);
  git(['config', 'user.email', 'fixture@example.com']);
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git(['add', '.']); git(['commit', '-m', 'base']);
  const headBefore = git(['rev-parse', 'HEAD']);
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/repair.yml'), 'name: fixture\n');
  git(['add', '.']); git(['commit', '-m', 'workflow repair']);
  const headAfter = git(['rev-parse', 'HEAD']);
  const f = fixture(t, { headBefore, headAfter });
  let retryRequests = 0;
  const job = { repo: 'laceyenterprises/repo', prNumber: 42, jobId: 'fixture-job', branch: 'feature', baseBranch: 'main',
    revisionRef: headBefore, changedPaths: ['base.txt'], finalRound: 'comment-only',
    remediationPlan: { currentRound: 2, maxRounds: 2 } };
  const result = await recoverGithubAuthOperationalBlocker({
    reply: { operationalBlockers: [{ title: 'github-auth', commitSha: headAfter,
      expectedRemoteSha: headBefore, reasoning: 'GitHub rejected the workflow repair without workflows permission.' }] },
    hqRoot: join(repo, 'hq'), workspaceDir: repo, job, worker: { model: 'codex' },
    completedAt: '2026-10-09T01:30:00.000Z', rootDir: repo,
    resolveWorkerClass: () => 'codex', buildRereviewResult: () => { throw new Error('no rereview'); },
    requestReviewRereviewImpl: () => { throw new Error('no rereview'); },
    execFileImpl: execFileAsync, env: f.env,
    retryGithubAuthPushOnceImpl: async (params) => {
      retryRequests += 1;
      assert.equal(params.requiresWorkflowPush, true);
      assert.equal(params.commitSha, headAfter);
      return retryGithubAuthPushOnce({ ...f.args, ...params,
        execFileImpl: f.args.execFileImpl, retryDelaysMs: [] });
    },
  });
  assert.equal(retryRequests, 1);
  assert.equal(result.operationalBlockerRecovery.rescue.preserved, true);
  assert.equal(result.operationalBlockerRecovery.retry.pushed, true);
  assert.equal(result.rereview, null);
  assert.deepEqual(result.job.remediationPlan, { currentRound: 2, maxRounds: 2 });
  assert.equal(result.job.completion, undefined);
});

test('WFDRIFT-01: extraction selects preserved work rather than the preceding explicit lease', () => {
  assert.equal(extractCommitShaFromOperationalBlocker({ title: 'github-auth', expectedRemoteSha: oldHead,
    reasoning: 'Lease used ' + oldHead + '. Local remediation is preserved through ' + fixedHead + '.' }), fixedHead);
  assert.equal(extractCommitShaFromOperationalBlocker({ title: 'github-auth', expectedRemoteSha: oldHead,
    reasoning: 'Lease ' + oldHead + '; local commits ' + fixedHead + ' and ' + 'c'.repeat(40) }), null);
});

test('WFDRIFT-01: operator publication during an unsuccessful native push never gets a native receipt', async (t) => {
  const { args } = fixture(t);
  const mocked = args.execFileImpl;
  args.execFileImpl = async (command, argv, options) => {
    if (command === 'bash') {
      await mocked(command, argv, options);
      throw Object.assign(new Error('native push rejected; another owner published'), { stderr: 'stale info' });
    }
    return mocked(command, argv, options);
  };
  const result = await retryGithubAuthPushOnce(args);
  assert.equal(result.pushed, false);
  assert.equal(result.reason, 'publication-observed-without-native-update-proof');
  assert.equal(result.nativePublicationReceipt, undefined);
});
