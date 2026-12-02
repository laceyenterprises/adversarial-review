import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveHqRoot } from '../src/hq-root.mjs';

const client = new URL('../src/dispatch-read-client.mjs', import.meta.url).href;
const files = new URL('../src/dispatch-files-client.mjs', import.meta.url).href;

async function freshProcess(env, script) {
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    if (/^(APP_CONTRACT_|HCP_|HQ_ROOT$|AGENT_OS_HQ_ROOT$|HQ_LAUNCH_REQUEST_ID$|ADVERSARIAL_(DISPATCH_READS|WORKER_OBSERVATIONS)_ENABLED$)/.test(key)) delete childEnv[key];
  }
  // Cold registration is independent of the host CPU sampler. Keep the child
  // deterministic even where process-table access is restricted.
  const isolatedScript = `import os from 'node:os'; os.loadavg = () => [0, 0, 0];\n${script}`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', isolatedScript], {
    env: { ...childEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(stderr, '');
  return { code, result: JSON.parse(stdout) };
}

test('cold composition registers the existing review app before authenticated synchronous reads', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'apps/bootstrap'), { recursive: true });
  writeFileSync(join(root, 'apps/bootstrap/adversarial-review.bearer'), 'fixture-bootstrap');
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ path: req.url, authorization: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/register' && req.headers.authorization === 'Bearer fixture-bootstrap') {
      assert.equal(body.app_id, 'adversarial-review');
      res.end(JSON.stringify({ session_token: 'fixture-session' }));
    } else if (req.url === '/v1/dispatch/lookup' && req.headers.authorization === 'Bearer fixture-session') {
      res.end(JSON.stringify(body.observation === 'host_identity'
        ? { schema_version: 1, status: 'found', ownerUser: 'fixture-owner' }
        : { schema_version: 1, status: 'found', complete: true,
          items: [{ launch_request_id: 'fixture-launch' }], roots: ['fixture-launch'], retry_edges: [] }));
    } else { res.writeHead(401); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { code, result } = await freshProcess({ HQ_ROOT: root,
    APP_CONTRACT_ENDPOINT_URL: `http://127.0.0.1:${server.address().port}` }, `
    const { prepareDispatchReadContext, readDispatchLaunchesSync } = await import(${JSON.stringify(client)});
    const { readHostIdentitySync } = await import(${JSON.stringify(files)});
    const ready = await prepareDispatchReadContext();
    const identity = readHostIdentitySync();
    const launch = readDispatchLaunchesSync({launch_request_ids: ['fixture-launch']});
    console.log(JSON.stringify({ready, identity, launch,
      reads: process.env.ADVERSARIAL_DISPATCH_READS_ENABLED,
      observations: process.env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED}));
  `);
  assert.equal(code, 0);
  assert.deepEqual(result.ready, { ok: true });
  assert.deepEqual(result.identity, { ownerUser: 'fixture-owner' });
  assert.equal(result.launch.ok, true);
  assert.equal(result.reads, '1');
  assert.equal(result.observations, '1');
  assert.deepEqual(requests.map(req => req.path), ['/v1/register', '/v1/dispatch/lookup', '/v1/dispatch/lookup']);
});

test('a missing existing bootstrap credential yields a fixed named failure in a fresh process', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-context-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { code, result } = await freshProcess({ HQ_ROOT: root }, `
    const { prepareDispatchReadContext } = await import(${JSON.stringify(client)});
    const result = await prepareDispatchReadContext();
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  `);
  assert.equal(code, 1);
  assert.deepEqual(result, { ok: false, reason: 'dispatch-context-unavailable', detail: 'bootstrap-credential-missing' });
});

test('dispatch registration resolves the HQ root with caller and app-specific overrides', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-context-roots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  t.after(() => prepareDispatchReadContext({ signal: AbortSignal.abort() }));
  const roots = [];
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async config => {
      roots.push(config.hq_root);
      return { sessionToken: 'fixture-session' };
    },
  }));
  const env = { AGENT_OS_HQ_ROOT: root };
  const appRoot = join(root, 'app');
  const callerRoot = join(root, 'caller');
  const appEnv = { ...env, APP_CONTRACT_HQ_ROOT: appRoot };
  appEnv.HQ_ROOT = join(root, 'hq');
  assert.deepEqual(await prepareDispatchReadContext({ env }), { ok: true });
  assert.deepEqual(await prepareDispatchReadContext({ env: appEnv }), { ok: true });
  assert.deepEqual(await prepareDispatchReadContext({
    env: appEnv, connectOptions: { hq_root: callerRoot },
  }), { ok: true });
  assert.deepEqual(roots, [resolveHqRoot(env), appRoot, callerRoot]);
});

test('rootless caller environments use the SDK process fallback before the home default', async () => {
  const { code, result } = await freshProcess({}, `
    const { dispatchReadTransport, prepareDispatchReadContext } = await import(${JSON.stringify(client)});
    const { join } = await import('node:path');
    const { homedir } = await import('node:os');
    const roots = [];
    dispatchReadTransport.sdk = () => ({
      connect: async config => {
        roots.push(config.hq_root);
        return { sessionToken: 'fixture-session' };
      },
    });
    await prepareDispatchReadContext({ env: {} });
    process.env.HQ_ROOT = join(homedir(), 'fixture-process-hq');
    await prepareDispatchReadContext({ env: {} });
    const callerRoot = join(homedir(), 'fixture-caller-hq');
    await prepareDispatchReadContext({ env: { HQ_ROOT: callerRoot } });
    console.log(JSON.stringify({ roots, expected: [
      join(homedir(), 'agent-os-hq'), process.env.HQ_ROOT, callerRoot,
    ] }));
  `);
  assert.equal(code, 0);
  assert.deepEqual(result.roots, result.expected);
});

test('an explicit HQ root selects the matching session and partitions host identity', async t => {
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  const { readHostIdentitySync } = await import(files);
  t.after(() => prepareDispatchReadContext({ signal: AbortSignal.abort() }));
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async config => ({ sessionToken: config.hq_root }),
    readWorkerObservationsSync: (_selector, config) => {
      assert.equal(config.session_token, config.hq_root);
      return { schema_version: 1, status: 'found', ownerUser: config.hq_root };
    },
  }));
  const env = { APP_CONTRACT_HQ_ROOT: '/fixture-app-hq' };
  const explicit = { env, hqRoot: '/fixture-explicit-hq' };
  assert.deepEqual(await prepareDispatchReadContext(explicit), { ok: true });
  assert.deepEqual(readHostIdentitySync(explicit), { ownerUser: explicit.hqRoot });
  assert.deepEqual(await prepareDispatchReadContext({ env }), { ok: true });
  assert.deepEqual(readHostIdentitySync({ env }), { ownerUser: env.APP_CONTRACT_HQ_ROOT });
});

test('the SDK uses the fallback bootstrap bearer to register without HQ_ROOT', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-context-fallback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'apps/bootstrap'), { recursive: true });
  writeFileSync(join(root, 'apps/bootstrap/adversarial-review.bearer'), 'fixture-bootstrap');
  const { code, result } = await freshProcess({ AGENT_OS_HQ_ROOT: root }, `
    const { prepareDispatchReadContext } = await import(${JSON.stringify(client)});
    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push([url, options.method, options.headers.Authorization, JSON.parse(options.body).app_id]);
      return new Response(JSON.stringify({ session_token: 'fixture-session' }));
    };
    const ready = await prepareDispatchReadContext({
      env: { AGENT_OS_HQ_ROOT: process.env.AGENT_OS_HQ_ROOT },
      connectOptions: { endpoint_url: 'https://fixture.invalid' },
    });
    console.log(JSON.stringify({ ready, requests }));
  `);
  assert.equal(code, 0);
  assert.deepEqual(result, {
    ready: { ok: true },
    requests: [['https://fixture.invalid/v1/register', 'POST', 'Bearer fixture-bootstrap', 'adversarial-review']],
  });
});

test('synchronous launch reads only borrow the session for the same connection', async t => {
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  const calls = [];
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async config => ({ sessionToken: 'fixture-session', endpoint_url: config.endpoint_url }),
    readDispatchLookupSync: (_selector, options) => { calls.push(options); },
  }));
  const env = { APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/one' };
  assert.equal((await prepareDispatchReadContext({ env })).ok, true);
  dispatchReadTransport.lookupSync({}, { env });
  dispatchReadTransport.lookupSync({}, { env: { ...env, APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/two' } });
  assert.equal(calls[0].session_token, 'fixture-session');
  assert.equal(calls[1].session_token, undefined);
});

test('bootstrap failures redact arbitrary endpoint and credential diagnostics', async t => {
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async () => { throw new Error('fixture-secret producer response'); },
  }));
  assert.deepEqual(await prepareDispatchReadContext({ env: { APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/failure' } }),
    { ok: false, reason: 'dispatch-context-unavailable', detail: 'session-bootstrap-failed' });
});

test('opt-in bootstrap retries recover a connection reset without exposing its diagnostic', async t => {
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  let attempts = 0;
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async () => {
      if (++attempts === 1) throw Object.assign(new Error('fixture-secret reset'), { code: 'ECONNRESET' });
      return { sessionToken: 'fixture-session' };
    },
  }));
  const env = { APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/retry' };
  assert.deepEqual(await prepareDispatchReadContext({ env, maxAttempts: 3, timeoutMs: 1000 }), { ok: true });
  assert.equal(attempts, 2);
  assert.equal(env.ADVERSARIAL_DISPATCH_READS_ENABLED, '1');
  assert.equal(env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED, '1');
});

test('bootstrap retries stop at the original deadline without enabling reads', async t => {
  const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
  let attempts = 0;
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    connect: async () => {
      attempts++;
      throw Object.assign(new Error('fixture-secret reset'), { code: 'ECONNRESET' });
    },
  }));
  const env = { APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/retry-deadline' };
  const before = { ...env };
  assert.deepEqual(await prepareDispatchReadContext({ env, maxAttempts: 3, timeoutMs: 10 }),
    { ok: false, reason: 'dispatch-context-unavailable', detail: 'session-bootstrap-timeout' });
  assert.equal(attempts, 1, 'the first retry backoff exceeds the shared deadline');
  assert.deepEqual(env, before);
});

for (const failure of ['rejection', 'timeout']) {
  test(`bootstrap ${failure} preserves caller read switches and synchronous gates`, async t => {
    const { dispatchReadTransport, prepareDispatchReadContext } = await import(client);
    // Keep the rejection scenario inside its budget even on a busy runner.
    // The timeout scenario retains the real clock and exercises expiration.
    if (failure === 'rejection') {
      let now = Date.UTC(2026, 10, 22);
      t.mock.method(Date, 'now', () => now++);
    }
    t.mock.method(dispatchReadTransport, 'sdk', () => ({
      connect: () => failure === 'timeout' ? new Promise(() => {})
        : Promise.reject(new Error('fixture registration failure')),
      readDispatchLookupSync: () => 'enabled-read',
      readWorkerObservationsSync: () => 'enabled-observation',
    }));
    for (const switches of [
      {},
      { ADVERSARIAL_DISPATCH_READS_ENABLED: '0', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '0' },
      { ADVERSARIAL_DISPATCH_READS_ENABLED: '1', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '0' },
      { ADVERSARIAL_DISPATCH_READS_ENABLED: '0', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '1' },
      { ADVERSARIAL_DISPATCH_READS_ENABLED: '1', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '1' },
    ]) {
      const env = { APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/preserve', ...switches };
      const before = { ...env };
      const pending = prepareDispatchReadContext({ env, timeoutMs: 10 });
      assert.deepEqual(env, before, 'registration must not enable reads while pending');
      assert.deepEqual(await pending, { ok: false, reason: 'dispatch-context-unavailable',
        detail: failure === 'timeout' ? 'session-bootstrap-timeout' : 'session-bootstrap-failed' });
      assert.deepEqual(env, before, 'failed registration must preserve absent and explicit switches');
      if (env.ADVERSARIAL_DISPATCH_READS_ENABLED === '1') {
        assert.equal(dispatchReadTransport.lookupSync({}, { env }), 'enabled-read');
      } else {
        assert.throws(() => dispatchReadTransport.lookupSync({}, { env }), { code: 'DISPATCH_READ_DISABLED' });
      }
      if (env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED === '1') {
        assert.equal(dispatchReadTransport.observationSync({}, { env }), 'enabled-observation');
      } else {
        assert.throws(() => dispatchReadTransport.observationSync({}, { env }), { code: 'WORKER_OBSERVATION_DISABLED' });
      }
    }
  });
}
