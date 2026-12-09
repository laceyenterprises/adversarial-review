import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { ciRecoveryStateDir, recoverMissingCi } from '../src/ci-recovery.mjs';

const repo = 'acme/searchlight';
const pushedAt = '2026-01-01T00:00:00Z';
const pushedMs = Date.parse(pushedAt);
const BOUND = 30 * 60_000;
const WINDOW = 5 * 60_000;
let headCounter = 0;
const nextHead = () => String(++headCounter).padStart(40, 'c');

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'cinotrigger-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}

// Synthetic GitHub: a head with no CI unless `ci` says otherwise.
function github({ headSha, message = 'Add feature', workflows = ['active'], ci = {}, state = 'OPEN',
  closeError, closeResponseLost = false, reopenErrors = [], viewedHead = headSha, viewedDraft = false, viewedMergeable = 'MERGEABLE' } = {}) {
  const calls = [];
  const patches = [];
  const own = { context: 'agent-os/adversarial-gate', state: 'success' };
  const execFileImpl = async (command, args) => {
    calls.push(args);
    if (command !== 'gh') throw new Error(`unexpected command: ${command}`);
    if (args[0] === 'pr') return { stdout: JSON.stringify({
      state, headRefOid: viewedHead, isDraft: viewedDraft, mergeable: viewedMergeable, mergeStateStatus: 'CLEAN',
    }) };
    const patch = args.indexOf('PATCH');
    if (patch >= 0) {
      const next = args.at(-1).replace('state=', '');
      if (next === 'open' && reopenErrors.length) throw new Error(reopenErrors.shift());
      if (next === 'closed' && closeError) throw new Error(closeError);
      patches.push(next);
      state = next.toUpperCase();
      if (next === 'closed' && closeResponseLost) throw new Error('connection reset');
      return { stdout: '{}' };
    }
    const path = args.at(-1);
    const body = path.endsWith(`/commits/${headSha}`) ? { commit: { message, committer: { date: pushedAt } } }
      : path.includes('/actions/workflows') ? { total_count: workflows.length, workflows: workflows.map(state => ({ state })) }
      : path.includes('/check-runs') ? { total_count: ci.checkRuns ?? 0, check_runs: ci.checkRuns ? [{}] : [] }
      : path.includes('/status') ? { total_count: 1, statuses: [own] }
      : path.includes('/actions/runs?') ? { total_count: ci.runs ?? 0, workflow_runs: ci.runs ? [{}] : [] }
      : undefined;
    if (!body) throw new Error(`unexpected API: ${path}`);
    return { stdout: JSON.stringify(body) };
  };
  return { execFileImpl, calls, patches, own };
}

function pass(rootDir, gh, headSha, extra = {}) {
  const alerts = [];
  const observe = (overrides = {}) => recoverMissingCi({ rootDir, repo, prNumber: 41, headSha,
    rollup: [gh.own], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', execFileImpl: gh.execFileImpl,
    nowMs: pushedMs + BOUND + 1000, deliverAlertImpl: async (text, metadata) => { alerts.push([text, metadata]); return { queued: true }; },
    ...extra, ...overrides });
  let first = true;
  const run = async (overrides = {}) => {
    if (first) {
      first = false;
      await observe({ ...overrides, nowMs: pushedMs });
    }
    return observe(overrides);
  };
  return { run, observe, alerts };
}
const records = rootDir => existsSync(ciRecoveryStateDir(rootDir)) ? readdirSync(ciRecoveryStateDir(rootDir)) : [];
const recordPath = (rootDir, identity) => join(ciRecoveryStateDir(rootDir), `${createHash('sha256').update(identity).digest('hex')}.json`);
function seedReservation(rootDir, identity, record) {
  const path = recordPath(rootDir, identity);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record));
  return path;
}
const stale = () => new Date(Date.now() - 120_000).toISOString();

test('a zero-CI head past the bound gets one trigger recovery and a second pass does not repeat it', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { run, alerts } = pass(rootDir, gh, headSha);
  assert.deepEqual(await run(), { action: 'triggered', reason: 'zero-ci-past-bound' });
  assert.deepEqual(gh.patches, ['closed', 'open'], 'closes and reopens the same head');
  assert.equal(records(rootDir).length, 1, 'episode is recorded in the existing recovery state');
  const callsAfterFirst = gh.calls.length;
  assert.equal((await run({ nowMs: pushedMs + BOUND + 60_000 })).action, 'none');
  assert.deepEqual(gh.patches, ['closed', 'open'], 'no second trigger');
  assert.equal(gh.calls.length, callsAfterFirst, 'the open recovery window costs no GitHub reads');
  assert.equal(alerts.length, 0);
});

test('a much later pass reports instead of triggering again', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { run } = pass(rootDir, gh, headSha);
  await run();
  // Same durable state, later pass beyond every in-process deferral.
  assert.equal((await run({ nowMs: pushedMs + BOUND + 3 * WINDOW })).action, 'reported');
  assert.deepEqual(gh.patches, ['closed', 'open']);
});

test('a head with in-progress runs or any CI evidence is untouched', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { run } = pass(rootDir, gh, headSha);
  const inProgress = await run({ rollup: [gh.own, { name: 'unit', status: 'IN_PROGRESS', conclusion: '', startedAt: pushedAt }] });
  assert.equal(inProgress.reason, 'ci-evidence-present');
  assert.equal(gh.calls.length, 0, 'a rollup with external runs needs no reads');
  for (const ci of [{ runs: 1 }, { checkRuns: 1 }]) {
    const other = nextHead();
    const probe = github({ headSha: other, ci });
    const result = await pass(rootDir, probe, other).run();
    assert.equal(result.action, 'none');
    assert.deepEqual(probe.patches, []);
  }
  assert.deepEqual(gh.patches, []);
  assert.deepEqual(records(rootDir), []);
});

test('a head still without CI after the recovery is reported once', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { run, alerts } = pass(rootDir, gh, headSha);
  await run();
  assert.equal((await run({ nowMs: pushedMs + BOUND + WINDOW - 1000 })).action, 'none');
  assert.equal(alerts.length, 0, 'the recovery window has not elapsed');
  const later = pushedMs + BOUND + WINDOW + 5000;
  assert.deepEqual(await run({ nowMs: later }), { action: 'reported', reason: 'still-no-ci' });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0][0], /no CI after one trigger recovery/);
  assert.equal((await run({ nowMs: later + WINDOW })).action, 'none');
  assert.equal(alerts.length, 1, 'reported once per head');
  assert.deepEqual(gh.patches, ['closed', 'open']);
});

test('a head whose CI started after the recovery is never reported', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { run, alerts } = pass(rootDir, gh, headSha);
  await run();
  const started = github({ headSha, ci: { runs: 1 } });
  const result = await run({ nowMs: pushedMs + BOUND + 2 * WINDOW, execFileImpl: started.execFileImpl });
  assert.equal(result.reason, 'ci-started');
  assert.equal(alerts.length, 0);
});

test('nothing happens before the bound, for conflicts, drafts, skip markers or repositories without workflows', async t => {
  const rootDir = fixture(t);
  const cases = [
    ['within bound', {}, { nowMs: pushedMs + BOUND - 1000 }],
    ['conflict', {}, { mergeable: 'CONFLICTING' }],
    ['dirty', {}, { mergeStateStatus: 'DIRTY' }],
    ['draft', {}, { isDraft: true }],
    ['skip marker', { message: 'Tweak docs [skip ci]' }, {}],
    ['no workflows', { workflows: [] }, {}],
    ['disabled workflows', { workflows: ['disabled_manually'] }, {}],
    ['unknown mergeability', {}, { mergeable: 'UNKNOWN' }],
    ['unknown merge state', {}, { mergeStateStatus: 'UNKNOWN' }],
    ['live draft', { viewedDraft: true }, {}],
    ['live unknown mergeability', { viewedMergeable: 'UNKNOWN' }, {}],
  ];
  for (const [name, options, overrides] of cases) {
    const headSha = nextHead();
    const gh = github({ headSha, ...options });
    const result = await pass(rootDir, gh, headSha).run(overrides);
    assert.equal(result.action, 'none', name);
    assert.deepEqual(gh.patches, [], name);
  }
  assert.deepEqual(records(rootDir), []);
});

test('a fresh claim releases its reservation for a closed, merged or moved PR', async t => {
  const rootDir = fixture(t);
  for (const fixtureOptions of [{ state: 'CLOSED' }, { state: 'MERGED' }, { viewedHead: nextHead() }]) {
    const headSha = nextHead();
    const gh = github({ headSha, ...fixtureOptions });
    assert.deepEqual(await pass(rootDir, gh, headSha).run(), { action: 'none', reason: 'pr-moved' });
    assert.deepEqual(gh.patches, []);
    assert.deepEqual(records(rootDir), []);
  }
});

test('a stale reservation without a close receipt cannot reopen an externally closed PR', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const identity = `missing-ci:${repo}:${headSha}`;
  seedReservation(rootDir, identity, { prNumber: 41, state: 'reserved', reservedAt: stale() });
  const gh = github({ headSha, state: 'CLOSED' });
  assert.equal((await pass(rootDir, gh, headSha).observe()).reason, 'pr-moved');
  assert.deepEqual(gh.patches, []);
  assert.equal(existsSync(recordPath(rootDir, identity)), false);
});

test('an unconfirmed close holds the budget whether the PR is open or closed', async t => {
  for (const options of [{ closeError: 'HTTP 403' }, { closeResponseLost: true }]) {
    const rootDir = fixture(t);
    const headSha = nextHead();
    const gh = github({ headSha, ...options });
    const { run, alerts } = pass(rootDir, gh, headSha);
    assert.deepEqual(await run(), { action: 'reported', reason: 'close-unconfirmed' });
    assert.match(alerts[0][0], /could not confirm the close/);
    const identity = `missing-ci:${repo}:${headSha}`;
    const path = recordPath(rootDir, identity);
    const record = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(record.state, 'close-unconfirmed');
    assert.equal(record.closedAt, undefined);
    seedReservation(rootDir, identity, { ...record, reservedAt: stale() });
    const held = readFileSync(path, 'utf8');
    const before = records(rootDir);
    const callCount = gh.calls.length;
    const later = pushedMs + BOUND + 62_000;
    assert.deepEqual(await run({ nowMs: later }), { action: 'none', reason: 'close-unconfirmed' });
    assert.equal(gh.calls.length, callCount, 'the hold performs no GitHub calls');
    assert.equal(gh.calls.filter(args => args.at(-1) === 'state=closed').length, 1);
    assert.deepEqual(gh.patches, options.closeResponseLost ? ['closed'] : []);
    assert.equal(alerts.length, 1);
    assert.deepEqual(records(rootDir), before, 'the hold creates no resume claims');
    assert.equal(readFileSync(path, 'utf8'), held, 'the head budget stays held');
  }
});

test('an unconfirmed close retries a rejected alert without reading or mutating GitHub', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha, closeError: 'HTTP 403' });
  let deliveries = 0;
  const { run } = pass(rootDir, gh, headSha, {
    deliverAlertImpl: async () => ++deliveries > 1,
  });
  await assert.rejects(run(), /alert was not accepted/);
  const callCount = gh.calls.length;
  assert.deepEqual(await run(), { action: 'reported', reason: 'close-unconfirmed' });
  assert.deepEqual(await run(), { action: 'none', reason: 'close-unconfirmed' });
  assert.equal(deliveries, 2);
  assert.equal(gh.calls.length, callCount);
});

test('a corrupt trigger reservation defers without GitHub reads or PR mutations', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const identity = `missing-ci:${repo}:${headSha}`;
  const path = seedReservation(rootDir, identity, {});
  writeFileSync(path, '{');
  const gh = github({ headSha });
  const { observe } = pass(rootDir, gh, headSha);
  assert.equal((await observe()).reason, 'already-recovered');
  const older = new Date(stale());
  utimesSync(path, older, older);
  assert.equal((await observe({ nowMs: pushedMs + BOUND + 62_000 })).reason, 'already-recovered');
  assert.deepEqual(gh.calls, []);
  assert.equal(readFileSync(path, 'utf8'), '{');
});

test('a corrupt post-recovery page resumes after its mtime grace period', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  seedReservation(rootDir, `missing-ci:${repo}:${headSha}`, { state: 'posted', triggeredAt: pushedAt });
  const path = seedReservation(rootDir, `page:${repo}:41:${headSha}:missing-ci-after-recovery`, {});
  writeFileSync(path, '{');
  const gh = github({ headSha });
  const { observe, alerts } = pass(rootDir, gh, headSha);
  assert.equal((await observe()).reason, 'page-in-flight');
  assert.deepEqual(gh.calls, []);
  const older = new Date(stale());
  utimesSync(path, older, older);
  assert.deepEqual(await observe({ nowMs: pushedMs + BOUND + 62_000 }), { action: 'reported', reason: 'still-no-ci' });
  assert.equal(alerts.length, 1);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).state, 'posted');
  assert.deepEqual(gh.patches, []);
});

test('a transient reopen failure is retried without a second close or an alert', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha, reopenErrors: ['HTTP 503'] });
  const { run, alerts } = pass(rootDir, gh, headSha);
  assert.equal((await run()).action, 'triggered');
  assert.deepEqual(gh.patches, ['closed', 'open']);
  assert.equal(gh.calls.filter(args => args.at(-1) === 'state=open').length, 2);
  assert.equal(alerts.length, 0);
  const record = JSON.parse(readFileSync(recordPath(rootDir, `missing-ci:${repo}:${headSha}`), 'utf8'));
  assert.ok(record.closedAt);
  assert.equal(record.state, 'posted');
});

test('exhausted reopen retries page once and preserve the close receipt for recovery', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha, reopenErrors: ['HTTP 503', 'TLS handshake timeout', 'HTTP 502'] });
  const { run, alerts } = pass(rootDir, gh, headSha);
  assert.deepEqual(await run(), { action: 'reported', reason: 'reopen-failed' });
  assert.deepEqual(gh.patches, ['closed']);
  assert.equal(gh.calls.filter(args => args.at(-1) === 'state=open').length, 3);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0][0], /could not reopen/);
  const identity = `missing-ci:${repo}:${headSha}`;
  const record = JSON.parse(readFileSync(recordPath(rootDir, identity), 'utf8'));
  assert.equal(record.state, 'reserved');
  assert.ok(record.closedAt);
  assert.equal(record.triggeredAt, undefined);

  seedReservation(rootDir, identity, { ...record, reservedAt: stale() });
  assert.equal((await run({ nowMs: pushedMs + BOUND + 62_000 })).action, 'triggered');
  assert.deepEqual(gh.patches, ['closed', 'open']);
  assert.equal(alerts.length, 1);
});

test('an owned close that is already open settles without closing again', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const identity = `missing-ci:${repo}:${headSha}`;
  const path = seedReservation(rootDir, identity, { prNumber: 41, state: 'reserved', reservedAt: stale(), closedAt: stale() });
  const gh = github({ headSha });
  assert.equal((await pass(rootDir, gh, headSha).observe()).reason, 'already-reopened');
  assert.deepEqual(gh.patches, []);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).state, 'posted');
});

test('legacy aliased recovery and reserved page records resume once after the window', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const alias = 'acme/old-searchlight';
  const recoveryIdentity = `missing-ci:${alias}:${headSha}`;
  const pageIdentity = `page:${alias}:41:${headSha}:missing-ci-after-recovery`;
  const oldRecovery = seedReservation(rootDir, recoveryIdentity, { state: 'posted', triggeredAt: pushedAt });
  const oldPage = seedReservation(rootDir, pageIdentity, { state: 'reserved', reservedAt: new Date().toISOString() });
  writeFileSync(join(rootDir, 'data', 'repository-names.json'), JSON.stringify([
    { name: alias, current: repo, repository_id: '17' },
    { name: repo, current: repo, repository_id: '17' },
  ]));
  const gh = github({ headSha });
  const { observe, alerts } = pass(rootDir, gh, headSha);
  assert.equal((await observe()).reason, 'page-in-flight');
  assert.equal((await observe()).reason, 'deferred');
  assert.equal(gh.calls.length, 0);
  assert.ok(!existsSync(oldRecovery) && !existsSync(oldPage));

  const currentPage = pageIdentity.replace(alias, repo);
  const path = seedReservation(rootDir, currentPage, { state: 'reserved', reservedAt: stale() });
  assert.equal((await observe({ nowMs: pushedMs + BOUND + WINDOW })).action, 'reported');
  assert.equal(gh.calls.length, 3, 'only exact-head CI evidence is refreshed');
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).state, 'posted');
  assert.equal((await observe({ nowMs: pushedMs + BOUND + WINDOW })).reason, 'reported');
  assert.equal(gh.calls.length, 3);
  assert.equal(alerts.length, 1);
});

test('an in-flight aliased trigger reservation defers before GitHub reads', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const alias = 'acme/old-searchlight';
  seedReservation(rootDir, `missing-ci:${alias}:${headSha}`, { prNumber: 41, state: 'reserved', reservedAt: new Date().toISOString() });
  writeFileSync(join(rootDir, 'data', 'repository-names.json'), JSON.stringify([{ name: alias, current: repo, repository_id: '17' }]));
  const gh = github({ headSha });
  const { observe } = pass(rootDir, gh, headSha);
  assert.equal((await observe()).reason, 'already-recovered');
  assert.equal((await observe()).reason, 'deferred');
  assert.equal(gh.calls.length, 0);
});

test('an old commit waits a full observation window after first sight and after undrafting', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  const { observe } = pass(rootDir, gh, headSha);
  const first = pushedMs + 2 * BOUND;
  assert.equal((await observe({ nowMs: first })).reason, 'within-bound');
  assert.equal((await observe({ nowMs: first + BOUND - 1 })).reason, 'deferred');
  assert.equal((await observe({ nowMs: first + BOUND, isDraft: true })).reason, 'not-applicable');
  assert.equal((await observe({ nowMs: first + BOUND + 1, isDraft: false })).reason, 'within-bound');
  assert.equal(gh.calls.length, 0);
  assert.equal((await observe({ nowMs: first + 2 * BOUND + 1 })).action, 'triggered');
});

test('the recovery never writes checks, merges or changes review policy', async t => {
  const rootDir = fixture(t);
  const headSha = nextHead();
  const gh = github({ headSha });
  await pass(rootDir, gh, headSha).run();
  const writes = gh.calls.filter(args => args.includes('--method'));
  assert.equal(writes.length, 2);
  assert.ok(writes.every(args => args.at(-3).endsWith('/pulls/41')), 'only the PR state endpoint is written');
  assert.ok(!gh.calls.some(args => args[0] === 'pr' && /merge|review|edit/.test(args[1])));
});
