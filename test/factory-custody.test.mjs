import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig, validateSchema } from '../src/config-loader.mjs';
import * as custody from '../src/factory-custody.mjs';
import { meteredExecFile, meteredExecFileSync } from '../src/metered-gh.mjs';
import { hammerNetworkCall } from '../src/ama/hammer-api-network.mjs';
import { publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { resolveMergeAgentCoexistenceForWatcher } from '../src/ama-closure-orchestration.mjs';
import { maybeDispatchAmaCloser } from '../src/ama/dispatch-closer.mjs';
import { postExactHeadReview } from '../src/reviewer-exact-head-post.mjs';
import { clearPendingReviewsForSelf } from '../src/reviewer-pre-write.mjs';

const { factoryCustodyHold, checkGhFactoryWrite, checkGhFactoryWriteSync, factoryCustodyRepository } = custody;

function custodyConfig(t, repositories = ['example/pilot']) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-custody-'));
  const topPath = join(dir, 'config.yaml');
  writeFileSync(topPath, `version: 1\nfactory_custody:\n  excluded_repositories: ${JSON.stringify(repositories)}\n`);
  const prior = process.env.AGENT_OS_CONFIG_PATH;
  process.env.AGENT_OS_CONFIG_PATH = topPath;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENT_OS_CONFIG_PATH;
    else process.env.AGENT_OS_CONFIG_PATH = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, topPath };
}

test('strict config normalizes custody with an inert default and rejects duplicates', t => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-custody-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const topPath = join(dir, 'config.yaml');
  const key = 'factory_custody.excluded_repositories';
  writeFileSync(topPath, 'version: 1\n');
  assert.deepEqual(loadConfig({ topPath, env: {} }).get(key), []);
  writeFileSync(join(dir, 'config.local.yaml'),
    'factory_custody:\n  excluded_repositories: [Example/Pilot]\n');
  assert.deepEqual(loadConfig({ topPath, env: {} }).get(key), ['example/pilot']);
  assert.throws(() => validateSchema({
    version: 1,
    factory_custody: { excluded_repositories: ['Example/Pilot', 'example/pilot'] },
  }), /duplicate/i);
});

test('bridge scopes an unavailable reader to the configured repository and reports authoritative holds', async t => {
  const { topPath } = custodyConfig(t);
  const env = { AGENT_OS_CONFIG_PATH: topPath };
  const run = (_, args, options) => {
    assert.equal(args.at(-1), '--repo=example/pilot');
    assert.equal(options.timeout, 3000);
    assert.equal(options.killSignal, 'SIGKILL');
    throw Object.assign(new Error('policy read timed out'), { code: 'ETIMEDOUT' });
  };
  assert.equal(JSON.parse(await factoryCustodyHold('example/pilot', 'fixture', {
    env, run,
  })).reason, 'custody-config-unavailable');
  assert.equal(await factoryCustodyHold('example/other', 'fixture', { env, run: () => assert.fail('unscoped read') }), null);
  const generation = 'a'.repeat(64);
  const proof = { repository: 'example/pilot', generation, reason: 'custody-excluded', allowed: false };
  const held = await factoryCustodyHold('example/pilot', 'fixture', {
    env,
    run: (bin, args) => {
      assert.equal(bin, 'hq');
      assert.deepEqual(args, ['factory', 'custody', 'check', '--repo=example/pilot']);
      return { status: 75, stdout: JSON.stringify(proof) };
    },
  });
  assert.deepEqual(JSON.parse(held), { surface: 'fixture', repository: 'example/pilot', generation,
    reason: 'custody-excluded' });
  writeFileSync(topPath, 'factory_custody: [');
  assert.equal(JSON.parse(await factoryCustodyHold('example/pilot', 'fixture', { env, run })).reason, 'custody-config-unavailable');
  const unreadable = t.mock.fn(() => ({ status: 75, stdout: '{}' }));
  assert.equal(JSON.parse(await factoryCustodyHold('example/other', 'fixture', { env, run: unreadable })).reason,
    'custody-config-unavailable');
  assert.equal(unreadable.mock.callCount(), 1);
});

test('a cold config error consults policy for each repository, including a missing explicit path', async t => {
  const { dir, topPath } = custodyConfig(t, []);
  const generation = 'a'.repeat(64);
  for (const [path, content] of [[topPath, 'factory_custody: ['],
    [topPath, 'version: 1\nfactory_custody:\n  excluded_repositories: false\n'],
    [join(dir, 'missing.yaml')], [dir]]) {
    if (content) writeFileSync(path, content);
    const env = { AGENT_OS_CONFIG_PATH: path };
    const run = t.mock.fn(() => ({
      status: 0, stdout: JSON.stringify({ repository: 'example/other', generation,
        allowed: true, reason: 'agent-os-custody' }),
    }));
    assert.equal(JSON.parse(await factoryCustodyHold('example/pilot', 'fixture', { env, run })).reason,
      'custody-config-unavailable');
    assert.equal(await factoryCustodyHold('Example/Other', 'fixture', { env, run }), null);
    assert.deepEqual(run.mock.calls.map(call => call.arguments[1]), [
      ['factory', 'custody', 'check', '--repo=example/pilot'],
      ['factory', 'custody', 'check', '--repo=example/other'],
    ]);
  }
});

test('a local custody read retries once when deployment replaces a bad file', t => {
  const { topPath } = custodyConfig(t);
  writeFileSync(topPath, 'factory_custody: [');
  const wait = t.mock.method(Atomics, 'wait', (_clock, _index, _value, timeout) => {
    assert.ok(timeout > 0 && timeout <= 1000);
    writeFileSync(topPath, 'version: 1\nfactory_custody:\n  excluded_repositories: [example/pilot]\n');
    return 'timed-out';
  });
  assert.deepEqual(custody.factoryCustodyExclusions(), ['example/pilot']);
  assert.equal(wait.mock.callCount(), 1);
});

test('an unknown scope carried from a controller keeps requiring a proof after a readable empty list', async t => {
  const { topPath } = custodyConfig(t, []);
  const run = t.mock.fn(() => ({ status: 75, stdout: '{}' }));
  const result = await factoryCustodyHold('example/pilot', 'fixture', {
    env: { AGENT_OS_CONFIG_PATH: topPath }, fallbackExclusions: JSON.parse('null'), run,
  });
  assert.equal(JSON.parse(result).reason, 'custody-config-unavailable');
  assert.equal(run.mock.callCount(), 1);
});

test('pre-invocation journaling uses canonical repository names and includes unknown scope', t => {
  const { topPath } = custodyConfig(t);
  assert.equal(custody.factoryCustodyApplies('Example/Pilot'), true);
  assert.equal(custody.factoryCustodyApplies('Example/Other'), false);
  writeFileSync(topPath, 'factory_custody: [');
  assert.equal(custody.factoryCustodyApplies('Example/Other'), true);
});

test('a flip between review preparation and transport holds writes but keeps reads available', async t => {
  const { dir } = custodyConfig(t);
  const bin = join(dir, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  const hq = join(bin, 'hq');
  const policy = join(dir, 'policy');
  const prior = process.env.AGENT_OS_DEPLOY_CHECKOUT;
  process.env.AGENT_OS_DEPLOY_CHECKOUT = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENT_OS_DEPLOY_CHECKOUT;
    else process.env.AGENT_OS_DEPLOY_CHECKOUT = prior;
  });
  writeFileSync(hq, `#!/bin/sh
cd -- "$(dirname "$0")/../../.." || exit 1
[ "$1 $2 $3" = "factory custody check" ] || exit 1
echo "$4" >> calls
if [ "$4" = "--repo=example/pilot" ] || [ "$4" = "--repo=https://github.com/example/pilot/pull/7" ]; then
  ret=$(cat policy)
  printf '{"repository":"example/pilot","generation":"${'a'.repeat(64)}","reason":"%s","allowed":%s}\\n' "$([ "$ret" = 0 ] && echo agent-os-custody || echo custody-excluded)" "$([ "$ret" = 0 ] && echo true || echo false)"
  exit "$ret"
fi
printf '{"repository":"example/other","generation":"${'a'.repeat(64)}","reason":"agent-os-custody","allowed":true}\\n'
`, { mode: 0o700 });
  const review = ['api', '--method', 'POST', 'repos/example/pilot/pulls/7/reviews', '--input', '-'];
  const merge = ['pr', 'merge', '--repo', 'example/other', 'https://github.com/example/pilot/pull/7', '--auto'];
  const edit = ['pr', 'edit', '--add-assignee', 'someone', 'https://github.com/example/pilot/pull/7',
    '--repo', 'example/other'];
  const retry = ['api', 'repos/example/pilot/pulls/7/merge', '-X', 'PUT', '-f', 'sha=abc'];
  const read = ['api', 'repos/example/pilot/pulls/7/reviews'];
  writeFileSync(policy, '0\n');
  await assert.doesNotReject(() => checkGhFactoryWrite(review));
  assert.equal(await factoryCustodyHold('example/pilot', 'review-admission', { admission: true }), null);
  writeFileSync(policy, '75\n');
  assert.equal(await factoryCustodyHold('example/pilot', 'review-admission', { admission: true }), null);
  let writes = 0;
  const post = repo => postExactHeadReview({
    execFileImpl: async () => { writes++; return { stdout: '{}' }; },
    repo, prNumber: 7, reviewerHeadSha: 'b'.repeat(40), reviewBody: 'Fixture review',
  });
  await assert.rejects(post('example/pilot'), { code: 'FACTORY_CUSTODY_HELD' });
  assert.equal(writes, 0);
  const admission = await factoryCustodyHold('example/pilot', 'review-admission', { admission: true });
  assert.equal(JSON.parse(admission).reason, 'custody-excluded');
  const admissionReadCount = readFileSync(join(dir, 'calls'), 'utf8');
  assert.equal(await factoryCustodyHold('example/pilot', 'review-admission', { admission: true }), admission);
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), admissionReadCount);
  for (const command of [review, merge, edit, retry]) {
    await assert.rejects(() => checkGhFactoryWrite(command), { code: 'FACTORY_CUSTODY_HELD' });
  }
  await assert.doesNotReject(() => checkGhFactoryWrite(read));
  await assert.doesNotReject(() => checkGhFactoryWrite(['pr', 'comment', '7', '--repo', 'example/other']));
  writeFileSync(policy, '0\n');
  await assert.doesNotReject(() => checkGhFactoryWrite(merge));
  writeFileSync(join(dir, 'calls'), '');
  await post('example/pilot');
  assert.equal(writes, 1);
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), '--repo=example/pilot\n');

  writeFileSync(policy, '75\n');
  const lookup = ['repo', 'view', '--json', 'nameWithOwner,url'];
  const create = ['pr', 'create', '--title', 'Fixture'];
  const resolveRepository = t.mock.fn((_command, args) => {
    assert.deepEqual(args, lookup);
    return JSON.stringify({ nameWithOwner: 'example/pilot', url: 'https://github.com/example/pilot' });
  });
  const beforeFactoryMutation = t.mock.fn();
  const options = { beforeFactoryMutation };
  const held = { code: 'FACTORY_CUSTODY_HELD' };
  await assert.rejects(meteredExecFile(async (...args) => ({ stdout: resolveRepository(...args) }),
    'gh', create, options), held);
  assert.throws(() => meteredExecFileSync(resolveRepository, 'gh', create, options), held);
  await assert.rejects(hammerNetworkCall('gh', create, undefined, {
    ...options, execFileImpl: resolveRepository,
  }), held);
  assert.equal(resolveRepository.mock.callCount(), 3);
  assert.equal(beforeFactoryMutation.mock.callCount(), 0);

  await assert.rejects(clearPendingReviewsForSelf({ repo: 'example/pilot', prNumber: 7, token: 'fixture',
    selfLogin: 'fixture[bot]', async fetchImpl(_url, options) {
      assert.equal(options.method, undefined, 'custody must prevent the raw DELETE');
      return { ok: true, json: async () => [{ state: 'PENDING', user: { login: 'fixture[bot]' }, id: 1 }] };
    } }), { code: 'FACTORY_CUSTODY_HELD' });

  await assert.rejects(hammerNetworkCall('git', ['push', 'origin'], undefined, {
    factoryCustodyRepo: 'example/pilot', pushDestination: 'git@github.com:example/fork.git',
    beforeFactoryMutation: () => assert.fail('excluded base must hold before mutation'),
    execFileImpl: () => assert.fail('allowed fork must not bypass base custody'),
  }), { code: 'FACTORY_CUSTODY_HELD' });

  writeFileSync(policy, '0\n');
  assert.equal(await factoryCustodyHold('example/pilot', 'review-admission', { admission: true }), null);
  writeFileSync(policy, '75\n');
  writeFileSync(join(dir, 'config.yaml'), 'version: 1\nfactory_custody: [');
  assert.equal(JSON.parse(await factoryCustodyHold('example/pilot', 'review-admission', { admission: true })).reason,
    'custody-config-unavailable');
  assert.throws(() => checkGhFactoryWriteSync(merge), { code: 'FACTORY_CUSTODY_HELD' });
  await assert.doesNotReject(() => checkGhFactoryWrite(['pr', 'merge', '7', '--repo', 'example/other']));
});

test('unknown custody scope shares the retry grace and caches admission until the evidence changes', async t => {
  const { dir, topPath } = custodyConfig(t);
  const prior = process.env.AGENT_OS_DEPLOY_CHECKOUT;
  process.env.AGENT_OS_DEPLOY_CHECKOUT = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENT_OS_DEPLOY_CHECKOUT;
    else process.env.AGENT_OS_DEPLOY_CHECKOUT = prior;
  });
  const bin = join(dir, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  const calls = join(dir, 'calls');
  const policy = join(bin, 'hq');
  writeFileSync(policy, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$(dirname "$0")/../../../calls"\nexit 75\n',
    { mode: 0o700 });
  writeFileSync(topPath, 'version: 1\nfactory_custody: [');
  const wait = t.mock.method(Atomics, 'wait', () => 'timed-out');
  const admit = surface => factoryCustodyHold('example/pilot', surface, { admission: true });
  const count = () => readFileSync(calls, 'utf8').trim().split('\n').length;
  for (const surface of ['review-admission', 'closer-admission']) {
    const evidence = JSON.parse(await admit(surface));
    assert.equal(evidence.reason, 'custody-config-unavailable');
    assert.equal(evidence.surface, surface);
  }
  assert.equal(wait.mock.callCount(), 1);
  assert.equal(count(), 1);
  assert.throws(() => checkGhFactoryWriteSync(['pr', 'merge', '7', '--repo', 'example/pilot']),
    { code: 'FACTORY_CUSTODY_HELD' });
  assert.equal(wait.mock.callCount(), 1);
  assert.equal(count(), 2);
  writeFileSync(topPath, 'version: 1\nfactory_custody: [broken');
  assert.ok(await admit('review-admission'));
  assert.equal(wait.mock.callCount(), 2);
  assert.equal(count(), 3);
  writeFileSync(topPath, 'version: 1\nfactory_custody:\n  excluded_repositories: []\n');
  assert.equal(await admit('review-admission'), null);
  assert.equal(wait.mock.callCount(), 2);
  assert.equal(count(), 3);
});

test('metered reconciliation reads skip unavailable custody config', async t => {
  const { topPath } = custodyConfig(t);
  rmSync(topPath);
  const wait = t.mock.method(Atomics, 'wait', () => assert.fail('reads need no custody retry delay'));
  const read = ['repo', 'view', '--json', 'nameWithOwner,url'];
  const transport = t.mock.fn((_command, args) => {
    assert.equal(args, read);
    return { stdout: '{}' };
  });
  await meteredExecFile(transport, 'gh', read);
  meteredExecFileSync(transport, 'gh', read);
  assert.equal(transport.mock.callCount(), 2);
  assert.equal(wait.mock.callCount(), 0);
});

test('a hammer retry held by custody preserves the earlier uncertain write result', async t => {
  const { dir, topPath } = custodyConfig(t, []);
  const priorDeploy = process.env.AGENT_OS_DEPLOY_CHECKOUT;
  process.env.AGENT_OS_DEPLOY_CHECKOUT = dir;
  t.after(() => {
    if (priorDeploy === undefined) delete process.env.AGENT_OS_DEPLOY_CHECKOUT;
    else process.env.AGENT_OS_DEPLOY_CHECKOUT = priorDeploy;
  });
  const bin = join(dir, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n', { mode: 0o700 });
  t.mock.method(console, 'warn', () => {});
  const original = Object.assign(new Error('connection reset by peer'), { code: 'ECONNRESET' });
  const send = t.mock.fn(() => { throw original; });
  const begin = t.mock.fn();
  await assert.rejects(hammerNetworkCall('gh', ['api', 'repos/example/pilot/git/refs/heads/topic',
    '--method', 'PATCH', '--input', '-'], '{}', {
    env: { ...process.env, AGENT_OS_DEPLOY_CHECKOUT: dir }, execFileImpl: send,
    beforeFactoryMutation: begin,
    sleep: async () => writeFileSync(topPath, 'version: 1\nfactory_custody:\n  excluded_repositories: [example/pilot]\n'),
  }), error => error === original);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(begin.mock.callCount(), 1);

  writeFileSync(topPath, 'version: 1\nfactory_custody: [');
  writeFileSync(join(bin, 'hq'), `#!/bin/sh
printf '%s\\n' '{"repository":"example/pilot","generation":"${'a'.repeat(64)}","allowed":true,"reason":"agent-os-custody"}'
`);
  const readback = t.mock.fn(() => JSON.stringify({ commit: { sha: 'c'.repeat(40) } }));
  const result = await publishHammerTree({ repo: 'example/pilot', branch: 'topic', expectedHead: 'a'.repeat(40), isPublic: () => false,
    localTree: 'b'.repeat(40), message: 'Fix feature',
    changes: [{ path: 'feature.txt', mode: '100644', contents: 'Zml4Cg==' }],
    api: async (path, input) => JSON.parse(await hammerNetworkCall('gh', [
      'api', path, ...(input ? ['--input', '-'] : []),
    ], input ? JSON.stringify(input) : undefined, {
      env: { ...process.env, AGENT_OS_DEPLOY_CHECKOUT: dir }, factoryCustodyRepo: 'example/pilot',
      execFileImpl: input ? send : readback,
      sleep: async () => {
        writeFileSync(topPath, 'version: 1\n');
        writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n');
      },
    })),
  });
  assert.equal(result.phaseOutcome, 'head-changed');
  assert.equal(result.mutationUncertain, true);
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual(readback.mock.calls[0].arguments[1], ['api', 'repos/example/pilot/branches/topic']);
});

test('absent and empty custody allow merge, PR creation and unbound calls without invoking policy', async t => {
  const { topPath } = custodyConfig(t, []);
  const wait = t.mock.method(Atomics, 'wait', () => assert.fail('a readable config needs no delay'));
  const merge = ['pr', 'merge', '7', '--repo', 'example/pilot'];
  const create = ['pr', 'create', '--title', 'Fixture'];
  const mutation = ['api', 'graphql', '-f', 'query=mutation { x }'];
  const run = t.mock.fn(() => { throw new Error('policy must never be called'); });
  for (const content of ['version: 1\n', 'version: 1\nfactory_custody:\n  excluded_repositories: []\n']) {
    writeFileSync(topPath, content);
    assert.equal(await factoryCustodyHold('example/pilot', 'finalization', { run }), null);
    assert.equal(await factoryCustodyHold('file:///local', 'push', { run }), null);
    assert.equal(await checkGhFactoryWrite(merge), merge);
    assert.equal(checkGhFactoryWriteSync(mutation), mutation);
    const transport = t.mock.fn((_command, args) => {
      assert.equal(args, create);
      return { stdout: 'opened' };
    });
    await meteredExecFile(transport, 'gh', create);
    meteredExecFileSync(transport, 'gh', create);
    assert.equal(transport.mock.callCount(), 2);
  }
  assert.equal(run.mock.callCount(), 0);
  assert.equal(wait.mock.callCount(), 0);
});

test('policy only receives canonical GitHub repos and cannot allow a different target', async t => {
  const { topPath } = custodyConfig(t);
  for (const target of ['Example/Pilot', 'https://github.com/example/pilot.git',
    'https://worker@github.com/example/pilot.git', 'github.com:Example/Pilot.git', 'git@github.com:Example/Pilot.git', 'ssh://git@github.com/Example/Pilot.git',
    'workerpush::https://github.com/Example/Pilot.git', 'https://github.com/Example/Pilot/pull/7']) {
    const hold = await factoryCustodyHold(target, 'fixture', { env: { AGENT_OS_CONFIG_PATH: topPath }, run: async (_, args) => {
      assert.equal(args.at(-1), '--repo=example/pilot');
      return { status: 0, stdout: JSON.stringify({ repository: 'example/other', generation: 'a'.repeat(64),
        reason: 'agent-os-custody', allowed: true }) };
    } });
    assert.equal(JSON.parse(hold).reason, 'custody-target-ambiguous');
  }
  for (const target of ['../repo', 'file:///example/pilot.git', '/example/pilot', 'alias:example/pilot.git',
    'https://github.com.example.org/example/pilot', 'https://elsewhere.invalid?@github.com/example/pilot.git', 'https://github.com/example/pilot/../other']) {
    assert.equal(factoryCustodyRepository(target), null);
  }
});

test('GraphQL reads accept GH field forms and freeze the bytes read from a query file', async t => {
  custodyConfig(t);
  const cwd = mkdtempSync(join(tmpdir(), 'factory-graphql-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const document = '# leading comment\nfragment Example on Query { viewer { login } }\nquery { ...Example }';
  writeFileSync(join(cwd, 'query'), document);
  const prefix = ['api', 'graphql'];
  for (const fields of [['-f', `query=${document}`], [`--raw-field=query=${document}`],
    [`-Fquery=${document}`], ['--field', `query=${document}`]]) {
    await assert.doesNotReject(checkGhFactoryWrite([...prefix, ...fields]));
  }
  assert.deepEqual(await checkGhFactoryWrite([...prefix, '-F', 'query=@query'], { cwd }),
    [...prefix, '--raw-field', `query=${document}`]);
  await assert.rejects(checkGhFactoryWrite([...prefix, '-f', `query=${document} mutation { x }`]),
    { code: 'FACTORY_CUSTODY_HELD' });
  await assert.rejects(checkGhFactoryWrite([...prefix, '-f', `query=${document}`, '-f', 'query=mutation { x }']),
    { code: 'FACTORY_CUSTODY_HELD' });
});

test('metered PR creation resolves the cwd repository and fixes the destination of the write', async t => {
  custodyConfig(t);
  const calls = [];
  const cwd = process.cwd();
  await meteredExecFile(async (command, args, options) => {
    assert.equal(command, 'gh');
    assert.equal(options.cwd, cwd);
    calls.push(args);
    return { stdout: args[0] === 'repo' ? JSON.stringify({ nameWithOwner: 'laceyenterprises/adversarial-review',
      url: 'https://github.com/laceyenterprises/adversarial-review' }) : 'opened' };
  }, 'gh', ['pr', 'create', '--title', 'Fixture'], { cwd });
  assert.deepEqual(calls, [['repo', 'view', '--json', 'nameWithOwner,url'],
    ['pr', 'create', '--title', 'Fixture', '--repo', 'laceyenterprises/adversarial-review']]);
});

test('AMA holds skip orphan and automated recovery before any accounting', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'factory-ama-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let dispatches = 0;
  const result = await resolveMergeAgentCoexistenceForWatcher({ rootDir, repoPath: 'example/pilot', prNumber: 7,
    candidate: { prState: 'open', headSha: 'b'.repeat(40) }, labelNames: [],
    maybeDispatchAmaClosureForImpl: () => {
      assert.equal(++dispatches, 1);
      return { amaEnabled: true, dispatched: false, skipMergeAgent: true, reason: 'factory-custody-held' };
    },
    recoverAmaAutomationImpl: () => assert.fail('custody hold cannot start recovery'),
    recoverOrphanImpl: () => assert.fail('custody hold cannot run the watchdog'),
    logger: { warn: () => assert.fail('custody hold cannot page') },
  });
  assert.equal(result.outcome, 'ama-pending');
  assert.equal(dispatches, 1);
});

test('AMA custody admission defers an eligible closer before launch', async t => {
  const { dir } = custodyConfig(t);
  const previous = process.env.AGENT_OS_DEPLOY_CHECKOUT;
  process.env.AGENT_OS_DEPLOY_CHECKOUT = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_OS_DEPLOY_CHECKOUT;
    else process.env.AGENT_OS_DEPLOY_CHECKOUT = previous;
  });
  const bin = join(dir, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n', { mode: 0o700 });
  const result = await maybeDispatchAmaCloser({
    cfg: { enabled: true },
    dispatchContext: { rootDir: dir, repo: 'example/pilot', prNumber: 7 },
    prMetadata: { prState: 'open', headSha: 'b'.repeat(40), mergeableState: 'CLEAN' },
    execFileImpl: () => assert.fail('custody admission must precede closer launch'),
  });
  assert.equal(result.reason, 'factory-custody-held');
  assert.equal(result.dispatched, false);
  assert.equal(result.skipMergeAgent, true);
});

test('hammer custody holds are raised before recording mutation or running transport', async t => {
  custodyConfig(t);
  await assert.rejects(hammerNetworkCall('git', ['push', 'origin'], undefined, {
    pushDestination: 'file:///unbound',
    beforeFactoryMutation: () => assert.fail('a held write cannot begin a mutation'),
    execFileImpl: () => assert.fail('a held write cannot run git'),
  }), { code: 'FACTORY_CUSTODY_HELD' });
});
