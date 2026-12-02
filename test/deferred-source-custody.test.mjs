import './helpers/dispatch-read-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCustodyRedriveTarget } from '../src/ama/custody-redrive.mjs';
import { registeredHammerStopOrigin } from '../src/ama/hammer-stop-origin.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES } from '../src/ama/hammer-phase-outcome.mjs';
import { __testables__ } from '../src/ama/dispatch-closer.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { DEFERRED_SOURCE_HOLD, deferredSourceNotice, retainDeferredValidation, continueDeferredSourceCustody, deferredProcessInspectionUnavailable, deferredSourceNeedsDecision,
  deferredSourceStatus, readDeferredSourceHold, retainDeferredControllerCleanup,
  startDeferredSourceCustody, readDeferredSourceRedrive, reserveDeferredSourceRedrive,
  completeDeferredSourceRedrive, deferredSourceRedriveObservation,
  refundDeferredSourceRedrive, reclaimExpiredDeferredSourceOwner, settleDeferredSourceRedrive,
  withCurrentDeferredSourceHold } from '../src/ama/deferred-source-custody.mjs';
import { observeDeferredSourceDecision } from '../src/ama/closer-successor.mjs';
import { deferredDecisionFiles, raiseDeferredDecision } from '../src/ama/deferred-source-decision.mjs';
import { closerInconclusiveRetryFilePath, recordCloserInconclusiveRetry } from '../src/ama/closer-inconclusive-retry.mjs';

const dispatchHead = 'a'.repeat(40);
const liveHead = 'b'.repeat(40);
const sourceHead = 'c'.repeat(40);
const launchRequestId = 'lrq_custody';
const repo = 'synthetic/repo';
const prNumber = 42;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'deferred-custody-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HAM_HQ_ROOT: root, HAM_REPO: repo, HAM_PR_NUMBER: String(prNumber),
    HAM_TARGET_REMEDIATION_SHA: dispatchHead, HAM_CLOSE_VALIDATION_REMOTE_HEAD: liveHead };
  const dir = startDeferredSourceCustody({ env, launchRequestId, sourceHead });
  const identity = { repo, prNumber, headSha: liveHead };
  const workspace = join(root, 'workers', 'hammer-ama-pr-42', 'checkout');
  mkdirSync(workspace, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
  git('init', '-q');
  const hold = readDeferredSourceHold(root, identity);
  writeFileSync(hold.path, JSON.stringify({ ...JSON.parse(readFileSync(hold.path)), workspace }));
  return { root, dir, identity, git, workspace, hold: readDeferredSourceHold(root, identity) };
}

function teardown(f, tearDown) {
  return __testables__.cleanupHammerCloserWorker({
    prNumber, hqRoot: f.root, hqPath: '/fixture/hq', reason: 'ended', logger: {},
    existingRecord: { repo, headSha: dispatchHead, targetRemediationSha: dispatchHead,
      launchRequestId, workerClass: 'hammer', workerId: 'hammer-ama-pr-42' },
    execFileImpl: async () => tearDown(), cleanupScratchImpl() {},
  });
}

test('mixed-case heads share a custody marker and drain retains diagnostics from a relative receipt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'deferred-custody-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controller = 'controller-fixture.json';
  const env = { HAM_HQ_ROOT: root, HAM_RUN_DIR: root, HAM_REPO: repo, HAM_PR_NUMBER: String(prNumber),
    HAM_CLOSE_VALIDATION_REMOTE_HEAD: liveHead.toUpperCase(), HAM_CONTROLLER_RECORD: join(root, controller) };
  const dir = startDeferredSourceCustody({ env, launchRequestId, sourceHead: liveHead.toUpperCase() });
  const identity = { repo, prNumber, headSha: liveHead.toUpperCase() };
  const hold = readDeferredSourceHold(root, identity);
  assert.equal(hold.sourceHead, liveHead);
  assert.equal(readDeferredSourceHold(root, { ...identity, headSha: liveHead }).path, hold.path);

  const name = 'checks.json';
  const log = join(root, `${name}.check-1.log`);
  writeFileSync(log, 'retained output');
  writeFileSync(join(root, name), JSON.stringify({ head: liveHead, checks: [{ diagnostics: [{ path: log }] }] }));
  writeFileSync(join(root, `validation-deferred-${liveHead}.json`), JSON.stringify({
    schemaVersion: 1, head: liveHead, localValidationReceipt: name,
  }));
  writeFileSync(join(root, `deferred-controller-${controller}`), JSON.stringify({ headSha: liveHead }));
  await retainDeferredControllerCleanup(env, env.HAM_CONTROLLER_RECORD, { launchRequestId, drained: true });
  assert.equal(readFileSync(join(dir, `${name}.check-1.log`), 'utf8'), 'retained output');
});

for (const status of ['local-ref-only', 'workspace-only', 'bundled', 'matches-target', 'unconfirmed']) {
  test(`teardown finds a launch's ${status} source under its published head`, async t => {
    const f = fixture(t);
    if (status !== 'unconfirmed') writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status, bundle: 'source.bundle' }));
    if (status === 'bundled') writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
    let tornDown = false;
    const result = await teardown(f, () => { tornDown = true; });
    const safe = ['bundled', 'matches-target'].includes(status);
    assert.equal(tornDown, safe);
    assert.equal(result.ok, safe);
    if (!safe) assert.equal(result.error, 'deferred-source-retained-in-workspace');
  });
}

test('dirty repair bytes remain in custody despite finished cleanup and a matching target', async t => {
  const f = fixture(t);
  const repair = join(f.workspace, 'repair.bin');
  const bytes = Buffer.from([0, 255, 42]);
  writeFileSync(repair, bytes);
  writeFileSync(f.hold.path, JSON.stringify({ ...JSON.parse(readFileSync(f.hold.path)), sourceHead: liveHead, clean: false }));
  const receipts = {
    'source.json': { status: 'matches-target' },
    'deferred.json': { head: liveHead, validation: 'unknown', reason: 'process-inspection-unavailable', status: 75 },
    'bounded-cleanup.json': { launchRequestId, head: liveHead, cleanup: 'finished' },
  };
  for (const [name, evidence] of Object.entries(receipts)) writeFileSync(join(f.dir, name), JSON.stringify(evidence));
  const hold = await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
    now: '2026-11-23T00:00:00Z', pageImpl: async () => {} });
  assert.equal(hold.needsOperator, true);
  let tornDown = false;
  assert.equal((await teardown(f, () => { tornDown = true; })).ok, false);
  assert.equal(tornDown, false);
  assert.deepEqual(readFileSync(repair), bytes);
  for (const [name, evidence] of Object.entries(receipts)) {
    assert.equal(readFileSync(join(f.dir, name), 'utf8'), JSON.stringify(evidence));
  }
});

for (const refused of [false, true]) {
  test(`clean matching-target custody ${refused ? 'holds for inspection refusal' : 'continues without a refusal'}`, async t => {
    const f = fixture(t);
    writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, sourceHead: liveHead, clean: true }));
    writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'matches-target' }));
    writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({
      launchRequestId, head: liveHead, cleanup: 'finished',
    }));
    if (refused) writeFileSync(join(f.dir, 'deferred.json'), JSON.stringify({
      head: liveHead, validation: 'unknown', reason: 'process-inspection-unavailable', status: 75,
    }));
    const hold = readDeferredSourceHold(f.root, f.identity);
    assert.equal(deferredSourceNeedsDecision(hold), refused);
    const observed = await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
      now: '2026-11-23T00:00:00Z', pageImpl: async () => {} });
    assert.equal(observed?.needsOperator === true, refused);
    assert.equal(Boolean(JSON.parse(readFileSync(hold.path)).continuedAt), !refused);
    let tornDown = false;
    assert.equal((await teardown(f, () => { tornDown = true; })).ok, true);
    assert.equal(tornDown, true, 'retained clean source permits teardown independently of the inspection hold');
  });
}

test('legacy inspection classification reuses unchanged receipts and invalidates on evidence or head changes', t => {
  const f = fixture(t);
  const path = join(f.dir, 'validation.json');
  const check = { name: 'Telegram responder guard', status: 'failed', result: 'inconclusive',
    diagnostics: [{ exitStatus: 75 }],
    localReason: 'telegram guard lane node: ps unusable in this sandbox: no verdict' };
  writeFileSync(join(f.dir, 'deferred.json'), JSON.stringify({
    head: sourceHead, validation: 'unknown', reason: 'canonical-mirror-environment-unavailable', status: 76,
  }));
  writeFileSync(path, JSON.stringify({ head: sourceHead, checks: [check] }));
  const originalRead = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === path) reads++;
    return originalRead(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal(deferredProcessInspectionUnavailable(f.hold), true);
  assert.equal(deferredProcessInspectionUnavailable(f.hold), true);
  assert.equal(reads, 1);

  const before = fs.statSync(path);
  writeFileSync(path, JSON.stringify({ head: liveHead, checks: [check] }));
  fs.utimesSync(path, before.atime, before.mtime);
  assert.equal(deferredProcessInspectionUnavailable(f.hold), false);
  assert.equal(deferredProcessInspectionUnavailable(f.hold), false);
  assert.equal(reads, 2, 'a same-size rewrite with restored mtime invalidates the cached result');
  writeFileSync(join(f.dir, 'deferred.json'), JSON.stringify({
    head: liveHead, validation: 'unknown', reason: 'canonical-mirror-environment-unavailable', status: 76,
  }));
  assert.equal(deferredProcessInspectionUnavailable({ ...f.hold, sourceHead: liveHead }), true);
  assert.equal(reads, 3, 'the source head is part of the cache identity');
  rmSync(path);
  assert.equal(deferredProcessInspectionUnavailable({ ...f.hold, sourceHead: liveHead }), false);
  writeFileSync(path, '{broken');
  assert.equal(deferredProcessInspectionUnavailable({ ...f.hold, sourceHead: liveHead }), false);
});

test('custody notices refresh on final evidence, retry delivery and deduplicate unchanged evidence', async t => {
  const f = fixture(t);
  const pages = [];
  let refuse = false;
  const options = { rootDir: f.root, hqRoot: f.root, ...f.identity, now: '2026-11-23T00:00:00Z',
    pageImpl: async (text, metadata) => {
      if (refuse) throw new Error('fixture delivery refused');
      pages.push({ text, metadata });
    }, logger: {} };
  await observeDeferredSourceDecision(options);
  assert.match(pages[0].text, /source unconfirmed, cleanup unconfirmed/);
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle' }));
  writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
  writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({
    head: sourceHead, launchRequestId, cleanup: 'finished',
  }));
  refuse = true;
  await observeDeferredSourceDecision(options);
  refuse = false;
  await observeDeferredSourceDecision(options);
  await observeDeferredSourceDecision(options);
  assert.equal(pages.length, 2);
  assert.match(pages[1].text, /source bundled, cleanup recorded finished/);
  assert.notEqual(pages[0].metadata.dedupKey, pages[1].metadata.dedupKey);
});

test('a corrupt legacy retry record does not hold heads without custody evidence', async t => {
  const f = fixture(t);
  rmSync(f.hold.path);
  const path = closerInconclusiveRetryFilePath(f.root, f.identity);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{broken');
  let paged = false;
  const result = await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
    now: '2026-11-23T00:00:00Z', pageImpl: async () => { paged = true; } });
  assert.equal(result, null);
  assert.equal(paged, false);
});

test('continued custody retains evidence and ignores even a legacy deferred fallback', async t => {
  const f = fixture(t);
  recordCloserInconclusiveRetry(f.root, { ...f.identity, launchRequestId,
    reason: 'canonical-validation-deferred', now: '2026-11-23T00:00:00Z' });
  assert.equal(continueDeferredSourceCustody(f.hold), false, 'incomplete source must retain its active marker');
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle' }));
  writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
  assert.equal(continueDeferredSourceCustody(f.hold), true);
  assert.equal(readDeferredSourceHold(f.root, f.identity), null);
  assert.ok(JSON.parse(readFileSync(f.hold.path, 'utf8')).continuedAt);
  assert.equal(await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
    pageImpl: async () => assert.fail('continued custody must not page') }), null);
  const next = startDeferredSourceCustody({ env: { HAM_HQ_ROOT: f.root, HAM_REPO: repo,
    HAM_PR_NUMBER: String(prNumber), HAM_TARGET_REMEDIATION_SHA: liveHead },
  launchRequestId: 'lrq_next', sourceHead });
  assert.notEqual(next, f.dir);
  assert.equal(readDeferredSourceHold(f.root, f.identity).launchRequestId, 'lrq_next');
  assert.ok(JSON.parse(readFileSync(join(f.dir, 'continued-hold.json'), 'utf8')).continuedAt);
  assert.throws(() => continueDeferredSourceCustody(f.hold), /identity changed/);
  assert.equal(readDeferredSourceHold(f.root, f.identity).launchRequestId, 'lrq_next');
});

test('teardown retries retention and bundles source without unavailable prerequisite objects', async t => {
  const f = fixture(t);
  const { git, workspace } = f;
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'source');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(f.hold.path, JSON.stringify({ ...JSON.parse(readFileSync(f.hold.path)), workspace, sourceHead: head, clean: true }));
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'local-ref-only' }));
  let tornDown = false;
  await teardown(f, () => { tornDown = true; });
  assert.equal(tornDown, true);
  const retained = JSON.parse(readFileSync(join(f.dir, 'source.json')));
  assert.equal(retained.status, 'bundled');
  assert.deepEqual(retained.prerequisites, []);
  assert.match(git('bundle', 'list-heads', join(f.dir, 'source.bundle')), new RegExp(`^${head} `));
  assert.equal(git('for-each-ref', 'refs/hammer/deferred/'), '');
});

test('teardown fences the recorded workspace and paces failed retention', async t => {
  const f = fixture(t);
  const record = JSON.parse(readFileSync(f.hold.path));
  writeFileSync(f.hold.path, JSON.stringify({ ...record, workspace: f.root }));
  const rejectTeardown = () => assert.fail('source is not safe to release');
  assert.equal((await teardown(f, rejectTeardown)).ok, false);
  assert.equal(JSON.parse(readFileSync(f.hold.path)).lastRetentionAttemptAt, undefined);
  writeFileSync(f.hold.path, JSON.stringify(record));
  assert.equal((await teardown(f, rejectTeardown)).ok, false);
  assert.ok(JSON.parse(readFileSync(f.hold.path)).lastRetentionAttemptAt);
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'local-ref-only' }));
  assert.equal((await teardown(f, rejectTeardown)).ok, false);
  assert.equal(deferredSourceStatus(f.hold), 'local-ref-only', 'the next pass must not run retention again');
});

test('a continued exact published source allows teardown without a bundle', async t => {
  const f = fixture(t);
  assert.equal(continueDeferredSourceCustody(f.hold, { publishedHead: sourceHead }), true);
  let tornDown = false;
  assert.equal((await teardown(f, () => { tornDown = true; })).ok, true);
  assert.equal(tornDown, true);
});

test('missing source receipt infers only a clean matching target', t => {
  const f = fixture(t);
  assert.equal(deferredSourceStatus({ ...f.hold, sourceHead: liveHead }), 'matches-target');
  assert.equal(deferredSourceStatus({ ...f.hold, sourceHead: liveHead, clean: false }), 'workspace-only');
  writeFileSync(join(f.dir, 'source.json'), '{broken');
  assert.equal(deferredSourceStatus({ ...f.hold, sourceHead: liveHead }), 'unconfirmed');
});

test('the watcher defers under lock contention while explicit completion can wait', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'matches-target' }));
  writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ head: sourceHead, launchRequestId, cleanup: 'finished' }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import fsExt from 'fs-ext';
    import { openSync, closeSync } from 'node:fs';
    const fd = openSync(process.argv[1], 'a');
    fsExt.flockSync(fd, 'ex');
    process.stdout.write('locked');
    process.stdin.once('data', () => setTimeout(() => closeSync(fd), 200));
  `, `${f.hold.path}.lock`], { cwd: new URL('..', import.meta.url), stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { child.kill(); });
  const closed = once(child, 'close');
  const ready = await Promise.race([once(child.stdout, 'data'), closed.then(() => [])]);
  assert.equal(String(ready[0]), 'locked', 'fs-ext child must lock before exiting');
  const watcher = await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity });
  assert.equal(watcher?.recoveryWait, true);
  child.stdin.end('release');
  assert.equal(continueDeferredSourceCustody(f.hold, { publishedHead: sourceHead }), true);
  assert.equal((await closed)[0], 0);
  assert.ok(JSON.parse(readFileSync(f.hold.path)).continuedAt);
});


test('custody retry CLI preserves PR commits and settles publication', t => exerciseCustodyRetry(t));
test('custody retry CLI records a refusal when the PR head moves before prepare', t => exerciseCustodyRetry(t, 'moved'));
test('custody retry CLI parks a base conflict', t => exerciseCustodyRetry(t, 'base'));
test('custody retry CLI parks a failed canonical check', t => exerciseCustodyRetry(t, 'validation'));
test('custody publication with unreadable CI evidence keeps its retained candidate eligible', t => exerciseCustodyRetry(t, 'scope-ci'));
test('custody fast-forward publishes after the base advances', t => exerciseCustodyRetry(t, 'fast-forward-base-move'));
test('custody rewrite refuses publication after the base advances', t => exerciseCustodyRetry(t, 'rewrite-base-move'));

test('disabled re-drive surfaces an exact-head bundle without waiting for admission', async t => {
  const f = fixture(t);
  writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, clean: true }));
  writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
    ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}` }));
  writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: sourceHead, cleanup: 'finished' }));
  const notices = [];
  const options = { rootDir: f.root, hqRoot: f.root, ...f.identity,
    now: '2026-11-23T00:00:00Z', observeWaitImpl: async ({ reason }) => notices.push(reason) };
  assert.equal((await observeDeferredSourceDecision(options)).status, 'custody-redrive-pending');
  const decision = await observeDeferredSourceDecision({ ...options, enabled: false });
  assert.equal(decision.needsOperator, true);
  assert.equal(decision.custodyPath, f.hold.path);
  const files = deferredDecisionFiles(f.root, f.hold);
  assert.equal(JSON.parse(readFileSync(files.decision, 'utf8')).redrive, undefined);
  assert.equal(await observeDeferredSourceDecision({ ...options, headSha: dispatchHead }), null);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /recovery is disabled/);
});

test('custody refunds only its own unlaunched reservation and surfaces once at the retry ceiling', async t => {
  const f = fixture(t);
  writeFileSync(f.hold.path, JSON.stringify({ ...JSON.parse(readFileSync(f.hold.path)), clean: true }));
  writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
    ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}` }));
  writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: sourceHead, cleanup: 'finished' }));
  const retryPolicy = { surfaceAfterAttempts: 2, backoffBaseMs: 1_000, backoffMaxMs: 4_000 };
  const read = () => readDeferredSourceRedrive(f.root, f.identity);
  const reserve = (pending, now, reservationId) => reserveDeferredSourceRedrive(pending, {
    now, policy: retryPolicy, headSha: liveHead, reservationId,
  });
  const original = read();
  const refusedLaunch = reserve(original, 1_000);
  assert.equal(refusedLaunch.surfaceAfterAttempts, 2);
  assert.equal(refusedLaunch.surfacedByCap, undefined);
  assert.equal(refundDeferredSourceRedrive(original, refusedLaunch), true);
  assert.equal(read().source.redrive.count, 0);
  assert.equal(read().source.redrive.totalAttempts, 1);
  assert.equal(refundDeferredSourceRedrive(original, refusedLaunch), false);
  assert.equal(reserve(read(), 1_999), null);
  assert.equal(reserve(original, 2_000), null, 'a stale read cannot reserve after a refund');
  const pending = read();
  const launched = reserve(pending, 2_000, 'synthetic-dispatch-key');
  assert.equal(launched.count, 1);
  assert.equal(launched.totalAttempts, 2);
  assert.equal(Date.parse(launched.nextAttemptAt), 4_000);
  assert.equal(refundDeferredSourceRedrive(original, refusedLaunch), false);
  assert.ok(settleDeferredSourceRedrive(read(), launched.reservationId, { charge: true }));
  assert.equal(refundDeferredSourceRedrive(pending, launched), false, 'a settled charge cannot be refunded');
  const exhausted = read();
  assert.equal(reserve(exhausted, 10_000), null);
  assert.equal(deferredSourceRedriveObservation(exhausted, liveHead, retryPolicy), null);
  const pages = [];
  // The policy can change between reservation and the watcher decision.
  const options = { rootDir: f.root, hqRoot: f.root, ...f.identity,
    retryPolicy: { ...retryPolicy, surfaceAfterAttempts: 1 },
    now: '2026-11-23T00:00:00Z', pageImpl: async message => pages.push(message) };
  for (let pass = 0; pass < 3; pass++) {
    assert.equal((await observeDeferredSourceDecision(options)).status, 'canonical-validation-operator-decision');
  }
  assert.equal(pages.length, 1);
  assert.match(pages[0], /attempt limit was reached/);
  const evidence = read().source.redrive;
  const { decision } = deferredDecisionFiles(f.root, f.hold);
  assert.equal(evidence.surfaceAfterAttempts, 1);
  assert.equal(evidence.surfacedByCap, true);
  assert.equal(evidence.surfacedAt, '2026-11-23T00:00:00.000Z');
  assert.deepEqual(JSON.parse(readFileSync(decision, 'utf8')).redrive, {
    surfaceAfterAttempts: 1, surfacedByCap: true, surfacedAt: evidence.surfacedAt,
    surfacedReservationId: launched.reservationId,
  });
});

for (const initial of ['legacy cap', 'disabled recovery']) {
  test(`an existing ${initial} decision is immutable and receives no fabricated cap evidence`, async t => {
    const f = fixture(t);
    writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, clean: true }));
    writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
    const sourcePath = join(f.dir, 'source.json');
    writeFileSync(sourcePath, JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
      ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}`,
      redrive: { count: 2, totalAttempts: 2, reservationId: 'current-reservation' } }));
    writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: sourceHead, cleanup: 'finished' }));
    const files = deferredDecisionFiles(f.root, f.hold);
    const options = { rootDir: f.root, hqRoot: f.root, ...f.identity,
      retryPolicy: { surfaceAfterAttempts: 1 }, observeWaitImpl: async () => {} };
    const createdAt = '2026-11-22T00:00:00Z';
    if (initial === 'legacy cap') {
      raiseDeferredDecision(files, 'The automatic recovery attempt limit was reached.', createdAt);
    } else {
      assert.equal((await observeDeferredSourceDecision({ ...options, enabled: false, now: createdAt })).needsOperator, true);
      assert.match(JSON.parse(readFileSync(files.decision, 'utf8')).question, /recovery is disabled/);
    }
    const originalDecision = readFileSync(files.decision, 'utf8');
    const originalSource = readFileSync(sourcePath, 'utf8');
    assert.equal((await observeDeferredSourceDecision({ ...options, now: '2026-11-23T00:00:00Z' })).needsOperator, true);
    assert.equal(readFileSync(files.decision, 'utf8'), originalDecision);
    assert.equal(readFileSync(sourcePath, 'utf8'), originalSource);
    // Even a direct caller offering newer evidence must not revise a decision.
    raiseDeferredDecision(files, 'Changed question', '2026-11-24T00:00:00Z',
      { surfaceAfterAttempts: 1, surfacedByCap: true, surfacedAt: '2026-11-24T00:00:00Z' });
    assert.equal(readFileSync(files.decision, 'utf8'), originalDecision);
  });
}

for (const originalReason of ['The automatic recovery attempt limit was reached.', 'Automatic recovery is disabled.']) {
  test(`an already-paged custody decision keeps its notice: ${originalReason}`, async t => {
    const f = fixture(t);
    writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, clean: true }));
    writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
    writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
      ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}`, redrive: { count: 2, totalAttempts: 2 } }));
    writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: sourceHead, cleanup: 'finished' }));
    const hold = readDeferredSourceHold(f.root, f.identity);
    const question = `${deferredSourceNotice(hold)} ${originalReason}`;
    const files = deferredDecisionFiles(f.root, hold);
    const createdAt = '2026-11-22T00:00:00Z';
    const command = raiseDeferredDecision(files, question, createdAt);
    const pages = [];
    const options = { rootDir: f.root, hqRoot: f.root, ...f.identity, pageImpl: async message => pages.push(message) };
    await observeClosureWait({ ...options, now: Date.parse(createdAt), immediate: true,
      refreshOnReasonChange: true, waitClass: DEFERRED_SOURCE_HOLD,
      reason: `${question} ${command} (or use --answer discard-remediation).` });
    const result = await observeDeferredSourceDecision({ ...options, now: '2026-11-23T00:00:00Z',
      retryPolicy: { surfaceAfterAttempts: 2 } });
    assert.equal(result.decisionCommand, command);
    assert.equal(pages.length, 1);
    assert.ok(pages[0].includes(originalReason));
  });
}

for (const overdue of [false, true]) {
  test(overdue ? 'an overdue CI release at the attempt cap records no cap attribution'
    : 'a malformed observation time still yields a cap decision with a valid timestamp', async t => {
    const f = fixture(t);
    const observedHead = overdue ? liveHead : sourceHead;
    if (!overdue) writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
    writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, sourceHead: observedHead, clean: true,
      at: '2026-11-22T00:00:00Z' }));
    const sourcePath = join(f.dir, 'source.json');
    writeFileSync(sourcePath, JSON.stringify({ status: overdue ? 'matches-target' : 'bundled',
      ...(!overdue && { bundle: 'source.bundle' }),
      ref: `refs/hammer/deferred/${launchRequestId}/${observedHead}`, redrive: { count: 2, totalAttempts: 2 } }));
    writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: observedHead, cleanup: 'finished' }));
    if (overdue) {
      retainDeferredValidation(f.dir, { head: observedHead, validation: 'unknown', reason: 'absolute-timeout',
        cleanCheckout: true, localFailureObserved: false }, { head: observedHead, checks: [] });
    }
    const pages = [];
    const result = await observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
      now: overdue ? '2026-11-23T00:00:00Z' : 'invalid', retryPolicy: { surfaceAfterAttempts: 2 },
      requiredContexts: ['repo-guards'], readLaunch: async () => ({ ok: false }),
      pageImpl: async message => pages.push(message) });
    assert.ok(result.decisionCommand);
    const { decision } = deferredDecisionFiles(f.root, readDeferredSourceHold(f.root, f.identity));
    const record = JSON.parse(readFileSync(decision, 'utf8'));
    const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
    assert.equal(pages.length, 1);
    if (overdue) {
      assert.match(pages[0], /Custody release is overdue/);
      assert.equal(record.redrive, undefined);
      assert.equal(source.redrive.surfacedByCap, undefined);
    } else {
      assert.match(pages[0], /attempt limit was reached/);
      assert.equal(record.redrive.surfacedByCap, true);
      assert.equal(record.redrive.surfacedAt, record.createdAt);
      assert.ok(Number.isFinite(Date.parse(record.createdAt)));
      assert.equal(source.redrive.surfacedAt, record.createdAt);
    }
  });
}

for (const stale of ['matching reservation', 'foreign reservation', 'missing binding', 'cap above total']) {
  test(`cap surfacing validates preserved evidence: ${stale}`, async t => {
    const f = fixture(t);
    writeFileSync(f.hold.path, JSON.stringify({ ...f.hold, clean: true }));
    writeFileSync(join(f.dir, 'source.bundle'), 'fixture');
    const sourcePath = join(f.dir, 'source.json');
    const priorTime = '2026-11-22T00:00:00.000Z';
    const now = '2026-11-23T00:00:00.000Z';
    const redrive = { count: 2, totalAttempts: 2, reservationId: 'current-reservation',
      surfaceAfterAttempts: stale === 'cap above total' ? 3 : 2,
      surfacedByCap: true, surfacedAt: priorTime,
      ...(stale !== 'missing binding' && {
        surfacedReservationId: stale === 'foreign reservation' ? 'old-reservation' : 'current-reservation',
      }) };
    writeFileSync(sourcePath, JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
      ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}`, redrive }));
    writeFileSync(join(f.dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: sourceHead, cleanup: 'finished' }));
    const options = { rootDir: f.root, hqRoot: f.root, ...f.identity, now,
      retryPolicy: { surfaceAfterAttempts: 1 }, observeWaitImpl: async () => {} };
    assert.equal((await observeDeferredSourceDecision(options)).needsOperator, true);
    const expected = { surfaceAfterAttempts: stale === 'matching reservation' ? 2 : 1,
      surfacedByCap: true, surfacedAt: stale === 'matching reservation' ? priorTime : now,
      surfacedReservationId: 'current-reservation' };
    const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(deferredDecisionFiles(f.root, f.hold).decision, 'utf8')).redrive, expected);
    for (const [key, value] of Object.entries(expected)) assert.equal(source.redrive[key], value);
    const reserved = reserveDeferredSourceRedrive(readDeferredSourceRedrive(f.root, f.identity), {
      now: Date.parse(now), policy: { surfaceAfterAttempts: 3, backoffBaseMs: 1_000, backoffMaxMs: 4_000 },
      headSha: liveHead, reservationId: 'next-reservation',
    });
    assert.ok(reserved);
    for (const key of ['surfacedAt', 'surfacedByCap', 'surfacedReservationId']) assert.equal(reserved[key], undefined);
  });
}

async function exerciseCustodyRetry(t, failure) {
  const f = fixture(t);
  const git = f.git;
  const scopePath = 'test/sample.test.mjs';
  git('config', 'user.name', 'Synthetic Builder');
  git('config', 'user.email', 'synthetic@example.test');
  function commit(file, contents = file) {
    writeFileSync(join(f.workspace, file), `${contents}\n`);
    git('add', file);
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  }
  let fork = commit('initial.txt');
  if (failure === 'scope-ci') {
    mkdirSync(join(f.workspace, 'test'));
    fork = commit(scopePath);
  }
  const rewrite = failure === 'rewrite-base-move';
  const rewriteBase = rewrite ? commit('base-for-replay.txt') : null;
  if (rewrite) git('switch', '-qd', fork);
  const originalTarget = commit('builder.txt');
  if (rewrite) {
    git('switch', '-qd', rewriteBase);
    git('cherry-pick', originalTarget);
  }
  if (failure === 'scope-ci') {
    writeFileSync(join(f.workspace, scopePath), 'retained test change\n');
    git('add', scopePath);
  }
  const retained = commit('builder.txt', 'retained remediation');
  const ref = `refs/hammer/deferred/${launchRequestId}/${retained}`;
  const identity = { repo, prNumber, headSha: originalTarget };
  const dir = startDeferredSourceCustody({ env: { HAM_HQ_ROOT: f.root, HAM_REPO: repo,
    HAM_PR_NUMBER: String(prNumber), HAM_TARGET_REMEDIATION_SHA: originalTarget },
  launchRequestId, sourceHead: retained, clean: true });
  git('update-ref', ref, retained);
  git('bundle', 'create', join(dir, 'source.bundle'), ref, `^${originalTarget}`);
  git('update-ref', '-d', ref);
  writeFileSync(join(dir, 'source.json'), JSON.stringify({ status: 'bundled', ref, bundle: 'source.bundle',
    prerequisites: [originalTarget] }));
  writeFileSync(join(dir, 'bounded-cleanup.json'), JSON.stringify({ launchRequestId, head: retained, cleanup: 'finished' }));

  git('switch', '-qd', originalTarget);
  const movedHead = commit('new-pr-edit.txt');
  git('switch', '-qd', fork);
  const base = rewriteBase ?? commit(failure === 'base' ? 'builder.txt' : 'new-base-edit.txt', 'base edit');
  const remote = join(f.root, 'synthetic-origin.git');
  git('init', '-q', '--bare', remote);
  git('push', '-q', remote, `${originalTarget}:refs/heads/synthetic-pr`, `${base}:refs/heads/main`);
  const checkout = join(f.root, 'retry-checkout');
  git('clone', '-q', '--branch', 'synthetic-pr', remote, checkout);
  const recoveryGit = (...args) => execFileSync('git', args, {
    cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  recoveryGit('config', 'user.name', 'Synthetic Closer');
  recoveryGit('config', 'user.email', 'closer@example.test');
  assert.throws(() => recoveryGit('cat-file', '-e', `${retained}^{commit}`), 'only the bundle carries the retained commit');
  const movedIdentity = { ...identity, headSha: movedHead };
  const policy = { surfaceAfterAttempts: 3, backoffBaseMs: 1_000, backoffMaxMs: 2_000 };
  assert.equal(readDeferredSourceRedrive(f.root, movedIdentity, { includePublished: true }), null);
  let pending = readDeferredSourceRedrive(f.root, identity);
  const reservation = reserveDeferredSourceRedrive(pending, { now: 1_000, policy, headSha: originalTarget });
  assert.equal(reservation.count, 1);
  assert.equal(reserveDeferredSourceRedrive(pending, { now: 1_000, policy, headSha: originalTarget }), null);
  pending = readDeferredSourceRedrive(f.root, identity);
  assert.equal(reserveDeferredSourceRedrive(pending, { now: 1_500, policy, headSha: originalTarget }), null);

  const fixtureBin = join(f.root, 'bin');
  const responses = join(f.root, 'pr-responses.json');
  mkdirSync(fixtureBin);
  writeFileSync(join(fixtureBin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const file = ${JSON.stringify(responses)};
const expected = ['api', 'repos/${repo}/pulls/${prNumber}'];
const args = process.argv.slice(2);
if (${JSON.stringify(failure === 'scope-ci')}) {
  const endpoint = args.at(-1);
  if (endpoint.includes('/reviews?') || endpoint.includes('/rules/branches/')) {
    console.log('[[]]');
    process.exit(0);
  }
  if (endpoint.endsWith('/protection/required_status_checks')) {
    console.log(JSON.stringify({ checks: [{ context: 'Required tests', app_id: 12 }] }));
    process.exit(0);
  }
  if (endpoint.includes('/check-runs?')) {
    console.error('HTTP 503 (synthetic)');
    process.exit(1);
  }
}
const wantsHead = args.length === 4;
assert.deepEqual(args, wantsHead ? [...expected, '--jq', '.head.sha'] : expected);
const heads = JSON.parse(fs.readFileSync(file));
assert.ok(heads.length, 'unexpected PR read');
const sha = heads.shift();
fs.writeFileSync(file, JSON.stringify(heads));
if (sha === 'transient') {
  console.error('HTTP 503 (synthetic)');
  process.exit(1);
}
const pr = { state: 'open', merged: false, draft: false, labels: [],
  head: { ref: 'synthetic-pr', sha, repo: { full_name: '${repo}' } },
  base: { ref: 'main', sha: '${base}', repo: { full_name: '${repo}' } } };
console.log(wantsHead ? pr.head.sha : JSON.stringify(pr));
`, { mode: 0o700 });
  writeFileSync(join(fixtureBin, 'git'), `#!/bin/bash
if [[ "\${FIXTURE_GIT_TRANSIENT:-}" = yes && "$1" = push ]]; then
  echo 'RPC failed: early EOF (synthetic)' >&2
  exit 1
fi
export PATH="$FIXTURE_ORIGINAL_PATH"
exec git "$@"
`, { mode: 0o700 });
  writeFileSync(join(f.root, 'custody-redrive.json'), JSON.stringify({
    targetHead: pending.hold.targetHead, attempt: pending.hold.attempt, count: pending.source.redrive.count,
    reservationId: reservation.reservationId,
  }));
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:HAMMER_LACEY_GH_TOKEN|MERGE_AGENT_GH_TOKEN|HQ_ENTITLEMENT_GH_TOKEN|GH_TOKEN|GITHUB_TOKEN)(?:_|$)/.test(key)));
  const env = { ...cleanEnv, PATH: `${fixtureBin}:${process.env.PATH}`,
    FIXTURE_ORIGINAL_PATH: process.env.PATH,
    HAM_RUN_DIR: f.root, HAM_HQ_ROOT: f.root, HAM_REPO: repo, HAM_PR_NUMBER: String(prNumber),
    HAM_TARGET_REMEDIATION_SHA: originalTarget, HAMMER_LACEY_GH_TOKEN: 'fixture-token' };
  function runHelper(helper, expectedReads, ...args) {
    writeFileSync(responses, JSON.stringify(expectedReads));
    const script = fileURLToPath(new URL(`../bin/${helper}.mjs`, import.meta.url));
    const result = spawnSync(process.execPath, [script, ...args], { cwd: checkout, env, encoding: 'utf8', timeout: 10_000 });
    assert.deepEqual(JSON.parse(readFileSync(responses)), [], result.stderr);
    return result;
  }
  const bootstrap = runHelper('hammer-base-head', [originalTarget], `https://github.com/${repo}/pull/${prNumber}`);
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  assert.equal(bootstrap.stdout.trim(), originalTarget);
  assert.notEqual(originalTarget, base);
  if (failure === 'moved') {
    const moved = runHelper('hammer-custody-redrive', [movedHead], 'prepare');
    assert.equal(moved.status, 75, moved.stderr);
    const source = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
    assert.equal(source.redrive.refusal, 'retained-target-moved');
    assert.match(moved.stderr, /^hammer custody retry: retained-target-moved$/m);
    assert.equal(recoveryGit('rev-parse', 'HEAD'), originalTarget);
    return;
  }
  // The retained intent pins the PR head independently of the bootstrap value.
  env.HAM_BASE_HEAD = base;
  const prepare = runHelper('hammer-custody-redrive', [originalTarget], 'prepare');
  if (failure === 'base') {
    assert.equal(prepare.status, 75, prepare.stderr);
    assert.equal(recoveryGit('rev-parse', 'HEAD'), originalTarget);
    const refused = readDeferredSourceRedrive(f.root, identity);
    assert.equal(refused.source.redrive.refusal, 'retained-source-conflicts-with-base');
    assert.equal(deferredSourceRedriveObservation(refused, originalTarget, policy), null);
    assert.equal(reserveDeferredSourceRedrive(refused, { now: 20_000, policy, headSha: originalTarget }), null);
    const pages = [];
    const options = { rootDir: f.root, hqRoot: f.root, ...identity, retryPolicy: policy,
      now: '2026-11-23T00:00:00Z', pageImpl: async message => pages.push(message) };
    for (let pass = 0; pass < 3; pass++) {
      assert.equal((await observeDeferredSourceDecision(options)).status, 'canonical-validation-operator-decision');
    }
    assert.equal(pages.length, 1);
    assert.match(pages[0], /retained-source-conflicts-with-base/);
    return;
  }
  assert.equal(prepare.status, 0, prepare.stderr);
  const { head: candidate, ...prepared } = JSON.parse(prepare.stdout);
  assert.deepEqual(prepared, { branch: 'synthetic-pr', previousHead: originalTarget, baseHead: base });
  assert.equal(candidate, retained);
  assert.equal(recoveryGit('merge-base', candidate, base), rewrite ? base : fork);
  if (!rewrite) assert.equal(recoveryGit('rev-parse', `${candidate}^`), originalTarget);
  const receipt = join(f.root, 'validation.json');
  writeFileSync(receipt, JSON.stringify({ head: candidate, status: failure === 'validation' ? 42 : 0,
    checks: [{ result: failure === 'validation' ? 'fail' : 'pass' }] }));
  const validated = runHelper('hammer-custody-redrive', [originalTarget], 'validated', candidate, receipt);
  if (failure === 'validation') {
    assert.equal(validated.status, 75, validated.stderr);
    const stopped = readDeferredSourceRedrive(f.root, identity);
    assert.equal(stopped.source.redrive.refusal, 'retained-source-failed-validation');
    assert.equal(stopped.source.redrive.candidate, undefined);
    assert.equal(deferredSourceRedriveObservation(stopped, originalTarget, policy), null);
    return;
  }
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(completeDeferredSourceRedrive(pending, movedHead), false);
  assert.equal(readDeferredSourceRedrive(f.root, { ...identity, headSha: candidate }), null);
  assert.equal(readDeferredSourceRedrive(f.root, { ...identity, headSha: candidate },
    { includePublished: true }).source.redrive.candidate, candidate);
  Object.assign(env, { HAM_ROOT_DIR: f.root, HAM_CONTROLLER_RECORD: join(f.root, 'controller.fixture'),
    HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'fixture-controller', HAM_CLOSE_REBASE_HEAD: candidate });
  writeFileSync(env.HAM_CONTROLLER_RECORD, JSON.stringify({ state: 'running', controllerPid: process.pid,
    token: env.HAM_CONTROLLER_TOKEN, startedAt: '2026-11-23T00:00:00Z' }));
  writeFileSync(join(f.root, 'conflict-repair-publish.env'),
    `source=${originalTarget}\nhead=${candidate}\nbranch=synthetic-pr\nbase=${base}\n`);
  const publish = reads => runHelper('hammer-owned-publication', reads, repo, String(prNumber),
    'head', candidate, 'synthetic-pr', originalTarget);
  if (failure === 'scope-ci') {
    env.ADVERSARIAL_REVIEW_STATE_DIR = join(f.root, 'scope-policy');
    mkdirSync(env.ADVERSARIAL_REVIEW_STATE_DIR);
    writeFileSync(join(env.ADVERSARIAL_REVIEW_STATE_DIR, 'remediation-scope.json'), '{"enforced":true}');
    const publication = publish([originalTarget]);
    assert.equal(publication.status, 1, publication.stderr);
    assert.deepEqual(JSON.parse(publication.stdout), {
      route: 'refused', phaseOutcome: 'publish-head-read-failed', code: 'remediation-scope-unproven',
      reason: 'remediation-scope-unproven: Required CI evidence unavailable for remediation scope',
    });
    const observed = readDeferredSourceRedrive(f.root, identity);
    assert.equal(observed.source.redrive.refusal, undefined);
    assert.equal(observed.source.redrive.candidate, candidate);
    assert.equal(recoveryGit('ls-remote', 'origin', 'refs/heads/synthetic-pr').split('\t')[0], originalTarget);
    return;
  }
  if (!failure) {
    const ghError = publish(['transient', 'transient', 'transient']);
    assert.equal(JSON.parse(ghError.stdout).phaseOutcome, 'publish-head-read-failed');
    env.FIXTURE_GIT_TRANSIENT = 'yes';
    const gitError = publish([originalTarget, originalTarget]);
    delete env.FIXTURE_GIT_TRANSIENT;
    assert.equal(JSON.parse(gitError.stdout).phaseOutcome, 'publish-head-read-failed');
    const binding = join(f.root, 'conflict-repair-publish.env');
    const bindingContents = readFileSync(binding);
    rmSync(binding);
    const refused = publish([originalTarget]);
    writeFileSync(binding, bindingContents);
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(JSON.parse(refused.stdout).phaseOutcome, 'source-publication-refused');
    assert.equal(recoveryGit('ls-remote', 'origin', 'refs/heads/synthetic-pr').split('\t')[0], originalTarget);
    const hook = join(remote, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const rejected = publish([originalTarget, originalTarget]);
    rmSync(hook);
    assert.equal(JSON.parse(rejected.stdout).phaseOutcome, 'source-publication-refused');
  }
  if (failure?.endsWith('base-move')) {
    git('switch', '-qd', base);
    const advancedBase = commit('advanced-base.txt');
    git('push', '-q', remote, `${advancedBase}:refs/heads/main`);
  }
  const publication = publish(rewrite ? [originalTarget] : [originalTarget, originalTarget]);
  if (rewrite) {
    assert.equal(publication.status, 20, publication.stderr);
    assert.equal(JSON.parse(publication.stdout).phaseOutcome, 'head-changed');
    assert.equal(recoveryGit('ls-remote', 'origin', 'refs/heads/synthetic-pr').split('\t')[0], originalTarget);
    return;
  }
  assert.equal(publication.status, 0, publication.stdout + publication.stderr);
  assert.equal(JSON.parse(publication.stdout).route, 'published');
  const published = recoveryGit('ls-remote', 'origin', 'refs/heads/synthetic-pr').split('\t')[0];
  assert.equal(published, candidate);
  for (const reads of [[originalTarget, movedHead], [originalTarget, originalTarget, originalTarget]]) {
    const observed = reads.at(-1);
    const unconfirmed = runHelper('hammer-custody-redrive', reads, 'complete', candidate);
    assert.equal(unconfirmed.status, 75, unconfirmed.stderr);
    assert.ok(unconfirmed.stderr.includes(`live head ${observed} did not match candidate ${candidate}`));
    assert.match(unconfirmed.stderr, observed === originalTarget
      ? /PR API still reports the source head/ : /PR head diverged from the source and candidate/);
    assert.equal(deferredSourceStatus(pending.hold), 'bundled');
  }
  const completed = runHelper('hammer-custody-redrive', [originalTarget, originalTarget, candidate], 'complete', candidate);
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(deferredSourceStatus(pending.hold), 'matches-target');
  assert.equal(readDeferredSourceHold(f.root, identity), null);
  assert.equal(readDeferredSourceHold(f.root, identity, { includeContinued: true }).publishedHead, candidate);
  assert.equal(readDeferredSourceRedrive(f.root, { ...identity, headSha: candidate }), null);
}

test('custody wrapper audits publication refusal and reports an unconfirmed post-push handoff', t => {
  const f = fixture(t);
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'base');
  const base = f.git('rev-parse', 'HEAD');
  writeFileSync(join(f.workspace, 'change.txt'), 'candidate\n');
  f.git('add', 'change.txt');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'candidate');
  const head = f.git('rev-parse', 'HEAD');
  const serviceRoot = fileURLToPath(new URL('..', import.meta.url));
  writeFileSync(join(f.root, 'inputs.sh'), `export HAM_NODE_BIN="$HAM_RUN_DIR/fixture-node"
export HAM_ROOT_DIR=${JSON.stringify(serviceRoot)}
`);
  for (const phase of ['hammer-verify-head', 'hammer-publish', 'hammer-merge']) {
    writeFileSync(join(f.root, `${phase}.sh`), '');
  }
  writeFileSync(join(f.root, 'fixture-node'), `#!/bin/bash
case "\${1##*/}:$2" in
  hammer-controller.mjs:assert-owner|hammer-controller.mjs:resolve-environment|hammer-custody-redrive.mjs:validated|hammer-progress.mjs:remediation-pushed) exit 0 ;;
  hammer-controller.mjs:run) exec bash "$3" "$4" ;;
  hammer-custody-redrive.mjs:prepare) echo '${JSON.stringify({ head, baseHead: base, branch: 'fixture', previousHead: liveHead })}' ;;
  hammer-validate.mjs:--canonical) echo '{"status":0}' > "$HAM_CLOSE_VALIDATION_RECEIPT" ;;
  hammer-helper-step.mjs:mutation)
    case "$FIXTURE_PUBLISH" in
      rejected) echo '{"route":"refused","phaseOutcome":"source-publication-refused"}' ;;
      identity) echo '{"route":"refused","phaseOutcome":"public-identity-refused","reason":"outgoing commit requires configured bot attribution"}'; exit 1 ;;
      unavailable) echo '{"route":"refused","phaseOutcome":"publish-head-read-failed","reason":"public-identity-unavailable: outgoing history is unreadable"}'; exit 1 ;;
      scope-recorded) echo '{"route":"refused","phaseOutcome":"source-publication-refused","code":"remediation-scope-exceeded","followUps":["outside.txt"],"custodyRefusalRecorded":true}' ;;
      scope-unrecorded) echo '{"route":"refused","phaseOutcome":"source-publication-refused","code":"remediation-scope-exceeded","followUps":["outside.txt"],"custodyRefusalRecorded":false}' ;;
      failed) exit 75 ;;
      yes) echo '${JSON.stringify({ route: 'published', head })}' ;;
    esac ;;
  hammer-custody-redrive.mjs:complete) exit 75 ;;
  hammer-terminal-audit.mjs:*) echo "$2" >> "$HAM_RUN_DIR/audits" ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  const wrapper = join(serviceRoot, 'bin', 'hammer-close.sh');
  const run = publish => spawnSync('bash', [wrapper, join(f.root, 'custody-redrive.json')], {
    cwd: f.workspace,
    env: {
      PATH: process.env.PATH, HOME: f.root, TMPDIR: f.root,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      HAM_RUN_DIR: f.root, FIXTURE_PUBLISH: publish,
    },
    encoding: 'utf8', timeout: 10_000,
  });
  const failed = run('failed');
  assert.equal(failed.status, 75, failed.stderr);
  const unavailable = run('unavailable');
  assert.equal(unavailable.status, 75, unavailable.stderr);
  assert.equal(JSON.parse(readFileSync(join(f.root, 'close-result.json'), 'utf8')).outcome, 'publish-head-read-failed');
  const refused = run('rejected');
  assert.equal(refused.status, 75, refused.stderr);
  const attribution = run('identity');
  assert.equal(attribution.status, 1, attribution.stderr);
  const identityReceipt = JSON.parse(readFileSync(join(f.root, 'close-result.json'), 'utf8'));
  assert.equal(identityReceipt.outcome, 'public-identity-refused');
  assert.equal(identityReceipt.noMergeNote, 'outgoing commit requires configured bot attribution');
  const result = run('yes');
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stdout, /HAM close result:/);
  assert.equal(readFileSync(join(f.root, 'audits'), 'utf8'), 'publish-head-read-failed\npublish-head-read-failed\nsource-publication-refused\npublic-identity-refused\n');
  const receipt = JSON.parse(readFileSync(join(f.root, 'close-result.json'), 'utf8'));
  assert.equal(receipt.outcome, 'review-handoff-unconfirmed');
  assert.equal(receipt.stage, 'custody-review-handoff');
  assert.equal(receipt.postRemediationSha, head);
  assert.deepEqual(receipt.localValidation, [{ status: 0 }]);
  for (const recorded of [false, true]) {
    const scoped = run(recorded ? 'scope-recorded' : 'scope-unrecorded');
    assert.equal(scoped.status, recorded ? 1 : 75, scoped.stderr);
    const scopeReceipt = JSON.parse(readFileSync(join(f.root, 'close-result.json'), 'utf8'));
    const outcome = recorded ? 'validation-failed' : 'source-publication-refused';
    assert.equal(scopeReceipt.outcome, outcome);
    assert.equal(scopeReceipt.stage, 'custody-publication');
    assert.equal(scopeReceipt.leaseHeld, false);
    assert.match(scopeReceipt.noMergeNote, /remediation-scope-exceeded\nFollow-ups: \["outside\.txt"\]/u);
    assert.equal(registeredHammerStopOrigin(outcome), recorded ? 'world' : 'closer');
    assert.equal(HAMMER_RETRYABLE_READ_OUTCOMES.has(outcome), !recorded);
    assert.equal(readFileSync(join(f.root, 'audits'), 'utf8').trim().split('\n').at(-1), outcome);
  }
});

test('custody publication refuses authoritative terminal, held and fork targets', () => {
  const live = { state: 'open', merged: false, draft: false, labels: [],
    head: { repo: { full_name: repo } }, base: { repo: { full_name: repo } } };
  assert.doesNotThrow(() => assertCustodyRedriveTarget(live, repo));
  for (const update of [{ state: 'closed' }, { merged: true }, { draft: true },
    { labels: [{ name: 'do-not-merge' }] }, { head: { repo: { full_name: 'synthetic/fork' } } }]) {
    assert.throws(() => assertCustodyRedriveTarget({ ...live, ...update }, repo));
  }
});

for (const [name, elapsedMinutes, status, liveLease, reclaimed, decisionDeadlineMinutes, reads = 1, reloadChange] of [
  ['expired terminal owner', 60, 'succeeded', false, true, 30],
  ['expired without a decision deadline', 60, 'succeeded', false, true],
  ['expired with a live retry', 60, 'running', false, false],
  ['expired with a retained merge lease', 60, 'succeeded', true, false],
  ['unexpired terminal owner', 5, 'succeeded', false, false, undefined, 0],
  ['later decision deadline', 60, 'succeeded', false, false, 55, 0],
  ['hold removed during launch probe', 60, 'succeeded', false, false, undefined, 1, 'removed'],
  ['hold identity changed during launch probe', 60, 'succeeded', false, false, undefined, 1, 'identity'],
  ['hold corrupted during launch probe', 60, 'succeeded', false, false, undefined, 1, 'corrupted'],
]) test(`deferred source expiry: ${name}`, async t => {
  const f = fixture(t);
  const controller = 'controller-fixture.json';
  const finishedAt = '2026-11-23T00:00:00Z';
  const cleanup = { controller, launchRequestId, finishedAt, state: 'quiescent', drained: true,
    leaseCleanup: { released: false, reason: 'acquisition-not-owned' } };
  writeFileSync(f.hold.path, JSON.stringify({ ...JSON.parse(readFileSync(f.hold.path)), controller, clean: true }));
  const cleanupPath = join(f.dir, 'controller-cleanup.json');
  writeFileSync(cleanupPath, JSON.stringify(cleanup));
  const bundle = join(f.dir, 'source.bundle');
  writeFileSync(bundle, 'retained source');
  writeFileSync(join(f.dir, 'source.json'), JSON.stringify({ status: 'bundled', bundle: 'source.bundle',
    ref: `refs/hammer/deferred/${launchRequestId}/${sourceHead}` }));
  if (liveLease) {
    const { mergeLeaseFilePath } = await import('../src/ama/merge-lease.mjs');
    const path = mergeLeaseFilePath(f.root, { repo, base: 'main' });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ repo, holderPr: prNumber, leaseId: 'fixture' }));
  }
  const now = Date.parse(finishedAt) + elapsedMinutes * 60_000;
  const deadlineMs = Date.parse(finishedAt) + decisionDeadlineMinutes * 60_000;
  const options = { rootDir: f.root, hqRoot: f.root, ...f.identity };
  assert.equal((await observeDeferredSourceDecision({ ...options, observeWaitImpl: async () => {} })).needsOperator, true);
  const readLaunch = t.mock.fn(async () => {
    if (reloadChange === 'removed') rmSync(f.hold.path);
    if (reloadChange === 'identity') writeFileSync(f.hold.path,
      JSON.stringify({ ...JSON.parse(readFileSync(f.hold.path)), launchRequestId: 'lrq_replacement' }));
    if (reloadChange === 'corrupted') writeFileSync(f.hold.path, '{');
    return { ok: true, row: { launch_request_id: launchRequestId, status: 'succeeded' },
      retryChain: status === 'running' ? [{ launch_request_id: 'lrq_retry', status }] : [] };
  });
  const reclaim = reclaimExpiredDeferredSourceOwner({ ...options, readLaunch, now, deadlineMs });
  if (['identity', 'corrupted'].includes(reloadChange)) {
    await assert.rejects(reclaim, reloadChange === 'identity' ? /deferred source identity changed/ : SyntaxError);
  } else assert.equal(await reclaim, reclaimed);
  assert.equal(readLaunch.mock.callCount(), reads);
  assert.equal(readFileSync(bundle, 'utf8'), 'retained source');
  assert.deepEqual(JSON.parse(readFileSync(cleanupPath)), cleanup);
  if (reloadChange) {
    if (reloadChange === 'removed') assert.equal(readDeferredSourceHold(f.root, f.identity), null,
      'reclamation never recreates a removed hold');
    return;
  }
  const decision = await observeDeferredSourceDecision({ ...options, observeWaitImpl: async () => {} });
  assert.equal(decision.status, reclaimed ? 'custody-redrive-pending' : 'canonical-validation-operator-decision');
  const hold = readDeferredSourceHold(f.root, f.identity);
  assert.equal(hold.ownerExpiry?.reason, reclaimed ? 'owner-expired' : undefined);
  if (reclaimed) assert.equal(hold.ownerExpiry.deadline,
    new Date(Date.parse(finishedAt) + (decisionDeadlineMinutes ?? 5) * 60_000).toISOString());
  assert.equal(hold.continuedAt, undefined);
});


test('legacy concatenated snapshots are read without changes and normalized under the writer lock', t => {
  const f = fixture(t);
  const first = JSON.parse(readFileSync(f.hold.path));
  const latest = { ...first, files: ['quote-"-brace-}.mjs'], ownerExpiry: {
    reason: 'owner-expired', launchRequestId, at: '2026-01-01T00:00:00Z',
  } };
  const concatenated = `${JSON.stringify(first)}\n${JSON.stringify(latest)}\n`;
  writeFileSync(f.hold.path, concatenated);
  const parsed = readDeferredSourceHold(f.root, f.identity);
  assert.deepEqual(parsed.ownerExpiry, latest.ownerExpiry);
  assert.equal(readFileSync(f.hold.path, 'utf8'), concatenated);
  withCurrentDeferredSourceHold(parsed, current => assert.deepEqual(current.ownerExpiry, latest.ownerExpiry));
  assert.deepEqual(JSON.parse(readFileSync(f.hold.path)), latest);
  for (const foreign of [{ ...latest, attempt: 'attempt-foreign' }, { ...latest, sourceHead: liveHead }]) {
    const bytes = concatenated + JSON.stringify(foreign);
    writeFileSync(f.hold.path, bytes);
    assert.equal(readDeferredSourceHold(f.root, f.identity).unreadable, true);
    assert.equal(readFileSync(f.hold.path, 'utf8'), bytes);
  }
  writeFileSync(f.hold.path, `${concatenated}{`);
  assert.equal(readDeferredSourceHold(f.root, f.identity).unreadable, true);
});

test('unreadable and legacy fallback custody still report operator ownership', async t => {
  const f = fixture(t);
  writeFileSync(f.hold.path, '{');
  const waits = [];
  const observe = () => observeDeferredSourceDecision({ rootDir: f.root, hqRoot: f.root, ...f.identity,
    observeWaitImpl: async args => waits.push(args) });
  const unreadable = await observe();
  assert.equal(unreadable?.needsOperator, true);
  assert.equal(unreadable.decisionCommand, undefined);
  assert.match(waits[0].reason, /Restore the exact custody marker/);

  rmSync(f.hold.path);
  recordCloserInconclusiveRetry(f.root, f.identity, { headSha: f.identity.headSha, launchRequestId,
    reason: 'canonical-validation-deferred', custodyRequired: true });
  const fallback = await observe();
  assert.equal(fallback?.needsOperator, true);
  assert.equal(fallback.launchRequestId, launchRequestId);
  assert.equal(fallback.decisionCommand, undefined);
  assert.match(waits[1].reason, /Restore the exact custody marker/);
});
