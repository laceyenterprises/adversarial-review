import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { hammerPublicationPath, withHammerPublication } from '../src/ama/hammer-publication-ownership.mjs';

test('Hammer preserves publication when receipt binding or file type is invalid', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hammer-publication-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const subject = { repo: 'fixture/repo', prNumber: 1 };
  const launchRequestId = 'lrq_fixture';
  const runId = 'wrun_fixture';
  const controllerPath = join(root, 'controller.json');
  writeFileSync(controllerPath, JSON.stringify({ schemaVersion: 1, launchRequestId, runId, ...subject,
    state: 'running', controllerPid: process.pid, startedAt: '2030-01-01T00:00:00.000Z', token: 'fixture' }));
  const env = { HAM_HQ_ROOT: root, HQ_LAUNCH_REQUEST_ID: launchRequestId, HQ_WORKER_RUN_ID: runId,
    HAM_CONTROLLER_RECORD: controllerPath, HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'fixture' };
  const firstHead = 'b'.repeat(40);
  const nextHead = 'c'.repeat(40);
  const publish = (previousHead, head) => withHammerPublication({ rootDir: root, env, ...subject },
    async (startMutation, recordVerifiedHead) => {
      startMutation();
      recordVerifiedHead(previousHead, head);
      return { head };
    });
  const receiptPath = join(root, 'dispatch', launchRequestId, 'hammer-publications', runId,
    basename(hammerPublicationPath(root, subject)));
  await publish('a'.repeat(40), firstHead);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  const mismatchedReceipt = JSON.stringify({ ...receipt, runId: 'wrun_other' });
  writeFileSync(receiptPath, mismatchedReceipt);

  const warning = t.mock.method(process.stderr, 'write', () => true);
  const evidenceWarnings = () => warning.mock.calls.map(call => call.arguments[0])
    .filter(line => typeof line === 'string' && line.startsWith('HAM publication evidence unavailable'));
  const checkOwnership = () => {
    const ownership = JSON.parse(readFileSync(hammerPublicationPath(root, subject), 'utf8'));
    assert.ok(ownership.heads.includes(nextHead));
    assert.equal(ownership.publishing, false);
    assert.equal(ownership.uncertain, false);
  };
  assert.deepEqual(await publish(firstHead, nextHead), { head: nextHead });
  assert.equal(readFileSync(receiptPath, 'utf8'), mismatchedReceipt);
  checkOwnership();
  assert.deepEqual(evidenceWarnings(), ['HAM publication evidence unavailable (invalid-evidence)\n']);
  warning.mock.resetCalls();

  rmSync(receiptPath);
  mkdirSync(receiptPath);
  assert.deepEqual(await publish(firstHead, nextHead), { head: nextHead });
  assert.deepEqual(readdirSync(receiptPath), []);
  checkOwnership();
  assert.deepEqual(evidenceWarnings(), ['HAM publication evidence unavailable (invalid-file-type)\n']);
});
