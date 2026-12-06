import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseLegacyValidationHolds } from '../src/ama/release-legacy-validation-holds.mjs';

const headSha = 'a'.repeat(40);

test('watcher startup discards an old source hold once', t => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-validation-hold-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'dispatch/audit/deferred-source-custody/example/project/pr-42', headSha);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'hold.json');
  const old = { schemaVersion: 1, repo: 'example/project', prNumber: 42, targetHead: headSha,
    sourceHead: 'b'.repeat(40), attempt: 'attempt-X', launchRequestId: 'lrq_fixture' };
  writeFileSync(path, JSON.stringify(old));
  const continuedDirectory = join(root, 'dispatch/audit/deferred-source-custody/example/project/pr-43', headSha);
  mkdirSync(continuedDirectory, { recursive: true });
  const continuedPath = join(continuedDirectory, 'hold.json');
  const continued = JSON.stringify({ ...old, prNumber: 43, continuedAt: '2026-12-01T00:00:00.000Z' });
  writeFileSync(continuedPath, continued);
  const lines = [];
  const now = () => '2026-12-06T00:00:00.000Z';
  const options = { logger: { log: line => lines.push(JSON.parse(line)) }, now };
  releaseLegacyValidationHolds(root, options);
  assert.equal(readFileSync(continuedPath, 'utf8'), continued);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...old, continuedAt: now(),
    resolution: { action: 'discard-remediation', at: now() } });
  releaseLegacyValidationHolds(root, options);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].action, 'discard-remediation');
  assert.equal(lines[0].headSha, headSha);
  assert.equal(existsSync(join(root, 'dispatch/audit/deferred-source-decisions')), false);
});

test('the closer and watcher have no active deferred-source hold or decision producers', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const base of ['src', 'bin', 'templates']) {
    for (const file of readdirSync(join(root, base), { recursive: true, withFileTypes: true })) {
      if (!file.isFile() || file.name === 'release-legacy-validation-holds.mjs' || !/\.(?:mjs|js|sh|md|py)$/.test(file.name)) continue;
      const source = readFileSync(join(file.parentPath, file.name), 'utf8');
      assert.doesNotMatch(source, /deferred-source-(?:custody|decisions)|custody-redrive|--custody-attempt/, file.name);
    }
  }
});
