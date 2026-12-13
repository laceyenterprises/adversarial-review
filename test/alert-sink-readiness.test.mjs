import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deliverAlert, drainPendingAlerts, readAlertSinkHealth } from '../src/alert-delivery.mjs';
import { buildSdkCutoverReport } from '../src/sdk-cutover.mjs';
import { createHeartbeatPollRunner } from '../src/watcher-heartbeat.mjs';

// Synthetic sink fixtures only: every id, path and time below is invented.
const OLD = '2026-01-01T00:00:00.000Z';
const DELIVERED = '2026-01-02T00:00:00.000Z';
const NEW = '2026-01-03T00:00:00.000Z';
const stampOf = (iso) => iso.replace(/[:.]/gu, '-');

function makeSink(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'alert-sink-readiness-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const sink = join(rootDir, 'data', 'alert-delivery');
  for (const dir of ['pending', 'inflight', 'delivered', 'quarantine', 'dead-letter', 'receipts']) {
    mkdirSync(join(sink, dir), { recursive: true });
  }
  const env = {
    ALERT_TO: '123456',
    ALERT_AGENT_ID: 'ops',
    ALERT_NAME: 'Synthetic Sink',
    ALERT_CHANNEL: 'telegram',
    AGENT_OS_GBI_ALERT_BUS_URL: 'http://127.0.0.1:18799/hooks/wake',
    AGENT_OS_ALERT_DELIVERY_SCRIPT: '',
    OPENCLAW_HOOKS_TOKEN_FILE: '/secrets/hooks.token',
    ADVERSARIAL_ALERT_DELIVERY_ROOT: rootDir,
  };
  const sinkFile = (...parts) => join(sink, ...parts);
  return {
    env,
    sinkFile,
    deadLetter(id, at) {
      writeFileSync(sinkFile('dead-letter', `${id}.json`), JSON.stringify({ id, state: 'dead-letter', deadLetteredAt: at }));
    },
    quarantine(id, at, event = 'synthetic.event') {
      writeFileSync(sinkFile('quarantine', `${stampOf(at)}-${id}.json`), JSON.stringify({ event }));
    },
    delivered(at) {
      writeFileSync(sinkFile('health.json'), JSON.stringify({ ready: false, lastDeliveredAt: at }));
    },
  };
}

test('old residue plus a later delivery is ready and the residue stays visible', (t) => {
  const sink = makeSink(t);
  sink.deadLetter('alert-dl', OLD);
  sink.quarantine('alert-q', OLD, 'synthetic.alpha');
  sink.delivered(DELIVERED);
  const deadLetterBefore = readFileSync(sink.sinkFile('dead-letter', 'alert-dl.json'), 'utf8');

  const health = readAlertSinkHealth({ env: sink.env });

  assert.equal(health.ready, true);
  assert.equal(health.quarantineCount, 1);
  assert.equal(health.deadLetterCount, 1);
  assert.deepEqual(health.quarantineEventCounts, { 'synthetic.alpha': 1 });
  assert.equal(health.newestResidueAt, OLD);
  // Residue is never deleted, moved or rewritten.
  assert.deepEqual(readdirSync(sink.sinkFile('dead-letter')), ['alert-dl.json']);
  assert.equal(readFileSync(sink.sinkFile('dead-letter', 'alert-dl.json'), 'utf8'), deadLetterBefore);
  assert.equal(readdirSync(sink.sinkFile('quarantine')).length, 1);
});

test('a dead-letter entry newer than the last delivery is not ready', (t) => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  sink.deadLetter('alert-dl', NEW);
  const health = readAlertSinkHealth({ env: sink.env });
  assert.equal(health.ready, false);
  assert.equal(health.deadLetterCount, 1);
  assert.equal(health.newestResidueAt, NEW);
});

test('a quarantine entry newer than the last delivery is not ready', (t) => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  sink.deadLetter('alert-dl', OLD);
  sink.quarantine('alert-q', NEW);
  const health = readAlertSinkHealth({ env: sink.env });
  assert.equal(health.ready, false);
  assert.equal(health.quarantineCount, 1);
  assert.equal(health.newestResidueAt, NEW);
});

test('a dead-letter without a recorded time is ordered by file mtime', (t) => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  const file = sink.sinkFile('dead-letter', 'alert-bare.json');
  writeFileSync(file, '{}');
  utimesSync(file, new Date(OLD), new Date(OLD));
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, true);
  utimesSync(file, new Date(NEW), new Date(NEW));
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, false);
});

test('residue stamped at the same instant as the last delivery is not ready', (t) => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  sink.quarantine('alert-q', DELIVERED);
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, false);
});

for (const lane of ['pending', 'inflight']) {
  test(`${lane} entries are not ready even with old residue and a later delivery`, (t) => {
    const sink = makeSink(t);
    sink.deadLetter('alert-dl', OLD);
    sink.delivered(DELIVERED);
    writeFileSync(sink.sinkFile(lane, 'alert-owed.json'), '{}');
    const health = readAlertSinkHealth({ env: sink.env });
    assert.equal(health.ready, false);
    assert.equal(health[`${lane}Count`], 1);
  });
}

test('a sink that never delivered is not ready, with or without residue', (t) => {
  const sink = makeSink(t);
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, false);
  sink.deadLetter('alert-dl', OLD);
  sink.quarantine('alert-q', OLD);
  const health = readAlertSinkHealth({ env: sink.env });
  assert.equal(health.ready, false);
  assert.equal(health.lastDeliveredAt ?? null, null);
});

test('the delivery write path agrees: a later delivery over old residue records ready', async (t) => {
  const sink = makeSink(t);
  sink.deadLetter('alert-dl', OLD);
  sink.quarantine('alert-q', OLD);
  const fsImpl = { existsSync: () => true, readFileSync: () => 'synthetic-token' };
  await deliverAlert('synthetic alert', {
    env: sink.env, fsImpl, now: new Date(DELIVERED),
    requestText: async () => { throw new Error('ECONNREFUSED'); },
  });
  const drained = await drainPendingAlerts({
    env: sink.env, fsImpl, now: new Date(NEW), requestText: async () => 'ok',
  });
  assert.equal(drained.drained, 1);
  const stored = JSON.parse(readFileSync(sink.sinkFile('health.json'), 'utf8'));
  assert.equal(stored.ready, true);
  assert.equal(stored.lastDeliveredAt, NEW);
  assert.equal(stored.quarantineCount, 1);
  assert.equal(stored.deadLetterCount, 1);
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, true);
});

test('the delivery write path keeps residue newer than the delivery not ready', async (t) => {
  const sink = makeSink(t);
  sink.deadLetter('alert-dl', '2026-01-09T00:00:00.000Z');
  const fsImpl = { existsSync: () => true, readFileSync: () => 'synthetic-token' };
  await deliverAlert('synthetic alert', {
    env: sink.env, fsImpl, now: new Date(DELIVERED),
    requestText: async () => { throw new Error('ECONNREFUSED'); },
  });
  await drainPendingAlerts({ env: sink.env, fsImpl, now: new Date(NEW), requestText: async () => 'ok' });
  assert.equal(JSON.parse(readFileSync(sink.sinkFile('health.json'), 'utf8')).ready, false);
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, false);
});

test('the heartbeat logs degraded for new residue, then recovered exactly once', async (t) => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  sink.deadLetter('alert-dl', NEW);
  const logs = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => logs.push(String(line)));
  t.mock.method(console, 'error', (line) => errors.push(String(line)));
  const run = createHeartbeatPollRunner({
    remediationCloser: { drain: async () => {} },
    pollStarvation: { refresh() {}, deadlineMs: 10_000 },
    watcherHeartbeat: { markPoll() {}, markPollProgress() {}, markPollCompleted() {} },
    stallWatchdog: { beginPoll() {}, endPoll() {} },
    scheduleAlertDrain() {},
    readAlertSinkHealth: () => readAlertSinkHealth({ env: sink.env }),
    staleStateReaperTicker: { tick: async () => {} },
    hammerScratchSweepTicker: { tick: async () => {} },
    watcherWakeSource: { consumeCurrent: () => null },
    pollOnceOptions: { octokit: 'client', pollOnceImpl: async () => {}, errorHandler: async () => {} },
  });
  const recovered = () => logs.filter((line) => line.includes('alert delivery sink recovered')).length;

  await run('fixture');
  await run('fixture');
  assert.equal(errors.filter((line) => line.includes('alert delivery sink degraded')).length, 1);
  assert.equal(recovered(), 0);

  // A later delivery lands; the dead-letter residue is still on disk.
  sink.delivered('2026-01-04T00:00:00.000Z');
  await run('fixture');
  await run('fixture');
  assert.equal(recovered(), 1);
  assert.equal(readdirSync(sink.sinkFile('dead-letter')).length, 1);
});

function arc28For(alerts) {
  return buildSdkCutoverReport({
    repo: 'example/synthetic',
    prNumber: 1,
    now: () => new Date(NEW),
    observations: { alerts },
  }).then((report) => report.gates.find((entry) => entry.id === 'ARC-28'));
}

test('ARC-28 passes on old residue and still fails on residue newer than the delivery', async (t) => {
  const old = makeSink(t);
  old.deadLetter('alert-dl', OLD);
  old.quarantine('alert-q', OLD);
  old.delivered(DELIVERED);
  const passing = await arc28For(readAlertSinkHealth({ env: old.env }));
  assert.equal(passing.ready, true);
  assert.deepEqual(passing.reasons, []);
  assert.equal(passing.evidence.quarantineCount, 1);
  assert.equal(passing.evidence.deadLetterCount, 1);

  const fresh = makeSink(t);
  fresh.delivered(DELIVERED);
  fresh.deadLetter('alert-dl', NEW);
  const failing = await arc28For(readAlertSinkHealth({ env: fresh.env }));
  assert.equal(failing.ready, false);
  assert.equal(failing.reasons[0].code, 'alert-sink-not-ready');
});

test('unknown residue time is visible beside readable unstamped quarantine history', t => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  const oldFile = sink.sinkFile('quarantine', 'unstamped.json');
  writeFileSync(oldFile, '{}');
  utimesSync(oldFile, new Date(OLD), new Date(OLD));
  assert.equal(readAlertSinkHealth({ env: sink.env }).newestResidueAt, OLD);
  utimesSync(oldFile, new Date(NEW), new Date(NEW));
  assert.equal(readAlertSinkHealth({ env: sink.env }).ready, false);
  utimesSync(oldFile, new Date(OLD), new Date(OLD));
  sink.deadLetter('unreadable', NEW);
  const health = readAlertSinkHealth({ env: sink.env, fsImpl: {
    statSync(path) {
      if (path === sink.sinkFile('dead-letter', 'unreadable.json')) throw new Error('synthetic unavailable residue');
      return statSync(path);
    },
  } });
  assert.equal(health.ready, false);
  assert.equal(health.newestResidueAt, null);
  assert.match(health.healthCheckError, /residue timestamp unavailable/);
});

test('successful delivery records its timestamp when residue listing fails', async t => {
  const sink = makeSink(t);
  const fsImpl = { existsSync: () => true, readFileSync: () => 'synthetic-token',
    readdirSync(path) {
      if (path === sink.sinkFile('dead-letter')) throw Object.assign(new Error('synthetic listing failure'), { code: 'EACCES' });
      return readdirSync(path);
    },
  };
  await deliverAlert('synthetic alert', { env: sink.env, fsImpl, now: new Date(DELIVERED),
    requestText: async () => { throw new Error('ECONNREFUSED'); } });
  const result = await drainPendingAlerts({ env: sink.env, fsImpl, now: new Date(NEW), requestText: async () => 'ok' });
  assert.equal(result.drained, 1);
  const stored = JSON.parse(readFileSync(sink.sinkFile('health.json'), 'utf8'));
  assert.equal(stored.lastDeliveredAt, NEW);
  assert.equal(stored.ready, false);
  assert.match(stored.healthCheckError, /synthetic listing failure/);
});

test('dead-letter persistence refreshes stale readiness diagnostics', async t => {
  const sink = makeSink(t);
  sink.delivered(DELIVERED);
  writeFileSync(sink.sinkFile('health.json'), JSON.stringify({
    lastDeliveredAt: DELIVERED, healthCheckError: 'prior scan failed', newestResidueAt: OLD,
  }));
  const options = {
    env: { ...sink.env, ADVERSARIAL_ALERT_DELIVERY_MAX_ATTEMPTS: '1' },
    fsImpl: { existsSync: () => true, readFileSync: () => 'synthetic-token' },
    now: new Date(NEW),
    requestText: async () => { throw new Error('ECONNREFUSED'); },
  };
  await deliverAlert('synthetic alert', options);
  const result = await drainPendingAlerts(options);
  assert.equal(result.results[0]?.status, 'dead-lettered');
  const stored = JSON.parse(readFileSync(sink.sinkFile('health.json'), 'utf8'));
  assert.equal(stored.ready, false);
  assert.equal(stored.healthCheckError, null);
  assert.equal(stored.newestResidueAt, NEW);
  assert.equal(stored.deadLetterCount, 1);
});

test('alternating sinks reuse cached recorded times and list residue once per read', t => {
  const sinks = [makeSink(t), makeSink(t)];
  let reads = 0;
  let lists = 0;
  const fsImpl = {
    readFileSync(path, ...options) {
      if (sinks.some(sink => path === sink.sinkFile('dead-letter', 'entry.json'))) reads++;
      return readFileSync(path, ...options);
    },
    readdirSync(path) {
      if (sinks.some(sink => path === sink.sinkFile('dead-letter'))) lists++;
      return readdirSync(path);
    },
  };
  for (const sink of sinks) {
    sink.deadLetter('entry', OLD);
    sink.delivered(DELIVERED);
  }
  for (const sink of [...sinks, ...sinks]) {
    assert.equal(readAlertSinkHealth({ env: sink.env, fsImpl }).ready, true);
  }
  assert.equal(reads, 2);
  assert.equal(lists, 4);
});
