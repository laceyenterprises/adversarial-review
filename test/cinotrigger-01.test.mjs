import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
function github({ headSha, message = 'Add feature', workflows = 3, ci = {}, state = 'OPEN', failReopen = false } = {}) {
  const calls = [];
  const patches = [];
  const own = { context: 'agent-os/adversarial-gate', state: 'success' };
  const execFileImpl = async (command, args) => {
    calls.push(args);
    if (command !== 'gh') throw new Error(`unexpected command: ${command}`);
    if (args[0] === 'pr') return { stdout: JSON.stringify({ state, headRefOid: headSha }) };
    const patch = args.indexOf('PATCH');
    if (patch >= 0) {
      const next = args.at(-1).replace('state=', '');
      if (next === 'open' && failReopen) throw new Error('reopen refused');
      patches.push(next);
      state = next.toUpperCase();
      return { stdout: '{}' };
    }
    const path = args.at(-1);
    const body = path.endsWith(`/commits/${headSha}`) ? { commit: { message, committer: { date: pushedAt } } }
      : path.includes('/actions/workflows') ? { total_count: workflows, workflows: [] }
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
  const run = async (overrides = {}) => recoverMissingCi({ rootDir, repo, prNumber: 41, headSha,
    rollup: [gh.own], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', execFileImpl: gh.execFileImpl,
    nowMs: pushedMs + BOUND + 1000, deliverAlertImpl: async (text, metadata) => { alerts.push([text, metadata]); return { queued: true }; },
    ...extra, ...overrides });
  return { run, alerts };
}
const records = rootDir => existsSync(ciRecoveryStateDir(rootDir)) ? readdirSync(ciRecoveryStateDir(rootDir)) : [];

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
    ['no workflows', { workflows: 0 }, {}],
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

test('a closed or moved PR is not reopened and a failed reopen pages instead of staying silent', async t => {
  const rootDir = fixture(t);
  const moved = nextHead();
  const movedGh = github({ headSha: moved, state: 'MERGED' });
  assert.equal((await pass(rootDir, movedGh, moved).run()).action, 'none');
  assert.deepEqual(movedGh.patches, []);

  const headSha = nextHead();
  const gh = github({ headSha, failReopen: true });
  const { run, alerts } = pass(rootDir, gh, headSha);
  assert.equal((await run()).action, 'triggered');
  assert.deepEqual(gh.patches, ['closed']);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0][0], /could not reopen/);
  assert.equal((await run({ nowMs: pushedMs + BOUND + 60_000 })).action, 'none', 'the budget stays consumed');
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
