import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyNoCiConfigured } from '../src/ama/no-ci-configured.mjs';

function fixture({ workflow = false, rules = [], protectedBranch = false, protection = {}, truncated = false, configPaths = [], suites = 0, statuses = 0, rulePages = null } = {}) {
  return async (path, options) => {
    if (path.includes('/git/trees/')) return { truncated, tree: [...(workflow ? ['.github/workflows/ci.yml'] : []), ...configPaths].map(path => ({ path, type: 'blob' })) };
    if (path.includes('/check-suites')) return { total_count: suites, check_suites: [] };
    if (path.includes('/status?')) return { total_count: statuses, statuses: [] };
    if (path.includes('/rules/')) {
      assert.equal(options?.paginate, true);
      return rulePages ?? [rules];
    }
    if (path.endsWith('/protection')) {
      if (protection instanceof Error) throw protection;
      return protection;
    }
    return { protected: protectedBranch, commit: { sha: 'base-head' } };
  };
}
const args = { logger: { warn() {} }, repo: 'fixture/repo', base: 'main', head: 'reviewed-head' };
test('live no-workflow/no-required-check proof includes both refs', async () => {
  const paths = [];
  const get = fixture();
  const proof = await verifyNoCiConfigured({ ...args, get: async (path, options) => { paths.push(path); return get(path, options); } });
  assert.equal(proof.reason, 'no CI configured');
  assert.ok(paths.some((p) => p.includes('base-head')));
  assert.ok(paths.some((p) => p.includes('reviewed-head')));
});
for (const config of [
  { workflow: true }, { rules: [{ type: 'required_status_checks' }] },
  { rules: [{ type: 'workflows' }] },
  { protectedBranch: true, protection: { required_status_checks: { contexts: ['ci'] } } },
]) {
  test(`configured CI rejects exception ${JSON.stringify(config)}`, async () => {
    assert.equal(await verifyNoCiConfigured({ ...args, get: fixture(config) }), null);
  });
}
test('permanent lookup failures and truncated trees refuse proof', async () => {
  assert.equal(await verifyNoCiConfigured({ ...args, get: async () => { throw new Error('offline'); } }), null);
  assert.equal(await verifyNoCiConfigured({ ...args, get: fixture({ truncated: true }) }), null);
});
test('protected branch without required status checks must return complete protection metadata', async () => {
  assert.equal(await verifyNoCiConfigured({ ...args, get: fixture({ protectedBranch: true }) }), null);
  const proof = await verifyNoCiConfigured({ ...args,
    get: fixture({ protectedBranch: true, protection: { url: 'fixture://protection', required_status_checks: null } }),
  });
  assert.equal(proof.reason, 'no CI configured');
});

for (const path of ['.circleci/config.yml', '.buildkite/pipeline.yml', 'Jenkinsfile', '.travis.yml',
  'azure-pipelines.yml', '.gitlab-ci.yml', 'vercel.json', 'netlify.toml',
  'bitbucket-pipelines.yml', '.drone.yml', 'appveyor.yml', 'cloudbuild.yaml',
  '.woodpecker.yml', '.woodpecker/build.yaml', '.semaphore/semaphore.yml', 'codemagic.yaml',
  'packages/app/.github/workflows/ci.yml', 'packages/app/cloudbuild.yml']) {
  test(`external CI config refuses exception: ${path}`, async () => {
    assert.equal(await verifyNoCiConfigured({ ...args, get: fixture({ configPaths: [path] }) }), null);
  });
}
for (const config of [{ suites: 1 }, { statuses: 1 },
  { rulePages: [Array.from({ length: 30 }, () => ({ type: 'non_creation' })), [{ type: 'required_status_checks' }]] }]) {
  test(`CI activity or later rule page refuses exception: ${JSON.stringify(config)}`, async () => {
    assert.equal(await verifyNoCiConfigured({ ...args, get: fixture(config) }), null);
  });
}
test('malformed CI activity or paginated rules never authorize closure', async () => {
  for (const target of ['/check-suites', '/status?', '/rules/']) {
    const get = fixture();
    assert.equal(await verifyNoCiConfigured({ ...args,
      get: async (path, options) => path.includes(target) ? {} : get(path, options),
    }), null);
  }
});

test('explicit classic protection 404 leaves ruleset and CI evidence authoritative', async () => {
  const config = {
    protectedBranch: true,
    protection: Object.assign(new Error('gh failed'), { stderr: 'warning: fixture notice\ngh: Branch not protected (HTTP 404)\n' }),
    rules: ['pull_request', 'non_fast_forward', 'deletion'].map(type => ({ type })),
  };
  for (const scanConfigFiles of [false, true]) {
    const proof = await verifyNoCiConfigured({ ...args, scanConfigFiles, get: fixture(config) });
    assert.equal(proof.reason, 'no CI configured');
    for (const type of ['required_status_checks', 'workflows']) {
      const get = fixture({ ...config, rules: [...config.rules, { type }] });
      assert.equal(await verifyNoCiConfigured({ ...args, scanConfigFiles, get }), null);
    }
  }
  for (const overrides of [{ workflow: true }, { truncated: true }, { suites: 1 }, { statuses: 1 }, { rulePages: [] }]) {
    assert.equal(await verifyNoCiConfigured({ ...args, get: fixture({ ...config, ...overrides }) }), null);
  }
  const get = fixture(config);
  assert.equal(await verifyNoCiConfigured({ ...args, get: (path, options) => {
    if (path.includes('/rules/')) throw new Error('HTTP 403');
    return get(path, options);
  } }), null);
});

test('a classic protection absence preserves a simultaneous transient ruleset failure', async () => {
  const protection = Object.assign(new Error('Command failed: gh api\ngh: Branch not protected (HTTP 404)'), { stderr: '\n' });
  const get = fixture({ protectedBranch: true, protection });
  const transient = new Error('HTTP 503 Service Unavailable');
  await assert.rejects(verifyNoCiConfigured({ ...args, get: async (path, options) => {
    if (path.includes('/rules/')) throw transient;
    return get(path, options);
  } }), error => error === transient);
});

for (const detail of ['HTTP 403', 'HTTP 404', 'gh: Not Found (HTTP 404)',
  'gh: Branch not protected (HTTP 403)', 'unknown flag: --slurp']) {
  test(`protection read ${detail} refuses proof and logs loudly`, async () => {
    const warnings = [];
    const get = fixture({ protectedBranch: true });
    const proof = await verifyNoCiConfigured({ ...args, logger: { warn: msg => warnings.push(msg) },
      get: async (path, options) => {
        if (path.endsWith('/protection')) throw Object.assign(new Error('gh failed'), { stderr: detail });
        return get(path, options);
      },
    });
    assert.equal(proof, null);
    assert.ok(warnings.some(msg => msg.includes(detail)));
  });
}
for (const detail of ['HTTP 503', 'TLS handshake timeout']) {
  test(`transient ${detail} remains retryable`, async () => {
    await assert.rejects(verifyNoCiConfigured({ ...args,
      get: async () => { throw new Error(detail); },
    }), { message: detail });
  });
}

test('independent no-CI reads run concurrently and all settle before refusal', async () => {
  const pending = [];
  const get = fixture({ protectedBranch: true, protection: { url: 'fixture://protection' } });
  const verification = verifyNoCiConfigured({ ...args, get: async (path, options) => {
    if (path !== 'repos/fixture/repo/branches/main') {
      await new Promise(resolve => pending.push(resolve));
    }
    return get(path, options);
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 6, 'both trees, suites, statuses, rules, and protection start together');
  for (const resolve of pending) resolve();
  assert.equal((await verification).reason, 'no CI configured');
});

for (const [name, suite, expected] of [
  ['empty App suite', { latest_check_runs_count: 0, conclusion: null, status: 'queued' }, true],
  ['pending CI run', { latest_check_runs_count: 1, conclusion: null, status: 'queued' }, false],
  ['concluded empty suite', { latest_check_runs_count: 0, conclusion: 'failure', status: 'completed' }, false],
  ['unknown suite', {}, false],
]) {
  test(`check-suite evidence: ${name}`, async () => {
    const get = fixture();
    const proof = await verifyNoCiConfigured({ ...args, get: (path, options) =>
      path.includes('/check-suites') ? { total_count: 1, check_suites: [suite] } : get(path, options) });
    assert.equal(Boolean(proof), expected);
  });
}
