import './helpers/rate-limit-state-isolation.mjs';
import { localGitHubRemote } from './helpers/local-github-remote.mjs';
import { renderHammerProcedure } from '../src/hammer-procedure.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutConfigSchemaDiagnostics } from './helpers/config-schema-diagnostic.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs, { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchHammerPr } from '../src/hammer-pr-read.mjs';
import { normalizeVerifiedCloserCommit } from '../src/head-closer-commit-suppression.mjs';
import { buildHamTerminalRemediationEvidenceFromGroundTruth } from '../src/ama/dispatch-closer.mjs';
import { amaAuthoritativeReviewerLoginsForModel } from '../src/ama/reviewer-authority.mjs';
import { activeHammerPublication, hammerPublicationPath, withHammerPublication } from '../src/ama/hammer-publication-ownership.mjs';
import { readRequiredScopeEvidence } from '../src/remediation-scope-ci.mjs';
import { publishPushedHammerAttestation } from '../src/ama/hammer-pushed-attestation.mjs';
import { formatRemediationScopeObservation } from '../src/remediation-scope-observation.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/hammer-api-publish.mjs', import.meta.url));
const ownedCli = fileURLToPath(new URL('../bin/hammer-owned-publication.mjs', import.meta.url));
const progressCli = fileURLToPath(new URL('../bin/hammer-progress.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const beforeSha = 'a'.repeat(40), localSha = 'b'.repeat(40), publishedSha = 'c'.repeat(40);
const rebasedSha = 'd'.repeat(40);
const reducedSha = 'e'.repeat(40);
const launchRequestId = 'lrq_publication-fixture', runId = 'wrun_publication-fixture';
const subject = { repo: 'fixture/repo', prNumber: 1 };
const networkClockFixture = join(repoRoot, 'test/fixtures/virtual-hammer-network-clock.mjs');

function fixture(t, scenario, target = 'pr', { reviews = [], ancestry = 'ahead',
  outsidePath = 'unrelated.txt', scopeCheck = null, onBase = Boolean(scopeCheck),
  failingCheckReads = 0, failingReviewReads = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hammer-api-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const callsFile = join(root, 'calls.json');
  writeFileSync(callsFile, '[]');
  const delaysFile = join(root, 'network-delays');
  writeFileSync(delaysFile, '');
  for (const command of ['gh', 'git']) {
    writeFileSync(join(root, command), `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const command = ${JSON.stringify(command)};
const scenario = ${JSON.stringify(scenario)};
const target = ${JSON.stringify(target)};
const outsidePath = ${JSON.stringify(outsidePath)};
const scopeCheck = ${JSON.stringify(scopeCheck)};
const onBase = ${JSON.stringify(onBase)};
const failingCheckReads = ${JSON.stringify(failingCheckReads)};
const callsFile = ${JSON.stringify(callsFile)};
const args = process.argv.slice(2);
if (args[0] === '--no-replace-objects') args.shift();
const before = ${JSON.stringify(beforeSha)}, local = ${JSON.stringify(localSha)}, published = ${JSON.stringify(publishedSha)};
const reduced = ${JSON.stringify(reducedSha)}, protectedPath = '.github/workflows/ci.yml';
const input = args.includes('--input') ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
const key = command === 'gh' ? (args[0] === 'pr' || args[1]?.endsWith('/pulls/1') ? 'pr' : args[1] === 'graphql'
  ? (args.some(arg => arg.includes('updatePullRequestBranch')) ? 'rebase' : 'mutation')
  : args[1]?.includes('/branches/') ? 'source' : 'verification')
  : args[0] === 'fetch' ? 'fetch-' + (args.at(-1) === before ? 'before' : 'published') : args[0];
const calls = JSON.parse(readFileSync(callsFile, 'utf8'));
const attempt = calls.filter(call => call.key === key).length + 1;
calls.push({ key, args, input, freshCredential: process.env.GH_TOKEN === 'synthetic-refreshed-hammer',
  helper: process.env['GIT_CONFIG_VALUE_' + (Number(process.env.GIT_CONFIG_COUNT) - 1)] });
writeFileSync(callsFile, JSON.stringify(calls));
const fail = message => { process.stderr.write(message); process.exit(1); };
if (scenario === 'recover' && ['pr', 'mutation', 'verification', 'fetch-before', 'fetch-published'].includes(key) && attempt === 1)
  fail(command === 'git' ? 'fatal: early EOF' : 'TLS handshake timeout');
if (key === target) {
  if (scenario === 'credential') fail('git-credential-refresh-failed\\n');
  if (scenario === 'exhaust') fail('HTTP 503 Service Unavailable');
  if (scenario === 'permanent') fail(command === 'git' ? 'fatal: Authentication failed' : 'HTTP 403 Forbidden');
  if (scenario === 'ambiguous' && attempt === 1) fail('TLS handshake timeout');
  if (scenario === 'ambiguous') fail('HTTP 422 expected head does not match');
  if (scenario === 'head-race') fail('HTTP 422 expected head does not match');
  if (scenario === 'malformed') { process.stdout.write('{'); process.exit(0); }
}
if (command === 'gh') {
  if (args[0] === 'pr') process.stdout.write(JSON.stringify({ headRefOid: ${JSON.stringify(rebasedSha)} }));
  else if (key === 'pr') process.stdout.write(JSON.stringify({ head: { ref: 'worker', sha: before,
    repo: { full_name: process.env.FIXTURE_SOURCE_REPO || 'fixture/repo' } },
    base: { sha: '0'.repeat(40), ...(scenario === 'scope-base' || scopeCheck ? { ref: 'main' } : {}) } }));
  else if (args.at(-1)?.includes('/reviews?')) {
    if (calls.filter(call => call.args.at(-1) === args.at(-1)).length <= ${failingReviewReads}) {
      fail('TLS handshake timeout');
    }
    process.stdout.write(JSON.stringify([${JSON.stringify(reviews)}]));
  }
  else if (args.at(-1)?.includes('/compare/')) process.stdout.write(JSON.stringify({ status: ${JSON.stringify(ancestry)} }));
  else if (scopeCheck && args.at(-1)?.includes('/rules/branches/')) process.stdout.write(JSON.stringify([[]]));
  else if (scopeCheck && args.at(-1)?.endsWith('/protection/required_status_checks')) {
    process.stdout.write(JSON.stringify({ checks: [{ context: 'Required tests', app_id: 12 }] }));
  }
  else if (scopeCheck && args.at(-1)?.includes('/check-runs?')) {
    if (calls.filter(call => call.args.at(-1) === args.at(-1)).length <= failingCheckReads) {
      fail('TLS handshake timeout');
    }
    const rows = args.at(-1).includes(before) ? [scopeCheck] : [];
    process.stdout.write(JSON.stringify([{ total_count: rows.length, check_runs: rows }]));
  }
  else if (key === 'source') process.stdout.write(JSON.stringify({ commit: { sha: scenario === 'head-race' ? 'd'.repeat(40) : before } }));
  else if (key === 'mutation') process.stdout.write(JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: published } } } }));
  else if (key === 'rebase') process.stdout.write(JSON.stringify({ data: { updatePullRequestBranch: { pullRequest: {
    headRefOid: ${JSON.stringify(rebasedSha)}, number: Number(process.env.FIXTURE_REBASE_PR || 1),
    repository: { nameWithOwner: process.env.FIXTURE_REBASE_REPO || 'fixture/repo' }
  } } } }));
  else if (key === 'verification') process.stdout.write(JSON.stringify({ commit: { tree: { sha: scenario === 'tree-mismatch' ? 'wrong' : 'tree' } } }));
  else fail('unexpected gh call');
} else {
  if (key === 'merge-base') {
    if (args[1] !== '--is-ancestor') { process.stdout.write('0'.repeat(40)); process.exit(0); }
    process.exit(args[2] === local ? (scenario === 'ancestor' ? 0 : 1) : 0);
  }
  if (key === 'rev-list') { process.stdout.write(args.includes('--count') ? (scenario === 'multiple' ? '2' : '1') : (scenario === 'merge' ? 'local before other' : 'local before')); process.exit(0); }
  if (['status', 'check-ref-format', 'reset', 'read-tree', '--literal-pathspecs'].includes(key) || key.startsWith('fetch-')) process.exit(0);
  if (key === 'write-tree') { process.stdout.write('tree'); process.exit(0); }
  if (key === '-c' && args.includes('commit-tree')) { process.stdout.write(reduced); process.exit(0); }
  if (key === 'ls-remote') {
    const ref = args.at(-1);
    process.stdout.write((ref === 'refs/heads/worker' ? before : '0'.repeat(40)) + '\\t' + ref + '\\n');
    process.exit(0);
  }
  if (key === 'remote') {
    process.stdout.write(process.env.FIXTURE_GIT_PUSH_URL || 'https://github.com/fixture/repo.git');
    process.exit(0);
  }
  if (key === 'push') {
    const flag = process.env.FIXTURE_GIT_UP_TO_DATE ? '=' : ' ';
    const remote = process.env.FIXTURE_GIT_REMOTE || 'https://github.com/fixture/repo.git';
    process.stdout.write('To ' + remote + '\\n' + flag + '\\t' + args.at(-1) + '\\tfixture update\\nDone\\n');
    process.exit(0);
  }
  if (key === 'ls-tree') {
    if (args.at(-1) === ':(literal)' + protectedPath) {
      if (scenario === 'workflow-in-scope' || (scenario === 'workflow-out-of-scope' && args[1] === local)) {
        process.stdout.write('100644 blob ' + args[1] + '\\t' + protectedPath);
      }
      process.exit(0);
    }
    if (args.at(-1) === ':(literal)' + outsidePath) {
      if (onBase) process.stdout.write('100644 blob old\\t' + outsidePath);
      process.exit(0);
    }
    process.stdout.write((scenario === 'executable' ? '100755' : '100644') + ' blob ' + ([local, reduced].includes(args[2]) ? 'new' : 'old') + '\\tfile\\0');
    if (scenario === 'out-of-scope' && args[2] === local && args[1] === '-rz') {
      process.stdout.write('100644 blob new\\t' + outsidePath + '\\0');
    }
    if (scenario === 'workflow-out-of-scope' && args[1] === '-rz' && args[2] === local) {
      process.stdout.write('100644 blob ' + local + '\\t' + protectedPath + '\\0');
    }
    if (scenario === 'workflow-in-scope' && args[1] === '-rz') {
      process.stdout.write('100644 blob ' + args[2] + '\\t' + protectedPath + '\\0');
    }
  }
  else if (key === 'cat-file') {
    if (['workflow-in-scope', 'workflow-out-of-scope'].includes(scenario) && args[1] === 'blob') {
      process.stdout.write('jobs:\\n  test:\\n    steps:\\n      - run: npm test\\n');
      if (args[2] === local) process.stdout.write('      - run: npm run lint\\n');
    } else process.stdout.write('a');
  }
  else if (key === 'rev-parse' && args.includes('--quiet') && args.at(-1) === before + '^{commit}') {
    process.stdout.write(before + '\\n');
  }
  else if (key === 'rev-parse') process.stdout.write(args.includes('--is-shallow-repository') ? 'false\\n'
    : args.at(-1).endsWith('^{tree}') ? (args.at(-1) === before + '^{tree}' ? 'previous-tree\\n' : 'tree\\n') : local + '\\n');
  else if (key === 'diff' || (key === 'log' && args.includes('--name-only'))) {
    if (scenario === 'workflow-out-of-scope' && args.at(-1) === 'tree') {
      if (args.includes(local)) process.stdout.write(protectedPath + '\\0');
      else process.stdout.write('file\\0');
      process.exit(0);
    }
    process.stdout.write('file\\0');
    if (scenario === 'out-of-scope' && args.includes(local)) process.stdout.write(outsidePath + '\\0');
    if (scenario === 'workflow-out-of-scope' && args.includes(local)) process.stdout.write('.github/workflows/ci.yml\\0');
    if (scenario === 'workflow-in-scope') process.stdout.write(protectedPath + '\\0');
  }
  else if (key === 'log') process.stdout.write(args.some(arg => arg.includes('%an%x00'))
    ? ['Hammer', 'hammer@example.invalid', '2030-01-01T00:00:00Z', 'Hammer', 'hammer@example.invalid', '2030-01-01T00:00:00Z', 'HAM\\ntrailers\\n'].join('\\0')
    : args.includes(reduced) ? 'HAM\\n\\nExcluded-Protected-Paths: ["' + protectedPath + '"]\\n' : 'HAM\\ntrailers\\n');
  else fail('unexpected git call');
}
`, { mode: 0o755 });
  }
  const controllerPath = join(root, 'controller.json');
  writeFileSync(controllerPath, JSON.stringify({ schemaVersion: 1, launchRequestId, runId, ...subject,
    state: 'running', controllerPid: process.pid,
    startedAt: '2030-01-01T00:00:00.000Z', token: 'synthetic' }));
  const configPath = join(root, 'config.yaml');
  writeFileSync(configPath, 'version: 1\n');
  const fixtureEnv = { ...process.env, PATH: `${root}:${process.env.PATH}`,
    AGENT_OS_CONFIG_PATH: configPath, AGENT_OS_ROOT: root, ADVERSARIAL_REVIEW_STATE_DIR: join(root, 'data'),
    HAM_ROOT_DIR: root, HAM_HQ_ROOT: root, HQ_WORKER_RUN_ID: runId,
    HQ_LAUNCH_REQUEST_ID: launchRequestId, AGENT_OS_WORKER_LRQ_ID: launchRequestId, LAUNCH_REQUEST_ID: launchRequestId,
    HAM_CONTROLLER_RECORD: controllerPath, HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'synthetic' };
  for (const name of [
    'GH_TOKEN', 'GITHUB_TOKEN', 'HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN',
    'HAMMER_LACEY_GH_TOKEN_EXPIRES_AT', 'MERGE_AGENT_GH_TOKEN_EXPIRES_AT',
    'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND', 'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND',
    'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND',
  ]) delete fixtureEnv[name];
  const invoke = (args, env = {}, preloads = []) => exec(process.execPath,
    ['--import', networkClockFixture, ...preloads.flatMap(path => ['--import', path]), ...args], {
    env: { ...fixtureEnv, HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer', ...env, HAM_TEST_NETWORK_DELAYS: delaysFile },
    // This outer fixture watchdog covers a chain of local commands and CI reads.
    // The operation deadlines and virtual transport retry clock run inside the CLI.
    timeout: 60_000,
  });
  const owned = async (args, env) => JSON.parse((await invoke([ownedCli, subject.repo, String(subject.prNumber), ...args], env)).stdout);
  return {
    root,
    publicationOptions: { rootDir: root, env: fixtureEnv, ...subject },
    run: async (env = {}) => JSON.parse((await invoke([cli, subject.repo, String(subject.prNumber)], env)).stdout),
    rebase: (head, env) => owned(['rebase', head, 'fixture-pr-id'], { HAM_PUBLICATION_BASE: '0'.repeat(40), ...env }),
    push: env => owned(['head', localSha, 'worker', beforeSha], env),
    pushWithExecutor: preload => invoke([ownedCli, subject.repo, String(subject.prNumber), 'head', localSha, 'worker', beforeSha], {}, [preload]),
    progress: head => invoke([progressCli, 'remediation-pushed', head]),
    calls: () => JSON.parse(readFileSync(callsFile, 'utf8')),
    delays: () => readFileSync(delaysFile, 'utf8').trim().split('\n').filter(Boolean).map(Number),
  };
}

const evidencePath = (root, launch = launchRequestId, run = runId) =>
  join(root, 'dispatch', launch, 'hammer-publications', run, basename(hammerPublicationPath(root, subject)));

function recordFixtureRebase(f) {
  return withHammerPublication(f.publicationOptions, async (startMutation, recordVerifiedHead) => {
    startMutation();
    recordVerifiedHead(publishedSha, rebasedSha);
    return { head: rebasedSha };
  });
}

test('a successful API publication and rebase retain both exact heads while the first milestone stays fixed', async t => {
  const f = fixture(t, 'success');
  const path = evidencePath(f.root);
  const milestone = join(f.root, 'dispatch', launchRequestId, 'hammer-progress', runId, 'remediation-pushed.json');
  const started = Date.now();
  assert.equal((await f.run()).head, publishedSha);
  await f.progress(publishedSha);
  const firstMilestone = readFileSync(milestone, 'utf8');
  const first = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal((await f.rebase(publishedSha)).data.updatePullRequestBranch.pullRequest.headRefOid, rebasedSha);
  await f.progress(rebasedSha);
  const evidence = readFileSync(path, 'utf8');
  const { publications, ...binding } = JSON.parse(evidence);
  assert.deepEqual(binding, { schemaVersion: 1, launchRequestId, runId, ...subject });
  assert.deepEqual(publications.map(entry => entry.headSha), [publishedSha, rebasedSha]);
  assert.deepEqual(publications.slice(0, 1), first.publications);
  for (const entry of publications) assert.ok(Date.parse(entry.publishedAt) >= started && Date.parse(entry.publishedAt) <= Date.now());

  await f.progress(rebasedSha);
  await f.rebase(publishedSha); // A repeated success cannot refresh its time.
  await f.rebase(rebasedSha); // A successful no-op cannot earn evidence.
  await f.run();
  assert.equal(readFileSync(path, 'utf8'), evidence);
  assert.equal(JSON.parse(firstMilestone).headSha, publishedSha);
  assert.equal(readFileSync(milestone, 'utf8'), firstMilestone);
});

test('unverified and mismatched publication results never create evidence', async t => {
  const f = fixture(t, 'tree-mismatch');
  assert.equal((await f.run()).observedHead, publishedSha);
  await f.rebase(publishedSha, { FIXTURE_REBASE_PR: '2' });
  await f.rebase(publishedSha, { FIXTURE_REBASE_REPO: 'fixture/other' });
  await f.rebase(publishedSha, { HQ_WORKER_RUN_ID: 'wrun_other' });
  await f.rebase(publishedSha, { HQ_LAUNCH_REQUEST_ID: 'lrq_other',
    AGENT_OS_WORKER_LRQ_ID: 'lrq_other', LAUNCH_REQUEST_ID: 'lrq_other' });
  assert.equal(existsSync(join(f.root, 'dispatch')), false);
});

test('Git evidence requires an actual update of the PR source on the matching remote', async t => {
  const f = fixture(t, 'success');
  for (const env of [{ FIXTURE_GIT_UP_TO_DATE: '1' }, { FIXTURE_GIT_REMOTE: 'https://github.com/fixture/other' },
    { FIXTURE_GIT_REMOTE: 'github.com:fixture/other.git' },
    { FIXTURE_SOURCE_REPO: 'fixture/fork', FIXTURE_GIT_REMOTE: 'github.com:fixture/repo.git' }]) {
    assert.equal((await f.push(env)).head, localSha);
    assert.equal(existsSync(evidencePath(f.root)), false);
  }
  writeFileSync(join(f.root, 'config.yaml'), 'version: 1\nfactory_custody:\n  excluded_repositories: [fixture/other]\n');
  await assert.rejects(f.push({ FIXTURE_GIT_PUSH_URL: 'otherhelper::git@github.com:fixture/repo.git',
    FIXTURE_GIT_REMOTE: 'github.com:fixture/repo.git' }), /custody-target-ambiguous/);
  assert.equal(existsSync(evidencePath(f.root)), false);
  assert.equal((await f.push()).head, localSha);
  const { publications } = JSON.parse(readFileSync(evidencePath(f.root), 'utf8'));
  assert.deepEqual(publications.map(entry => entry.headSha), [localSha]);
});

test('owned Git publication holds the excluded base of a fork pull request', async t => {
  const f = fixture(t, 'success');
  writeFileSync(join(f.root, 'config.yaml'), 'version: 1\nfactory_custody:\n  excluded_repositories: [fixture/repo]\n');
  const policyBin = join(f.root, 'modules/worker-pool/bin');
  mkdirSync(policyBin, { recursive: true });
  writeFileSync(join(policyBin, 'hq'), `#!/bin/sh
test "$4" = "--repo=fixture/repo" || exit 78
echo '{"repository":"fixture/repo","generation":"${'a'.repeat(64)}","allowed":false,"reason":"custody-excluded"}'
exit 75
`, { mode: 0o700 });
  await assert.rejects(f.push({ AGENT_OS_DEPLOY_CHECKOUT: f.root, FIXTURE_SOURCE_REPO: 'fixture/fork',
    FIXTURE_GIT_PUSH_URL: 'git@github.com:fixture/fork.git' }), error => {
    const receipt = JSON.parse(error.stdout);
    assert.equal(error.code, 75);
    assert.equal(receipt.phaseOutcome, 'factory-custody-held');
    assert.match(receipt.reason, /hammer-pr.*custody-excluded/);
    return true;
  });
  assert.ok(!f.calls().some(call => call.args[0] === 'push'));
});

for (const destination of ['workerpush::git@github.com:fixture/repo.git', 'github.com:fixture/repo.git',
  'ssh://git@github.com/Fixture/Repo', 'ssh://github.com/fixture/repo.git']) {
  test(`Git update to ${destination} records the publication`, async t => {
    const f = fixture(t, 'success');
    assert.equal((await f.push({ FIXTURE_GIT_REMOTE: destination, FIXTURE_GIT_PUSH_URL: 'workerpush::git@github.com:fixture/repo.git' })).head, localSha);
    const { publications } = JSON.parse(readFileSync(evidencePath(f.root), 'utf8'));
    assert.deepEqual(publications.map(entry => entry.headSha), [localSha]);
  });
}

for (const [scenario, observed, exit, phase, url = 'https://github.com/fixture/repo.git', attempts = 1] of [
  ['candidate', reducedSha, 0],
  ['candidate on HTTPS with user info', reducedSha, 0, undefined, 'https://worker@github.com/fixture/repo.git'],
  ['candidate on SSH', reducedSha, 0, undefined, 'git@github.com:fixture/repo.git'],
  ['candidate on the worker push URL', reducedSha, 0, undefined, 'workerpush::git@github.com:fixture/repo.git'],
  ['ambiguous destination', reducedSha, 75, 'factory-custody-held', 'https://elsewhere.invalid?@github.com/fixture/repo.git', 0],
  ['candidate after retry', [beforeSha, reducedSha], 0, undefined, undefined, 2],
  ['expected head after bounded retries', beforeSha, 1, 'source-publication-refused', undefined, 3],
  ['expected head after permanent push failure', beforeSha, 1, 'source-publication-refused'],
  ['different head', publishedSha, 20, 'head-changed'], ['deleted ref', '', 20, 'head-changed'],
  ['unavailable readback', null, 1, 'source-publication-refused'], ['stale lease rejection', 'stale', 20, 'head-changed'],
  ['remote rejection', 'rejected', 1, 'source-publication-refused'],
  ['server-side lease race', 'server-race', 20, 'head-changed'],
  ['push credential failure with readable ref', beforeSha, 76, 'git-credential-refresh-failed'],
  ['push credential failure with unreadable ref', null, 76, 'git-credential-refresh-failed'],
  ['push credential failure with published candidate', reducedSha, 0],
  ['readback credential failure', null, 76, 'git-credential-refresh-failed'],
]) {
  test(`owned Git publication settles a failed push with ${scenario}`, async t => {
    const f = fixture(t, 'workflow-out-of-scope');
    if (exit === 75) writeFileSync(join(f.root, 'config.yaml'), 'version: 1\nfactory_custody:\n  excluded_repositories: [fixture/other]\n');
    const preload = join(f.root, 'git-executor.mjs');
    const log = join(f.root, 'git-transport.jsonl');
    writeFileSync(preload, `
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
const realExec = cp.execFileSync, observed = ${JSON.stringify(observed)};
const url = ${JSON.stringify(url)}, ref = 'refs/heads/worker';
let reads = 0;
cp.execFileSync = (command, args, options) => {
  if (command !== 'git') return realExec(command, args, options);
  if (args[1] === 'remote') return Buffer.from(url + '\\n');
  if (['push', 'fetch', 'ls-remote'].includes(args[0])) {
    assert.ok(options.timeout >= 120_000);
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, timeout: options.timeout }) + '\\n');
  }
  if (args[0] === 'push') {
    if (observed === 'stale') throw Object.assign(new Error('rejected'), { stdout: '!\\tsha:ref\\t[rejected] (stale info)' });
    if (observed === 'server-race') throw Object.assign(new Error('rejected'), {
      stdout: '!\\tsha:ref\\t[remote rejected] (failed to update ref)',
      stderr: "remote: error: cannot lock ref 'refs/heads/worker': is at ${publishedSha} but expected ${beforeSha}\\n",
    });
    if (observed === 'rejected') throw Object.assign(new Error('rejected'), { stdout: '!\\tsha:ref\\t[remote rejected] (hook declined)' });
    if (${scenario.startsWith('push credential failure')}) throw Object.assign(new Error('credential failure'), { stderr: 'git-credential-refresh-failed\\n' });
    if (${scenario === 'expected head after permanent push failure'}) throw new Error('permission denied');
    throw Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT', stderr: 'synthetic-hammer' });
  }
  if (args[0] === 'ls-remote' && args[1] === '--') {
    assert.deepEqual(args, ['ls-remote', '--', url, ref]);
    if (${scenario === 'readback credential failure'}) throw Object.assign(new Error('credential failure'), { stderr: 'git-credential-refresh-failed\\n' });
    if (observed === null) throw new Error('synthetic read failure');
    const head = Array.isArray(observed) ? observed[reads++] : observed;
    return Buffer.from(head ? head + '\\t' + ref + '\\n' : '');
  }
  return realExec(command, args, options);
};
syncBuiltinESMExports();
`);
    const result = await f.pushWithExecutor(preload).catch(error => error);
    assert.equal(result.code ?? 0, exit, result.stdout + result.stderr);
    const receipt = JSON.parse(result.stdout);
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
    const pushCalls = calls.filter(call => call.args[0] === 'push');
    assert.equal(pushCalls.length, attempts);
    for (const { args } of pushCalls) {
      assert.deepEqual(args, ['push', '--porcelain', `--force-with-lease=refs/heads/worker:${beforeSha}`, 'origin',
        `${reducedSha}:refs/heads/worker`]);
    }
    const settleCalls = calls.filter(call => call.args[0] === 'push' || call.args[1] === '--');
    assert.deepEqual(settleCalls.map(call => call.args[0]), ['stale', 'rejected', 'server-race'].includes(observed) ? ['push']
      : Array.from({ length: attempts }, () => ['push', 'ls-remote']).flat());
    if (exit === 0) {
      assert.equal(receipt.route, 'published');
      assert.equal(receipt.head, reducedSha);
      assert.deepEqual(receipt.scopeObservation.excludedProtectedPaths, ['.github/workflows/ci.yml']);
      assert.deepEqual(JSON.parse(readFileSync(evidencePath(f.root), 'utf8')).publications.map(entry => entry.headSha), [reducedSha]);
    } else {
      assert.equal(receipt.route, exit === 75 ? 'held' : 'refused');
      assert.equal(receipt.phaseOutcome, phase);
      if (exit === 75) assert.match(receipt.reason, /custody-target-ambiguous/);
      assert.equal(existsSync(evidencePath(f.root)), false);
      const owner = activeHammerPublication({ rootDir: f.root, ...subject, headSha: beforeSha });
      if (observed === null) assert.equal(owner?.reason, 'closer-publication-unconfirmed');
      else assert.equal(owner, null);
    }
    if (exit === 1 && observed !== 'rejected') {
      const seconds = Math.ceil(pushCalls[0].timeout / 1000);
      assert.match(receipt.reason, scenario === 'expected head after permanent push failure'
        ? new RegExp(`git push failed \\(budget ${seconds} s\\)`) : new RegExp(`git push timed out after ${seconds} s`));
      assert.match(receipt.reason, observed ? /expected head is still advertised/ : /readback unavailable.*git ls-remote.*budget/);
      assert.doesNotMatch(receipt.reason, /synthetic-hammer/);
    }
    if (exit === 76) {
      assert.match(receipt.reason, /git-credential-refresh-failed/);
      assert.equal(receipt.reason.includes('readback unavailable'), observed === null);
    }
  });
}

test('publication evidence preserves earlier entries when the per-run head cap is reached', async t => {
  const f = fixture(t, 'success');
  const path = evidencePath(f.root);
  const evidence = JSON.stringify({ schemaVersion: 1, launchRequestId, runId, ...subject,
    publications: Array.from({ length: 64 }, (_, index) => ({
      headSha: index.toString(16).padStart(40, '0'), publishedAt: '2030-01-01T00:00:00.000Z',
    })) });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, evidence, { mode: 0o600 });
  const result = await f.rebase(publishedSha);
  assert.equal(result.data.updatePullRequestBranch.pullRequest.headRefOid, rebasedSha);
  assert.equal(readFileSync(path, 'utf8'), evidence);

  const warnings = [];
  const writeStderr = process.stderr.write.bind(process.stderr);
  const warning = t.mock.method(process.stderr, 'write', (chunk, ...args) => {
    if (!String(chunk).startsWith('HAM publication evidence unavailable')) return writeStderr(chunk, ...args);
    warnings.push(String(chunk));
    const callback = typeof args[0] === 'function' ? args[0] : args[1];
    if (typeof callback === 'function') process.nextTick(callback);
    return true;
  });
  try {
    assert.deepEqual(await recordFixtureRebase(f), { head: rebasedSha });
    assert.deepEqual(warnings, ['HAM publication evidence unavailable (head-limit)\n']);
  } finally {
    warning.mock.restore();
  }
  assert.equal(readFileSync(path, 'utf8'), evidence);
});

test('publication evidence keeps and extends a receipt read in short chunks', async t => {
  const f = fixture(t, 'success');
  assert.equal((await f.run()).head, publishedSha);
  const path = evidencePath(f.root);
  const first = JSON.parse(readFileSync(path, 'utf8')).publications[0];
  const readSync = fs.readSync;
  const chunkedRead = t.mock.method(fs, 'readSync', (fd, buffer, offset, length, position) =>
    readSync(fd, buffer, offset, buffer.length === 8193 ? Math.min(length, 32) : length, position));
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await recordFixtureRebase(f), { head: rebasedSha });
  } finally {
    chunkedRead.mock.restore();
    syncBuiltinESMExports();
  }
  const { publications } = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(publications.length, 2);
  assert.deepEqual(publications[0], first);
  assert.equal(publications[1].headSha, rebasedSha);
});

test('publication evidence warns with bounded reasons and keeps the successful publication', async t => {
  const f = fixture(t, 'success');
  const path = evidencePath(f.root);
  mkdirSync(dirname(path), { recursive: true });
  const warning = t.mock.method(process.stderr, 'write', () => true);
  for (const [content, reason] of [['private invalid JSON', 'invalid-json'], [' '.repeat(8193), 'byte-limit']]) {
    writeFileSync(path, content);
    assert.deepEqual(await recordFixtureRebase(f), { head: rebasedSha });
    assert.equal(readFileSync(path, 'utf8'), content);
    assert.deepEqual(warning.mock.calls.at(-1)?.arguments, [`HAM publication evidence unavailable (${reason})\n`]);
  }
  rmSync(path);
  const target = join(f.root, 'private-target');
  writeFileSync(target, 'unchanged');
  symlinkSync(target, path);
  assert.deepEqual(await recordFixtureRebase(f), { head: rebasedSha });
  assert.equal(readFileSync(path, 'utf8'), 'unchanged');
  assert.deepEqual(warning.mock.calls.at(-1)?.arguments, ['HAM publication evidence unavailable (ELOOP)\n']);
});

for (const route of ['API', 'Git']) {
  for (const severity of ['none', 'Non-blocking', 'Blocking']) {
    test(`Hammer ${route} checks added steps on an in-scope workflow with ${severity} finding evidence`, async t => {
      const reviews = severity === 'none' ? [] : [{
        user: { login: amaAuthoritativeReviewerLoginsForModel('claude')[0] }, commit_id: beforeSha,
        state: 'COMMENTED', body: `## ${severity} issues
- **Missing lint**
  - **File:** \`.github/workflows/ci.yml:4\`
  - **Problem:** The workflow omits lint.
  - **Recommended fix:** Add a lint step.
`,
      }];
      const f = fixture(t, 'workflow-in-scope', 'pr', { reviews, failingReviewReads: severity === 'Blocking' ? 2 : 0 });
      const result = await (route === 'API' ? f.run() : f.push().catch(error => JSON.parse(error.stdout)));
      assert.equal(result.route, severity === 'Blocking' ? 'published' : 'refused', result.reason);
      if (severity !== 'Blocking') {
        assert.equal(result.code, 'remediation-ci-surface-added-without-citing-finding');
        assert.equal(f.calls().some(call => ['mutation', 'push'].includes(call.key)), false);
      } else {
        assert.deepEqual(f.delays(), [500, 1000]);
      }
    });
  }

  test(`Hammer ${route} publishes the reduced tree under the original lease and reports the exclusion`, async t => {
    const f = fixture(t, 'workflow-out-of-scope', 'pr', { failingReviewReads: 3 });
    const result = await (route === 'API' ? f.run() : f.push());
    const path = '.github/workflows/ci.yml';
    assert.equal(result.route, 'published', result.reason);
    assert.equal(result.head, route === 'API' ? publishedSha : reducedSha);
    assert.deepEqual(result.excludedProtectedPaths, [path]);
    assert.deepEqual(result.followUps, [path]);
    const calls = f.calls();
    assert.equal(calls.some(call => call.args.at(-1)?.includes('/reviews?')), false);
    const commits = calls.filter(call => call.args.includes('commit-tree'));
    assert.equal(commits.length, 1);
    assert.ok(commits[0].args.includes(beforeSha));
    if (route === 'API') {
      const { variables: { input } } = calls.find(call => call.key === 'mutation').input;
      assert.equal(input.expectedHeadOid, beforeSha);
      assert.deepEqual(input.fileChanges.additions.map(change => change.path), ['file']);
      assert.match(input.message.body, /Excluded-Protected-Paths:.*ci\.yml/u);
    } else {
      assert.ok(calls.find(call => call.key === 'push').args.includes(`--force-with-lease=refs/heads/worker:${beforeSha}`));
    }
    const sidecar = JSON.parse(readFileSync(hammerPublicationPath(f.root, subject), 'utf8'));
    assert.deepEqual(sidecar.excludedProtectedPaths, [path]);
    assert.deepEqual(result.scopeObservation.excludedProtectedPaths, [path]);
    assert.match(formatRemediationScopeObservation({ ...subject, rootDir: f.root, env: {}, headSha: result.head }),
      /Protected paths excluded from publication: ".github\/workflows\/ci\.yml"/u);

    let body;
    await publishPushedHammerAttestation({ ...subject, baseHead: beforeSha, pushedHead: result.head,
      excludedProtectedPaths: result.excludedProtectedPaths, scopeOnly: true, api: async (endpoint, input) => {
        if (endpoint === 'graphql') return { data: { viewer: { login: 'hammer-worker' } } };
        if (!input) return [];
        body = input.body;
        return { id: 1 };
      } });
    assert.match(body, /## Follow-ups[\s\S]+\.github\/workflows\/ci\.yml/u);
  });
}

test('hammer observes scope on the published API commit rather than the local candidate', async t => {
  const f = fixture(t, 'out-of-scope');
  const result = await f.run();
  assert.equal(result.route, 'published');
  assert.deepEqual(result.scopeObservation, { event: 'remediation-scope-observed', repo: 'fixture/repo',
    prNumber: 1, headSha: publishedSha, outsideDiff: ['unrelated.txt'], admissions: [], originalPaths: ['file'] });
  const sidecar = JSON.parse(readFileSync(hammerPublicationPath(f.root, { repo: 'fixture/repo', prNumber: 1 }), 'utf8'));
  assert.deepEqual(sidecar.scopeObservation, result.scopeObservation);
});

test('same-run Hammer publication clears the previous head scope observation before publishing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hammer-scope-reset-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controllerRecord = join(root, 'controller.json');
  writeFileSync(controllerRecord, JSON.stringify({ state: 'running', controllerPid: process.pid,
    startedAt: '2030-01-01T00:00:00.000Z', token: 'fixture' }));
  const args = { rootDir: root, repo: 'fixture/repo', prNumber: 1,
    env: { HAM_CONTROLLER_RECORD: controllerRecord, HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'fixture' } };
  const path = hammerPublicationPath(root, args);
  const scopeObservation = { headSha: localSha, outsideDiff: ['outside.txt'] };
  await withHammerPublication(args, async () => ({ head: localSha, scopeObservation }));
  assert.deepEqual(JSON.parse(readFileSync(path)).scopeObservation, scopeObservation);
  await withHammerPublication(args, async () => {
    const intent = JSON.parse(readFileSync(path));
    assert.equal(intent.publishing, true);
    assert.equal(intent.scopeObservation, undefined);
    return { head: publishedSha };
  });
  const record = JSON.parse(readFileSync(path));
  assert.deepEqual(record.heads, [localSha, publishedSha]);
  assert.equal(record.scopeObservation, undefined);
});

test('Hammer reports out-of-diff paths despite worker-forged local scope receipts on both source and candidate', async t => {
  const outsidePath = 'tests/sample.test.mjs';
  const f = fixture(t, 'out-of-scope', 'pr', { outsidePath });
  for (const head of [beforeSha, localSha]) {
    writeFileSync(join(f.root, `remediation-scope-validation-${head}.json`), JSON.stringify({ head, admissions: [
      { path: outsidePath, source: 'local', check: 'Focused suite', via: 'command' },
    ] }));
    const result = await f.run({ HAM_RUN_DIR: f.root });
    assert.equal(result.route, 'published');
    assert.deepEqual(result.scopeObservation.outsideDiff, [outsidePath]);
    assert.equal(result.scopeAdmissions, undefined);
  }
});

test('Hammer binds required failing CI evidence to the exact source head and only admits tests', async t => {
  const testPath = 'tests/sample.test.mjs';
  const sourcePath = 'src/sample.mjs';
  const check = { id: 7, name: 'Required tests', status: 'completed', conclusion: 'failure', head_sha: beforeSha,
    app: { id: 12 }, output: { summary: `Failures in ${testPath} and ${sourcePath}` } };
  for (const [outsidePath, scopeCheck, admitted, onBase] of [
    [testPath, check, true],
    [testPath, check, false, false],
    [testPath, { ...check, head_sha: 'e'.repeat(40) }, false],
    [testPath, { ...check, name: 'Optional tests' }, false],
    [testPath, { ...check, conclusion: 'success' }, false],
    [testPath, { ...check, app: { id: 13 } }, false],
    [testPath, { ...check, output: { summary: `Failures in ${sourcePath}` } }, false],
    [sourcePath, check, false],
  ]) {
    const f = fixture(t, 'out-of-scope', 'pr', { outsidePath, scopeCheck, onBase });
    const result = await f.run();
    assert.equal(result.route, 'published', JSON.stringify(result));
    if (admitted) {
      assert.deepEqual(result.scopeAdmissions, [{ path: outsidePath, source: 'ci', check: 'Required tests', via: 'output' }]);
    } else {
      assert.deepEqual(result.scopeObservation.outsideDiff, [outsidePath]);
      assert.equal(result.scopeAdmissions, undefined);
    }
  }
});

test('Hammer retries required CI reads and publishes and reports the path if they stay unavailable', async t => {
  const outsidePath = 'tests/sample.test.mjs';
  const scopeCheck = { id: 7, name: 'Required tests', status: 'completed', conclusion: 'failure',
    head_sha: beforeSha, app: { id: 12 }, output: { summary: `Failure in ${outsidePath}` } };
  for (const failingCheckReads of [1, 3]) {
    const f = fixture(t, 'out-of-scope', 'pr', { outsidePath, scopeCheck, failingCheckReads });
    const result = await f.run();
    assert.equal(f.calls().filter(call => call.args.at(-1)?.includes('/check-runs?')).length,
      failingCheckReads === 1 ? 2 : 3);
    assert.equal(result.route, 'published', JSON.stringify(result));
    if (failingCheckReads > 1) {
      assert.deepEqual(result.scopeObservation.outsideDiff, [outsidePath]);
      assert.equal(result.scopeAdmissions, undefined);
    }
  }
});

test('Hammer scope resolves the base SHA and fetches without changing scratch fetch state', async t => {
  const f = fixture(t, 'scope-base');
  assert.equal((await f.run()).route, 'published');
  const calls = f.calls();
  assert.ok(calls.some(call => call.key === 'ls-remote' && call.args.at(-1) === 'refs/heads/main'));
  assert.equal(calls.filter(call => call.key === 'ls-remote').length,
    calls.filter(call => call.input).length, 'recheck scope before each API mutation');
  const fetch = calls.find(call => call.args[0] === 'fetch' && call.args.at(-1) === '0'.repeat(40));
  assert.ok(fetch, 'the resolved base SHA must be fetched');
  assert.ok(fetch.args.includes('--no-write-fetch-head'));
  assert.ok(fetch.args.includes('--refmap='));
  assert.equal(calls.some(call => call.args.includes('FETCH_HEAD^{commit}')), false);
});

test('Hammer uses applicable prior-head review findings and excludes superseded or dismissed evidence', async t => {
  const priorHead = 'd'.repeat(40);
  const finding = { user: { login: amaAuthoritativeReviewerLoginsForModel('claude')[0] },
    commit_id: priorHead, state: 'COMMENTED', body: `## Non-blocking issues
- **Missing test input**
  - **File:** \`unrelated.txt\`
  - **Problem:** The fixture has no test input.
  - **Recommended fix:** Add the missing input.
` };
  const eligible = fixture(t, 'out-of-scope', 'pr', { reviews: [finding] });
  assert.equal((await eligible.run()).route, 'published');
  assert.ok(eligible.calls().some(call => call.args.at(-1) === `repos/fixture/repo/compare/${priorHead}...${beforeSha}`));
  assert.ok(eligible.calls().find(call => call.key === 'mutation').input.variables.input.fileChanges.additions
    .some(file => file.path === 'unrelated.txt'));
  for (const options of [
    { reviews: [finding], ancestry: 'diverged' },
    { reviews: [finding, { ...finding, state: 'DISMISSED' }] },
    { reviews: [finding, { ...finding, commit_id: beforeSha, state: 'APPROVED', body: '' }] },
  ]) {
    const result = await fixture(t, 'out-of-scope', 'pr', options).run();
    assert.equal(result.route, 'published');
    assert.deepEqual(result.scopeObservation.outsideDiff, ['unrelated.txt']);
    assert.equal(result.scopeAdmissions, undefined);
  }
});

test('API publisher refreshes the entitled credential for Git fetch as well as GitHub calls', async t => {
  const f = fixture(t, 'recover');
  assert.equal((await f.run({ HAMMER_LACEY_GH_TOKEN: 'synthetic-expired-hammer',
    HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: 'printf synthetic-refreshed-hammer',
    GH_TOKEN: 'synthetic-ambient-worker' })).route, 'published');
  for (const call of f.calls().filter(call => ['pr', 'mutation', 'verification'].includes(call.key) || call.key.startsWith('fetch-'))) {
    if (call.key.startsWith('fetch-')) {
      assert.equal(call.freshCredential, false, 'Git receives no token in its environment');
      assert.match(call.helper, /hammer-git-credential/);
    } else assert.equal(call.freshCredential, true, call.key);
  }
});

test('API publisher retries every network subprocess and preserves mutation CAS and contents', async t => {
  const f = fixture(t, 'recover');
  assert.deepEqual(await f.run(), { route: 'published', head: publishedSha, tree: 'tree', previousHead: beforeSha });
  for (const key of ['pr', 'mutation', 'verification', 'fetch-before', 'fetch-published']) {
    assert.equal(f.calls().filter(call => call.key === key).length, 2, key);
  }
  const mutations = f.calls().filter(call => call.key === 'mutation');
  assert.deepEqual(mutations[0].input, mutations[1].input);
  assert.equal(mutations[0].input.variables.input.expectedHeadOid, beforeSha);
  assert.deepEqual(mutations[0].input.variables.input.fileChanges.additions, [{ path: 'file', contents: 'YQ==' }]);
  assert.equal(f.calls().at(-1).key, 'reset');
  assert.deepEqual(f.delays(), [500, 500, 500, 500, 500],
    'each recovered transport retains its first backoff');
});

for (const target of ['pr', 'mutation', 'verification', 'fetch-before', 'fetch-published']) {
  for (const [scenario, attempts] of [['exhaust', 3], ['permanent', 1]]) {
    test(`API publisher ${target} fails closed after ${scenario}`, async t => {
      const f = fixture(t, scenario, target);
      const result = await f.run();
      assert.equal(result.route, 'refused');
      assert.equal(f.calls().filter(call => call.key === target).length, attempts);
      assert.deepEqual(f.delays(), scenario === 'exhaust' ? [500, 1000] : [],
        'only transient errors back off, with no sleep after the final attempt');
      assert.ok(!f.calls().some(call => call.key === 'reset'));
      assert.equal(result.fallbackHead, undefined);
      if (target === 'verification') assert.equal(result.observedHead, publishedSha);
      if (target === 'fetch-published') {
        assert.equal(result.pushedHead, publishedSha,
          'scratch fetch failure must retain the verified API publication for provenance');
        const { publications } = JSON.parse(readFileSync(evidencePath(f.root), 'utf8'));
        assert.equal(publications[0].headSha, publishedSha);
      }
    });
  }
}

for (const target of ['fetch-before', 'fetch-published']) {
  test(`HAMGITTOKEN-01: ${target} refresh failure keeps its phase and publication provenance`, async t => {
    const f = fixture(t, 'credential', target);
    const result = await f.run();
    assert.equal(result.phaseOutcome, 'git-credential-refresh-failed');
    assert.equal(f.calls().filter(call => call.key === target).length, 1);
    assert.ok(!f.calls().some(call => call.key === 'reset'));
    assert.equal(result.pushedHead, target === 'fetch-published' ? publishedSha : undefined);
  });
}

test('an ambiguous mutation retains the original CAS and rejects unsafe publication', async t => {
  const f = fixture(t, 'ambiguous', 'mutation');
  const result = await f.run();
  assert.equal(result.route, 'refused');
  assert.equal(result.fallbackHead, undefined);
  const mutations = f.calls().filter(call => call.key === 'mutation');
  assert.equal(mutations.length, 2);
  assert.deepEqual(mutations[0].input, mutations[1].input);
  assert.ok(!f.calls().some(call => call.key === 'reset'));
});

test('API publisher reports an expected-head race as head-changed without Git fallback', async t => {
  const f = fixture(t, 'head-race', 'mutation');
  const result = await f.run();
  assert.equal(result.route, 'refused');
  assert.equal(result.phaseOutcome, 'head-changed');
  assert.equal(result.mutationUncertain, true);
  assert.equal(result.observedHead, undefined);
  assert.equal(result.fallbackHead, undefined);
  assert.equal(f.calls().filter(call => call.key === 'source').length, 1);
  assert.ok(!f.calls().some(call => call.key === 'reset'));
});

test('malformed successful responses refuse without transport retries', async t => {
  const f = fixture(t, 'malformed');
  assert.equal((await f.run()).route, 'refused');
  assert.equal(f.calls().filter(call => call.key === 'pr').length, 1);
});

for (const scenario of ['ancestor', 'multiple', 'merge', 'executable']) {
  test(`API publisher refuses ${scenario} history before mutation or reset`, async t => {
    const f = fixture(t, scenario);
    const result = await f.run();
    assert.equal(result.route, scenario === 'ancestor' ? 'refused' : 'git-fallback');
    assert.equal(result.fallbackHead, scenario === 'ancestor' ? undefined : beforeSha);
    assert.equal(result.branch, scenario === 'ancestor' ? undefined : 'worker');
    assert.ok(!f.calls().some(call => ['mutation', 'reset'].includes(call.key)));
    if (result.route === 'git-fallback') {
      assert.ok(!f.calls().some(call => call.key === 'diff'), 'the Git fallback owns scope validation');
    }
  });
}

for (const route of ['api', 'git-explicit', 'git-tracking', 'api-timeout', 'api-reset', 'api-tree', 'api-recover', 'api-credential', 'api-attestation']) {
  const stops = ['git-tracking', 'api-timeout', 'api-reset', 'api-tree', 'api-credential', 'api-attestation'].includes(route);
  test(stops ? `${route} preserves publication and stops without a stale push or review`
    : `HAMPREDICATE-01: ${route} publication and rendered audit pass the whole CLI predicate`, async t => {
    const apiRoute = route.startsWith('api');
    const root = mkdtempSync(join(tmpdir(), 'hammer-predicate-e2e-'));
    const pr = String(2_000_000 + process.pid);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const work = join(root, 'work'), remote = join(root, 'remote.git'), bin = join(root, 'bin');
    mkdirSync(work); mkdirSync(bin);
    const git = async (...args) => (await exec('git', args, { cwd: work, timeout: 10000 })).stdout.trim();
    await git('init', '--bare', remote);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Synthetic hammer');
    await git('config', 'user.email', 'hammer@example.invalid');
    await git('config', 'commit.gpgsign', 'false');
    const { ssh, url } = localGitHubRemote(root, remote);
    await git('config', 'core.sshCommand', ssh);
    await git('config', 'ssh.variant', 'simple');
    await git('remote', 'add', 'origin', url);
    mkdirSync(join(work, 'src'));
    const filename = 'src/feature.mjs';
    writeFileSync(join(work, filename), 'base();\n');
    await git('add', filename); await git('commit', '-m', 'Synthetic base');
    const base = await git('rev-parse', 'HEAD');
    await git('push', 'origin', 'main');
    await git('checkout', '-b', 'worker');
    writeFileSync(join(work, filename), 'feature();\n');
    await git('add', filename); await git('commit', '-m', 'Synthetic builder change');
    await git('push', '-u', 'origin', 'worker');
    const reviewed = await git('rev-parse', 'HEAD');
    if (route === 'git-explicit') await git('commit', '--allow-empty', '-m', 'Preserve this first commit');
    writeFileSync(join(work, filename), 'feature_safe();\n');
    await git('add', filename);
    await git('commit', '-m', `Synthetic repair\n\nWorker-Class: hammer\nWorker-Ticket: HAM\nReviewed-Head: ${reviewed}\nClosed-By: hammer (adversarial-pipe-mode)\nRemediated-Findings: 1 addressed (1 blocking, 0 non-blocking)`);
    const local = await git('rev-parse', 'HEAD');
    const localTree = await git('rev-parse', 'HEAD^{tree}');
    const commentsPath = join(root, 'comments.json');
    const callsPath = join(root, 'calls.json');
    writeFileSync(commentsPath, '[]'); writeFileSync(callsPath, '[]');
    // A local fake hosting service reconstructs the API tree from the actual
    // mutation payload. Every git operation uses the temporary local remote.
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}
import fs from 'node:fs';
import cp from 'node:child_process';
const work = ${JSON.stringify(work)}, remote = ${JSON.stringify(remote)}, base = ${JSON.stringify(base)};
const commentsPath = ${JSON.stringify(commentsPath)}, callsPath = ${JSON.stringify(callsPath)};
const args = process.argv.slice(2), route = ${JSON.stringify(route)};
const calls = JSON.parse(fs.readFileSync(callsPath)); calls.push(args); fs.writeFileSync(callsPath, JSON.stringify(calls));
const git = (args, options = {}) => cp.execFileSync('git', args, { cwd: work, timeout: 10000, ...options }).toString().trim();
const head = () => git(['--git-dir', remote, 'rev-parse', 'refs/heads/worker']);
const output = value => console.log(JSON.stringify(value));
const fail = message => { console.error(message); process.exit(1); };
const commit = sha => {
  const web = git(['show', '-s', '--format=%cn', sha]) === 'Synthetic web-flow';
  const patch = git(['diff', sha + '^', sha, '--', '${filename}']).replace(/^[\\s\\S]*?(?=@@)/, '');
  const stats = git(['diff', '--numstat', sha + '^', sha, '--', '${filename}']).split(/\\s+/);
  return { sha, author: { login: sha === base || sha === ${JSON.stringify(reviewed)} ? 'synthetic-builder' : 'hammer-worker' },
    committer: { login: web ? 'web-flow' : 'hammer-worker' }, parents: [{ sha: git(['rev-parse', sha + '^']) }],
    commit: { message: git(['log', '-1', '--format=%B', sha]), tree: { sha: git(['rev-parse', sha + '^{tree}']) },
      verification: { verified: web, reason: web ? 'valid' : 'unsigned' } },
    files: [{ filename: '${filename}', status: 'modified', additions: Number(stats[0]), deletions: Number(stats[1]), patch }] };
};
if (args[0] === 'pr' && args[1] === 'comment') {
  const comments = JSON.parse(fs.readFileSync(commentsPath));
  comments.push({ id: comments.length + 1, user: { login: 'hammer-worker' }, created_at: '2026-01-02T00:00:00Z', body: args[args.indexOf('--body') + 1] });
  fs.writeFileSync(commentsPath, JSON.stringify(comments)); output({ id: 1 });
} else if (args[0] !== 'api') fail('unexpected fake service command');
else if (args[1] === 'graphql') {
  if (args.some(arg => arg.includes('viewer { login databaseId }'))) {
    output({ login: 'hammer-worker', databaseId: 77 }); process.exit(0);
  }
  if (args.some(arg => arg.includes('viewer { login }'))) {
    output({ data: { viewer: { login: 'hammer-worker' } } }); process.exit(0);
  }
  if (!route.startsWith('api')) fail('HTTP 422 unsupported API publication');
  const input = JSON.parse(fs.readFileSync(0, 'utf8')).variables.input;
  if (input.expectedHeadOid !== head()) fail('HTTP 422 CAS mismatch');
  const env = { ...process.env, GIT_INDEX_FILE: ${JSON.stringify(join(root, 'service.index'))},
    GIT_AUTHOR_NAME: 'Synthetic hammer', GIT_AUTHOR_EMAIL: 'hammer@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic web-flow', GIT_COMMITTER_EMAIL: 'hosting@example.invalid' };
  git(['read-tree', input.expectedHeadOid], { env });
  for (const file of input.fileChanges.additions) {
    const blob = git(['hash-object', '-w', '--stdin'], { input: Buffer.from(file.contents, 'base64'), env });
    git(['update-index', '--add', '--cacheinfo', '100644', blob, file.path], { env });
  }
  for (const file of input.fileChanges.deletions) git(['update-index', '--force-remove', file.path], { env });
  const tree = git(['write-tree'], { env });
  const sha = git(['commit-tree', tree, '-p', input.expectedHeadOid], {
    env, input: input.message.headline + '\\n' + input.message.body + '\\n' });
  git(['--git-dir', remote, 'fetch', work, sha]);
  git(['--git-dir', remote, 'update-ref', 'refs/heads/worker', sha, input.expectedHeadOid]);
  output({ data: { createCommitOnBranch: { commit: { oid: sha } } } });
} else {
  const path = args.find(arg => arg.startsWith('repos/'));
  if (!path) fail('unexpected fake service API');
  if (path.endsWith('/pulls/${pr}')) {
    if (route === 'git-tracking' && process.env.HAM_COMMIT_PUBLICATION_ONLY === '1') fail('HTTP 403 synthetic PR read unavailable');
    output({ number: ${pr}, head: { ref: 'worker', sha: head() }, base: { ref: 'main', sha: base },
      state: 'open', draft: false, mergeable: true, mergeable_state: 'clean', labels: [], user: { login: 'synthetic-builder' } });
  } else if (path.includes('/check-runs?')) output({ check_runs: [
    { name: 'test', status: 'completed', conclusion: 'success' },
    { name: 'agent-os/adversarial-gate', status: 'completed', conclusion: 'success' } ] });
  else if (path.includes('/statuses?')) output([]);
  else if (path.includes('/comments')) {
    const comments = JSON.parse(fs.readFileSync(commentsPath));
    const bodyField = args.find(arg => arg.startsWith('body='));
    if (bodyField) {
      const comment = { id: comments.length + 1, user: { login: 'hammer-worker' }, created_at: '2026-01-02T00:00:00Z', body: bodyField.slice(5) };
      comments.push(comment); fs.writeFileSync(commentsPath, JSON.stringify(comments)); output(comment);
    } else output(args.includes('--slurp') ? [comments] : comments);
  } else if (path.includes('/compare/')) {
    const [from, to] = path.split('/compare/')[1].split('...');
    const patch = git(['diff', from, to, '--', '${filename}']).replace(/^[\\s\\S]*?(?=@@)/, '');
    const stats = git(['diff', '--numstat', from, to, '--', '${filename}']).split(/\\s+/);
    const shas = git(['rev-list', '--reverse', from + '..' + to]).split('\\n').filter(Boolean);
    output({ status: 'ahead', total_commits: shas.length, commits: shas.map(commit), merge_base_commit: { sha: base },
      files: patch ? [{ filename: '${filename}', status: 'modified', additions: Number(stats[0]), deletions: Number(stats[1]), patch }] : [] });
  } else if (path.includes('/commits/')) output(commit(path.split('/commits/')[1]));
  else fail('unrecorded fake service API ' + path);
}
`, { mode: 0o755 });
    // Inject genuine execFileSync timeout/exit errors only at the scratch
    // adoption boundary. The CLI, token redactor, retry helper, publication
    // procedure and pushed-attestation CLI all execute normally and offline.
    const faultLoader = join(root, 'scratch-fault.mjs');
    const failureChild = join(root, 'scratch-child.mjs');
    writeFileSync(failureChild, `
process.stderr.write((process.argv[2] === 'credential' ? 'git-credential-refresh-failed' : process.argv[2] === 'timeout' ? 'scratch fetch timed out' : 'scratch reset refused') + '\\n' + 'repeated finding\\n'.repeat(1000));
if (process.argv[2] === 'timeout') setTimeout(() => {}, 3000);
else process.exitCode = 7;
`);
    const scratchCalls = join(root, 'scratch-calls.jsonl');
    writeFileSync(scratchCalls, '');
    writeFileSync(faultLoader, `
import ${JSON.stringify(networkClockFixture)};
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
const original = cp.execFileSync, route = ${JSON.stringify(route)};
let fetches = 0;
cp.execFileSync = (command, args, options) => {
  if (command === 'git') {
    appendFileSync(${JSON.stringify(scratchCalls)}, JSON.stringify(args) + '\\n');
    if (args[0] === 'fetch' && args.at(-1) !== ${JSON.stringify(reviewed)}
      && args.at(-1) !== 'refs/heads/main' && !args.includes('--no-write-fetch-head')) {
      fetches++;
      if (['api-credential', 'api-attestation'].includes(route)) {
        return original(process.execPath, [${JSON.stringify(failureChild)}, 'credential'], options);
      }
      if (route === 'api-timeout' || (route === 'api-recover' && fetches === 1)) {
        return original(process.execPath, [${JSON.stringify(failureChild)}, 'timeout'], { ...options, timeout: 100 });
      }
    }
    if (args.includes('reset') && route === 'api-reset') {
      return original(process.execPath, [${JSON.stringify(failureChild)}, 'reset'], options);
    }
    if (args.includes('rev-parse') && args.at(-1).endsWith('^{tree}') && !args.at(-1).startsWith(${JSON.stringify(local)}) && route === 'api-tree') return Buffer.from('wrong-tree');
  }
  return original(command, args, options);
};
syncBuiltinESMExports();
`);
    const leaseNode = join(bin, 'lease-node');
    writeFileSync(leaseNode, `#!/bin/bash
if [[ "$1" == */bin/merge-lease.mjs ]]; then
  echo '{"holder":{"leaseId":"test-lease","holderPr":${pr},"pastDeadline":false,"holderPidLive":true,"ageSeconds":1}}'
elif [[ "$1" == */bin/hammer-api-publish.mjs ]]; then
  exec ${JSON.stringify(process.execPath)} --import ${JSON.stringify(faultLoader)} "$@"
elif [[ "$1" == */bin/hammer-pushed-attestation.mjs && ${JSON.stringify(route)} == api-attestation ]]; then
  exit 1
else
  exec ${JSON.stringify(process.execPath)} "$@"
fi
`, { mode: 0o755 });
    const config = join(root, 'global.yaml');
    writeFileSync(config, 'version: 1\nroles:\n  adversarial:\n    merge_authority:\n      enabled: true\n      eligibility:\n        risk_classes: [low]\n      branch_protection:\n        required: true\n');
    const publicationController = join(root, 'publication-controller.json');
    writeFileSync(publicationController, JSON.stringify({ state: 'running', controllerPid: process.pid,
      startedAt: '2030-01-01T00:00:00.000Z', token: 'synthetic' }));
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root,
      HAM_CONTROLLER_RECORD: publicationController, HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'synthetic',
      AGENT_OS_CONFIG_PATH: config, GHO_RATE_LIMIT_SHARED_STATE_PATH: join(root, 'budget.json'),
      GH_TOKEN: 'synthetic-ambient-worker', HAMMER_LACEY_GH_TOKEN: 'synthetic-expired-hammer',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: 'printf synthetic-token',
      HAM_RUN_DIR: root, HAM_ROOT_DIR: repoRoot, HAM_HQ_ROOT: root, HAM_NODE_BIN: leaseNode, HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: pr,
      HAM_PR_URL: `https://github.com/fixture/repo/pull/${pr}`, HAM_REVIEWED_SHA: reviewed, HAM_BASE_HEAD: reviewed,
      HAM_AUDIT_REMEDIATED_TOTAL: '1', HAM_AUDIT_REMEDIATED_BLOCKING: '1', HAM_AUDIT_REMEDIATED_NON_BLOCKING: '0',
      HAM_FAILING_TESTS_FIXED: 'suite already green', HAM_DOC_CURRENCY: 'not applicable',
      HAM_DOC_CURRENCY_REASON: `changed files covered: ${filename}`, HAM_AUDIT_DETAILS_FILE: join(root, 'details.md') };
    writeFileSync(env.HAM_AUDIT_DETAILS_FILE, `**Findings addressed**\n- **Fix feature** (blocking): ${filename} repair\nDoc-currency: stale wording\n`);
    const script = join(root, 'publish.sh');
    writeFileSync(script, renderHammerProcedure('hammer-publish', Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('HAM_')).map(([key, value]) => [key.slice(4), value]))));
    const pushAttempts = join(root, 'push-attempts');
    // The local remote needs no auth; enforce the actual publication child's
    // credential and inline helper through Git's ordinary pre-push hook.
    writeFileSync(join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh
printf 'push\\n' >> ${JSON.stringify(pushAttempts)}
[ -z "$GH_TOKEN" ] || exit 71
[ -z "$GITHUB_TOKEN" ] || exit 72
case "$(git config --get credential.helper)" in *hammer-git-credential.mjs*) ;; *) exit 73 ;; esac
`, { mode: 0o755 });
    const run = (command, args, extra = {}) => exec(command, args, { cwd: work, env, timeout: 20000, ...extra });
    const publication = await run('/bin/bash', ['-c', `
ham_release_merge_lease() { HAM_MERGE_LEASE_HELD=0; }
HAM_MERGE_LEASE_HELD=1
if source "$1"; then rc=0; else rc=$?; fi
printf '\\nSTATE=%s|%s|%s|%s|%s|%s\\n' "$rc" "$HAM_PHASE_OUTCOME" "$HAM_MERGE_LEASE_HELD" "$HAM_PUSHED_FROM_HEAD" "$HAM_PUSHED_HEAD" "\${HAM_API_PUBLISH_FALLBACK:-0}"
printf 'NOTE=%s\\n' "$HAM_NO_MERGE_NOTE"
exit "$rc"
`, '_', script], { env: { ...env, HAM_COMMIT_PUBLICATION_ONLY: '1' } }).catch(error => {
      if (!stops) throw error;
      assert.equal(error.code, 1);
      return error;
    });
    const scratch = readFileSync(scratchCalls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.match(publication.stderr, /HAM helper step=api-publish attempt=1\/1 /,
      'the rendered publication phase must retain the real helper output/status boundary');
    if (route === 'git-tracking') {
      assert.match(publication.stdout, /STATE=1\|source-publication-refused\|0/);
      assert.equal(await git('--git-dir', remote, 'rev-parse', 'refs/heads/worker'), reviewed);
      assert.equal(existsSync(pushAttempts), false);
      return;
    }
    if (stops) {
      const remoteHead = await git('--git-dir', remote, 'rev-parse', 'refs/heads/worker');
      assert.notEqual(remoteHead, local);
      assert.equal(await git('rev-parse', 'HEAD'), local, 'failed scratch adoption must leave local HEAD distinct');
      assert.equal(await git('rev-parse', `${remoteHead}^{tree}`), localTree);
      const result = JSON.parse(publication.stdout.split('\n')[0]);
      assert.equal(result.route, 'refused');
      assert.equal(result.previousHead, reviewed);
      assert.equal(result.pushedHead, remoteHead);
      assert.equal(result.fallbackHead, undefined);
      assert.ok(result.reason.length <= 512);
      assert.doesNotMatch(result.reason, /Maximum call stack|repeated finding/);
      assert.match(result.reason, ['api-credential', 'api-attestation'].includes(route) ? /git-credential-refresh-failed/ : route === 'api-timeout' ? /ETIMEDOUT/ : route === 'api-reset' ? /scratch reset refused/ : /fetched tree mismatch/);
      assert.match(publication.stdout, new RegExp(`STATE=1\\|${route === 'api-attestation' ? 'pushed-attestation-unavailable' : route === 'api-credential' ? 'git-credential-refresh-failed' : 'published-head-sync-failed'}\\|0\\|${reviewed}\\|${remoteHead}\\|0`));
      assert.ok(publication.stdout.includes(remoteHead));
      assert.doesNotMatch(publication.stdout, /HAM-Pushed-Head:/);
      assert.ok(publication.stdout.length < 2500, publication.stdout);
      assert.doesNotMatch(publication.stderr, /repeated finding|Maximum call stack/);
      assert.ok(withoutConfigSchemaDiagnostics(publication.stderr).length < 1024, publication.stderr);
      const comments = existsSync(commentsPath) ? JSON.parse(readFileSync(commentsPath, 'utf8')) : [];
      assert.equal(comments.length, 0, 'a publication without scope admissions posts no comment');
      assert.equal(existsSync(pushAttempts), false, 'no fallback force push may run');
      const calls = JSON.parse(readFileSync(callsPath, 'utf8'));
      assert.equal(calls.filter(args => args[1] === 'graphql' && args.includes('--input')).length, 1);
      assert.ok(!calls.some(args => args.includes('merge') || args.includes('review') || args.some(arg => /\/reviews(?:\?|$)/.test(arg))));
      assert.equal(scratch.filter(args => args[0] === 'fetch' && args.at(-1) === remoteHead).length, route === 'api-timeout' ? 3 : 1);
      assert.equal(scratch.filter(args => args.includes('reset')).length, route === 'api-reset' ? 1 : 0);
      return;
    }
    if (route === 'api-recover') assert.equal(scratch.filter(args => args[0] === 'fetch' && args.at(-1) !== reviewed
      && args.at(-1) !== 'refs/heads/main' && !args.includes('--no-write-fetch-head')).length, 2);
    const published = await git('rev-parse', 'HEAD');
    assert.equal(await git('--git-dir', remote, 'rev-parse', 'refs/heads/worker'), published);
    assert.equal(await git('rev-parse', 'HEAD^{tree}'), localTree);
    assert.equal(published === local, !apiRoute);
    await run('/bin/bash', ['-c', `set -e
HAM_MERGE_LEASE_HELD=1
HAM_MERGE_LEASE_ID=test-lease
BASE_BRANCH=main
ham_is_full_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }
ham_release_merge_lease() { HAM_MERGE_LEASE_HELD=0; }
source "$1"
`, '_', script]);
    const get = async path => JSON.parse((await run('gh', ['api', path])).stdout);
    const rawCommit = await get(`repos/fixture/repo/commits/${published}`);
    assert.equal(rawCommit.commit.verification.verified, apiRoute);
    assert.equal(rawCommit.committer.login, apiRoute ? 'web-flow' : 'hammer-worker');
    const snapshot = await fetchHammerPr('fixture/repo', pr, { read: get });
    const comments = JSON.parse(readFileSync(commentsPath, 'utf8'));
    assert.equal(comments.length, 1, 'only the separately invoked validation phase posts a comment');
    const [auditComment] = comments;
    assert.match(auditComment.body, /^Doc-currency: not applicable; changed files covered: src\/feature.mjs$/m);
    assert.doesNotMatch(auditComment.body, /stale wording/);
    const evidence = buildHamTerminalRemediationEvidenceFromGroundTruth({ reviewedHead: reviewed,
      verifiedCommit: normalizeVerifiedCloserCommit(rawCommit), verifiedAuditComment: auditComment });
    const paths = { pr: snapshot, reviews: { reviews: [{ state: 'CHANGES_REQUESTED',
      author: { login: amaAuthoritativeReviewerLoginsForModel('codex')[0] }, commit: { oid: reviewed },
      submittedAt: '2026-01-01T00:00:00Z', body: '## Blocking issues\n- **Fix feature** Repair the feature.\n## Non-blocking issues\n- None.\n## Verdict\nRequest changes' }] },
      protection: { required_status_checks: { contexts: ['agent-os/adversarial-gate'] } },
      timeline: comments.map(comment => ({ event: 'commented', ...comment })),
      'ham-terminal-remediation': evidence, 'ham-commit': rawCommit,
      'ham-range': JSON.parse(readFileSync(join(env.HAM_RUN_DIR, 'range.json'), 'utf8')) };
    const args = [];
    for (const [key, value] of Object.entries(paths)) {
      const path = join(root, `${key}.json`); writeFileSync(path, JSON.stringify(value)); args.push(`--${key}`, path);
    }
    const verdict = JSON.parse((await run(process.execPath, [join(repoRoot, 'bin/ama-check.mjs'), ...args,
      '--repo', 'fixture/repo', '--root-dir', root, '--reviewed-sha', reviewed, '--reviewer', 'codex', '--risk-class', 'low'])).stdout);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict));
    assert.ok(verdict.reasons.includes('stale-review-head'));
    for (const name of ['commitIdentity', 'docCurrency', 'exactValidation']) {
      assert.equal(verdict.trace.hamTerminalRemediation.checks[name], true, name);
    }
    assert.equal(verdict.trace.ciGreen.green, true);
    const calls = JSON.parse(readFileSync(callsPath, 'utf8'));
    assert.equal(calls.some(args => args[1] === 'graphql' && args.includes('--input')), apiRoute);
  });
}

test('required CI scope uses failure output or annotations and never whole job logs', async () => {
  const path = 'tests/anything.test.mjs';
  const head = beforeSha;
  const check = { id: 7, name: 'Required tests', head_sha: head, status: 'completed', conclusion: 'failure',
    app: { id: 12, slug: 'github-actions' },
    details_url: 'https://github.com/fixture/repo/actions/runs/20/job/30', output: {} };
  const evidence = async (output, annotations = [], status = 404, rules = []) => {
    let logReads = 0;
    const result = await readRequiredScopeEvidence({ repo: 'fixture/repo', baseRef: 'main', heads: [head], paths: [path],
      read: async () => {
        if (status === 200) return { checks: [{ context: 'Required tests', app_id: 12 }] };
        if (status instanceof Error) throw status;
        throw new Error(`HTTP ${status}`);
      },
      pages: async endpoint => {
        if (endpoint.includes('/rules/')) return rules;
        if (endpoint.endsWith('/annotations')) return annotations;
        return [{ ...check, output }];
      },
      readText: async () => { logReads++; return `Passing ${path}\n##[group]Run npm test -- ${path}\nnot ok 1 unrelated`; },
    });
    assert.equal(logReads, 0);
    return result;
  };
  assert.deepEqual(await evidence({}, [], 200), []);
  assert.deepEqual(await evidence({ summary: `Failure in ${path}` }, [], 200),
    [{ path, source: 'ci', check: 'Required tests', via: 'output' }]);
  assert.deepEqual(await evidence({ annotations_count: 2 }, [
    { annotation_level: 'notice', path }, { annotation_level: 'failure', path: 'tests/failing.test.mjs' },
  ], 200), []);
  const rules = [{ type: 'required_status_checks', parameters: {
    required_status_checks: [{ context: 'Required tests', integration_id: 12 }],
  } }];
  assert.deepEqual(await evidence({ annotations_count: 1 }, [{ annotation_level: 'failure', path }], 403, rules),
    [{ path, source: 'ci', check: 'Required tests', via: 'failure location' }]);
  assert.deepEqual(await evidence({ summary: `Failure in ${path}` }, [], 404, rules),
    [{ path, source: 'ci', check: 'Required tests', via: 'output' }]);
  await assert.rejects(evidence({ summary: `Failure in ${path}` }, [], 403), /HTTP 403/u);
  const rateLimited = Object.assign(new Error('secondary rate limit'),
    { stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)' });
  await assert.rejects(evidence({ summary: `Failure in ${path}` }, [], rateLimited, rules), rateLimited);
  await assert.rejects(evidence({ summary: `Failure in ${path}` }, [], 500, rules), /HTTP 500/u);
});
