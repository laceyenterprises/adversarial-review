import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadConfig, loadConfigRuntime } from '../src/config-loader.mjs';
import { loadConfigCached, resetConfigCache } from '../src/config-cache.mjs';
import { dropExportedConfigTree } from '../src/watcher-env-scrub.mjs';

// The shell exporter emits one AGENT_OS_CFG_<PATH> variable per resolved leaf.
function syntheticExportedTree(count) {
  const env = {};
  for (let i = 0; i < count; i += 1) env[`AGENT_OS_CFG_SYNTHETIC_LEAF_${i}`] = `value-${i}`;
  return env;
}

const exportedConfigLeaves = {
  AGENT_OS_CFG_FEATURE_FLAGS_ALLOW_MISSING_ALERT_TO: 'false',
  AGENT_OS_CFG_APPS_FIXTURE_MODE: 'standalone',
};
const liveFeatureFlag = { AGENT_OS_FEATURE_FLAGS_RESUME_CONTEXT_ENVELOPE: 'false' };
const resumeContextEnvelope = 'worker_pool.feature_flags.resume_context_envelope';

test('dropExportedConfigTree removes the exported tree and keeps loader controls', () => {
  const env = {
    ...syntheticExportedTree(2000),
    AGENT_OS_CFG_MODULES: '/synthetic/module.yaml',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG: '/synthetic/events.log',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_AGE_DAYS: '7',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_BYTES: '2048',
    AGENT_OS_FEATURE_FLAGS_ALLOW_MISSING_ALERT_TO: 'true',
    PATH: '/synthetic/bin',
  };
  assert.equal(dropExportedConfigTree(env), 2000);
  assert.deepEqual(Object.keys(env).sort(), [
    'AGENT_OS_CFG_MODULES',
    'AGENT_OS_CFG_VALIDATION_EVENT_LOG',
    'AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_AGE_DAYS',
    'AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_BYTES',
    'AGENT_OS_FEATURE_FLAGS_ALLOW_MISSING_ALERT_TO',
    'PATH',
  ]);
});

test('a child launched with a 2,000-variable tree inherits the loader control values after the scrub', () => {
  const controls = {
    AGENT_OS_CFG_MODULES: '/synthetic/module.yaml',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG: '/synthetic/events.log',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_AGE_DAYS: '7',
    AGENT_OS_CFG_VALIDATION_EVENT_LOG_MAX_BYTES: '2048',
  };
  const childScript = `
    const controls = Object.entries(process.env).filter(([name]) => name.startsWith('AGENT_OS_CFG_'));
    console.log(JSON.stringify(Object.fromEntries(controls)));
  `;
  const script = `
    const { dropExportedConfigTree } = await import(${JSON.stringify(new URL('../src/watcher-env-scrub.mjs', import.meta.url).href)});
    dropExportedConfigTree();
    const { execFileSync } = await import('node:child_process');
    const inherited = execFileSync(process.execPath, ['-e', ${JSON.stringify(childScript)}], { encoding: 'utf8' });
    console.log(inherited.trim());
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      ...syntheticExportedTree(2000),
      ...controls,
    },
  });
  assert.deepEqual(JSON.parse(out.trim()), controls);
});

for (const load of [loadConfig, loadConfigRuntime]) {
  test(`${load.name}: resolution with the reduced environment equals the full tree`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-scrub-'));
    const topPath = join(dir, 'config.yaml');
    const modulePath = join(dir, 'module.yaml');
    try {
      writeFileSync(topPath, `version: 1
roots:
  agent_users: [worker, reviewer]
apps:
  fixture:
    mode: agent-os
`);
      writeFileSync(modulePath, `feature_flags:
  allow_missing_alert_to: true
worker_pool:
  feature_flags:
    resume_context_envelope: true
`);
      const full = {
        AGENT_OS_APPS_SYNTHETIC_APP_MODE: 'standalone',
        AGENT_OS_CFG_MODULES: modulePath,
        ...liveFeatureFlag,
        ...syntheticExportedTree(2000),
        ...exportedConfigLeaves,
      };
      const reduced = { ...full };
      assert.equal(dropExportedConfigTree(reduced), 2002);
      const a = load({ topPath, modulePaths: [modulePath], env: reduced });
      const b = load({ topPath, modulePaths: [modulePath], env: full });
      for (const key of ['feature_flags.allow_missing_alert_to', resumeContextEnvelope, 'roots.agent_users', 'apps']) {
        assert.deepEqual(b.get(key), a.get(key), key);
      }
      assert.equal(a.get('feature_flags.allow_missing_alert_to'), true);
      assert.equal(a.get(resumeContextEnvelope), false);
      assert.equal(a.get('apps.fixture.mode'), 'agent-os');
      assert.equal(a.get('apps.synthetic-app.mode'), 'standalone');
      assert.deepEqual(b.resolutionTrace('feature_flags.allow_missing_alert_to'),
        a.resolutionTrace('feature_flags.allow_missing_alert_to'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the cached config slot is the same with and without the exported tree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-scrub-cache-'));
  const topPath = join(dir, 'config.yaml');
  try {
    writeFileSync(topPath, `version: 1
feature_flags:
  allow_missing_alert_to: true
worker_pool:
  feature_flags:
    resume_context_envelope: true
apps:
  fixture:
    mode: agent-os
`);
    const full = { ...syntheticExportedTree(2000), ...exportedConfigLeaves, ...liveFeatureFlag };
    const reduced = { ...full };
    dropExportedConfigTree(reduced);
    resetConfigCache();
    const withTree = loadConfigCached({ topPath, modulePaths: [], env: full });
    const withoutTree = loadConfigCached({ topPath, modulePaths: [], env: reduced });
    assert.equal(withoutTree, withTree);
    assert.equal(withTree.get('feature_flags.allow_missing_alert_to'), true);
    assert.equal(withTree.get(resumeContextEnvelope), false);
    assert.equal(withTree.get('apps.fixture.mode'), 'agent-os');
    assert.equal(loadConfigCached({ topPath, modulePaths: [], env: {} }).get(resumeContextEnvelope), true);
  } finally {
    resetConfigCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the watcher drops the exported tree before anything else in main()', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/watcher.mjs', import.meta.url), 'utf8');
  assert.match(source, /async function main\(\) \{\n {2}dropExportedConfigTree\(\);\n/);
});
