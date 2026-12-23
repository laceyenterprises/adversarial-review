import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ciRecoveryStateDir, hasUnreservedMissingRequiredContexts, startMissingRequiredWorkflows } from '../src/ci-recovery.mjs';
import { rekeyRepositoryValue } from '../src/repository-state-files.mjs';
import { recordGithubToken } from '../src/github-owner-token.mjs';
import { requiredWorkflowGitHub, workflowFile } from './helpers/required-workflow-fixture.mjs';

const repo = 'acme/testing';
const head = 'a'.repeat(40);
const next = 'b'.repeat(40);
const leakScan = { name: 'leak-scan', conclusion: 'SUCCESS' };
const admission = rootDir => hasUnreservedMissingRequiredContexts({
  rootDir, repo, prNumber: 7, headSha: head, rollup: [leakScan], requiredContexts: ['unit-tests'],
});

function forbiddenResponse(message = 'Resource not accessible by integration') {
  return Object.assign(new Error('gh failed'), {
    stdout: `HTTP/2.0 403 Forbidden\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ message })}`,
    stderr: 'gh: Resource not accessible by integration (HTTP 403)',
  });
}

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'required-workflow-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const gh = requiredWorkflowGitHub({ repo, head });
  const start = (extra = {}) => startMissingRequiredWorkflows({ rootDir, repo, prNumber: 7, base: 'main',
    headSha: head, rollup: [leakScan], requiredContexts: ['unit-tests'], stillOwns: () => true,
    execFileImpl: gh.execFileImpl, logger: { info() {}, warn() {} }, ...extra });
  const receipts = () => readdirSync(ciRecoveryStateDir(rootDir)).map(name =>
    JSON.parse(readFileSync(join(ciRecoveryStateDir(rootDir), name), 'utf8')));
  return { start, gh, receipts, rootDir };
}

test('selects one literal job in a dispatchable workflow, with one shared start per exact head', async t => {
  const { start, gh, receipts } = fixture(t);
  gh.files.push(workflowFile('push.yml', 'on: [push]\njobs:\n  unit-tests: {}\n'),
    workflowFile('unrelated.yml', 'on: {workflow_dispatch: {}}\njobs:\n  lint: {}\n'));
  await Promise.all([start(), start()]);
  assert.deepEqual(gh.posts, [head]);
  assert.equal(receipts().find(row => row.context === 'unit-tests').state, 'started');
  const reads = gh.reads.length;
  await start();
  assert.equal(gh.reads.length, reads, 'durable reservation suppresses reads on reentry');
  gh.head = next;
  await start();
  assert.deepEqual(gh.posts, [head], 'a stale head has no second start');
  await start({ headSha: next });
  assert.deepEqual(gh.posts, [head, next]);
});

test('admission reads legacy reservations without moving them and admits other missing contexts', async t => {
  const { start, rootDir } = fixture(t);
  const options = { rootDir, repo, prNumber: 7, headSha: head, rollup: [leakScan], requiredContexts: ['unit-tests'] };
  const current = ciRecoveryStateDir(rootDir);
  assert.equal(hasUnreservedMissingRequiredContexts(options), true);
  assert.equal(existsSync(current), false);
  await start();
  const legacy = join(rootDir, 'dispatch', 'ci-recovery');
  mkdirSync(join(rootDir, 'dispatch'), { recursive: true });
  renameSync(current, legacy);
  assert.equal(hasUnreservedMissingRequiredContexts(options), false);
  assert.equal(hasUnreservedMissingRequiredContexts({ ...options, requiredContexts: ['unit-tests', 'integration'] }), true);
  assert.equal(hasUnreservedMissingRequiredContexts({ ...options, headSha: next }), true);
  assert.equal(existsSync(current), false);
  assert.ok(readdirSync(legacy).length > 0);
});

test('a fork, late report, moved head, or lost lease prevents a start', async t => {
  const { start, gh } = fixture(t);
  gh.fork = true;
  await start();
  gh.fork = false;
  gh.checks = [{ name: 'unit-tests', status: 'QUEUED' }];
  await start();
  gh.checks = [];
  gh.labels = [{ name: 'no-merge-hold' }];
  await start();
  gh.labels = [];
  gh.head = next;
  await start();
  gh.head = head;
  let owned = true;
  gh.afterPreflight = () => { owned = false; };
  await start({ stillOwns: () => owned });
  assert.deepEqual(gh.posts, []);
});

test('two missing contexts served by one workflow share its single dispatch', async t => {
  const { start, gh, receipts } = fixture(t);
  gh.files[0].object.text += '  integration-tests: {runs-on: ubuntu-latest, steps: []}\n';
  await start({ requiredContexts: ['unit-tests', 'integration-tests'] });
  assert.deepEqual(gh.posts, [head]);
  assert.deepEqual(receipts().filter(receipt => receipt.state === 'started').map(receipt => receipt.context).sort(),
    ['integration-tests', 'unit-tests']);
});

test('a moved base requires a fresh eligible observation before the workflow starts', async t => {
  const { start, gh, receipts } = fixture(t);
  const reviewedBase = 'c'.repeat(40);
  gh.baseSha = 'd'.repeat(40);
  await start({ baseSha: reviewedBase });
  assert.deepEqual(gh.posts, []);
  assert.deepEqual(receipts(), []);
  await start({ baseSha: gh.baseSha });
  assert.deepEqual(gh.posts, [head]);
});

test('lease loss after reservation still prevents the POST', async t => {
  const { start, gh, receipts } = fixture(t);
  await start({ stillOwns: () => !gh.reads.length || !receipts().some(receipt => receipt.workflow === 'unit.yml') });
  assert.deepEqual(gh.posts, []);
  assert.equal(receipts().find(row => row.context === 'unit-tests').state, 'workflow-start-unconfirmed');
});

for (const status of ['QUEUED', 'CANCELLED', 'FAILURE', 'SUCCESS']) {
  test(`a previously reported ${status} context spends no API calls`, async t => {
    const { start, gh } = fixture(t);
    await start({ rollup: [{ name: 'unit-tests', status }] });
    assert.deepEqual(gh.reads, []);
    assert.deepEqual(gh.posts, []);
  });
}

for (const [files, reason] of [[[], 'workflow-not-found'],
  [[workflowFile('a.yml'), workflowFile('b.yaml')], 'workflow-ambiguous']]) {
  test(`${reason} is recorded without starting a run`, async t => {
    const { start, gh, receipts } = fixture(t);
    gh.files = files;
    await start();
    await start();
    assert.equal(gh.reads.length, 1);
    assert.deepEqual(gh.posts, []);
    assert.equal(receipts()[0].state, reason);
  });
}

test('an unacknowledged start consumes the reservation without fabricating green CI', async t => {
  const { start, gh, receipts } = fixture(t);
  gh.fail = true;
  assert.deepEqual(await start(), [{ context: 'unit-tests', reason: 'workflow-start-failed' }]);
  await start();
  assert.deepEqual(gh.posts, [head]);
  assert.equal(receipts().find(row => row.context === 'unit-tests').state, 'workflow-start-failed');
  assert.equal(receipts().find(row => row.context === 'unit-tests').failure, 'dispatch-transport-error');
});

test('a refusal without a GitHub HTTP response keeps the reservation', async t => {
  const { start, gh, receipts } = fixture(t);
  await start({ async execFileImpl(...args) {
    if (args[1].includes('POST')) throw Object.assign(new Error('broker refused'), { stderr: 'gh: refused (HTTP 403)' });
    return gh.execFileImpl(...args);
  } });
  await start();
  assert.deepEqual(gh.posts, []);
  assert.equal(receipts().find(row => row.context === 'unit-tests').failure, 'dispatch-transport-error');
});

for (const legacy of [false, true]) {
  test(`a GitHub 403 permits another start on the same head (legacy receipt: ${legacy})`, async t => {
    const { start, gh, receipts, rootDir } = fixture(t);
    const token = 'synthetic-test-token';
    recordGithubToken(token, { role: 'merge-agent' });
    const env = { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token };
    const logs = [];
    let forbidden = true;
    const options = { env, logger: { info: line => logs.push(line), warn() {} }, async execFileImpl(...args) {
      const result = await gh.execFileImpl(...args);
      if (forbidden && args[1].includes('POST')) {
        throw forbiddenResponse(`Resource not accessible by integration\n${token} ${'x'.repeat(1100)}`);
      }
      return result;
    } };
    await start(options);
    const receipt = receipts().find(row => row.context === 'unit-tests');
    assert.equal(receipt.failure, 'github-http-403');
    assert.equal(receipt.credentialIdentity, 'merge-agent');
    assert.equal(receipt.failureMessage.length, 1000);
    assert.match(receipt.failureMessage, /^Resource not accessible by integration \[REDACTED_CREDENTIAL\]/);
    assert.ok(logs[0].endsWith(`(merge-agent) ${receipt.failureMessage}`));
    if (legacy) {
      for (const name of readdirSync(ciRecoveryStateDir(rootDir))) {
        const path = join(ciRecoveryStateDir(rootDir), name);
        const row = JSON.parse(readFileSync(path, 'utf8'));
        delete row.attempt;
        delete row.credentialIdentity;
        delete row.failureMessage;
        if (!row.context) delete row.failure;
        writeFileSync(path, JSON.stringify(row));
      }
    }
    assert.equal(admission(rootDir), true);
    forbidden = false;
    await Promise.all([start(options), start(options)]);
    await start(options);
    assert.deepEqual(gh.posts, [head, head]);
    const started = receipts().find(row => row.context === 'unit-tests');
    assert.equal(started.state, 'started');
    for (const key of ['failure', 'credentialIdentity', 'failureMessage']) assert.equal(Object.hasOwn(started, key), false);
    assert.equal(admission(rootDir), false);
  });
}

test('persistent 403 consumes one retry and suppresses further dispatch reads and files', async t => {
  const { start, gh, receipts, rootDir } = fixture(t);
  const options = { async execFileImpl(...args) {
    const result = await gh.execFileImpl(...args);
    if (args[1].includes('POST')) throw forbiddenResponse();
    return result;
  } };
  await start(options);
  assert.equal(admission(rootDir), true);
  await start(options);
  const reads = gh.reads.length;
  const settled = receipts();
  for (let tick = 0; tick < 3; tick++) {
    assert.equal(admission(rootDir), false);
    assert.deepEqual(await start(options), []);
  }
  assert.equal(gh.reads.length, reads);
  assert.deepEqual(gh.posts, [head, head]);
  assert.equal(settled.filter(row => row.identity.includes(':retry:')).length, 1);
  assert.deepEqual(receipts(), settled);
});

test('an interrupted retry claim blocks admission even when the primary file still shows 403', async t => {
  const { start, gh, receipts, rootDir } = fixture(t);
  await start({ async execFileImpl(...args) {
    const result = await gh.execFileImpl(...args);
    if (args[1].includes('POST')) throw forbiddenResponse();
    return result;
  } });
  assert.equal(admission(rootDir), true);
  const file = receipts().find(row => !row.context);
  const identity = `${file.identity}:retry:${file.attempt}`;
  const filename = `${createHash('sha256').update(identity).digest('hex')}.json`;
  writeFileSync(join(ciRecoveryStateDir(rootDir), filename), JSON.stringify({ identity, state: 'reserved' }));
  assert.equal(admission(rootDir), false);
  const reads = gh.reads.length;
  assert.deepEqual(await start(), []);
  assert.equal(gh.reads.length, reads);
  assert.deepEqual(gh.posts, [head]);
});

test('a confirmed 403 survives fence loss, interrupted context settlement and a throwing logger', async t => {
  const { start, gh, receipts, rootDir } = fixture(t);
  gh.files[0].object.text += '  integration-tests: {runs-on: ubuntu-latest, steps: []}\n';
  let owned = true;
  const failuresAtReport = [];
  const requiredContexts = ['unit-tests', 'integration-tests'];
  await start({ requiredContexts, stillOwns: () => owned, logger: { info() {
    failuresAtReport.push(receipts().find(row => !row.context)?.failure);
    throw new Error('logger unavailable');
  } }, async execFileImpl(...args) {
    const result = await gh.execFileImpl(...args);
    if (args[1].includes('POST')) {
      owned = false;
      throw forbiddenResponse();
    }
    return result;
  } });
  assert.deepEqual(failuresAtReport, ['github-http-403', 'github-http-403']);
  assert.ok(receipts().filter(row => row.context).every(row => row.state === 'workflow-start-failed'));
  const row = receipts().find(row => row.context === 'unit-tests');
  const filename = `${createHash('sha256').update(row.identity).digest('hex')}.json`;
  writeFileSync(join(ciRecoveryStateDir(rootDir), filename), JSON.stringify({
    ...row, state: 'reserved', failure: undefined, credentialIdentity: undefined, failureMessage: undefined,
  }));
  assert.equal(admission(rootDir), true);
  await start({ requiredContexts });
  assert.deepEqual(gh.posts, [head, head]);
  assert.ok(receipts().filter(receipt => receipt.context).every(receipt => receipt.state === 'started'));
});

test('repository rename preserves both reservation identities', async t => {
  const { start, receipts } = fixture(t);
  await start();
  for (const receipt of receipts()) {
    const migrated = rekeyRepositoryValue(receipt, repo, 'acme/renamed');
    assert.equal(migrated.repo, 'acme/renamed');
    assert.equal(migrated.identity, receipt.identity.replace(`:${repo}:`, ':acme/renamed:'));
  }
});
