import './helpers/rate-limit-state-isolation.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { maybeDispatchCapRehead, capReheadLedgerPath, capReheadCounters, resetCapReheadCountersForTesting } from '../src/ama/cap-rehead.mjs';
import { resolveAmaDispatchTimeoutMs } from '../src/ama/dispatch-closer.mjs';
import { probeOrphanOwnership } from '../src/ama/orphan-watchdog.mjs';
import { amaCloserDispatchFilePath } from '../src/ama/dispatch-record-read.mjs';
import { amaCloserLeaseFilePath } from '../src/ama/closer-lease.mjs';
import { dispatchReadTransport } from '../src/dispatch-read-client.mjs';
import { admitExhaustedHeadVerdict, hasUnreviewedBuilderHead, owesExhaustedHeadVerdict } from '../src/exhausted-head-verdict.mjs';
import { evaluateHammerRetryCap } from '../src/ama/hammer-retry-cap.mjs';
import { escalateClosureBudget } from '../src/ama/closure-budget-escalation.mjs';
import { closureOwnerShadowEvidence } from '../src/pr-next-action-consumer.mjs';
import { nextAction } from '../src/pr-next-action.mjs';
import { loadConfig } from '../src/config-loader.mjs';
import { operatorNoticeInFlight } from '../src/ama/operator-notice-route.mjs';
import { hammerOwnerRouteFinalOutcome } from '../src/ama/review-cycle-cap-route.mjs';
import { resolveMergeAuthorityConfigFromDomain } from '../src/domain-policy.mjs';

beforeEach(resetCapReheadCountersForTesting);

function fixture(t, overrides = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'cap-rehead-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const calls = [], events = [];
  let time = Date.parse('2026-12-08T04:00:00Z');
  const args = { rootDir, repo: 'example/project', prNumber: 17, headSha: 'a'.repeat(40),
    branch: 'feature/synthetic', title: '[codex] Synthetic change',
    wake: { outcome: 'skipped', reason: 'retry-exhausted' },
    reviewState: { verdict: 'comment-only', blockingFindingState: 'known', blockingFindingCount: 0, reviewCycleExhausted: false },
    requiredChecks: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    requiredCheckContexts: ['tests'], mergeable: 'MERGEABLE', env: {},
    classifyUpdateModeImpl: async input => { assert.equal(input.rootDir, rootDir); return 'merge-main'; },
    probeOwnershipImpl: async () => ({ owned: false, uncertain: false }),
    readLaunchImpl: async () => ({ ok: true, row: { status: 'succeeded' } }),
    logger: { info: line => events.push(JSON.parse(line)) },
    now: () => new Date(time).toISOString(),
    execFileImpl: async (bin, argv) => {
      const ledger = JSON.parse(readFileSync(capReheadLedgerPath(rootDir, 'example/project', 17)));
      assert.equal(ledger.attempts.at(-1).status, 'reserved', 'reservation precedes dispatch');
      calls.push({ bin, argv });
      return { stdout: JSON.stringify({ launchRequestId: `synthetic-${calls.length}`, status: 'running' }) };
    }, ...overrides };
  args.readCurrentPrImpl ||= async () => ({ state: 'OPEN', headSha: args.headSha, isDraft: false,
    statusCheckRollup: args.requiredChecks, mergeable: args.mergeable, labels: [] });
  return { args, calls, events, advance: ms => { time += ms; }, run: (changes = {}) => maybeDispatchCapRehead({ ...args, ...changes,
    readCurrentPrImpl: changes.readCurrentPrImpl || overrides.readCurrentPrImpl || (async () => ({ ...(await args.readCurrentPrImpl()), headSha: changes.headSha || args.headSha })) }) };
}

test('capped clean green head reserves once, emits metrics, and uses a builder PR-update', async t => {
  const f = fixture(t);
  assert.deepEqual(capReheadCounters(), { dispatched: 0, skipped: 0 });
  assert.equal((await f.run()).dispatched, true);
  assert.equal((await f.run()).reason, 'already-attempted');
  assert.equal(f.calls.length, 1);
  const argv = f.calls[0].argv;
  assert.equal(argv[argv.indexOf('--worker-class') + 1], 'codex');
  assert.equal(argv[argv.indexOf('--task-kind') + 1], 'coding');
  assert.equal(argv[argv.indexOf('--fleet-retry-policy') + 1], 'origin-owned');
  assert.equal(argv[argv.indexOf('--pr') + 1], '17');
  assert.equal(argv[argv.indexOf('--repo') + 1], 'project');
  const prompt = readFileSync(argv[argv.indexOf('--prompt') + 1], 'utf8');
  assert.match(prompt, /git merge --no-ff origin\/main/);
  assert.match(prompt, /Never rebase/);
  assert.match(prompt, /fast-forward/);
  assert.match(prompt, /git merge --squash/);
  assert.match(prompt, /--force-with-lease=/);
  assert.match(prompt, /\"updateMode\":\"merge-main\"/);
  assert.match(prompt, /\"repo\":\"example\/project\"/);
  assert.match(prompt, /no helper checkout/);
  assert.match(prompt, /no hammer or closer trailers/i);
  assert.equal(f.events[0].event, 'ama.cap_rehead.dispatched');
  assert.equal(f.events[1].event, 'ama.cap_rehead.skipped');
  assert.deepEqual(capReheadCounters(), { dispatched: 1, skipped: 1 });
});

function recordCloserLaunch({ rootDir, repo, prNumber, headSha }, launchRequestId = 'closer-launch', fields = {}) {
  const dispatchFile = amaCloserDispatchFilePath(rootDir, { repo, prNumber, headSha });
  mkdirSync(join(rootDir, 'data', 'follow-up-jobs', 'ama-closer-dispatches'), { recursive: true });
  writeFileSync(dispatchFile, JSON.stringify({ repo, prNumber, headSha, state: 'dispatched', launchRequestId, ...fields }));
}

test('conflicted clean PR with terminal launch chains and retained workspaces dispatches once', async t => {
  const f = fixture(t, { mergeable: 'CONFLICTING' });
  const { rootDir, repo, prNumber, branch } = f.args;
  recordCloserLaunch(f.args, 'terminal-closer');
  const readStatusImpl = async ({ includeRetryChain }) => {
    assert.equal(includeRetryChain, true);
    return { ok: true, row: { status: 'failed' }, retryChain: [{ status: 'succeeded' }] };
  };
  t.mock.method(dispatchReadTransport, 'lookup', async selector => {
    assert.deepEqual(selector, { observation: 'workspaces', repo, branch, limit: 100, offset: 0 });
    return { schema_version: 1, observation: 'workspaces', status: 'found',
      complete: true, next_offset: null, scope_complete: false, mutation_authority: false, items: [
        { workspace_id: 'closer-slot', present: true, repo, branch, manifest_state: 'available', launch_request_id: 'terminal-closer' },
        { workspace_id: 'builder-slot', present: true, repo, branch, manifest_state: 'missing', launch_request_id: 'terminal-builder' },
        { workspace_id: 'old-branch-slot', present: true, repo, branch, manifest_state: 'missing' },
        { workspace_id: 'old-slot', present: true, manifest_state: 'missing' },
      ] };
  });
  const closer = await probeOrphanOwnership({ ...f.args, readStatusImpl });
  assert.equal(closer.owned, false);
  assert.deepEqual(closer.reasons, []);
  assert.equal(existsSync(capReheadLedgerPath(rootDir, repo, prNumber)), false);
  const run = () => f.run({ probeOwnershipImpl: undefined, readLaunchImpl: readStatusImpl });
  assert.equal((await run()).dispatched, true, JSON.stringify(f.events));
  assert.equal((await run()).reason, 'already-attempted');
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].argv.includes('--allow-conflicted-base'));
  assert.equal(f.events[0].event, 'ama.cap_rehead.dispatched');
});

test('counter reset clears both metrics without changing returned snapshots', async t => {
  const f = fixture(t);
  await f.run();
  await f.run();
  const snapshot = capReheadCounters();
  resetCapReheadCountersForTesting();
  assert.deepEqual(capReheadCounters(), { dispatched: 0, skipped: 0 });
  assert.deepEqual(snapshot, { dispatched: 1, skipped: 1 });
  assert.equal((await f.run()).reason, 'already-attempted', 'metrics reset preserves durable reservations');
});

test('a stale integration proof defers cap rehead without reserving a builder attempt', async t => {
  const f = fixture(t);
  const pending = await f.run({
    requiredChecks: [{ name: 'tests', status: 'IN_PROGRESS' }],
    revalidateIntegration: async () => assert.fail('pending CI should not repeat the integration proof'),
  });
  assert.equal(pending.reason, 'checks-red');
  assert.equal((await f.run({ revalidateIntegration: async () => false })).reason,
    'final-remediation-integration-changed');
  assert.equal(f.calls.length, 0);
  assert.equal((await f.run({ revalidateIntegration: async () => true })).dispatched, true);
  assert.equal(f.calls.length, 1);
});

for (const [reason, changes] of [
  ['cycle-unknown', { reviewState: { reviewCycleExhausted: null } }],
  ['cycle-unknown', { reviewState: {} }],
  ['blocking-findings', { reviewState: { verdict: 'request-changes', reviewCycleExhausted: false } }],
  ['blocking-findings', { reviewState: { verdict: 'comment-only', blockingFindingState: 'unknown', reviewCycleExhausted: false } }],
  ['checks-red', { requiredChecks: [] }],
  ['checks-red', { requiredCheckContexts: ['missing'] }],
  ['checks-red', { mergeable: 'CONFLICTING', requiredChecks: [{ name: 'tests', conclusion: 'FAILURE' }] }],
  ['checks-red', { requiredChecks: [{ name: 'tests', status: 'IN_PROGRESS' }] }],
  ['live-owner', { probeOwnershipImpl: async () => ({ owned: true }) }],
  ['live-owner', { probeOwnershipImpl: async () => ({ owned: false, uncertain: true }) }],
  ['lifetime-cap', { lifetimeExhausted: true }],
  ['lifetime-cap', { cfg: { capReheadLifetimeCap: 0 } }],
  ['disabled', { cfg: { capReheadEnabled: false } }],
  ['builder-unavailable', { title: 'Unknown', defaultBuilder: 'hammer' }],
]) test(`skips ${reason}: ${JSON.stringify(changes)}`, async t => {
  const f = fixture(t, changes);
  const result = await f.run();
  assert.equal(result?.reason ?? (result === null ? 'disabled' : undefined), reason);
  assert.equal(f.calls.length, 0);
  assert.equal(f.events[0].reason, reason);
});

test('comment-only conflicting head uses author class, with configured fallback for untagged titles', async t => {
  const f = fixture(t, { title: '[claude-code] Synthetic', mergeable: 'CONFLICTING' });
  f.args.reviewState.verdict = 'comment-only';
  assert.equal((await f.run()).workerClass, 'claude-code');
  assert.ok(f.calls[0].argv.includes('--allow-conflicted-base'));
  assert.equal((await f.run({ headSha: 'b'.repeat(40), title: 'Synthetic', defaultBuilder: 'gemini' })).workerClass, 'gemini');
});

test('lifetime cap holds across heads and fresh process reads', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).dispatched, true);
  assert.equal((await f.run({ headSha: 'b'.repeat(40) })).dispatched, true);
  assert.equal((await maybeDispatchCapRehead({ ...f.args, headSha: 'c'.repeat(40) })).reason, 'lifetime-cap');
  assert.equal(f.calls.length, 2);
});

for (const [storedRepo, callerRepo] of [
  ['example/project', 'Example/Project'],
  ['Example/Project', 'example/project'],
]) test(`repository casing preserves reservations and lifetime cap: ${storedRepo} -> ${callerRepo}`, async t => {
  const f = fixture(t, { repo: storedRepo });
  assert.equal(capReheadLedgerPath(f.args.rootDir, storedRepo, 17),
    capReheadLedgerPath(f.args.rootDir, callerRepo, 17));
  assert.equal((await f.run()).dispatched, true);
  assert.equal((await f.run({ repo: callerRepo })).reason, 'already-attempted');
  assert.equal((await f.run({ repo: callerRepo, headSha: 'b'.repeat(40) })).dispatched, true);
  assert.equal((await f.run({ repo: storedRepo, headSha: 'c'.repeat(40) })).reason, 'lifetime-cap');
  assert.equal(f.calls.length, 2);
});

// A fake `hq dispatch`: one launch per idempotency key, whatever the transport did.
function fakeHq(f, outcomes) {
  const launches = new Map();
  f.args.execFileImpl = async (_bin, argv) => {
    const key = argv[argv.indexOf('--idempotency-key') + 1];
    assert.match(key, /^cap-rehead\.[a-f0-9]{64}$/);
    const { retryCount, nextRetryAt } = readLedger(f).attempts.at(-1);
    f.calls.push({ key, retryCount, nextRetryAt,
      prompt: argv[argv.indexOf('--prompt') + 1], workerClass: argv[argv.indexOf('--worker-class') + 1] });
    const outcome = outcomes.shift() || 'ack';
    if (outcome === 'transport') throw Object.assign(new Error('synthetic dispatch failure'), {
      code: 75, stderr: `${'x'.repeat(2500)}\nservice unavailable: synthetic-private-value`,
    });
    if (!launches.has(key)) launches.set(key, `lrq-${launches.size + 1}`);
    if (outcome === 'timeout') throw Object.assign(new Error('synthetic timeout'), { killed: true, signal: 'SIGTERM' });
    return { stdout: JSON.stringify({ launchRequestId: launches.get(key), status: 'running' }) };
  };
  return launches;
}
const readLedger = f => JSON.parse(readFileSync(capReheadLedgerPath(f.args.rootDir, f.args.repo, 17)));

test('CAPREHEADOWN-03: an unacknowledged dispatch is retried with the same key and counts once', async t => {
  const f = fixture(t);
  const launches = fakeHq(f, ['timeout', 'timeout']);
  const lifetime = { cfg: { capReheadLifetimeCap: 1 } };
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await f.run(lifetime)).reason, 'dispatch-refused');
    assert.equal(readLedger(f).attempts[0].status, 'unacknowledged');
    f.advance(60_000 * 2 ** pass);
  }
  assert.deepEqual(f.events.filter(e => e.event === 'ama.cap_rehead.skipped').map(e => e.detail), ['timeout', 'timeout']);
  const result = await f.run(lifetime);
  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq-1');
  assert.equal(f.calls.length, 3);
  assert.equal(new Set(f.calls.map(call => call.key)).size, 1);
  assert.equal(new Set(f.calls.map(call => call.prompt)).size, 1);
  assert.equal(launches.size, 1);
  const { attempts } = readLedger(f);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'dispatched');
  assert.equal(attempts[0].launchRequestId, 'lrq-1');
  assert.equal(capReheadCounters().dispatched, 1);
  assert.equal((await f.run(lifetime)).reason, 'already-attempted');
  assert.equal(f.calls.length, 3);
});

test('CAPREHEADOWN-03: a timeout after the worker launched resolves to the existing launch', async t => {
  const f = fixture(t);
  const launches = fakeHq(f, ['timeout', 'ack']);
  assert.equal((await f.run()).reason, 'dispatch-refused');
  assert.equal(launches.size, 1, 'the first call launched before losing its response');
  f.advance(60_000);
  const replay = await f.run({ title: '[claude-code] Renamed after timeout' });
  assert.equal(replay.launchRequestId, 'lrq-1');
  assert.equal(replay.workerClass, 'codex');
  assert.equal(f.calls[1].workerClass, 'codex');
  assert.equal(launches.size, 1);
  assert.equal(readLedger(f).attempts[0].launchRequestId, 'lrq-1');
});

test('CAPREHEADOWN-03: a terminal refusal is spent and never retried', async t => {
  const f = fixture(t);
  f.args.execFileImpl = async () => { f.calls.push('refused'); return { stdout: JSON.stringify({ status: 'failed' }) }; };
  assert.equal((await f.run()).reason, 'dispatch-refused');
  assert.equal(f.events.at(-1).detail, 'refused');
  assert.equal((await f.run()).reason, 'already-attempted');
  assert.equal((await f.run({ headSha: 'b'.repeat(40) })).reason, 'dispatch-refused');
  assert.equal(f.calls.length, 2, 'only the new head dispatches');
  assert.equal(readLedger(f).attempts.length, 2);
});

for (const { name, error, launchRequestId, detail, dispatched } of [
  { name: 'terminal refusal with an ID', error: { code: 1, stdout: '{"launchRequestId":"lrq-1","status":"failed"}' },
    launchRequestId: 'lrq-1', detail: 'refused' },
  { name: 'terminal refusal without an ID', error: { code: 1, stdout: '{"status":"failed"}' }, detail: 'refused' },
  { name: 'configuration refusal', error: { code: 1, stderr: '[hq] repo_unregistered' }, detail: 'refused' },
  { name: 'argument refusal', error: { code: 2, stderr: 'hq dispatch: error: unrecognized arguments: --new-option' },
    detail: 'refused' },
  { name: 'acknowledgement despite exit failure', error: { code: 74, stdout: '{"launchRequestId":"lrq-1","status":"running"}' },
    launchRequestId: 'lrq-1', dispatched: true },
  { name: 'unclassified CLI failure', error: { code: 2, stdout: 'incomplete', stderr: 'service unavailable' },
    detail: 'transport-failure' },
  { name: 'non-terminal receipt without an ID', error: { code: 1, stdout: '{"status":"running"}' },
    detail: 'no-acknowledgement' },
]) test(`CAPREHEADOWN-03: a non-zero dispatch exit handles ${name}`, async t => {
  const f = fixture(t, { execFileImpl: async () => { throw Object.assign(new Error('synthetic dispatch exit'), error); } });
  const result = await f.run();
  assert.equal(result.dispatched, dispatched ?? false);
  assert.equal(result.detail, detail);
  const attempt = readLedger(f).attempts[0];
  assert.equal(attempt.status, dispatched ? 'dispatched' : 'unacknowledged');
  assert.equal(attempt.launchRequestId, launchRequestId);
  assert.equal(attempt.refused, detail === 'refused' ? true : undefined);
  assert.equal((await f.run()).reason, dispatched || detail === 'refused' ? 'already-attempted' : 'dispatch-retry-backoff');
});

for (const stdout of ['', 'not a receipt']) {
  test(`cap rehead reports successful CLI exit with ${stdout ? 'malformed' : 'empty'} stdout`, async t => {
    const f = fixture(t, { execFileImpl: async () => ({ stdout, stderr: '' }) });
    const result = await f.run();
    assert.equal(result.dispatched, false);
    assert.equal(result.detail, 'transport-failure');
    assert.equal(f.events.at(-1).exitCode, 0);
  });
}

test('CAPREHEADOWN-03: operation-signal aborts report timeout', async t => {
  const f = fixture(t);
  const controller = new AbortController();
  const result = await f.run({ signal: controller.signal, execFileImpl: async (_bin, _argv, { signal }) => {
    controller.abort(Object.assign(new Error('operation timeout'), { code: 'AMA_COEXISTENCE_OPERATION_TIMEOUT' }));
    assert.equal(signal.aborted, true);
    throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
  } });
  assert.equal(result.detail, 'timeout');
  assert.equal(readLedger(f).attempts[0].status, 'unacknowledged');
});

for (const legacy of [false, true]) test(`unclassified failures exhaust same-head retries (${legacy ? 'legacy exhausted reservation' : 'new reservation'})`, async t => {
  const f = fixture(t);
  f.args.env = { ...f.args.env, HQ_TEST_SECRET: 'synthetic-private-value' };
  const launches = fakeHq(f, Array(4).fill('transport'));
  const ledgerPath = capReheadLedgerPath(f.args.rootDir, f.args.repo, f.args.prNumber);
  if (legacy) {
    mkdirSync(join(f.args.rootDir, 'data', 'follow-up-jobs', 'cap-rehead'), { recursive: true });
    writeFileSync(ledgerPath, JSON.stringify({ schemaVersion: 1, repo: f.args.repo, prNumber: f.args.prNumber, attempts: [{
      headSha: f.args.headSha, workerClass: 'codex', updateMode: 'squash', status: 'unacknowledged',
      recordedAt: '2026-12-08T03:08:00.000Z', retryCount: 3,
    }] }));
  }
  const fileIdentities = () => [ledgerPath, f.calls[0].prompt].map(path => statSync(path).ino);
  const noPreflight = {
    probeOwnershipImpl: () => assert.fail('ownership preflight ran during backoff or exhaustion'),
    readCurrentPrImpl: () => assert.fail('PR preflight ran during backoff or exhaustion'),
  };
  assert.equal((await f.run()).detail, 'transport-failure');
  const event = f.events.at(-1);
  assert.equal(event.event, 'ama.cap_rehead.skipped');
  assert.equal(event.exitCode, 75);
  assert.ok(event.stderrTail.length <= 2000);
  assert.match(event.stderrTail, /service unavailable: \[REDACTED\]$/);
  assert.doesNotMatch(event.stderrTail, /synthetic-private-value/);
  assert.ok(Date.parse(f.calls[0].nextRetryAt) > Date.parse(readLedger(f).attempts[0].nextRetryAt));
  for (const delay of [60_000, 120_000, 240_000]) {
    const before = fileIdentities();
    f.advance(delay - 1);
    assert.equal((await f.run(noPreflight)).reason, 'dispatch-retry-backoff');
    assert.deepEqual(fileIdentities(), before);
    f.advance(1);
    assert.equal((await f.run()).detail, 'transport-failure');
  }
  const { attempts } = readLedger(f);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].dispatchKeyVersion, 2);
  assert.equal(attempts[0].retryCount, 3);
  assert.equal(attempts[0].nextRetryAt, undefined);
  assert.equal(launches.size, 0);
  const before = fileIdentities();
  f.advance(600_000);
  assert.equal((await f.run(noPreflight)).reason, 'dispatch-retry-exhausted');
  assert.deepEqual(fileIdentities(), before);
  assert.equal(new Set(f.calls.map(call => call.key)).size, 1);
  assert.deepEqual(f.calls.map(call => call.retryCount), [0, 1, 2, 3]);
  assert.equal((await f.run({ headSha: 'b'.repeat(40) })).dispatched, true);
});

test('CAPREHEADOWN-03: the unacknowledged ledger shape seen on agent-os#12262 is reconciled on the first pass', async t => {
  const f = fixture(t);
  fakeHq(f, []);
  const file = capReheadLedgerPath(f.args.rootDir, f.args.repo, 17);
  mkdirSync(join(f.args.rootDir, 'data', 'follow-up-jobs', 'cap-rehead'), { recursive: true });
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, repo: f.args.repo, prNumber: 17, attempts: [{
    headSha: f.args.headSha, workerClass: 'codex', updateMode: 'squash', status: 'unacknowledged',
    recordedAt: '2026-12-08T03:08:00.000Z', retryCount: 3 }] }));
  const result = await f.run();
  assert.equal(result.dispatched, true);
  assert.equal(f.calls.length, 1);
  assert.equal(readLedger(f).attempts.length, 1);
  assert.equal(readLedger(f).attempts[0].launchRequestId, 'lrq-1');
});

test('CAPREHEADOWN-03: an unresolved attempt does not block a later head', async t => {
  const f = fixture(t);
  fakeHq(f, ['timeout']);
  assert.equal((await f.run()).reason, 'dispatch-refused');
  assert.equal((await f.run({ headSha: 'b'.repeat(40) })).dispatched, true);
  assert.equal(readLedger(f).attempts.length, 2);
});

test('simultaneous ticks cannot reserve or dispatch twice', async t => {
  const f = fixture(t);
  const results = await Promise.all([f.run(), f.run()]);
  assert.equal(results.filter(r => r.dispatched).length, 1);
  assert.equal(f.calls.length, 1);
});

test('live previous CAPREHEAD launch or retry blocks a different head', async t => {
  const f = fixture(t);
  await f.run();
  assert.equal((await f.run({ headSha: 'b'.repeat(40),
    readLaunchImpl: async () => ({ ok: true, row: { status: 'succeeded' }, retryChain: [{ status: 'running' }] }) })).reason, 'live-owner');
});

test('fresh fork defaults and domain/env overrides use existing config surface', t => {
  const f = fixture(t), topPath = join(f.args.rootDir, 'config.yaml');
  writeFileSync(topPath, 'version: 1\n');
  let cfg = loadConfig({ topPath, env: {} }).getMergeAuthorityConfig();
  assert.equal(cfg.capReheadEnabled, true);
  assert.equal(cfg.capReheadLifetimeCap, 2);
  cfg = loadConfig({ topPath, env: {
    AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_CAP_REHEAD_ENABLED: 'false',
    AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_CAP_REHEAD_LIFETIME_CAP: '1',
  } }).getMergeAuthorityConfig();
  assert.equal(cfg.capReheadEnabled, false);
  assert.equal(cfg.capReheadLifetimeCap, 1);
  assert.equal(resolveMergeAuthorityConfigFromDomain({ mergeAuthority: { capReheadLifetimeCap: 3 } }, {}).capReheadLifetimeCap, 3);
});

for (const [reason, live] of [
  ['head-changed', { state: 'OPEN', headSha: 'moved', isDraft: false, labels: [] }],
  ['operator-hold', { state: 'OPEN', headSha: 'a'.repeat(40), isDraft: false, labels: ['no-merge-hold'] }],
  ['preflight-unavailable', null],
]) test(`fresh preflight refuses ${reason}`, async t => {
  const f = fixture(t, { readCurrentPrImpl: async () => live });
  const result = await f.run();
  assert.equal(result?.reason ?? (result === null ? 'disabled' : undefined), reason);
  assert.equal(f.calls.length, 0);
});

test('configured corporate builder remains a builder and terminal refused receipts spend the attempt', async t => {
  const f = fixture(t, { title: 'Synthetic', defaultBuilder: 'codex-corp' });
  assert.equal((await f.run()).workerClass, 'codex-corp');
  const refused = fixture(t, { execFileImpl: async () => ({ stdout: JSON.stringify({ launchRequestId: 'synthetic-refusal', status: 'failed' }) }) });
  assert.equal((await refused.run()).reason, 'dispatch-refused');
  assert.equal((await refused.run()).reason, 'already-attempted');
  assert.equal(JSON.parse(readFileSync(capReheadLedgerPath(refused.args.rootDir, refused.args.repo, 17)))
    .attempts[0].launchRequestId, 'synthetic-refusal');
  // A known refusal still spends its attempt, but terminal custody evidence
  // allows the remaining budget on a different head.
  assert.equal((await refused.run({ headSha: 'b'.repeat(40) })).reason, 'dispatch-refused');
  assert.equal((await refused.run({ headSha: 'c'.repeat(40) })).reason, 'lifetime-cap');
});

test('unreadable and malformed reservation stores never become a fresh budget', async t => {
  const f = fixture(t);
  await f.run();
  const file = capReheadLedgerPath(f.args.rootDir, f.args.repo, 17);
  for (const content of ['{', JSON.stringify({ schemaVersion: 1, repo: f.args.repo, prNumber: 17,
    attempts: [{ headSha: 'old', status: 'invented' }] })]) {
    writeFileSync(file, content);
    assert.equal((await f.run({ headSha: 'b'.repeat(40) })).reason, 'ledger-unreadable');
  }
  assert.equal(f.calls.length, 1);
});

test('invalid or foreign repository metadata fails closed without dispatching', async t => {
  const f = fixture(t);
  await f.run();
  const file = capReheadLedgerPath(f.args.rootDir, f.args.repo, 17);
  const ledger = JSON.parse(readFileSync(file));
  for (const repo of [null, 17, {}, ['example/project'], undefined, 'example/other']) {
    writeFileSync(file, JSON.stringify({ ...ledger, repo }));
    assert.equal((await f.run({ headSha: 'b'.repeat(40) })).reason, 'ledger-unreadable');
  }
  assert.equal(f.calls.length, 1);
});

test('offline callers cannot reach the real dispatch transport', async t => {
  const f = fixture(t);
  assert.equal((await f.run({ execFileImpl: undefined })).reason, 'offline-transport-required');
  assert.equal(f.calls.length, 0);
});


for (const verdict of ['approved', 'comment-only']) test(`canonical settled verdict admits: ${verdict}`, async t => {
  const f = fixture(t); f.args.reviewState.verdict = verdict;
  assert.equal((await f.run()).dispatched, true);
});

test('daemon binds squash mode and exact source context without a worker helper', async t => {
  const f = fixture(t, { classifyUpdateModeImpl: async input => {
    assert.equal(input.repo, 'example/project'); assert.equal(input.prNumber, 17);
    assert.equal(input.headSha, 'a'.repeat(40)); assert.ok(input.rootDir); return 'squash';
  } });
  assert.equal((await f.run()).dispatched, true);
  const prompt = readFileSync(f.calls[0].argv[f.calls[0].argv.indexOf('--prompt') + 1], 'utf8');
  assert.match(prompt, /"updateMode":"squash"/);
  const ledger = JSON.parse(readFileSync(capReheadLedgerPath(f.args.rootDir, f.args.repo, 17)));
  assert.equal(ledger.attempts[0].updateMode, 'squash');
});

test('unreadable history does not reserve or dispatch a maintenance attempt', async t => {
  const f = fixture(t, { classifyUpdateModeImpl: async () => { throw new Error('synthetic'); } });
  assert.equal((await f.run()).reason, 'history-unavailable'); assert.equal(f.calls.length, 0);
  assert.throws(() => readFileSync(capReheadLedgerPath(f.args.rootDir, f.args.repo, 17)), { code: 'ENOENT' });
});

test('dispatch waits as long as the closer does for hq dispatch, not the 8s read budget', async t => {
  const cfg = { dispatchTimeoutMs: 37_000 };
  const f = fixture(t, { cfg, execFileImpl: async (_bin, _argv, options) => {
    seen.push(options.timeout); throw new Error('synthetic transport failure');
  } });
  const seen = [];
  assert.equal((await f.run()).reason, 'dispatch-refused');
  assert.deepEqual(seen, [resolveAmaDispatchTimeoutMs(cfg)]);
  assert.ok(seen[0] > 8000);
  assert.equal(f.events.at(-1).detail, 'transport-failure');
  assert.equal(readLedger(f).attempts[0].status, 'unacknowledged');
});


for (const status of ['requested', 'running', 'suspended', 'succeeded', 'failed']) {
  test(`notification custody follows the canonical CAPREHEAD launch: ${status}`, async t => {
    const f = fixture(t); await f.run();
    const held = await operatorNoticeInFlight(f.args.rootDir, f.args, {
      readLaunchRequestStatusImpl: async () => ({ ok: true, row: { status } }),
    });
    assert.equal(held, ['requested', 'running', 'suspended'].includes(status) ? 'cap-rehead-in-flight' : null);
  });
}

test('live CAPREHEAD custody prevents a duplicate attempt and retry-cap page projection', async t => {
  const f = fixture(t); await f.run();
  const live = await f.run({ readLaunchImpl: async () => ({ ok: true, row: { status: 'running' } }) });
  assert.equal(live.custody, true); assert.equal(f.calls.length, 1);
  const decision = { actor: 'closure-recovery', reason: 'retry-exhausted', queue: { intent: 'reconcile' } };
  assert.equal(hammerOwnerRouteFinalOutcome({ capRehead: live, nextAction: decision }), null);
  assert.equal(hammerOwnerRouteFinalOutcome({ capRehead: { dispatched: false, reason: 'lifetime-cap' }, nextAction: decision }), 'hammer-cap-exhausted');
});


test('a later cycle cap retains an already running CAPREHEAD owner', async t => {
  const f = fixture(t); await f.run();
  const live = await f.run({ reviewState: { reviewCycleExhausted: true },
    readLaunchImpl: async () => ({ ok: true, row: { status: 'running' } }) });
  assert.equal(live.custody, true); assert.equal(f.calls.length, 1);
});


for (const headSha of ['a'.repeat(40), '0'.repeat(40), '1'.repeat(40), 'F'.repeat(40)]) {
  test(`CAPREHEAD-02: exhausted projection survives strict SHA validation for ${headSha}`, async t => {
    let projections = 0;
    const f = fixture(t, { headSha, owesExhaustedHeadVerdictImpl: input => {
      projections++;
      assert.match(input.headSha, /^[0-9a-f]{40}$/i);
      assert.notEqual(input.headSha.toLowerCase(), headSha.toLowerCase());
      assert.equal(input.reviewedHeadSha, headSha);
      return owesExhaustedHeadVerdict(input);
    } });
    f.args.reviewState.reviewCycleExhausted = true;
    assert.equal((await f.run()).dispatched, true);
    assert.equal(projections, 1);
    const ledger = JSON.parse(readFileSync(capReheadLedgerPath(f.args.rootDir, f.args.repo, 17)));
    assert.equal(ledger.attempts[0].headSha, headSha, 'reservation retains the actual source head');
    assert.equal(ledger.attempts[0].updateMode, 'squash');
  });
}

test('CAPREHEAD-02: exhausted closer cap dispatches once, admits builder verdict and releases the old head cap', async t => {
  const f = fixture(t);
  f.args.reviewState.reviewCycleExhausted = true;
  const capRehead = await f.run();
  assert.equal(capRehead.dispatched, true);
  assert.equal((await f.run()).reason, 'already-attempted');
  assert.equal(f.calls.length, 1);
  const argv = f.calls[0].argv;
  const prompt = readFileSync(argv[argv.indexOf('--prompt') + 1], 'utf8');
  assert.match(prompt, /"updateMode":"squash"/);
  assert.match(prompt, /never a final-round remediation push/);
  const old = f.args.headSha, head = 'b'.repeat(40), now = '2026-01-01T00:00:00Z';
  let row = { reviewer_head_sha: old, revision_ref: old, review_status: 'posted',
    review_round: 3, remediation_round: 2 };
  let requests = 0;
  const admit = () => admitExhaustedHeadVerdict({ exhausted: true, headSha: head, row,
    countDelivered: () => 0, classifyCloser: async () => ({ suppressed: false }),
    request: args => {
      requests++;
      assert.equal(args.preserveBudgets, true);
      assert.equal(args.reason, `system-exhausted-head-verdict:${head}`);
      row = { ...row, revision_ref: head, rereview_requested_at: now, rereview_reason: args.reason };
    }, readRow: () => row });
  row = await admit(); row = await admit();
  assert.equal(requests, 1);
  assert.equal(row.review_round, 3); assert.equal(row.remediation_round, 2);
  assert.equal(hasUnreviewedBuilderHead({ currentHead: head, reviewState: { headSha: old }, reviewAdmissionRow: row }), true);
  const cap = evaluateHammerRetryCap({ jobKey: old, suppressed: true, capRecordedAt: now }, { jobKey: head, headSha: head });
  assert.equal(cap.capExhausted, false);
  const evidence = closureOwnerShadowEvidence({ currentHead: head, reviewAdmissionRow: row,
    reviewState: { ...f.args.reviewState, headSha: old }, reviewCeilingReached: true,
    roundsLeft: false, retryExhausted: cap.capExhausted, lifetimeExhausted: false,
    lease: null, followUpJob: null, checks: 'SUCCESS' },
  { subjectKey: 'example/project#17', observedAt: now, autonomousMergeExecutionEnabled: true,
    candidate: { headSha: head, prState: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' } });
  evidence.observations.launches = { closer: null }; evidence.observations.controls = {};
  const decision = nextAction({ subjectKey: evidence.subjectKey, head, observedAt: now, anchors: {},
    observations: Object.fromEntries(Object.entries(evidence.observations).filter(([, v]) => v !== undefined)
      .map(([key, value]) => [key, { state: 'complete', value }])) });
  assert.equal(decision.action, 'review');
  assert.notEqual(decision.reason, 'retry-exhausted');
  await escalateClosureBudget({ result: { capRehead, nextAction: { row: 'R07-stop', reason: 'retry-exhausted', head: old } },
    observeWaitImpl: () => assert.fail('dispatched recovery must not page') });
});

for (const owner of ['closer', 'builder']) test(`CAPREHEAD-02: live ${owner} custody on exhausted cycle never reheads or pages`, async t => {
  const f = fixture(t);
  f.args.reviewState.reviewCycleExhausted = true;
  if (owner === 'closer') recordCloserLaunch(f.args);
  f.args.probeOwnershipImpl = args => probeOrphanOwnership({ ...args,
    readWorkspacesImpl: async () => ({ ok: false, truncated: true, complete: false, rows: [{ repo: args.repo, branch: args.branch,
      present: false, manifest_state: 'available', launch_request_id: 'synthetic-builder' }] }),
    readStatusImpl: async () => ({ ok: true, row: { status: 'failed' }, retryChain: [{ status: 'running' }] }),
  });
  const capRehead = await f.run();
  assert.equal(capRehead.reason, 'live-owner'); assert.equal(capRehead.custody, true);
  assert.equal(f.calls.length, 0);
  await escalateClosureBudget({ result: { capRehead, nextAction: { row: 'R07-stop', reason: 'retry-exhausted', head: f.args.headSha } },
    observeWaitImpl: () => assert.fail('live recovery owner must not page') });
});

for (const reason of ['cycle-unknown', 'lifetime-cap', 'blocking-findings', 'checks-red', 'mergeability-unknown']) {
  test(`CAPREHEAD-02: ${reason} retains budget escalation`, async t => {
    const f = fixture(t);
    f.args.reviewState.reviewCycleExhausted = true;
    if (reason === 'cycle-unknown') f.args.reviewState.reviewCycleExhausted = null;
    if (reason === 'lifetime-cap') f.args.cfg = { capReheadLifetimeCap: 0 };
    if (reason === 'blocking-findings') f.args.reviewState.blockingFindingCount = 1;
    if (reason === 'checks-red') f.args.requiredChecks = [];
    if (reason === 'mergeability-unknown') f.args.mergeable = 'UNKNOWN';
    const capRehead = await f.run();
    assert.equal(capRehead.reason, reason); assert.equal(f.calls.length, 0);
    let pages = 0;
    const result = await escalateClosureBudget({ ...f.args,
      result: { capRehead, nextAction: { row: 'R07-stop', reason: 'retry-exhausted', head: f.args.headSha } },
      observeWaitImpl: async args => { pages++; assert.equal(args.headSha, f.args.headSha); return { exhausted: true }; } });
    assert.equal(pages, 1); assert.equal(result.needsOperator, true);
  });
}


test('unreadable closer launch status logs its reason and retains escalation', async t => {
  const f = fixture(t);
  recordCloserLaunch(f.args);
  const lookups = [];
  t.mock.method(dispatchReadTransport, 'lookup', async selector => {
    if (selector.observation === 'workspaces') return { schema_version: 1, observation: 'workspaces',
      status: 'not_found', complete: true, next_offset: null, scope_complete: false, mutation_authority: false, items: [] };
    lookups.push(selector);
    throw Object.assign(new Error('synthetic ledger I/O failure'), { code: 'EIO' });
  });
  const capRehead = await f.run({ probeOwnershipImpl: undefined, readLaunchImpl: undefined });
  assert.deepEqual(lookups, [{ launch_request_ids: ['closer-launch'], include_retry_chain: true }]);
  assert.equal(capRehead.reason, 'live-owner'); assert.equal(capRehead.custody, false);
  assert.equal(f.events[0].detail, 'dispatch-read-unavailable');
  assert.equal(f.events[0].readDetail, 'dispatch lookup failed');
  assert.equal(f.calls.length, 0);
  const result = await escalateClosureBudget({ result: { capRehead,
    nextAction: { row: 'R07-stop', reason: 'retry-exhausted', head: f.args.headSha } },
    observeWaitImpl: async () => ({ exhausted: true }) });
  assert.equal(result.needsOperator, true);
});

// CAPREHEADOWN-02: #12262 shape. Every LRQ is terminal; the branch-scoped workspace
// read times out. The ledger is the owner authority, so custody is not uncertain.
test('terminal-owned conflicted PR dispatches once when the workspace read is unavailable', async t => {
  const f = fixture(t, { mergeable: 'CONFLICTING' });
  recordCloserLaunch(f.args, 'terminal-closer');
  const readStatusImpl = async () => ({ ok: true, row: { status: 'failed' }, retryChain: [{ status: 'succeeded' }] });
  t.mock.method(dispatchReadTransport, 'lookup', async () => {
    throw Object.assign(new Error('dispatch lookup timed out'), { code: 'ETIMEDOUT' });
  });
  assert.deepEqual(await probeOrphanOwnership({ ...f.args, readStatusImpl }),
    { owned: false, uncertain: false, reservationDispatched: false, reasons: [], launchIds: ['terminal-closer'] });
  assert.equal((await f.run({ probeOwnershipImpl: undefined, readLaunchImpl: readStatusImpl })).dispatched, true, JSON.stringify(f.events));
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].argv.includes('--allow-conflicted-base'));
});

test('a live closer LRQ with a failed workspace read keeps custody', async t => {
  const f = fixture(t, { mergeable: 'CONFLICTING' });
  recordCloserLaunch(f.args, 'live-closer');
  const readStatusImpl = async () => ({ ok: true, row: { status: 'running' }, retryChain: [] });
  t.mock.method(dispatchReadTransport, 'lookup', async () => { throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' }); });
  const result = await f.run({ probeOwnershipImpl: undefined, readLaunchImpl: readStatusImpl });
  assert.equal(result.reason, 'live-owner'); assert.equal(result.custody, true);
  assert.equal(f.calls.length, 0);
});

test('an unreadable dispatched closer lease reports its fixed detail on the skip line', async t => {
  const f = fixture(t);
  const leasePath = amaCloserLeaseFilePath(f.args.rootDir, f.args);
  mkdirSync(dirname(leasePath), { recursive: true });
  writeFileSync(leasePath, JSON.stringify({ status: 'dispatched', lrqId: 'lease-launch',
    heartbeatAt: '2026-12-01T00:00:00Z' }));
  t.mock.method(dispatchReadTransport, 'lookup', async () => {
    throw Object.assign(new Error('synthetic timeout'), { code: 'ETIMEDOUT' });
  });
  const skipped = await f.run({ probeOwnershipImpl: undefined, readLaunchImpl: undefined });
  assert.equal(skipped.custody, false);
  assert.equal(f.events[0].detail, 'closer-lease-launch-unreadable');
  assert.equal(f.events[0].readDetail, 'transient dispatch lookup failure');
});

test('an overdue parked launch supplies ledger detail after an earlier detail-less reason', async t => {
  const { args } = fixture(t);
  const leasePath = amaCloserLeaseFilePath(args.rootDir, args);
  mkdirSync(dirname(leasePath), { recursive: true });
  writeFileSync(leasePath, JSON.stringify({ status: 'dispatched', lrqId: 'lease-launch',
    heartbeatAt: '2026-12-01T00:00:00Z' }));
  recordCloserLaunch(args, 'parked-launch', { lastObservedStatus: 'blocked_needs_decision' });
  const result = await probeOrphanOwnership({
    ...args, now: args.now(), nextAction: { head: args.headSha, deadline: { at: '2026-12-01T00:00:00Z' } },
    readStatusImpl: async ({ launchRequestId }) => launchRequestId === 'lease-launch'
      ? { ok: false }
      : { ok: false, reason: 'dispatch-read-unavailable', detail: 'transient dispatch lookup failure' },
    readWorkspacesImpl: async () => ({ ok: true, rows: [] }),
  });
  assert.equal(result.uncertain, true);
  assert.deepEqual(result.reasons, ['closer-lease-launch-unreadable', 'parked-launch-unreadable']);
  assert.equal(result.detail, 'transient dispatch lookup failure');
});
