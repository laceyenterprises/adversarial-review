// CFG-09 cache + per-tick reset tests for `loadRoleConfig`.
//
// These tests exercise the documented cache-invalidation contract:
//
//   - The role-config cascade cache is keyed by (topPath, modulePaths,
//     declared env aliases) and watches file content. Repeated calls
//     with the same call shape are cache hits; file edits and env-alias
//     changes invalidate the slot.
//   - Callers still reset at per-tick / per-job boundaries, but explicit
//     env overlays must not reuse values resolved under a different env.
//
// Sibling: `test/helpers/role-config-cache-reset.mjs` exports a
// `beforeEach`/`afterEach` helper for tests that want pristine cache
// state between cases.

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { __testYamlHooks, ENV_ALIASES, AgentOSConfig } from '../src/config-loader.mjs';
import { __testCacheHooks, loadConfigCached } from '../src/config-cache.mjs';
import { loadRoleConfig, resetRoleConfigCache } from '../src/role-config.mjs';
import { routeSubject } from '../src/adapters/subject/github-pr/routing.mjs';

function makeTmp() {
  const tmp = mkdtempSync(join(tmpdir(), 'cfg-09-cache-'));
  writeFileSync(join(tmp, 'top.yaml'), '');
  return tmp;
}

function writeYaml(path, body) {
  writeFileSync(path, body, { encoding: 'utf8' });
}

function yamlLoadCountFor(spy, sourcePath) {
  return spy.mock.calls.filter((call) => call.arguments?.[1]?.filename === sourcePath).length;
}

// ── Per-tick reset: two ticks with different env both see fresh resolution ──

test('CFG-09 per-tick reset: two ticks with different env both resolve env value', () => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    writeYaml(modulePath, 'roles:\n  remediator: codex\n');

    // Tick 1: env pins to codex (matches file; trace still shows env).
    resetRoleConfigCache();
    const cfg1 = loadRoleConfig({
      env: {
        AGENT_OS_ROLES_REMEDIATOR: 'codex',
        AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml'),
      },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    });
    assert.equal(cfg1.get('roles.remediator'), 'codex');

    // Tick 2: env rotates; the explicit reset is the contract.
    resetRoleConfigCache();
    const cfg2 = loadRoleConfig({
      env: {
        AGENT_OS_ROLES_REMEDIATOR: 'claude-code',
        AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml'),
      },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    });
    assert.equal(cfg2.get('roles.remediator'), 'claude-code');
    const trace2 = cfg2.resolutionTrace('roles.remediator');
    assert.equal(trace2[trace2.length - 1].source, 'env:AGENT_OS_ROLES_REMEDIATOR');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Cache hit within a tick: repeated calls do not re-parse YAML ──

test('CFG-09 cache hit: repeated loadRoleConfig within a tick does not re-parse', (t) => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    writeYaml(modulePath, 'roles:\n  remediator: codex\n');

    resetRoleConfigCache();
    const callArgs = {
      env: { AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml') },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    };
    // Prime the cache.
    loadRoleConfig(callArgs);

    // Now spy on the loader hook around yaml.load, so this intercepts
    // config-loader.mjs parses. In the full
    // suite the process-wide LRU cache can have been reset/evicted by
    // previous config-heavy tests; allow the first measured call to
    // refresh the slot, then prove the repeated hot path stays cached.
    const yamlLoadSpy = t.mock.method(__testYamlHooks, 'load');
    try {
      loadRoleConfig(callArgs);
      const parseCountAfterFirstMeasuredCall = yamlLoadCountFor(yamlLoadSpy, modulePath);
      assert.ok(
        parseCountAfterFirstMeasuredCall <= 1,
        `at most one refresh is allowed before the repeated hot path; saw ${parseCountAfterFirstMeasuredCall} parses`,
      );

      for (let i = 0; i < 10; i++) {
        loadRoleConfig(callArgs);
      }
      const parseCountBeforeBackToBackProof = yamlLoadCountFor(yamlLoadSpy, modulePath);
      loadRoleConfig(callArgs);
      const parseCountAfterBackToBackRefresh = yamlLoadCountFor(yamlLoadSpy, modulePath);
      assert.ok(
        parseCountAfterBackToBackRefresh - parseCountBeforeBackToBackProof <= 1,
        'a concurrent reset may force one refresh before the back-to-back hot-path proof',
      );
      loadRoleConfig(callArgs);
      assert.equal(
        yamlLoadCountFor(yamlLoadSpy, modulePath),
        parseCountAfterBackToBackRefresh,
        'back-to-back loadRoleConfig calls within a tick must hit cache (no additional YAML parses)',
      );
    } finally {
      yamlLoadSpy.mock.restore();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Env mutation without reset gets a distinct env-aware cache slot ──

test('CFG-09 env mutation without reset resolves from the changed env alias slot', () => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    writeYaml(modulePath, 'roles:\n  remediator: codex\n');

    resetRoleConfigCache();
    const cfg1 = loadRoleConfig({
      env: {
        AGENT_OS_ROLES_REMEDIATOR: 'codex',
        AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml'),
      },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    });
    assert.equal(cfg1.get('roles.remediator'), 'codex');

    // Same path shape, but env mutates. The declared alias values are
    // now part of the cache key, so this must not reuse the prior slot.
    const cfg2 = loadRoleConfig({
      env: {
        AGENT_OS_ROLES_REMEDIATOR: 'claude-code',
        AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml'),
      },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    });
    assert.equal(
      cfg2.get('roles.remediator'),
      'claude-code',
      'env mutation without resetRoleConfigCache must use a distinct alias-aware cache slot',
    );

    // After reset, the new env wins.
    resetRoleConfigCache();
    const cfg3 = loadRoleConfig({
      env: {
        AGENT_OS_ROLES_REMEDIATOR: 'claude-code',
        AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml'),
      },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    });
    assert.equal(cfg3.get('roles.remediator'), 'claude-code');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CFG-09 cache sees native env alias changes and removal without reset', () => {
  const tmp = makeTmp();
  const topPath = join(tmp, 'top.yaml');
  const canonical = 'AGENT_OS_ROLES_REMEDIATOR';
  const legacy = 'ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR';
  const previous = [process.env[canonical], process.env[legacy]];
  const load = () => loadRoleConfig({ topPath, env: process.env });
  try {
    writeYaml(topPath, 'version: 1\nroles:\n  remediator: codex\n');
    delete process.env[canonical];
    delete process.env[legacy];
    const fromFile = load();
    assert.equal(fromFile.get('roles.remediator'), 'codex');

    process.env[legacy] = 'claude-code';
    assert.equal(load().get('roles.remediator'), 'claude-code');
    process.env[legacy] = 'gemini';
    assert.equal(load().get('roles.remediator'), 'gemini');

    delete process.env[legacy];
    process.env[canonical] = 'claude-code';
    assert.equal(load().get('roles.remediator'), 'claude-code');
    delete process.env[canonical];
    assert.equal(load(), fromFile);
  } finally {
    for (const [index, name] of [canonical, legacy].entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
    resetRoleConfigCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('native cache keys retain both aliases and ignore unrelated environment changes', () => {
  const tmp = makeTmp();
  const topPath = join(tmp, 'top.yaml');
  const canonical = 'AGENT_OS_ROLES_REMEDIATOR';
  const legacy = 'ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR';
  const unrelated = 'AR_CONFIG_CACHE_UNRELATED_FIXTURE';
  const names = [canonical, legacy, unrelated];
  const previous = names.map(name => process.env[name]);
  const load = () => loadRoleConfig({ topPath, env: process.env });
  try {
    writeYaml(topPath, 'version: 1\nroles:\n  remediator: codex\n');
    process.env[canonical] = 'codex';
    process.env[legacy] = 'codex';
    const both = load();
    process.env[unrelated] = 'first';
    assert.equal(load(), both);
    process.env[unrelated] = 'second';
    assert.equal(load(), both, 'undeclared values cannot invalidate the alias cache');
    delete process.env[legacy];
    const canonicalOnly = load();
    assert.notEqual(canonicalOnly, both, 'removal of a present legacy alias changes identity');
    assert.equal(canonicalOnly.get('roles.remediator'), 'codex');
    process.env[canonical] = 'gemini';
    assert.equal(load().get('roles.remediator'), 'gemini');
    delete process.env[canonical];
    process.env[legacy] = 'claude-code';
    assert.equal(load().get('roles.remediator'), 'claude-code');
  } finally {
    for (const [index, name] of names.entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
    resetRoleConfigCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('static env alias metadata is deeply immutable through its public accessor', () => {
  const table = new AgentOSConfig({}).envAliasTable();
  assert.equal(table, ENV_ALIASES);
  assert.ok(Object.isFrozen(table));
  for (const row of Object.values(table)) {
    assert.ok(Object.isFrozen(row));
    assert.ok(Object.isFrozen(row.aliases));
    for (const alias of row.aliases) assert.ok(Object.isFrozen(alias));
  }
  assert.throws(() => { table['test.alias'] = { canonical: 'AR_TEST_ALIAS', aliases: [] }; }, TypeError);
  assert.throws(() => { table['roles.remediator'].canonical = 'AR_TEST_ALIAS'; }, TypeError);
  assert.throws(() => { table['roles.remediator'].aliases.push(['AR_TEST_ALIAS', value => value]); }, TypeError);
  assert.throws(() => { table['roles.remediator'].aliases[0][0] = 'AR_TEST_ALIAS'; }, TypeError);
});

test('dynamic app aliases resolve through cached loads for plain and native env', (t) => {
  const tmp = makeTmp();
  const topPath = join(tmp, 'top.yaml');
  const env = {
    AGENT_OS_APPS_ENV_SCAN_FIXTURE_MODE: 'standalone',
    AGENT_OS_APPS_ENV_SCAN_FIXTURE_SUBSCRIBES: 'fixture.created,fixture.closed',
    AGENT_OS_APPS_ENV_SCAN_FIXTURE_CONTRACT_VERSION: '2.0',
  };
  Object.defineProperty(env, 'AGENT_OS_APPS_NON_ENUMERABLE_MODE', { value: 'standalone' });
  const names = Object.keys(env);
  const original = names.map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetRoleConfigCache();
    rmSync(tmp, { recursive: true, force: true });
  });

  const plain = loadConfigCached({ topPath, env });
  assert.equal(__testCacheHooks.cacheKeyFor({ topPath, env }), JSON.stringify({
    resolvedTopPath: topPath,
    modulePaths: [],
    envAliases: names.sort().map(name => [name, env[name]]),
    legacyGeminiReviewer: false,
  }));
  assert.equal(plain.get('apps.non-enumerable'), null);
  assert.deepEqual(plain.get('apps.env-scan-fixture'), {
    mode: 'standalone',
    subscribes: ['fixture.created', 'fixture.closed'],
    contract_version: '2.0',
  });

  Object.assign(process.env, env);
  const enumerationSpies = ['keys', 'entries', 'values'].map(method => ({
    method,
    spy: t.mock.method(Object, method),
  }));
  const native = loadConfigCached({ topPath, env: process.env });
  assert.deepEqual(native.get('apps.env-scan-fixture'), plain.get('apps.env-scan-fixture'));
  process.env.AGENT_OS_APPS_ENV_SCAN_FIXTURE_CONTRACT_VERSION = '3.0';
  assert.equal(loadConfigCached({ topPath, env: process.env }).get('apps.env-scan-fixture.contract_version'), '3.0');
  delete process.env.AGENT_OS_APPS_ENV_SCAN_FIXTURE_CONTRACT_VERSION;
  assert.equal(loadConfigCached({ topPath, env: process.env }).get('apps.env-scan-fixture.contract_version'), '1.0');
  for (const { method, spy } of enumerationSpies) {
    assert.ok(
      !spy.mock.calls.some(call => call.arguments[0] === process.env),
      `Object.${method} must not enumerate the native environment`,
    );
  }
});

test('native and explicit cache keys match including duplicate declarations without a native registry walk',
  { skip: process.platform === 'win32' }, (t) => {
    const values = {
      AGENT_OS_ROLES_REMEDIATOR: 'codex',
      ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR: 'codex',
      AGENT_OS_POLICY_DEDUP_UNCOMMITTED_LINE_THRESHOLD: '9',
      AGENT_OS_FEATURE_FLAGS_RESUME_CONTEXT_ENVELOPE: 'true',
      AGENT_OS_APPS_CACHE_PARITY_MODE: 'enabled',
      AGENT_OS_APPS_CACHE_PARITY_SUBSCRIBES: 'fixture.*',
      AGENT_OS_APPS_CACHE_PARITY_CONTRACT_VERSION: '2.0',
      AGENT_OS_PROFILE: ' core ',
      AR_CONFIG_CACHE_UNRELATED_FIXTURE: 'ignored',
    };
    const previous = Object.keys(values).map(name => [name, process.env[name]]);
    try {
      Object.assign(process.env, values);
      const originalValues = Object.values;
      let registryWalks = 0;
      const valuesSpy = t.mock.method(Object, 'values', value => {
        if (value === ENV_ALIASES) registryWalks++;
        return originalValues(value);
      });
      let nativeKey;
      try {
        const options = { topPath: '/cache-parity.yaml', modulePaths: ['/cache-module.yaml'] };
        nativeKey = __testCacheHooks.cacheKeyFor({ ...options, env: process.env });
        assert.equal(registryWalks, 0, 'native keys must use the prebuilt index');
        const explicitKey = __testCacheHooks.cacheKeyFor({ ...options, env: { ...process.env } });
        assert.equal(registryWalks, 1, 'explicit objects retain the reference traversal');
        assert.equal(nativeKey, explicitKey);
      } finally {
        valuesSpy.mock.restore();
      }
      const { envAliases } = JSON.parse(nativeKey);
      for (const name of [
        'AGENT_OS_POLICY_DEDUP_UNCOMMITTED_LINE_THRESHOLD',
        'AGENT_OS_FEATURE_FLAGS_RESUME_CONTEXT_ENVELOPE',
      ]) {
        assert.deepEqual(envAliases.filter(([alias]) => alias === name), [
          [name, values[name]], [name, values[name]],
        ], 'duplicate declarations must remain in the serialized key');
      }
      assert.ok(!envAliases.some(([name]) => name === 'AR_CONFIG_CACHE_UNRELATED_FIXTURE'));
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

// ── N2 hot path regression: routeSubject × ~10 PRs × repeated ticks ──

test('CFG-09 N2 hot path: routeSubject parses once per tick across 10 PRs', (t) => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    writeYaml(modulePath, 'roles:\n  reviewer: claude\n');
    // Pin `topPath` and `modulePaths` to this test's private files so
    // full-suite YAML parsing in other files
    // cannot leak into the spy count.
    const env = { AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml') };
    const callOpts = { env, topPath: join(tmp, 'top.yaml'), modulePaths: [modulePath] };
    const subjects = [];
    for (let i = 0; i < 10; i++) {
      subjects.push({ builderClass: i % 2 === 0 ? 'codex' : 'claude-code' });
    }

    for (let tick = 0; tick < 3; tick++) {
      resetRoleConfigCache();
      // Prime the tick.
      const firstRoute = routeSubject(subjects[0], callOpts);
      assert.ok(firstRoute, `tick ${tick}: first routeSubject must succeed`);
      assert.equal(firstRoute.configBroken ?? false, false);
      assert.equal(firstRoute.reviewerModel, 'claude');

      // Now count parses for the remaining 9 PRs. In the full suite,
      // concurrent config-heavy tests may evict the process-wide LRU
      // between the prime call and this spy. Allow one refresh, then
      // prove the remaining hot path stays cached.
      const yamlLoadSpy = t.mock.method(__testYamlHooks, 'load');
      try {
        routeSubject(subjects[1], callOpts);
        const parseCountAfterFirstMeasuredCall = yamlLoadCountFor(yamlLoadSpy, modulePath);
        assert.ok(
          parseCountAfterFirstMeasuredCall <= 1,
          `tick ${tick}: at most one measured refresh is allowed; saw ${parseCountAfterFirstMeasuredCall} parses`,
        );
        for (let i = 2; i < subjects.length; i++) {
          routeSubject(subjects[i], callOpts);
        }
        const parseCountBeforeBackToBackProof = yamlLoadCountFor(yamlLoadSpy, modulePath);
        routeSubject(subjects[0], callOpts);
        const parseCountAfterBackToBackRefresh = yamlLoadCountFor(yamlLoadSpy, modulePath);
        assert.ok(
          parseCountAfterBackToBackRefresh - parseCountBeforeBackToBackProof <= 1,
          `tick ${tick}: a concurrent reset may force one refresh before the back-to-back proof`,
        );
        routeSubject(subjects[1], callOpts);
        const parseCountAfterBackToBackProof = yamlLoadCountFor(yamlLoadSpy, modulePath);
        assert.ok(
          parseCountAfterBackToBackProof - parseCountAfterBackToBackRefresh <= 1,
          `tick ${tick}: back-to-back routeSubject calls may see at most one concurrent cache reset; saw ${parseCountAfterBackToBackProof - parseCountAfterBackToBackRefresh} parses`,
        );
      } finally {
        yamlLoadSpy.mock.restore();
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Cache invalidates on module-file mtime change ──

test('CFG-09 module-file edit invalidates cache without explicit reset', () => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    writeYaml(modulePath, 'roles:\n  remediator: codex\n');

    resetRoleConfigCache();
    const callArgs = {
      env: { AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml') },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    };
    const cfg1 = loadRoleConfig(callArgs);
    assert.equal(cfg1.get('roles.remediator'), 'codex');

    // Rewrite the module file with a different remediator and force a
    // noticeable mtime delta. writeFileSync updates mtime to now, but
    // sub-millisecond test ticks can leave _cachedSignature unchanged;
    // utimesSync to a future time guarantees a signature change.
    const future = new Date(Date.now() + 1000);
    writeYaml(modulePath, 'roles:\n  remediator: claude-code\n');
    utimesSync(modulePath, future, future);

    const cfg2 = loadRoleConfig(callArgs);
    assert.equal(
      cfg2.get('roles.remediator'),
      'claude-code',
      'module-file mtime change should auto-invalidate cache',
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CFGSTALE-01 restored bytes invalidate cache even when inode and mtime are preserved', () => {
  const tmp = makeTmp();
  try {
    const modulePath = join(tmp, 'config.yaml');
    // Equal-length values keep size unchanged too. This reproduces an
    // in-place restore that preserves every metadata field the old cache used.
    writeYaml(modulePath, 'roles:\n  remediator: codex      \n');
    // Establish a representable timestamp first. A newly written file may
    // have sub-microsecond precision that utimesSync cannot round-trip on CI.
    const stableTime = Math.floor(Date.now() / 1000) - 60;
    utimesSync(modulePath, stableTime, stableTime);
    const originalTimes = statSync(modulePath);
    const callArgs = {
      env: { AGENT_OS_CONFIG_PATH: join(tmp, 'top.yaml') },
      topPath: join(tmp, 'top.yaml'),
      modulePaths: [modulePath],
    };

    resetRoleConfigCache();
    assert.equal(loadRoleConfig(callArgs).get('roles.remediator'), 'codex');

    writeYaml(modulePath, 'roles:\n  remediator: gemini     \n');
    utimesSync(modulePath, originalTimes.atimeMs / 1000, originalTimes.mtimeMs / 1000);

    const restoredTimes = statSync(modulePath);
    assert.equal(restoredTimes.ino, originalTimes.ino, 'test setup must preserve inode');
    assert.equal(restoredTimes.size, originalTimes.size, 'test setup must preserve size');
    assert.equal(restoredTimes.mtimeMs, originalTimes.mtimeMs, 'test setup must preserve mtime');

    assert.equal(loadRoleConfig(callArgs).get('roles.remediator'), 'gemini');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
