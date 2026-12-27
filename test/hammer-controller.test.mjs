// Offline fixtures must never select an inherited own-launch HCP credential.
for (const key of ['HCP_TOKEN_PATH', 'HCP_TOKEN', 'HCP_BEARER_TOKEN']) delete process.env[key];
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --import=${new URL('./helpers/dispatch-files-preload.mjs', import.meta.url).href}`;
import { installDispatchFileProducerFixture } from './helpers/dispatch-files-fixture.mjs';
installDispatchFileProducerFixture();
import './helpers/dispatch-read-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { assertHammerController, createControllerGroupCensus, controllerLaunchId, controllerLaunchEnvironment, controllerLedgerTarget, groupStillOwned, releaseControllerLease, runHammerController,
  LAUNCH_POLL_MS, LAUNCH_READ_ATTEMPTS, LAUNCH_UNREADABLE_GRACE_MS, launchReadTimeoutMs,
  launchEnvironmentClock, launchEnvironmentReceiptPath, resolveLaunchEnvironment } from '../src/ama/hammer-controller.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { acquireMergeLease, inspectMergeLease, releaseMergeLease, mergeLeaseFilePath } from '../src/ama/merge-lease.mjs';
import { readLaunchRequestStatusFromLedgerAsync } from '../src/session-ledger-read-adapter.mjs';
import { controllerGroupSnapshot, createControllerCensus, nativeControllerIdentity } from '../src/controller-process-census.mjs';
import Database from 'better-sqlite3';

const root = resolve(import.meta.dirname, '..');
// HAMMERLAUNCHREAD-01: environment retries wait synchronously. Offline tests
// advance a fake clock instead of sleeping through the real grace window.
const environmentClock = { at: 0, sleeps: [] };
launchEnvironmentClock.now = () => environmentClock.at;
launchEnvironmentClock.sleep = ms => { environmentClock.sleeps.push(ms); environmentClock.at += ms; };
const fakeEnvironmentClockPreload = `
  import { launchEnvironmentClock } from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
  let at = 0; launchEnvironmentClock.now = () => at; launchEnvironmentClock.sleep = ms => { at += ms; };
`;
// Fast-failing reads start at 0, then after each capped backoff, until the
// grace window is spent: 0, 2, 7, 17, 37, 67, 97 and 120 seconds.
const graceReads = 8;
const head = 'a'.repeat(40);
const READY_MARKER = 'hammer-controller-fixture-ready';
test('controller rejects a malformed ham_read script as a retryable local command error before any command runs', async t => {
  const diagnostics = [];
  t.mock.method(console, 'error', (...args) => diagnostics.push(args.join(' ')));
  const dir = mkdtempSync(join(tmpdir(), 'hammer-command-construction-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'close.sh');
  writeFileSync(script, 'ham_read review-display python3 -c import json; print(json.dumps({}))\n');
  const env = { HAM_RUN_DIR: dir, HAM_ROOT_DIR: root, HAM_HQ_ROOT: dir, HAM_REPO: 'fixture/repo',
    HAM_PR_NUMBER: '42', HAM_REVIEWED_SHA: head, HQ_LAUNCH_REQUEST_ID: 'lrq_synthetic-command' };
  const status = await runHammerController(script, [], { env,
    spawnImpl: () => { assert.fail('malformed script must never execute'); } });
  assert.equal(status, 75);
  assert.match(diagnostics.join('\n'), /hammer-command-error/);
  assert.match(diagnostics.join('\n'), /line 1: syntax error near unexpected token/);
  assert.match(diagnostics.join('\n'), /print\(json\.dumps/);
  const attempt = readAmaAuditEntry(dir, env.HAM_REPO, 42, head).attempts.at(-1);
  assert.equal(attempt.reason, 'hammer-command-error');
  assert.equal(attempt.outcome, 'deferred');
});

async function until(check, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = check();
    if (result) return result;
    await delay(20);
  }
  throw new Error('fixture rendezvous timed out');
}
const launch = status => ({ ok: true, row: { launch_request_id: 'lrq_controller-test', status } });
const publishReady = value => `const fs=require("node:fs"),p=process.env.HAM_RUN_DIR+"/test-ready";
  fs.writeFileSync(p+".tmp",JSON.stringify(${value}));fs.renameSync(p+".tmp",p);`;

function recordEnvironment(dir, value = '1', launchRequestId = 'lrq_controller-test') {
  const path = join(dir, 'dispatch', launchRequestId);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'env-contract.json'), JSON.stringify({
    launchProvenance: { launchRequestId, workerClass: 'hammer' },
    ADVERSARIAL_DISPATCH_READS_ENABLED: value,
  }));
}

function fixture(t, script, { realCensus = false, timeoutMs = 10000, launchGateClock = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ham-controller-'));
  recordEnvironment(dir);
  const env = { ...process.env, HQ_ROOT: dir, HAM_HQ_ROOT: dir, HAM_RUN_DIR: dir, HAM_ROOT_DIR: dir, HAM_REPO: 'fixture/repo',
    HAM_PR_NUMBER: '42', HAM_TARGET_REMEDIATION_SHA: head, HAM_REVIEWED_SHA: head,
    HQ_LAUNCH_REQUEST_ID: 'lrq_controller-test', AGENT_OS_WORKER_LRQ_ID: 'lrq_controller-test' };
  delete env.LAUNCH_REQUEST_ID;
  for (const key of ['HAM_CONTROLLER_RECORD', 'HAM_CONTROLLER_TOKEN', 'HAM_CONTROLLER_PID', 'HAM_CONTROLLER_FD']) delete env[key];
  const bin = join(dir, 'bin'); mkdirSync(bin);
  const ps = join(dir, 'group-probe.mjs');
  writeFileSync(ps, `import {readFileSync} from 'node:fs';
    if(process.argv[2]!=='-o'||process.argv[3]!=='pgid=')process.exit(1);
    console.log(JSON.parse(readFileSync(process.env.HAM_CONTROLLER_RECORD,'utf8')).shellPid);`);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\nexec "$CONTROLLER_FIXTURE_NODE" "$CONTROLLER_FIXTURE_PS" "$@"\n', { mode: 0o755 });
  if (!realCensus) Object.assign(env, { PATH: `${bin}:${env.PATH}`, CONTROLLER_FIXTURE_NODE: process.execPath, CONTROLLER_FIXTURE_PS: ps });
  const launchPath = join(dir, 'launch.json');
  writeFileSync(launchPath, JSON.stringify(launch('running')));
  const leaseHelper = join(dir, 'acquire.mjs');
  writeFileSync(leaseHelper, `
    import { writeFileSync } from 'node:fs';
    import { acquireMergeLease } from ${JSON.stringify(new URL('../src/ama/merge-lease.mjs', import.meta.url).href)};
    const r = acquireMergeLease({rootDir: process.env.HAM_ROOT_DIR, repo:'fixture/repo', base:'main',
      holderPr:42, holderHead:'${head}', holderPid:process.ppid, holderHost:${JSON.stringify(hostname())}});
    if (!r.acquired) process.exit(1);
    const l = r.lease;
    writeFileSync(process.env.HAM_RUN_DIR+'/merge-lease-acquire.json', JSON.stringify({acquired:true,
      key:'fixture/repo::main',holder:42,leaseId:l.leaseId,holderPid:l.holderPid,
      holderHead:l.holderHead,acquiredAt:l.acquiredAt}));
  `);
  const scriptPath = join(dir, 'close.sh');
  writeFileSync(scriptPath, `#!/bin/bash\nset -e\n"${process.execPath}" "${leaseHelper}"\n${script}\n`);
  const driver = join(dir, 'driver.mjs');
  writeFileSync(driver, `
    import {spawn} from 'node:child_process';
    import {readFileSync,writeFileSync,renameSync,readdirSync} from 'node:fs';
    import {runHammerController,createControllerGroupCensus,launchReadBackoffMs,LAUNCH_READ_ATTEMPTS} from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
    let elapsedMs = 0;
    const launchGateClock = ${launchGateClock};
    const launchPollMs = 20, readTimeoutMs = 50;
    const readProbe = () => JSON.parse(readFileSync(${JSON.stringify(launchPath)},'utf8'));
    let staleObserved = false, gateRequested = false, gateAnswered = false;
    let gateFailures = 0, advanceGateBy = 0, terminating = false;
    if (launchGateClock) process.once('SIGTERM', () => { terminating = true; });
    const status = await runHammerController(${JSON.stringify(scriptPath)}, [], {
      pollMs:20, graceMs:150, drainMs:1000, timeoutMs:${timeoutMs}, launchPollMs, gateWaitMs:2000,
      unreadableGraceMs:Number(process.env.FIXTURE_GRACE_MS||300), readTimeoutImpl:()=>readTimeoutMs,
      ...(launchGateClock ? {spawnImpl:(...args)=>{
        const child=spawn(...args);
        let frame='';
        child.stdio[4].on('data', chunk=>{
          if (gateRequested) return;
          frame+=chunk;
          gateRequested=/^launch:[^\\n]+\\n/.test(frame);
        });
        const writeControl = child.stdio[4].write.bind(child.stdio[4]);
        child.stdio[4].write = (frame, ...args) => {
          if (/^(clear|blocked):/.test(frame)) gateAnswered = true;
          return writeControl(frame, ...args);
        };
        return child;
      }} : {}),
      readLaunchImpl:async()=>{
        const probe=readProbe();
        if (launchGateClock && !probe.ok) {
          if (gateRequested && !gateAnswered) {
            if (++gateFailures < LAUNCH_READ_ATTEMPTS) advanceGateBy=launchReadBackoffMs(gateFailures);
          } else if (!staleObserved) {
            staleObserved = true;
            elapsedMs += launchPollMs + readTimeoutMs + 1;
            writeFileSync(${JSON.stringify(join(dir, 'launch-stale'))}, '');
          }
        }
        return probe;
      },
      // Synthetic census tests model elapsed poll intervals. Keep the real
      // I/O yield so signalled children can exit, but exclude scheduler and
      // synchronous filesystem delays from the grace/drain assertions.
      ...(${!realCensus} ? {nowImpl:()=>elapsedMs,delayImpl:async ms=>{
        await new Promise(resolve=>setTimeout(resolve,ms));
        if (!launchGateClock || terminating) elapsedMs+=ms;
        else if (gateRequested && advanceGateBy) {
          elapsedMs+=advanceGateBy;
          advanceGateBy=0;
        } else if (!staleObserved) {
          // Grant one healthy poll, then advance only to admit the injected
          // unreadable poll. Scheduler delays around shell startup and gate
          // admission must not spend the simulated controller budget.
          if (elapsedMs < launchPollMs || !readProbe().ok) elapsedMs+=ms;
        }
      }} : {}),
      // The test owns these exact births. Inject the OS census so this offline
      // regression also runs in workers whose sandbox forbids ps.
      // A real census may carry one extra member while a deferral exists, so
      // a test can make the controller refuse to confirm a validator's drain.
      ...(${realCensus} ? {groupCensusImpl:({env})=>{
        const real=createControllerGroupCensus({env});
        return {...real,snapshot:async pgid=>{
          const members=await real.snapshot(pgid);
          const blocked=readdirSync(process.env.HAM_RUN_DIR).some(name=>name==='phantom-member')
            && readdirSync(process.env.HAM_RUN_DIR).some(name=>/^validation-deferred-/.test(name));
          return members.length&&blocked?[...members,{pid:2147483000,birth:'phantom'}]:members;
        }};
      }} : {}),
      ...(${realCensus} ? {} : {snapshotImpl:pgid=>{
        try {readFileSync(process.env.HAM_RUN_DIR+'/probe-denied');throw Object.assign(new Error('fixture census denied'),{code:'EPERM'})} catch(e) {if(e.code!=='ENOENT')throw e}
        let ready={}; try {ready=JSON.parse(readFileSync(process.env.HAM_RUN_DIR+'/test-ready','utf8'))} catch {}
        return [pgid,ready.pid,ready.ppid].filter(Boolean).filter(pid=>{
          try {
            process.kill(pid,0);
            try {if(readFileSync('/proc/'+pid+'/stat','utf8').match(/\\) Z /))return false} catch {}
            return true;
          } catch(e) {if(e.code==='ESRCH')return false;throw e}
        }).map(pid=>({pid,birth:'fixture-'+pid}));
      }})
    });
    if (launchGateClock) writeFileSync(${JSON.stringify(join(dir, 'gate-clock.json'))},
      JSON.stringify({elapsedMs, gateFailures}));
    writeFileSync(${JSON.stringify(join(dir, 'result.tmp'))},String(status));
    renameSync(${JSON.stringify(join(dir, 'result.tmp'))},${JSON.stringify(join(dir, 'result'))});
    process.exitCode=status;
  `);
  let controller, detached = false;
  t.after(async () => {
    // These are exclusively fixture-owned children, never a host process scan.
    if (controller?.exitCode === null && controller.signalCode === null) {
      const closed = once(controller, 'close'); controller.kill('SIGTERM'); await closed;
    }
    if (detached && readdirSync(dir).some(name => /^controller-.*\.json$/.test(name))
        && !existsSync(join(dir, 'result'))) {
      writeFileSync(launchPath, JSON.stringify(launch('canceled')));
      await until(() => existsSync(join(dir, 'result')));
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, env, driver, launchPath,
    start({ waitForReady = false } = {}) { controller = spawn(process.execPath, [driver], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = ''; controller.stderr.on('data', b => { output += b; });
      const ready = waitForReady ? (async () => {
        const lines = createInterface({ input: controller.stdout });
        try {
          for await (const line of lines) if (line === READY_MARKER) return;
          throw new Error('controller fixture exited before readiness');
        } finally { lines.close(); controller.stdout.resume(); }
      })() : undefined;
      if (!waitForReady) controller.stdout.resume();
      return { child: controller, closed: once(controller, 'close'), output: () => output, ready }; },
    detach() {
      detached = true;
      return spawn(process.execPath, ['-e', `
        const {spawn}=require('node:child_process');
        const c=spawn(process.execPath,[${JSON.stringify(driver)}],{detached:true,stdio:'ignore'}); c.unref();
      `], { env, stdio: 'ignore' });
    },
    cancel(probe = launch('canceled')) {
      writeFileSync(launchPath + '.tmp', JSON.stringify(probe)); renameSync(launchPath + '.tmp', launchPath);
    },
    receipt() {
      const name = readdirSync(dir).find(name => /^controller-.*\.json$/.test(name));
      return name && JSON.parse(readFileSync(join(dir, name), 'utf8'));
    },
  };
}

test('controller registration stores only a positive safe decimal PR number', async t => {
  const cases = [
    ['ordinary PR number', '42', 42],
    ['largest safe PR number', '9007199254740991', 9007199254740991],
    ['decimal that rounds', '9007199254740993', undefined],
    ['decimal that overflows', '9'.repeat(309), undefined],
  ];
  for (const [description, value, expected] of cases) {
    await t.test(description, async t => {
      const f = fixture(t, 'exit 0');
      f.env.HAM_PR_NUMBER = value;
      const controller = f.start();
      assert.deepEqual(await controller.closed, [0, null], controller.output());
      const receipt = f.receipt();
      assert.equal(Object.hasOwn(receipt, 'prNumber'), expected !== undefined);
      assert.equal(receipt.prNumber, expected);
    });
  }
});

for (const outcome of ['canonical-validation-deferred', null]) {
  test(`nonzero controller shell exit reports ${outcome || 'controller-shell-ended without a receipt'}`, async t => {
    const receiptHead = 'b'.repeat(40);
    const receipt = { status: 75, stage: 'local-validation', outcome, postRemediationSha: receiptHead };
    const command = outcome ? `printf '%s\\n' '${JSON.stringify(receipt)}' > "$HAM_RUN_DIR/close-result.json"\n` : '';
    const f = fixture(t, `${command}exit 75`);
    const controller = f.start();
    assert.deepEqual(await controller.closed, [75, null], controller.output());
    const audit = readAmaAuditEntry(f.dir, f.env.HAM_REPO, Number(f.env.HAM_PR_NUMBER), outcome ? receiptHead : head);
    assert.equal(audit.attempts.at(-1).reason, outcome ?? 'controller-shell-ended');
    assert.equal(audit.attempts.at(-1).outcome, 'deferred');
  });
}

for (const verb of ['assert-owner', 'assert-launch', 'resolve-environment']) {
  test(`CLI ${verb} rejects trailing arguments before controller work`, () => {
    for (const args of [['unexpected-arg'], ['']]) {
      const result = spawnSync(process.execPath, [join(root, 'bin/hammer-controller.mjs'), verb, ...args], {
        env: {}, encoding: 'utf8', timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 64);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^usage: hammer-controller\.mjs .+\n$/);
    }
  });
}

test('launch identity refuses missing, conflicting and non-LRQ owners', () => {
  for (const env of [{}, { HQ_LAUNCH_REQUEST_ID: 'wrong' },
    { HQ_LAUNCH_REQUEST_ID: 'lrq_one', AGENT_OS_WORKER_LRQ_ID: 'lrq_other' }]) {
    assert.throws(() => controllerLaunchId(env), /unambiguous/);
  }
});

test('controller database target compatibility shim never selects local state',()=>{
  assert.equal(controllerLedgerTarget({AGENT_OS_SESSION_LEDGER_BACKEND:'postgres',AGENT_OS_SESSION_LEDGER_CANONICAL_DSN:'synthetic'}),undefined);
});

test('PID reuse or unknown group membership never authorizes a signal', () => {
  const known = new Map([[100, 'original']]);
  assert.equal(groupStillOwned([{ pid: 100, birth: 'reused' }], known, false, 100), false);
  assert.equal(groupStillOwned([{ pid: 100, birth: 'reused' }], known, true, 100), false);
  assert.equal(groupStillOwned([{ pid: 200, birth: 'foreign' }], known, false, 100), false);
  assert.equal(groupStillOwned([{ pid: 100, birth: 'original' }, { pid: 101, birth: 'child' }], known, false, 100), true);
  assert.equal(groupStillOwned([{ pid: 101, birth: 'child' }], known, false, 100), true);
  for (const pgid of [undefined, 0, -1, 1, NaN]) {
    assert.equal(groupStillOwned([{ pid: 100, birth: 'original' }], known, true, pgid), false);
  }
});

test('non-Darwin ps census excludes unrelated groups and zombies, and fails closed on unreadable data', () => {
  const source = '100 100 S Sat Oct 24 08:00:00 2026\n101 100 Z Sat Oct 24 08:01:00 2026\n200 200 S Sat Oct 24 08:02:00 2026\n';
  const platform = 'linux';
  const result = controllerGroupSnapshot(100, { platform, execFileSyncImpl: () => source });
  assert.deepEqual(result, [{ pid: 100, birth: 'Sat Oct 24 08:00:00 2026' }]);
  assert.deepEqual(controllerGroupSnapshot('100', { platform, execFileSyncImpl: () => source }), result);
  assert.deepEqual(controllerGroupSnapshot(999, { platform, execFileSyncImpl: () => source }), []);
  for (const pgid of [undefined, 'invalid', '0', '1', '1e2', '9007199254740992']) {
    assert.throws(() => controllerGroupSnapshot(pgid, { platform, execFileSyncImpl: () => source }),
      /invalid controller census identity/);
  }
  for (const text of ['', 'truncated', source + 'malformed']) {
    assert.throws(() => controllerGroupSnapshot(100, { platform, execFileSyncImpl: () => text }), /census/);
  }
  assert.throws(() => controllerGroupSnapshot(100, { platform, execFileSyncImpl() {
    throw Object.assign(new Error('fixture refusal'), { code: 'EPERM' });
  } }), { code: 'EPERM' });
});

test('Darwin census never executes setuid /bin/ps, so a sandbox exec refusal cannot reach it', () => {
  const executed = [];
  const execFileSyncImpl = bin => {
    executed.push(bin);
    throw Object.assign(new Error(`spawnSync ${bin} EPERM`), { code: 'EPERM' });
  };
  // Same synthetic group the ps fixture above describes: a live leader, a
  // zombie child and an unrelated group. The kernel filters the group.
  const members = [{ pid: 100, birth: '1792828800.000000' }];
  const nativeImpl = (verb, pgid) => { assert.deepEqual([verb, pgid], ['group', 100]); return members; };
  assert.deepEqual(controllerGroupSnapshot(100, { platform: 'darwin', execFileSyncImpl, nativeImpl }), members);
  assert.deepEqual(controllerGroupSnapshot('100', { platform: 'darwin', execFileSyncImpl, nativeImpl }), members);
  assert.deepEqual(executed, []);
  const refusal = Object.assign(new Error('controller process census unavailable'), { code: 'EPERM' });
  assert.throws(() => controllerGroupSnapshot(100, { platform: 'darwin', execFileSyncImpl,
    nativeImpl() { throw refusal; } }), refusal);
  assert.deepEqual(executed, []);
});

test('Darwin census forwards the subprocess runner through the default native provider', () => {
  const members = [{ pid: 100, birth: '1792828800.000000' }];
  const executed = [];
  const result = controllerGroupSnapshot(100, { platform: 'darwin', execFileSyncImpl(bin, args, options) {
    executed.push(bin);
    assert.notEqual(bin, '/bin/ps');
    assert.deepEqual(args.slice(0, 2), ['-I', '-B']);
    assert.match(args[2], /controller_process_census\.py$/);
    assert.deepEqual(args.slice(3), ['group', '100']);
    assert.ok(options.timeout >= 3000 && options.timeout <= 41000);
    return JSON.stringify(members);
  } });
  assert.deepEqual(result, members);
  assert.equal(executed.length, 1);
});

test('Darwin native census returns the same members and births as legacy ps parsing for a fake group',
  { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
    const leader = spawn(process.execPath, ['-e', `
      const child=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});
      console.log(child.pid); setInterval(()=>{},1000);`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    t.after(() => { try { process.kill(-leader.pid, 'SIGKILL'); } catch { /* already drained */ } });
    let output = '';
    leader.stdout.on('data', chunk => { output += chunk; });
    const childPid = await until(() => output.endsWith('\n') && Number(output.trim()));
    // Compare results, not the production 2s deadline, on a loaded test host.
    const execFileSyncImpl = (bin, args, options) => execFileSync(bin, args, { ...options, timeout: 10000 });
    const native = controllerGroupSnapshot(leader.pid, { execFileSyncImpl });
    assert.deepEqual(native.map(member => member.pid).sort((a, b) => a - b),
      [leader.pid, childPid].sort((a, b) => a - b), JSON.stringify(native));
    let legacy;
    try { legacy = controllerGroupSnapshot(leader.pid, { platform: 'linux', execFileSyncImpl }); }
    catch (error) {
      if (error.code !== 'EPERM') throw error;
      t.skip('setuid /bin/ps is denied in this sandbox; the native census above still read the group');
      return;
    }
    const byPid = new Map(legacy.map(member => [member.pid, member.birth]));
    assert.deepEqual([...byPid.keys()].sort((a, b) => a - b), native.map(member => member.pid).sort((a, b) => a - b),
      JSON.stringify({ native, legacy }));
    for (const member of native) {
      // ps lstart is the UTC second of the same kernel start time.
      assert.equal(Math.floor(Number(member.birth)) * 1000, Date.parse(`${byPid.get(member.pid)} GMT`),
        JSON.stringify({ native, legacy }));
    }
  });

// Public launch observations ignore local/standby database configuration.
for (const [status, outcome] of [['running', /spawn-reached/], ['succeeded', /refusing controller start/], ['missing', /refusing controller start/]]) {
  test(`controller bootstrap uses SDK launch evidence (${status})`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'controller-sdk-'));
    recordEnvironment(dir);
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    let reads=0;
    await assert.rejects(runHammerController('/does-not-run', [], {
      env: {HQ_ROOT:dir,HAM_RUN_DIR:dir,HAM_ROOT_DIR:dir,HAM_REPO:'example/repo',HAM_PR_NUMBER:'42',HQ_LAUNCH_REQUEST_ID:'lrq_controller-test'},
      readLaunchImpl: args => readLaunchRequestStatusFromLedgerAsync({...args,dispatchSession:{dispatchLookup:async()=>{
        reads++;
        const items=status==='missing'?[]:[{launch_request_id:'lrq_controller-test',status}];
        return {schema_version:1,status:items.length?'found':'not_found',complete:true,roots:items.map(row=>row.launch_request_id),items,retry_edges:[]};
      }}}),delayImpl:async()=>{},spawnImpl:()=>{throw Error('spawn-reached');},
    }),outcome);
    assert.equal(reads,status==='missing'?LAUNCH_READ_ATTEMPTS:1);
  });
}

for (const probe of [launch('canceled'), launch('blocked_needs_decision'), { ok: false }, launch('future-status')]) {
  test(`start refuses non-executable launch ${probe.row?.status || 'unreadable'}`, async t => {
    const f = fixture(t, 'exit 0');
    await assert.rejects(runHammerController('/does-not-run', [], {
      env: f.env,
      readLaunchImpl: async () => probe, delayImpl: async () => {},
    }), /refusing controller start/);
  });
}

for (const value of [undefined, '', '0', 'true', 1, '1']) {
  test(`controller reads recorded activation ${JSON.stringify(value)}, ignoring later exports`, async t => {
    const f = fixture(t, 'exit 0');
    recordEnvironment(f.dir, value);
    // Undefined is a missing field, not the helper's default enabled fixture.
    if (value === undefined) {
      const path = join(f.dir, 'dispatch/lrq_controller-test/env-contract.json');
      writeFileSync(path, JSON.stringify({ launchProvenance: { launchRequestId: 'lrq_controller-test' } }));
    }
    const env = { ...f.env, ADVERSARIAL_DISPATCH_READS_ENABLED: value === '1' ? '0' : '1' };
    let observed;
    await assert.rejects(runHammerController('/does-not-run', [], {
      env, delayImpl: async () => {},
      readLaunchImpl: args => {
        observed = args.env.ADVERSARIAL_DISPATCH_READS_ENABLED;
        if (observed !== '1') return { ok: false, reason: 'dispatch reads disabled' };
        return launch('running');
      },
      spawnImpl: () => { throw Error('spawn-reached'); },
    }), value === '1' ? /spawn-reached/ : /refusing controller start/);
    assert.equal(observed, value === '1' ? '1' : '0');
    assert.equal(env.ADVERSARIAL_DISPATCH_READS_ENABLED, value === '1' ? '0' : '1');
  });
}

for (const otherRoots of [false, true]) {
  test(`controller uses HAM_HQ_ROOT ${otherRoots ? 'ahead of other roots' : 'without other roots'}`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'controller-root-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const launchRequestId = 'lrq_custom';
    recordEnvironment(dir, '1', launchRequestId);
    const env = { HAM_HQ_ROOT: dir, HAM_RUN_DIR: dir, HAM_ROOT_DIR: dir,
      HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: '42', HQ_LAUNCH_REQUEST_ID: launchRequestId,
      ADVERSARIAL_DISPATCH_READS_ENABLED: '0',
      ...(otherRoots ? { HQ_ROOT: join(dir, 'wrong-hq'), AGENT_OS_HQ_ROOT: join(dir, 'wrong-agent-hq') } : {}) };
    await assert.rejects(runHammerController('/does-not-run', [], {
      env,
      readLaunchImpl: args => {
        assert.equal(args.hqRoot, dir);
        assert.equal(args.env.ADVERSARIAL_DISPATCH_READS_ENABLED, '1');
        return { ok: true, row: { launch_request_id: launchRequestId, status: 'running' } };
      },
      spawnImpl: () => { throw Error('spawn-reached'); },
    }), /spawn-reached/);
    assert.equal(env.ADVERSARIAL_DISPATCH_READS_ENABLED, '0');
  });
}

test('controller launch environment defaults to process.env', t => {
  const dir = mkdtempSync(join(tmpdir(), 'controller-default-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  recordEnvironment(dir, '1', 'lrq_default-env');
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { controllerLaunchEnvironment } from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
    console.log(controllerLaunchEnvironment().ADVERSARIAL_DISPATCH_READS_ENABLED);
  `], { encoding: 'utf8', timeout: 10000,
    env: { NODE_OPTIONS: process.env.NODE_OPTIONS, TMPDIR: process.env.TMPDIR,
      ADVERSARIAL_REVIEW_TEST_SANDBOX_ROOT: process.env.ADVERSARIAL_REVIEW_TEST_SANDBOX_ROOT, HQ_ROOT: dir, HQ_LAUNCH_REQUEST_ID: 'lrq_default-env', ADVERSARIAL_DISPATCH_READS_ENABLED: '0' } });
  assert.equal(output.trim(), '1');
});

test('CLOSERLAUNCHENV-01: a transient environment read retries before controller proceeds', async t => {
  const f = fixture(t, 'exit 0');
  let reads = 0, launchReads = 0;
  await assert.rejects(runHammerController('/does-not-run', [], {
    env: f.env,
    readDispatchFilesImpl: (selector, { timeoutMs }) => {
      assert.equal(selector.launch_request_id, 'lrq_controller-test');
      assert.equal(timeoutMs, 77);
      return ++reads === 1 ? { ok: false } : { ok: true, metadata: {
        launchRequestId: 'lrq_controller-test', launchEnvironment: { dispatchReadsEnabled: true },
      } };
    },
    readTimeoutImpl: () => 77,
    snapshotImpl: () => [],
    readLaunchImpl: () => { launchReads++; return launch('running'); },
    spawnImpl: () => { throw Error('spawn-reached'); },
  }), /spawn-reached/);
  assert.equal(reads, 2);
  assert.equal(launchReads, 1);
});

test('CLOSERLAUNCHENV-01: unavailable reads over the grace window record a deferred startup without spawning', async t => {
  const f = fixture(t, 'exit 0');
  const env = { ...f.env, HAM_REVIEWED_SHA: head, HQ_WORKER_RUN_ID: 'wrun_environment-test' };
  let reads = 0;
  await assert.rejects(runHammerController('/does-not-run', [], {
    env, readTimeoutImpl: () => 77,
    readDispatchFilesImpl: () => {
      reads++;
      if (reads === 2) throw Error('synthetic transport exception');
      return { ok: false };
    },
    readLaunchImpl: () => assert.fail('no launch-status read before environment confirmation'),
    spawnImpl: () => assert.fail('no child or merge lease before environment confirmation'),
  }), { phaseOutcome: 'launch-environment-read-unavailable-at-closure' });
  assert.equal(reads, graceReads);
  const audit = readAmaAuditEntry(f.dir, 'fixture/repo', 42, head);
  assert.equal(audit.status, 'deferred');
  assert.equal(audit.attempts.at(-1).reason, 'launch-environment-read-unavailable-at-closure');
  assert.equal(audit.attempts.at(-1).launchRequestId, 'lrq_controller-test');
  assert.equal(existsSync(join(f.dir, 'dispatch', 'lrq_controller-test',
    'hammer-progress', env.HQ_WORKER_RUN_ID, 'terminal-stop.json')), false);
});

test('CLOSERLAUNCHENV-01: readable legacy, malformed and foreign records have distinct outcomes', () => {
  const env = { HQ_LAUNCH_REQUEST_ID: 'lrq_fixture' };
  for (const [metadata, phaseOutcome] of [
    [{ launchRequestId: 'lrq_fixture' }, 'launch-environment-missing-legacy-dispatch'],
    ...[null, {}, { dispatchReadsEnabled: 'true' }, { dispatchReadsEnabled: 1 }].map(launchEnvironment =>
      [{ launchRequestId: 'lrq_fixture', launchEnvironment }, 'controller-launch-environment-malformed']),
    [{ launchRequestId: 'lrq_foreign', launchEnvironment: { dispatchReadsEnabled: true } },
      'controller-launch-environment-identity-unconfirmed'],
  ]) {
    let reads = 0;
    assert.throws(() => controllerLaunchEnvironment(env, {
      readDispatchFilesImpl: () => { reads++; return { ok: true, metadata }; },
    }), { phaseOutcome });
    assert.equal(reads, 1);
  }
  assert.equal(controllerLaunchEnvironment(env, {
    readDispatchFilesImpl: () => ({ ok: true, metadata: {
      launchRequestId: 'lrq_fixture', launchEnvironment: { dispatchReadsEnabled: false },
    } }),
  }).ADVERSARIAL_DISPATCH_READS_ENABLED, '0');
});

test('CLOSERLAUNCHENV-01: environment retry timeouts scale once with simulated load', () => {
  const budgets = [];
  for (const loadAvg1m of [0, 6]) {
    let reads = 0;
    assert.throws(() => controllerLaunchEnvironment({ HQ_LAUNCH_REQUEST_ID: 'lrq_fixture' }, {
      readTimeoutImpl: () => launchReadTimeoutMs({
        loadAvg1m, cpuCount: 2, cpuBusyPercent: 100, enabled: true, maxMultiplier: 6,
      }),
      readDispatchFilesImpl: (_selector, { timeoutMs }) => {
        reads++; budgets.push(timeoutMs); return { ok: false };
      },
    }), { phaseOutcome: 'launch-environment-read-unavailable' });
    assert.equal(reads, graceReads);
  }
  assert.deepEqual(budgets, [...Array(graceReads).fill(30000), ...Array(graceReads).fill(180000)]);
});

test('CLOSERLAUNCHENV-01: CLI preserves named deferred and hard-stop startup audits', t => {
  for (const [kind, reason, status] of [
    ['unavailable', 'launch-environment-read-unavailable-at-closure', 75],
    ['legacy', 'launch-environment-missing-legacy-dispatch', 75],
    ['malformed', 'controller-launch-environment-malformed', 125],
    ['foreign', 'controller-launch-environment-identity-unconfirmed', 125],
  ]) {
    const f = fixture(t, 'exit 0');
    const preload = join(f.dir, 'environment-preload.mjs');
    writeFileSync(preload, `${fakeEnvironmentClockPreload}
      import { dispatchReadTransport } from ${JSON.stringify(new URL('../src/dispatch-read-client.mjs', import.meta.url).href)};
      dispatchReadTransport.observationSync = () => ({});
      dispatchReadTransport.sdk = () => ({readDispatchFiles: () => ({
        available: ${kind !== 'unavailable'}, found: true,
        metadata: {launchRequestId: ${JSON.stringify(kind === 'foreign' ? 'lrq_foreign' : 'lrq_controller-test')},
          ...(${JSON.stringify(kind)} === 'legacy' ? {} : {launchEnvironment: {dispatchReadsEnabled: 'bad'}})}
      })});
    `);
    assert.throws(() => execFileSync(process.execPath, ['--import', preload,
      join(root, 'bin/hammer-controller.mjs'), 'run', '/does-not-run'], {
      env: { ...f.env, HAM_REVIEWED_SHA: head, HQ_WORKER_RUN_ID: 'wrun_environment-test' },
      timeout: 10000, stdio: 'pipe',
    }), error => error.status === status && error.stderr.toString().includes(reason));
    const audit = readAmaAuditEntry(f.dir, 'fixture/repo', 42, head);
    assert.equal(audit.status, status === 75 ? 'deferred' : 'failed-without-merge');
    assert.equal(audit.attempts.at(-1).reason, reason);
    assert.equal(readdirSync(f.dir).some(name => /^controller-.*\.json$/.test(name)), false);
    const terminalPath = join(f.dir, 'dispatch', 'lrq_controller-test',
      'hammer-progress', 'wrun_environment-test', 'terminal-stop.json');
    assert.equal(existsSync(terminalPath), status === 125);
    if (status === 125) {
      const receipt = JSON.parse(readFileSync(terminalPath, 'utf8'));
      assert.equal(receipt.reason, reason);
      assert.equal(receipt.launchRequestId, 'lrq_controller-test');
      assert.equal(receipt.runId, 'wrun_environment-test');
    }
  }
});

const environmentReply = (dispatchReadsEnabled = true, launchRequestId = 'lrq_controller-test') => ({ ok: true,
  metadata: { launchRequestId, launchEnvironment: { dispatchReadsEnabled } } });

test('HAMMERLAUNCHREAD-01: a reader that fails twice then succeeds yields the environment after spaced attempts', () => {
  let clock = 0;
  const readsAt = [], sleeps = [];
  const env = controllerLaunchEnvironment({ HQ_LAUNCH_REQUEST_ID: 'lrq_controller-test' }, {
    nowImpl: () => clock, sleepImpl: ms => { sleeps.push(ms); clock += ms; },
    readTimeoutImpl: () => 77,
    readDispatchFilesImpl: (_selector, { timeoutMs }) => {
      assert.equal(timeoutMs, 77);
      readsAt.push(clock);
      return readsAt.length < 3 ? { ok: false, reason: 'dispatch-files-unavailable' } : environmentReply(true);
    },
  });
  assert.equal(env.ADVERSARIAL_DISPATCH_READS_ENABLED, '1');
  assert.deepEqual(readsAt, [0, 2000, 7000]);
  assert.deepEqual(sleeps, [2000, 5000]);
});

test('HAMMERLAUNCHREAD-01: an always-failing reader refuses only after the grace budget, never widening it', () => {
  for (const readMs of [0, 30_000]) {
    let clock = 0;
    const readsAt = [];
    assert.throws(() => controllerLaunchEnvironment({ HQ_LAUNCH_REQUEST_ID: 'lrq_controller-test' }, {
      nowImpl: () => clock, sleepImpl: ms => { clock += ms; },
      readDispatchFilesImpl: () => { readsAt.push(clock); clock += readMs; return { ok: false }; },
    }), { phaseOutcome: 'launch-environment-read-unavailable' });
    // No read starts after the window; each wait is spaced, and the last is capped by it.
    assert.ok(clock >= LAUNCH_UNREADABLE_GRACE_MS, `refused at ${clock}`);
    assert.ok(readsAt.at(-1) <= LAUNCH_UNREADABLE_GRACE_MS);
    for (let i = 1; i < readsAt.length; i += 1) assert.ok(readsAt[i] - readsAt[i - 1] - readMs >= 2000 || readsAt[i] === LAUNCH_UNREADABLE_GRACE_MS);
    if (readMs === 0) assert.deepEqual(readsAt, [0, 2000, 7000, 17000, 37000, 67000, 97000, 120000]);
  }
});

test('HAMMERLAUNCHREAD-01: an early unavailable read refuses before any remediation step runs, uncharged', t => {
  const f = fixture(t, 'exit 0');
  const preload = join(f.dir, 'environment-preload.mjs');
  writeFileSync(preload, `${fakeEnvironmentClockPreload}
    import { dispatchReadTransport } from ${JSON.stringify(new URL('../src/dispatch-read-client.mjs', import.meta.url).href)};
    dispatchReadTransport.observationSync = () => { throw Object.assign(new Error('synthetic 503'), { status: 503 }); };
  `);
  const remediated = join(f.dir, 'remediation-step-ran');
  const env = { ...f.env, HQ_WORKER_RUN_ID: 'wrun_environment-test', FIXTURE_PRELOAD: preload,
    FIXTURE_HELPER: join(root, 'bin/hammer-controller.mjs'), FIXTURE_REMEDIATED: remediated };
  // The prompt's shape: resolve, stop on nonzero, and only then remediate.
  let status = 0, stderr = '';
  try {
    execFileSync('/bin/bash', ['-c', `"${process.execPath}" --import "$FIXTURE_PRELOAD" "$FIXTURE_HELPER" resolve-environment || exit $?
      : > "$FIXTURE_REMEDIATED"`], { env, timeout: 20000, stdio: 'pipe' });
  } catch (error) { status = error.status; stderr = error.stderr.toString(); }
  assert.equal(status, 75, stderr);
  assert.match(stderr, /launch-environment-read-unavailable/);
  assert.doesNotMatch(stderr, /at-closure/);
  assert.match(stderr, /uncharged deferral, already audited; stop now, with no remediation/);
  assert.equal(existsSync(remediated), false);
  assert.equal(existsSync(launchEnvironmentReceiptPath(f.env)), false);
  const audit = readAmaAuditEntry(f.dir, 'fixture/repo', 42, head);
  assert.equal(audit.status, 'deferred');
  assert.equal(audit.attempts.at(-1).reason, 'launch-environment-read-unavailable');
  assert.equal(existsSync(join(f.dir, 'dispatch', 'lrq_controller-test', 'hammer-progress',
    'wrun_environment-test', 'terminal-stop.json')), false);
});

test('HAMMERLAUNCHREAD-01: the CLI keeps one private receipt and reuses it on rerun', t => {
  const f = fixture(t, 'exit 0');
  const resolveOnce = () => JSON.parse(execFileSync(process.execPath, [join(root, 'bin/hammer-controller.mjs'),
    'resolve-environment'], { env: f.env, encoding: 'utf8', timeout: 10000 }));
  assert.deepEqual(resolveOnce(), { launchEnvironment: 'resolved', source: 'read', dispatchReadsEnabled: true });
  // The adapter record changing later does not change this launch's kept value.
  recordEnvironment(f.dir, '0');
  assert.deepEqual(resolveOnce(), { launchEnvironment: 'resolved', source: 'receipt', dispatchReadsEnabled: true });
  assert.equal(statSync(launchEnvironmentReceiptPath(f.env)).mode & 0o777, 0o600);
});

test('HAMMERLAUNCHREAD-01: the prompt resolves the environment before remediation and the closing controller', () => {
  const prompt = readFileSync(join(root, 'templates/hammer-prompt.md'), 'utf8');
  const bootstrap = readFileSync(join(root, 'templates/hammer-bootstrap.sh'), 'utf8');
  const resolveAt = bootstrap.indexOf('bin/hammer-controller.mjs" resolve-environment');
  assert.ok(resolveAt > bootstrap.indexOf('cat > "$pending/inputs.sh"'));
  assert.ok(resolveAt < bootstrap.indexOf('\nham_read context "'));
  const bootAt = prompt.indexOf('/bin/bash "<<RUN_DIR>>/hammer-bootstrap.sh"');
  assert.ok(bootAt >= 0);
  // HAMCONTROLLERSCRIPT-01: the closing controller starts from the shipped close command.
  for (const later of ['bin/hammer-close.sh" "<<RUN_DIR>>/close-plan.json"', '## Appendix B', '## Mandate', '## Appendix C']) {
    assert.ok(bootAt < prompt.indexOf(later), later);
  }
});

for (const enabled of [true, false]) {
  test(`HAMMERLAUNCHREAD-01: the closure step uses the environment resolved at start and makes no new read (${enabled})`, async t => {
    const f = fixture(t, 'exit 0');
    let reads = 0;
    const early = resolveLaunchEnvironment(f.env, { readDispatchFilesImpl: () => { reads++; return environmentReply(enabled); } });
    assert.equal(early.source, 'read');
    assert.equal(reads, 1);
    const receipt = JSON.parse(readFileSync(launchEnvironmentReceiptPath(f.env), 'utf8'));
    assert.deepEqual({ ...receipt, resolvedAt: undefined },
      { schemaVersion: 1, launchRequestId: 'lrq_controller-test', dispatchReadsEnabled: enabled, resolvedAt: undefined });
    // Rerunning the early step reuses the receipt too.
    assert.equal(resolveLaunchEnvironment(f.env, { readDispatchFilesImpl: () => assert.fail('no second read') }).source, 'receipt');
    let observed;
    await assert.rejects(runHammerController('/does-not-run', [], {
      env: { ...f.env, ADVERSARIAL_DISPATCH_READS_ENABLED: enabled ? '0' : '1' },
      readDispatchFilesImpl: () => assert.fail('the closure step must not read the launch environment again'),
      readLaunchImpl: args => {
        observed = args.env.ADVERSARIAL_DISPATCH_READS_ENABLED;
        return enabled ? launch('running') : { ok: false, reason: 'dispatch reads disabled' };
      },
      delayImpl: async () => {}, spawnImpl: () => { throw Error('spawn-reached'); },
    }), enabled ? /spawn-reached/ : /refusing controller start/);
    assert.equal(observed, enabled ? '1' : '0');
  });
}

test('HAMMERLAUNCHREAD-01: identity, legacy and malformed refusals stay exact for early, kept and closure reads', async t => {
  const f = fixture(t, 'exit 0');
  const path = launchEnvironmentReceiptPath(f.env);
  // A readable refusal is never retried, never kept, and keeps its reason.
  for (const [metadata, phaseOutcome] of [
    [{ launchRequestId: 'lrq_controller-test' }, 'launch-environment-missing-legacy-dispatch'],
    [{ launchRequestId: 'lrq_controller-test', launchEnvironment: { dispatchReadsEnabled: 'true' } }, 'controller-launch-environment-malformed'],
    [{ launchRequestId: 'lrq_foreign', launchEnvironment: { dispatchReadsEnabled: true } }, 'controller-launch-environment-identity-unconfirmed'],
  ]) {
    let reads = 0;
    assert.throws(() => resolveLaunchEnvironment(f.env, { readDispatchFilesImpl: () => { reads++; return { ok: true, metadata }; } }),
      { phaseOutcome });
    assert.equal(reads, 1);
    assert.equal(existsSync(path), false);
  }
  // A kept receipt that is not exact refuses; it is never replaced by a fresh read.
  for (const [content, phaseOutcome] of [
    ['{broken', 'controller-launch-environment-malformed'],
    [JSON.stringify({ schemaVersion: 1, launchRequestId: 'lrq_controller-test', dispatchReadsEnabled: 'true' }), 'controller-launch-environment-malformed'],
    [JSON.stringify({ schemaVersion: 2, launchRequestId: 'lrq_controller-test', dispatchReadsEnabled: true }), 'controller-launch-environment-malformed'],
    [JSON.stringify({ schemaVersion: 1, launchRequestId: 'lrq_foreign', dispatchReadsEnabled: true }), 'controller-launch-environment-identity-unconfirmed'],
  ]) {
    writeFileSync(path, content);
    const noRead = { readDispatchFilesImpl: () => assert.fail('a kept receipt is never re-read') };
    assert.throws(() => resolveLaunchEnvironment(f.env, noRead), { phaseOutcome });
    await assert.rejects(runHammerController('/does-not-run', [], { env: f.env, ...noRead,
      readLaunchImpl: () => assert.fail('no launch-status read after a refused receipt'),
      spawnImpl: () => assert.fail('no child after a refused receipt') }), { phaseOutcome });
  }
  // An unwritable run directory keeps nothing; the closure then reads under the same rules.
  const unwritable = { ...f.env, HAM_RUN_DIR: join(f.dir, 'read-only') };
  mkdirSync(unwritable.HAM_RUN_DIR, { mode: 0o500 });
  assert.equal(resolveLaunchEnvironment(unwritable, { readDispatchFilesImpl: () => environmentReply(true) }).source, 'read-unkept');
  assert.equal(existsSync(launchEnvironmentReceiptPath(unwritable)), false);
  // Without a run directory nothing is read, and it is not a malformed receipt.
  assert.throws(() => resolveLaunchEnvironment({ ...f.env, HAM_RUN_DIR: '' }, {
    readDispatchFilesImpl: () => assert.fail('no read without a run directory') }),
  error => !error.phaseOutcome && /source inputs.sh/.test(error.message));
  // Another launch's receipt in a shared run directory is not this launch's.
  rmSync(path);
  writeFileSync(launchEnvironmentReceiptPath({ ...f.env, HQ_LAUNCH_REQUEST_ID: 'lrq_other', AGENT_OS_WORKER_LRQ_ID: 'lrq_other' }),
    JSON.stringify({ schemaVersion: 1, launchRequestId: 'lrq_other', dispatchReadsEnabled: true }));
  let reads = 0;
  assert.equal(resolveLaunchEnvironment(f.env, { readDispatchFilesImpl: () => { reads++; return environmentReply(false); } })
    .env.ADVERSARIAL_DISPATCH_READS_ENABLED, '0');
  assert.equal(reads, 1);
});

test('HAMMERLAUNCHREAD-01: a closure read without a kept receipt re-reads in the grace window and records a distinct reason', async t => {
  const f = fixture(t, 'exit 0');
  let reads = 0;
  const startedAt = environmentClock.at;
  await assert.rejects(runHammerController('/does-not-run', [], {
    env: f.env, readDispatchFilesImpl: () => { reads++; return { ok: false }; },
    readLaunchImpl: () => assert.fail('no launch-status read'), spawnImpl: () => assert.fail('no child'),
  }), { phaseOutcome: 'launch-environment-read-unavailable-at-closure' });
  assert.equal(reads, graceReads);
  assert.ok(environmentClock.at - startedAt >= LAUNCH_UNREADABLE_GRACE_MS);
  const attempt = readAmaAuditEntry(f.dir, 'fixture/repo', 42, head).attempts.at(-1);
  assert.equal(attempt.reason, 'launch-environment-read-unavailable-at-closure');
  assert.equal(attempt.outcome, 'deferred');
  // A transient failure that recovers inside the window proceeds.
  reads = 0;
  await assert.rejects(runHammerController('/does-not-run', [], {
    env: f.env, readDispatchFilesImpl: () => (++reads < 4 ? { ok: false } : environmentReply(true)),
    readLaunchImpl: () => launch('running'), spawnImpl: () => { throw Error('spawn-reached'); },
  }), /spawn-reached/);
  assert.equal(reads, 4);
});

test('missing, malformed and foreign launch environment refuses before any dispatch read', async t => {
  const f = fixture(t, 'exit 0');
  const path = join(f.dir, 'dispatch/lrq_controller-test/env-contract.json');
  for (const content of [null, '{broken', JSON.stringify({ launchProvenance: { launchRequestId: 'lrq_foreign' }, ADVERSARIAL_DISPATCH_READS_ENABLED: '1' })]) {
    if (content === null) rmSync(path); else writeFileSync(path, content);
    assert.throws(() => controllerLaunchEnvironment(f.env));
    await assert.rejects(runHammerController('/does-not-run', [], {
      env: { ...f.env, ADVERSARIAL_DISPATCH_READS_ENABLED: '1' },
      readLaunchImpl: () => assert.fail('unconfirmed launch must not read dispatch'),
    }));
  }
});

test('normal script preserves real failure and releases only its matching lease', { timeout: 12000 }, async t => {
  const f = fixture(t, 'exit 7');
  const p = f.start();
  assert.equal((await p.closed)[0], 7, `${p.output()} ${JSON.stringify(f.receipt())}`);
  assert.equal(f.receipt().state, 'quiescent');
  assert.equal(f.receipt().leaseCleanup.released, true);
  assert.equal(inspectMergeLease({ rootDir: f.dir, repo: 'fixture/repo', base: 'main' }).holder, null);
});

test('HAMGITTOKEN-01: controller shells inherit the refresh helper without launch tokens', { timeout: 12000 }, async t => {
  const f = fixture(t, `"${process.execPath}" -e '
    const e = process.env;
    require("node:fs").writeFileSync(e.HAM_RUN_DIR + "/git-env.json", JSON.stringify({
      token: e.GH_TOKEN, entitled: e.HAMMER_LACEY_GH_TOKEN,
      helper: e["GIT_CONFIG_VALUE_" + (Number(e.GIT_CONFIG_COUNT) - 1)],
      trace: e.GIT_TRACE_CURL, refresh: e.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND
    }));'`);
  Object.assign(f.env, { GH_TOKEN: 'synthetic-stale', HAMMER_LACEY_GH_TOKEN: 'synthetic-stale',
    HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: 'printf synthetic-fresh', GIT_TRACE_CURL: '1' });
  const p = f.start();
  assert.equal((await p.closed)[0], 0, p.output());
  const observed = JSON.parse(readFileSync(join(f.dir, 'git-env.json'), 'utf8'));
  assert.equal(observed.token, undefined);
  assert.equal(observed.entitled, undefined);
  assert.equal(observed.trace, undefined);
  assert.equal(observed.refresh, 'printf synthetic-fresh');
  assert.match(observed.helper, /hammer-git-credential/);
});

for (const kind of ['terminal', 'unreadable', 'malformed', 'different-launch']) {
  test(`${kind} ownership stops shell, validator and TERM-ignoring test after detach`, { timeout: 15000 }, async t => {
    const f = fixture(t, `
      "${process.execPath}" "${root}/bin/hammer-controller.mjs" assert-owner
      "${process.execPath}" "${root}/bin/hammer-validate.mjs" -- "${process.execPath}" -e '
        process.on("SIGTERM",()=>{});
        ${publishReady('{pid:process.pid,ppid:process.ppid}')}
        setInterval(()=>{},1000);'
      printf forbidden > "$HAM_RUN_DIR/audit"
    `);
    // The harness-like launcher exits, leaving the controller detached from it.
    const launcher = f.detach();
    assert.equal((await once(launcher, 'close'))[0], 0);
    await until(() => {
      if (existsSync(join(f.dir, 'result'))) throw new Error(`early controller exit: ${JSON.stringify(f.receipt())}`);
      return existsSync(join(f.dir, 'test-ready'));
    });
    const receipt = f.receipt();
    assert.equal(receipt.state, 'running');
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    t.after(async () => { const done = once(unrelated, 'close'); unrelated.kill(); await done; });
    const testPid = JSON.parse(readFileSync(join(f.dir, 'test-ready'), 'utf8')).pid;
    assert.ok(testPid > 1);
    if (kind === 'malformed') {
      writeFileSync(f.launchPath + '.tmp', '{');
      renameSync(f.launchPath + '.tmp', f.launchPath);
    } else {
      f.cancel(kind === 'terminal' ? launch('canceled') : kind === 'unreadable' ? { ok: false }
        : { ok: true, row: { launch_request_id: 'lrq_foreign', status: 'running' } });
    }
    await until(() => existsSync(join(f.dir, 'result')));
    assert.equal(readFileSync(join(f.dir, 'result'), 'utf8'), '143');
    assert.equal(f.receipt().reason, ['unreadable', 'malformed'].includes(kind) ? 'launch-unreadable' : 'launch-ended');
    if (kind === 'malformed') assert.equal(f.receipt().launchReadLastError, 'SyntaxError');
    assert.equal(f.receipt().state, 'quiescent');
    assert.equal(f.receipt().killSent, true);
    assert.equal(f.receipt().leaseCleanup.released, true);
    assert.equal(existsSync(join(f.dir, 'audit')), false);
    assert.equal(unrelated.exitCode, null);
    assert.equal(unrelated.signalCode, null);
    // A successful group census excludes only zombies; no live test remains.
    let live = true;
    try { process.kill(testPid, 0); }
    catch (error) { if (error.code === 'ESRCH') live = false; else throw error; }
    if (live && existsSync(`/proc/${testPid}/stat`)) live = !/\) Z /.test(readFileSync(`/proc/${testPid}/stat`, 'utf8'));
    assert.equal(live, false);
  });
}

test('a successor lease stays byte-identical when the canceled controller drains', { timeout: 12000 }, async t => {
  const f = fixture(t, 'printf ready > "$HAM_RUN_DIR/ready"\nsleep 30');
  const p = f.start();
  await until(() => existsSync(join(f.dir, 'ready')));
  const identity = { rootDir: f.dir, repo: 'fixture/repo', base: 'main' };
  const old = inspectMergeLease(identity).holder;
  assert.equal(releaseMergeLease({ ...identity, leaseId: old.leaseId, holderPr: old.holderPr,
    holderHead: old.holderHead, acquiredAt: old.acquiredAt }).released, true);
  assert.equal(acquireMergeLease({ ...identity, holderPr: 99, holderHead: 'b'.repeat(40), holderPid: process.pid }).acquired, true);
  const path = mergeLeaseFilePath(f.dir, identity);
  const before = readFileSync(path, 'utf8');
  f.cancel();
  assert.equal((await p.closed)[0], 143, p.output());
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(f.receipt().leaseCleanup.reason, 'lease-not-owned');
});

test('unconfirmed process drain never even inspects or releases a lease', () => {
  assert.deepEqual(releaseControllerLease({ drained: false, inspectImpl() { throw new Error('must not inspect'); } }),
    { released: false, reason: 'process-drain-unconfirmed' });
});

test('lease cleanup preserves foreign hosts, reused holders, heads and acquisition generations', t => {
  const f = fixture(t, 'exit 0');
  const acquired = { acquired: true, key: 'fixture/repo::main', holder: 42, holderPid: 12345,
    holderHead: head, leaseId: 'ml_fixture', acquiredAt: '2026-10-24T15:00:01Z' };
  writeFileSync(join(f.dir, 'merge-lease-acquire.json'), JSON.stringify(acquired));
  const holder = { holderPr: 42, holderPid: 12345, holderHead: head, leaseId: 'ml_fixture',
    holderHost: hostname(), acquiredAt: acquired.acquiredAt };
  for (const patch of [{ holderPr: 99 }, { holderPid: 23456 }, { holderHead: 'b'.repeat(40) },
    { leaseId: 'ml_successor' }, { holderHost: 'fixture-other-host' }, { acquiredAt: '2026-10-24T15:01:00Z' }]) {
    const result = releaseControllerLease({ env: f.env, shellPid: 12345,
      startedAt: '2026-10-24T15:00:00Z', drained: true,
      inspectImpl: () => ({ holder: { ...holder, ...patch } }),
      releaseImpl() { throw new Error('must not release another holder'); },
    });
    assert.equal(result.reason, 'lease-not-owned');
  }
  assert.equal(releaseControllerLease({ env: f.env, shellPid: 12345,
    startedAt: '2026-10-24T15:02:00Z', drained: true,
    inspectImpl() { throw new Error('stale receipt cannot inspect a holder'); },
  }).reason, 'acquisition-not-owned');
});

test('unregistered and stale-generation shells cannot claim controller ownership', t => {
  const f = fixture(t, 'exit 0');
  assert.throws(() => assertHammerController(f.env));
  const path = join(f.dir, 'stale-controller.json');
  const record = { schemaVersion: 1, state: 'quiescent', token: 'old', controllerPid: process.pid,
    shellPid: process.ppid, launchRequestId: 'lrq_controller-test' };
  writeFileSync(path, JSON.stringify(record));
  const env = { ...f.env, HAM_CONTROLLER_RECORD: path, HAM_CONTROLLER_TOKEN: 'old', HAM_CONTROLLER_PID: String(process.pid) };
  assert.throws(() => assertHammerController(env), /unconfirmed/);
  record.state = 'running'; writeFileSync(path, JSON.stringify(record));
  assert.throws(() => assertHammerController({ ...env, HAM_CONTROLLER_TOKEN: 'different' }), /unconfirmed/);
  assert.throws(() => assertHammerController(env, { readGroupImpl: () => record.shellPid + 1 }), /process group/);
  assert.throws(() => assertHammerController(env, { readGroupImpl: () => null }), { code: 'EOBSERVATION' });
});

test('nested controllers cannot introduce another detached ownership boundary', async () => {
  await assert.rejects(runHammerController('/must-not-run', [], {
    env: { HQ_LAUNCH_REQUEST_ID: 'lrq_controller-test', HAM_CONTROLLER_RECORD: '/outer/record' },
  }), /nested/);
});

test('unreadable process evidence fails before script or lease side effects', async t => {
  const f = fixture(t, 'exit 0');
  const status = await runHammerController('/must-not-execute', [], {
    env: f.env, readLaunchImpl: async () => launch('running'),
    snapshotImpl() { throw Object.assign(new Error('fixture denied census'), { code: 'EPERM' }); },
  });
  assert.equal(status, 125);
  assert.equal(f.receipt().state, 'cleanup-unconfirmed');
  assert.equal(f.receipt().errorCode, 'EPERM');
  assert.equal(existsSync(join(f.dir, 'merge-lease-acquire.json')), false);
});

test('lost process census stops the direct child but retains the owned lease and unknown drain', { timeout: 12000 }, async t => {
  const f = fixture(t, `exec "${process.execPath}" -e '
    process.on("SIGTERM",()=>{});
    console.log(${JSON.stringify(READY_MARKER)});
    setInterval(()=>{},1000);'`);
  const p = f.start({ waitForReady: true });
  await p.ready;
  writeFileSync(join(f.dir, 'probe-denied'), 'denied');
  assert.equal((await p.closed)[0], 125, p.output());
  const receipt = f.receipt();
  assert.equal(receipt.state, 'cleanup-unconfirmed');
  assert.equal(receipt.directTermSent, true);
  assert.equal(receipt.directKillSent, true);
  assert.equal(receipt.leaseCleanup.reason, 'process-drain-unconfirmed');
  assert.ok(inspectMergeLease({ rootDir: f.dir, repo: 'fixture/repo', base: 'main' }).holder);
});

test('a refused child kill is not a failed spawn and never proves quiescence', async t => {
  const f = fixture(t, 'exit 0');
  const child = Object.assign(new EventEmitter(), {
    pid: 4242, stdin: new PassThrough(), stdio: [null, null, null, null, new PassThrough()],
    kill() {
      setImmediate(() => this.emit('error', Object.assign(new Error('fixture kill refused'), { code: 'EPERM' })));
      return false;
    },
    unref() {},
  });
  let reads = 0;
  const status = await runHammerController('/fixture', [], {
    env: f.env, pollMs: 5, graceMs: 30, drainMs: 30, launchPollMs: 5,
    readLaunchImpl: async () => launch(++reads === 1 ? 'running' : 'canceled'),
    snapshotImpl: () => [{ pid: 4242, birth: 'fixture-birth' }], spawnImpl: () => child,
    signalGroupImpl(pid) {
      assert.equal(pid, -4242);
      throw Object.assign(new Error('fixture group signal refused'), { code: 'EPERM' });
    },
  });
  assert.equal(status, 125);
  assert.equal(f.receipt().state, 'cleanup-unconfirmed');
  assert.equal(f.receipt().signalError, 'EPERM');
  assert.equal(f.receipt().drained, false);
  assert.equal(f.receipt().leaseCleanup.reason, 'process-drain-unconfirmed');
});

for (const exitCode of [0, 7]) {
  for (const exitDuringCensus of [false, true]) {
    test(`empty census ${exitDuringCensus ? 'during awaited census' : 'before shell exit event'} preserves status ${exitCode}`, async t => {
      const f = fixture(t, 'exit 0');
      let exited = false, snapshots = 0;
      const child = Object.assign(new EventEmitter(), {
        pid: 4242, stdin: new PassThrough(), stdio: [null, null, null, null, new PassThrough()],
        kill() { throw new Error('empty census cannot authorize a signal'); },
        unref() {},
      });
      const status = await runHammerController('/fixture', [], {
        env: f.env, pollMs: 5, timeoutMs: 1000,
        readLaunchImpl: async () => launch('running'), spawnImpl: () => child,
        async snapshotImpl() {
          if (++snapshots === 1) return [{ pid: 4242, birth: 'fixture-birth' }];
          if (snapshots === 2) {
            if (exitDuringCensus) {
              await new Promise(resolve => setImmediate(resolve));
              exited = true;
              child.emit('exit', exitCode);
            } else {
              setImmediate(() => { exited = true; child.emit('exit', exitCode); });
            }
          }
          return [];
        },
        signalGroupImpl() { throw new Error('empty census cannot authorize a group signal'); },
        releaseImpl({ drained }) {
          assert.equal(exited, true);
          assert.equal(drained, true);
          return { released: false, reason: 'no-acquisition-receipt' };
        },
      });
      assert.equal(status, exitCode);
      assert.equal(f.receipt().reason, 'shell-exited');
      assert.equal(f.receipt().drained, true);
    });
  }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`controller ${signal} cancellation drains its shell and fences lease cleanup`, { timeout: 12000 }, async t => {
    const f = fixture(t, 'printf ready > "$HAM_RUN_DIR/ready"\nsleep 30');
    const p = f.start();
    await until(() => existsSync(join(f.dir, 'ready')));
    p.child.kill(signal);
    assert.equal((await p.closed)[0], 143, p.output());
    assert.equal(f.receipt().reason, `signal:${signal}`);
    assert.equal(f.receipt().state, 'quiescent');
    assert.equal(f.receipt().leaseCleanup.released, true);
  });
}

test('validator timeout cancels the whole registered round without an audit', { timeout: 12000 }, async t => {
  const f = fixture(t, `
    "${process.execPath}" --input-type=module -e '
      import {runBounded} from "${root}/src/ama/bounded-command.mjs";
      process.exitCode=await runBounded(process.execPath,["-e","setInterval(()=>{},1000)"],
        {timeoutMs:200,idleMs:100,graceMs:50});'
    printf forbidden > "$HAM_RUN_DIR/audit"
  `);
  const p = f.start();
  assert.equal((await p.closed)[0], 143, p.output());
  assert.equal(f.receipt().reason, 'validation-stopped');
  assert.equal(f.receipt().state, 'quiescent');
  assert.equal(f.receipt().leaseCleanup.released, true);
  assert.equal(existsSync(join(f.dir, 'audit')), false);
});

async function checkCanonicalStops(t, modes) {
  const results = [];
  // Exercise each real census separately so fixture load does not consume
  // another controller's validation budget before its check has started.
  for (const mode of modes) {
    // Leave time for both Python processes to start on a busy runner. The
    // fixture's six-second sleep still exceeds the inner check's deadline.
    const checkTimeout = mode === 'inner' ? 3 : 8;
    const f = fixture(t, `
      cd "$HAM_RUN_DIR/checkout"
      export HAM_CLOSE_VALIDATION_HEAD="$(git rev-parse HEAD)" HAM_CLOSE_VALIDATION_RECEIPT="$HAM_RUN_DIR/validation.json"
      export HAM_CLOSE_VALIDATION_REMOTE_HEAD="$HAM_CLOSE_VALIDATION_HEAD"
      export HAM_LOCAL_VALIDATION_CI_DEDUP=0 TMPDIR="$HAM_RUN_DIR/scratch"
      export FIXTURE_CHECK_TIMEOUT=${checkTimeout}
      "${process.execPath}" --import "$HAM_RUN_DIR/load.mjs" "${root}/bin/hammer-validate.mjs" --canonical --nominal-timeout ${mode === 'outer' ? 3 : 10} -- check.py
      printf forbidden > "$HAM_RUN_DIR/audit"
    `, { realCensus: true, timeoutMs: 12000 });
    const checkout = join(f.dir, 'checkout');
    const ready = join(f.dir, 'check-ready');
    const validationPath = join(f.dir, 'validation.json');
    const readReceipt = () => JSON.parse(readFileSync(validationPath, 'utf8'));
    const readLog = row => row?.diagnostics?.[0]?.path && readFileSync(row.diagnostics[0].path, 'utf8');
    mkdirSync(join(checkout, 'scripts/ci-mirror'), { recursive: true });
    mkdirSync(join(f.dir, 'scratch'));
    const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
    git('init', '-q');
    writeFileSync(join(f.dir, 'load.mjs'), "import os from 'node:os'; os.loadavg = () => [0, 0, 0];\n");
    writeFileSync(join(checkout, 'scripts/ci-mirror/run-ci-mirror.py'),
      readFileSync(join(root, 'test/fixtures/ci-mirror-budget.py')));
    writeFileSync(join(checkout, 'check.py'), `
import json, os, signal, subprocess, sys, time
from pathlib import Path
if sys.argv[1] == "fail":
    os.write(1, b"failure-start\\n" + b"x" * 100000 + b"\\nfailure-end\\n")
    sys.exit(7)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child_ready = Path(os.environ["HAM_RUN_DIR"]) / "descendant-ready"
child = subprocess.Popen([sys.executable, "-c",
    "import signal,sys,time; from pathlib import Path; "
    "signal.signal(signal.SIGTERM, signal.SIG_IGN); Path(sys.argv[1]).touch(); time.sleep(6)",
    str(child_ready)],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
while not child_ready.exists() and child.poll() is None:
    time.sleep(0.01)
assert child_ready.exists()
os.write(2, b"unfinished-diagnostic\\n")
path = Path(os.environ["HAM_RUN_DIR"]) / "check-ready"
temporary = path.with_suffix(".tmp")
temporary.write_text(json.dumps({"pid": os.getpid(), "pgid": os.getpgrp(), "child": child.pid}))
temporary.replace(path)
time.sleep(6)
child.wait()
`);
    git('add', 'scripts/ci-mirror/run-ci-mirror.py', 'check.py');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-verify', '-qm', 'Synthetic validation head');
    const checkoutHead = git('rev-parse', 'HEAD');
    const handoffPath = join(f.dir, `validation-deferred-${checkoutHead}.json`);
    const p = f.start();
    const check = await until(() => existsSync(ready) && JSON.parse(readFileSync(ready, 'utf8')), 7000);
    if (mode === 'cancel') {
      await until(() => readLog(readReceipt().checks[1]) === 'unfinished-diagnostic\n', 7000);
      f.cancel();
    }
    const [status] = await p.closed;
    if (mode === 'cancel') {
      assert.equal(existsSync(handoffPath), false, 'operator cancellation retains its own outcome');
    } else {
      const bytes = readFileSync(handoffPath, 'utf8');
      const { coverageComplete, cleanCheckout, cleanup, failure, ...handoff } = JSON.parse(bytes);
      assert.deepEqual(handoff, { schemaVersion: 1, head: checkoutHead, outcome: 'deferred',
        validation: 'unknown', reason: mode === 'inner' ? 'child-check-timeout' : 'absolute-timeout',
        status: 124, publishable: false, ciAuthoritative: false, requiredContexts: [], localFailureObserved: true,
        localValidationReceipt: validationPath, cleanupOwner: 'controller',
        controllerRecord: `controller-${f.receipt().token}.json` });
      assert.equal(failure.liveHead, checkoutHead);
      // The supervisor registration below records teardown if the validator was interrupted.
      if (coverageComplete !== undefined || cleanup !== undefined) {
        assert.equal(coverageComplete, false);
        assert.equal(cleanCheckout, true);
        // A check deadline is confirmed by the controller, which leaves the validator
        // to record a finished cleanup; the other stops end the round.
        assert.equal(cleanup, mode === 'inner' ? 'finished' : 'controller-owned');
      }
      if (mode === 'inner') {
        const retry = spawnSync(process.execPath, [join(root, 'bin/hammer-validate.mjs'), '--canonical', '--', 'check.py'],
          { cwd: checkout, env: { ...process.env, HAM_RUN_DIR: f.dir }, encoding: 'utf8', timeout: 3000 });
        assert.ifError(retry.error);
        assert.equal(retry.status, 1, retry.stderr);
        assert.doesNotMatch(retry.stderr, /run-bounded: started/);
        assert.equal(JSON.parse(readFileSync(handoffPath, 'utf8')).localFailureObserved, true);
      }
    }
    const owner = f.receipt();
    const validation = readReceipt();
    const [failed, unfinished] = validation.checks;
    const outcome = {
      mode, status, reason: owner.reason, drained: owner.drained, killed: owner.killSent,
      released: owner.leaseCleanup.released, checks: validation.checks, output: p.output(),
      attached: check.pgid === owner.shellPid,
      survivors: controllerGroupSnapshot(check.pgid).filter(member => [check.pid, check.child].includes(member.pid)),
      failureLog: readLog(failed) === `failure-start\n${'x'.repeat(100000)}\nfailure-end\n`,
      unfinishedLog: readLog(unfinished) === 'unfinished-diagnostic\n',
      logsOutsideScratch: validation.checks.every(row => row.diagnostics?.every(log =>
        dirname(log.path) === f.dir && (statSync(log.path).mode & 0o777) === 0o600)),
      audit: existsSync(join(f.dir, 'audit')),
    };
    // Even the unpatched fixture's escaped processes have a finite lifetime.
    if (outcome.survivors.length) await until(() => controllerGroupSnapshot(check.pgid).length === 0, 8000);
    results.push(outcome);
  }
  // A mirror check deadline does not end the round: the validator survives, records
  // the failure and exits 1 for the close shell. The other stops are group cleanup.
  const bad = results.filter(result => result.status !== (result.mode === 'inner' ? 1 : 143)
    || result.reason !== (result.mode === 'cancel' ? 'launch-ended'
      : result.mode === 'inner' ? 'shell-exited' : 'validation-stopped')
    || !result.drained || result.killed !== (result.mode !== 'inner') || !result.released
    || !result.attached || result.survivors.length || !result.failureLog || !result.unfinishedLog
    || !result.logsOutsideScratch || result.checks[0]?.result !== 'fail'
    || result.checks[0]?.diagnostics?.[0]?.exitStatus !== 7
    || (result.mode === 'inner' && result.checks[1]?.localReason !== 'check-timeout') || result.audit);
  assert.equal(bad.length, 0, JSON.stringify(bad));
}

// A mirror check that exits on its own deadline has already ended. The validator
// asks the controller to confirm the drain, and keeps running to record the
// result, rather than asking it to end the round (which also ended the validator).
async function checkChildTimeoutDrain(t, mode) {
  const f = fixture(t, `
    cd "$HAM_RUN_DIR/checkout"
    export HAM_CLOSE_VALIDATION_HEAD="$(git rev-parse HEAD)" HAM_CLOSE_VALIDATION_RECEIPT="$HAM_RUN_DIR/validation.json"
    export HAM_CLOSE_VALIDATION_REMOTE_HEAD="$HAM_CLOSE_VALIDATION_HEAD"
    export HAM_LOCAL_VALIDATION_CI_DEDUP=0 TMPDIR="$HAM_RUN_DIR/scratch"
    export FIXTURE_CHECK_TIMEOUT=${mode === 'external-sigterm' ? 8 : 1}
    status=0
    "${process.execPath}" --import "$HAM_RUN_DIR/load.mjs" "${root}/bin/hammer-validate.mjs" --canonical --nominal-timeout 10 -- check.py &
    printf '%s' "$!" > "$HAM_RUN_DIR/validator-pid"
    wait "$!" || status=$?
    printf '%s' "$status" > "$HAM_RUN_DIR/validator-status"
    # A failed validator can return before the controller signals the shell.
    # Only a successful validator lets the close path continue.
    [ "$status" -eq 0 ] || exit "$status"
    printf survived > "$HAM_RUN_DIR/survived"
  `, { realCensus: true, timeoutMs: 12000 });
  const checkout = join(f.dir, 'checkout');
  mkdirSync(join(checkout, 'scripts/ci-mirror'), { recursive: true });
  mkdirSync(join(f.dir, 'scratch'));
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q');
  writeFileSync(join(f.dir, 'load.mjs'), "import os from 'node:os'; os.loadavg = () => [0, 0, 0];\n");
  // The first synthetic check passes (or fails for the local-failure mode); the second hangs.
  writeFileSync(join(checkout, 'scripts/ci-mirror/run-ci-mirror.py'),
    readFileSync(join(root, 'test/fixtures/ci-mirror-budget.py'), 'utf8')
      .replace('check.py fail', `check.py ${mode === 'local-failure' ? 'fail' : 'ok'}`));
  writeFileSync(join(checkout, 'check.py'), `
import json, os, signal, subprocess, sys, time
from pathlib import Path
if sys.argv[1] == "ok":
    print("synthetic pass")
    sys.exit(0)
if sys.argv[1] == "fail":
    print("synthetic failure")
    sys.exit(7)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child = subprocess.Popen([sys.executable, "-c",
    "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(6)"],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
path = Path(os.environ["HAM_RUN_DIR"]) / "check-ready"
temporary = path.with_suffix(".tmp")
temporary.write_text(json.dumps({"pid": os.getpid(), "pgid": os.getpgrp(), "child": child.pid}))
temporary.replace(path)
time.sleep(6)
child.wait()
`);
  git('add', 'scripts/ci-mirror/run-ci-mirror.py', 'check.py');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--no-verify', '-qm', 'Synthetic validation head');
  const checkoutHead = git('rev-parse', 'HEAD');
  if (mode === 'unconfirmed') writeFileSync(join(f.dir, 'phantom-member'), '');
  const p = f.start();
  const check = await until(() => existsSync(join(f.dir, 'check-ready'))
    && JSON.parse(readFileSync(join(f.dir, 'check-ready'), 'utf8')), 9000);
  // Only the validator is signalled; the controller and the mirror are left alone.
  if (mode === 'external-sigterm') process.kill(Number(readFileSync(join(f.dir, 'validator-pid'), 'utf8')), 'SIGTERM');
  const [status] = await p.closed;
  const owner = f.receipt();
  const deferredPath = join(f.dir, `validation-deferred-${checkoutHead}.json`);
  const deferral = existsSync(deferredPath) ? JSON.parse(readFileSync(deferredPath, 'utf8')) : null;
  const survivors = controllerGroupSnapshot(check.pgid).filter(member => [check.pid, check.child].includes(member.pid));
  if (survivors.length) await until(() => controllerGroupSnapshot(check.pgid).length === 0, 8000);
  return { f, status, owner, deferral, survivors, output: p.output(), checkoutHead,
    survived: existsSync(join(f.dir, 'survived')),
    validatorStatus: existsSync(join(f.dir, 'validator-status')) ? readFileSync(join(f.dir, 'validator-status'), 'utf8') : null };
}

test('child-check timeout with a confirmed drain and a clean head publishes from the surviving validator',
  { timeout: 30000 }, async t => {
    const r = await checkChildTimeoutDrain(t, 'confirmed');
    assert.equal(r.status, 0, r.output);
    assert.equal(r.survived, true, 'successful validation lets the close shell continue');
    assert.equal(r.validatorStatus, '0', r.output);
    assert.equal(r.owner.reason, 'shell-exited');
    assert.equal(r.owner.killSent, false, 'no group cleanup was requested of the controller');
    assert.equal(r.owner.drained, true);
    assert.deepEqual(r.survivors, []);
    assert.equal(r.deferral.reason, 'child-check-timeout');
    assert.equal(r.deferral.cleanup, 'finished');
    assert.equal(r.deferral.cleanCheckout, true);
    assert.equal(r.deferral.localFailureObserved, false);
    assert.equal(r.deferral.publishable, true);
    assert.match(r.output, /candidate can publish|wait for exact-head GitHub checks/);
  });

test('child-check timeout whose drain the controller cannot confirm stays deferred', { timeout: 30000 }, async t => {
  const r = await checkChildTimeoutDrain(t, 'unconfirmed');
  assert.equal(r.status, 143, r.output);
  assert.equal(r.survived, false, 'the controller ended the round');
  assert.equal(r.owner.reason, 'validation-descendants-or-probe-unconfirmed');
  assert.equal(r.deferral.reason, 'child-check-timeout');
  assert.equal(r.deferral.publishable, false);
  assert.equal(r.deferral.ciAuthoritative, false);
  assert.notEqual(r.deferral.cleanup, 'finished');
  assert.deepEqual(r.survivors, []);
});

test('child-check timeout after a local failure stays blocked even with a confirmed drain', { timeout: 30000 }, async t => {
  const r = await checkChildTimeoutDrain(t, 'local-failure');
  assert.equal(r.validatorStatus, '1', r.output);
  assert.equal(r.deferral.localFailureObserved, true);
  assert.equal(r.deferral.publishable, false);
  assert.equal(r.deferral.ciAuthoritative, false);
});

test('an external SIGTERM to the validator still ends the round and records no publishable deferral',
  { timeout: 30000 }, async t => {
    const r = await checkChildTimeoutDrain(t, 'external-sigterm');
    assert.equal(r.status, 143, r.output);
    assert.equal(r.survived, false, r.output);
    assert.equal(r.owner.reason, 'validation-stopped');
    assert.notEqual(r.deferral?.publishable, true);
    assert.deepEqual(r.survivors, []);
  });

// Allow for process startup and teardown across multiple sequential controller
// rounds even when other test workers are active. The individual stop budgets
// and the assertions on the controller reason and descendant drain still apply.
test('sequential canonical budget stops retain check evidence and drain the registered group', { timeout: 60000 },
  t => checkCanonicalStops(t, ['outer', 'outer', 'outer']));
test('mirror check deadline and launch-status cancellation retain check evidence and drain the registered group',
  { timeout: 40000 }, t => checkCanonicalStops(t, ['inner', 'cancel']));

test('standalone canonical diagnostics are bounded and a recorded check failure stays red', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-output-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = join(dir, 'scripts/ci-mirror');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(dir, 'fixture_pkg'));
  writeFileSync(join(dir, 'fixture_pkg/__init__.py'), '');
  writeFileSync(join(scripts, 'run-ci-mirror.py'), readFileSync(join(root, 'test/fixtures/ci-mirror-budget.py')));
  const prefix = "ModuleNotFoundError: No module named 'fixture_pkg'\n";
  writeFileSync(join(dir, 'check.py'), `
import sys
if sys.argv[1] == "fail":
    sys.stdout.write(${JSON.stringify(prefix)} + "x" * 5 * 1024 * 1024)
    sys.exit(7)
print("passing diagnostic")
`);
  const env = { ...process.env, TMPDIR: dir, HAM_RUN_DIR: dir, HAM_HQ_ROOT: dir };
  for (const key of ['HAM_CLOSE_VALIDATION_RECEIPT', 'HAM_CONTROLLER_RECORD', 'HQ_WORKER_RUN_ID']) delete env[key];
  const result = spawnSync(process.execPath, [join(root, 'bin/hammer-validate.mjs'), '--canonical', '--', 'check.py'],
    { env, cwd: dir, encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  const evidencePath = result.stderr.match(/(?:CI mirror|local validation) evidence: (.+)/)?.[1];
  assert.ok(evidencePath, result.stderr);
  const validation = JSON.parse(readFileSync(evidencePath, 'utf8'));
  assert.equal(validation.status, 42);
  const [failed, passed] = validation.checks;
  assert.equal(failed.result, 'fail');
  const [log] = failed.diagnostics;
  assert.equal(log.exitStatus, 7);
  assert.equal(log.truncated, true);
  assert.equal(log.limitBytes, 4 * 1024 * 1024);
  assert.equal(readFileSync(log.path, 'utf8'), prefix + 'x'.repeat(log.limitBytes - prefix.length));
  assert.equal(passed.result, 'pass');
  assert.equal(passed.diagnostics, undefined);
  assert.deepEqual(readdirSync(dir).filter(name => /^ham-validation-/.test(name)),
    [dirname(evidencePath).slice(dir.length + 1)]);
});

for (const callerReceipt of [false, true]) {
  test(`own-package import failure stays red with per-check receipts (${callerReceipt ? 'closer' : 'standalone'})`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-import-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const scripts = join(dir, 'scripts/ci-mirror');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(join(dir, 'fixture_pkg'));
    writeFileSync(join(dir, 'fixture_pkg/__init__.py'), '');
    writeFileSync(join(scripts, 'run-ci-mirror.py'),
      readFileSync(join(root, 'test/fixtures/ci-mirror-budget.py'), 'utf8')
        .replace('        Check("budget check", "exec python3 check.py wait"),\n', ''));
    writeFileSync(join(dir, 'check.py'),
      `raise ModuleNotFoundError("No module named 'fixture_pkg'")\n`);
    const env = { ...process.env, TMPDIR: dir, HAM_RUN_DIR: dir, HAM_HQ_ROOT: dir,
      HAM_LOCAL_VALIDATION_CI_DEDUP: '0' };
    for (const key of ['HAM_CLOSE_VALIDATION_RECEIPT', 'HAM_CONTROLLER_RECORD', 'HQ_WORKER_RUN_ID']) delete env[key];
    if (callerReceipt) env.HAM_CLOSE_VALIDATION_RECEIPT = join(dir, 'validation.json');
    const result = spawnSync(process.execPath, [join(root, 'bin/hammer-validate.mjs'), '--canonical', '--', 'check.py'],
      { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.doesNotMatch(result.stderr, /local-battery-skipped-github-required-gate-authoritative/);
    const path = env.HAM_CLOSE_VALIDATION_RECEIPT || result.stderr.match(/CI mirror evidence: (.+)/)?.[1];
    assert.ok(path, result.stderr);
    const validation = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(validation.status, 42);
    assert.equal(validation.checks.length, 1);
    assert.equal(validation.checks[0].result, 'fail');
    assert.match(readFileSync(validation.checks[0].diagnostics[0].path, 'utf8'),
      /ModuleNotFoundError: No module named 'fixture_pkg'/);
  });
}

test('two successful validators confirm descendant drain and allow exact-head continuation', { timeout: 12000 }, async t => {
  const f = fixture(t, `
    for round in 1 2; do
      "${process.execPath}" "${root}/bin/hammer-validate.mjs" -- "${process.execPath}" -e '
        ${publishReady('{pid:process.pid,ppid:process.ppid}')} '
    done
    printf validated > "$HAM_RUN_DIR/audit"
  `);
  const p = f.start();
  assert.equal((await p.closed)[0], 0, `${p.output()} ${JSON.stringify(f.receipt())}`);
  assert.equal(readFileSync(join(f.dir, 'audit'), 'utf8'), 'validated');
  assert.equal(f.receipt().state, 'quiescent');
  assert.equal(f.receipt().leaseCleanup.released, true);
});

test('a successful test leader cannot hide a background descendant from validation', { timeout: 12000 }, async t => {
  const f = fixture(t, `
    "${process.execPath}" "${root}/bin/hammer-validate.mjs" -- "${process.execPath}" -e '
      const {spawn}=require("node:child_process");
      const child=spawn(process.execPath,["-e","process.on(\\"SIGTERM\\",()=>{}); console.log(\\"ready\\"); setInterval(()=>{},1000)"],{stdio:["ignore","pipe","ignore"]});
      child.stdout.once("data",()=>{
        ${publishReady('{pid:child.pid,ppid:process.ppid}')}
        child.unref(); child.stdout.destroy();
      });'
    printf forbidden > "$HAM_RUN_DIR/audit"
  `);
  const p = f.start();
  assert.equal((await p.closed)[0], 143, p.output());
  assert.equal(f.receipt().reason, 'validation-descendants-or-probe-unconfirmed');
  assert.equal(f.receipt().state, 'quiescent');
  assert.equal(f.receipt().killSent, true);
  assert.equal(existsSync(join(f.dir, 'audit')), false);
});

// These fixtures exercise the actual provider inside the inherited worker
// boundary. Only canonical launch reads are replaced with private local rows.
for (const exitCode of [0, 7]) {
  test(`real census admits assert-owner and preserves script exit ${exitCode}`, { timeout: 15000 }, async t => {
    const f = fixture(t, `"${process.execPath}" "${root}/bin/hammer-controller.mjs" assert-owner
      printf ready > "$HAM_RUN_DIR/ready"
      exit ${exitCode}`, { realCensus: true });
    const p = f.start();
    assert.equal((await p.closed)[0], exitCode, `${p.output()} ${JSON.stringify(f.receipt())}`);
    assert.equal(existsSync(join(f.dir, 'ready')), true);
    assert.equal(f.receipt().state, 'quiescent');
    assert.equal(f.receipt().drained, true);
    assert.equal(f.receipt().leaseCleanup.released, true);
    assert.deepEqual(controllerGroupSnapshot(f.receipt().shellPid), []);
  });
}

test('real census drains all matching descendants after leader exit and preserves unrelated group', { timeout: 15000 }, async t => {
  const f = fixture(t, `"${process.execPath}" -e '
    const {spawn}=require("node:child_process");
    const child=spawn(process.execPath,["-e", "process.on(\\"SIGTERM\\",()=>{});setInterval(()=>{},1000)"],{stdio:"ignore"});
    child.unref();
    process.on("SIGTERM",()=>{});
    ${publishReady('{pid:process.pid,ppid:process.ppid,child:child.pid}')}
    setInterval(()=>{},1000);' &
    wait`, { realCensus: true });
  const p = f.start();
  await until(() => existsSync(join(f.dir, 'test-ready')));
  const ready = JSON.parse(readFileSync(join(f.dir, 'test-ready'), 'utf8'));
  await until(() => controllerGroupSnapshot(f.receipt().shellPid).some(m => m.pid === ready.child));
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
  t.after(async () => { const done = once(unrelated, 'close'); unrelated.kill(); await done; });
  // Let the controller witness births before the group leader exits on TERM.
  await delay(100);
  f.cancel();
  assert.equal((await p.closed)[0], 143, `${p.output()} ${JSON.stringify(f.receipt())}`);
  assert.equal(f.receipt().killSent, true);
  assert.equal(f.receipt().drained, true);
  assert.equal(f.receipt().leaseCleanup.released, true);
  assert.deepEqual(controllerGroupSnapshot(f.receipt().shellPid), []);
  assert.equal(unrelated.exitCode, null);
  assert.equal(unrelated.signalCode, null);
});


test('missing native execution capability refuses readiness before any lease or script',
  { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const f = fixture(t, 'printf forbidden > "$HAM_RUN_DIR/audit"', { realCensus: true });
    f.env.HQ_PYTHON3 = join(f.dir, 'missing-python');
    const p = f.start();
    assert.equal((await p.closed)[0], 125);
    assert.match(p.output(), /refused before readiness: controller process census unavailable: kern\.proc\.pgrp sysctl census helper .* failed \(ENOENT\); it executes no setuid binary and needs no operator process-introspection change/);
    assert.equal(f.receipt().errorCode, 'ENOENT');
    assert.equal(f.receipt().state, 'cleanup-unconfirmed');
    assert.equal(f.receipt().drained, false);
    assert.equal(existsSync(join(f.dir, 'merge-lease-acquire.json')), false);
    assert.equal(existsSync(join(f.dir, 'audit')), false);
  });

// HAMCTLPOLL-01: a fake clock drives the controller loop; the fake shell
// leaves only after the scenario says so, or on the controller's TERM.
function simulate(t, { reads, onTick = () => {}, env = {}, ...options }) {
  const f = fixture(t, 'exit 0');
  const simulatedEnv = { ...f.env, ...env };
  for (const key of Object.keys(simulatedEnv)) if (simulatedEnv[key] === undefined) delete simulatedEnv[key];
  let clock = 0, exited = false;
  const answers = [], readCalls = [], signals = [];
  const control = new Duplex({ read() {}, write(chunk, _encoding, done) { answers.push(String(chunk)); done(); } });
  const child = Object.assign(new EventEmitter(), {
    pid: 4242, stdin: new PassThrough(), stdio: [null, null, null, null, control],
    kill() { return true; }, unref() {},
  });
  const sim = { answers, readCalls, signals, control, clock: () => clock,
    exit(code, signal = null) {
      if (exited) return;
      exited = true; child.emit('exit', code, signal);
    } };
  const run = runHammerController('/fixture', [], {
    env: simulatedEnv, timeoutMs: 3_600_000, readTimeoutImpl: () => 30_000, nowImpl: () => clock,
    delayImpl: ms => { clock += ms; onTick(sim); return new Promise(resolve => setImmediate(resolve)); },
    readLaunchImpl: async args => { readCalls.push({ ...args, at: clock }); return reads(readCalls.length, sim, args); },
    spawnImpl: () => child,
    snapshotImpl: () => (exited ? [] : [{ pid: 4242, birth: 'fixture-birth' }]),
    signalGroupImpl(pid, signal) {
      assert.equal(pid, -4242);
      signals.push({ signal, at: clock });
      setImmediate(() => sim.exit(null, signal));
    },
    releaseImpl: () => ({ released: false, reason: 'no-acquisition-receipt' }),
    ...options,
  });
  return { ...sim, done: run.then(status => ({ status, receipt: f.receipt() })) };
}
const unreadable = () => ({ ok: false, reason: 'fixture-read-timeout' });

// A synthetic serve-mode census helper whose answers come from `members`.
function censusHelpers(members) {
  const spawned = [], requests = [];
  const spawnImpl = () => {
    const helper = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      exitCode: null, signalCode: null, kill(signal) { this.signalCode = signal; return true; }, unref() {} });
    helper.stdin.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        requests.push(line);
        helper.stdout.write(`${JSON.stringify({ ok: members() })}\n`);
      }
    });
    spawned.push(helper);
    return helper;
  };
  const groupCensusImpl = ({ env }) => createControllerGroupCensus({ platform: 'darwin', env,
    createCensusImpl: options => createControllerCensus({ ...options, spawnImpl }) });
  return { spawned, requests, groupCensusImpl };
}

test('QCP-08: a round starts one census helper instead of one child per tick, with the same decisions', async t => {
  const ticks = 8;
  const round = async census => {
    let finished = false, reads = 0;
    const members = () => (finished ? [] : [{ pid: 4242, birth: '100.000001' }]);
    const sim = simulate(t, { reads: () => launch('running'), snapshotImpl: undefined, ...census(members),
      onTick: s => { if (++reads >= ticks && !finished) { finished = true; s.exit(0); } } });
    const { status, receipt } = await sim.done;
    return { status, reason: receipt.reason, state: receipt.state, drained: receipt.drained, signals: sim.signals };
  };
  // Before: the one-shot census starts a helper child for every tick.
  const legacy = [];
  const before = await round(members => ({ snapshotImpl: pgid => controllerGroupSnapshot(pgid, { platform: 'darwin',
    nativeImpl: (verb, pid) => nativeControllerIdentity(verb, pid, { execFileSyncImpl(bin, args) {
      legacy.push(args.slice(-2)); return JSON.stringify(members());
    } }) }) }));
  // After: one helper serves the round; it still answers one fresh read per tick.
  let helpers;
  const after = await round(members => { helpers = censusHelpers(members); return { groupCensusImpl: helpers.groupCensusImpl }; });
  assert.deepEqual(after, before);
  assert.deepEqual(before, { status: 0, reason: 'shell-exited', state: 'quiescent', drained: true, signals: [] });
  assert.ok(legacy.length > ticks, `one census per tick: ${legacy.length}`);
  assert.deepEqual(legacy, Array(legacy.length).fill(['group', '4242']));
  assert.equal(helpers.spawned.length, 1);
  assert.deepEqual(helpers.requests, Array(legacy.length).fill('group 4242'));
  // The round closed its helper; nothing outlives the controller.
  assert.equal(helpers.spawned[0].signalCode, 'SIGKILL');
});

test('QCP-08: a census refused mid-round never authorizes a group signal', async t => {
  let calls = 0;
  const census = { snapshot: async pgid => {
    assert.equal(pgid, 4242);
    if (++calls <= 2) return [{ pid: 4242, birth: '100.000001' }];
    throw Object.assign(new Error('fixture census refused'), { code: 'EPERM' });
  }, closed: false, close() { this.closed = true; } };
  const sim = simulate(t, { reads: () => launch('running'), snapshotImpl: undefined, groupCensusImpl: () => census });
  const { status, receipt } = await sim.done;
  assert.equal(status, 125);
  assert.deepEqual(sim.signals, []);
  assert.equal(receipt.reason, 'process-probe-unreadable');
  assert.equal(receipt.probeError, 'EPERM');
  assert.equal(receipt.directTermSent, true);
  assert.equal(receipt.directKillSent, true);
  assert.equal(receipt.state, 'cleanup-unconfirmed');
  assert.equal(census.closed, true);
});

test('CENSUSEIO-01: merge gate and validation survive transient unreadable census', async t => {
  const token = '22222222-2222-4222-8222-222222222222';
  const shell = { pid: 4242, birth: '100.000001' };
  const validator = { pid: 999, birth: '100.000002' };
  let calls = 0, sim;
  sim = simulate(t, { reads: () => launch('running'), snapshotImpl: async () => {
    calls++;
    if (calls === 1) return [shell];
    if (calls === 2) {
      sim.control.push(`complete:999:${token}\n`);
      await new Promise(resolve => setImmediate(resolve));
      return [shell, validator];
    }
    if (calls === 3 || calls === 5) throw Object.assign(new Error('synthetic EIO'),
      { code: 'EIO', censusAttempts: 15, censusElapsedMs: 2000 });
    if (calls === 4) return [shell, validator];
    if (calls === 6) return [shell];
    return [];
  }, onTick(state) {
    if (calls === 4) state.control.push(`launch:4242:${token}\n`);
    if (calls === 6) state.exit(0);
  } });
  const { status, receipt } = await sim.done;
  assert.equal(status, 0);
  assert.deepEqual(sim.signals, []);
  assert.equal(sim.answers.filter(answer => answer === `clear:${token}\n`).length, 2);
  assert.equal(receipt.reason, 'shell-exited');
  assert.equal(receipt.censusFailure.lastErrno, 'EIO');
});

for (const windowMs of [500, 10_000]) {
  test(`CENSUSEIO-01: census exhaustion bounds retry by ${windowMs}ms and three requests`, async t => {
    let calls = 0;
    const sim = simulate(t, { reads: () => launch('running'), censusRetryWindowMs: windowMs,
      snapshotImpl: () => {
        if (++calls === 1) return [{ pid: 4242, birth: '100.000001' }];
        throw Object.assign(new Error('synthetic EIO'), { code: 'EIO', censusAttempts: 15 });
      } });
    const { receipt, status } = await sim.done;
    assert.equal(status, 125);
    assert.deepEqual(sim.signals, []);
    assert.equal(receipt.reasonDetail.lastErrno, 'EIO');
    assert.equal(receipt.reasonDetail.requests, windowMs === 500 ? 2 : 3);
    assert.equal(receipt.reasonDetail.attempts, receipt.reasonDetail.requests * 15);
    assert.equal(receipt.reasonDetail.elapsedMs, windowMs === 500 ? 1000 : 2000);
    assert.equal(receipt.directTermSent, true);
    assert.equal(receipt.directKillSent, true);
    assert.equal(receipt.state, 'cleanup-unconfirmed');
  });
}

test('QCP-08: a validator request that lands during a census is judged by the next census', async t => {
  const token = '22222222-2222-4222-8222-222222222222';
  let calls = 0, sim;
  const shell = { pid: 4242, birth: '100.000001' }, validator = { pid: 999, birth: '100.000002' };
  const descendant = { pid: 1000, birth: '100.000003' };
  sim = simulate(t, { reads: () => launch('running'), snapshotImpl: async () => {
    calls += 1;
    if (sim?.signals.length) return [];
    if (calls === 3) {
      // The descendant forks after this census began; the request arrives before it answers.
      sim.control.push(`complete:999:${token}\n`);
      await new Promise(resolve => setImmediate(resolve));
      return [shell, validator];
    }
    return calls > 3 ? [shell, validator, descendant] : [shell];
  } });
  const { receipt } = await sim.done;
  assert.deepEqual(sim.answers, [`blocked:${token}\n`]);
  assert.equal(receipt.reason, 'validation-descendants-or-probe-unconfirmed');
});

const gateToken = '11111111-1111-4111-8111-111111111111';
const gateRequest = `launch:123:${gateToken}\n`;
const gateReplies = sim => sim.answers.filter(answer => !answer.startsWith('wait:'));

for (const [backend, canonical] of [
  ['postgres', undefined], ['postgres', ''], ['postgres', 'postgres://runtime.example/ledger'],
  ['sqlite', 'postgres://runtime.example/ledger'], [undefined, 'postgres://runtime.example/ledger'],
]) {
  test(`controller startup and polling respect backend=${backend} and canonical=${Boolean(canonical)}`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-controller-ledger-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const sqlite = join(dir, 'ledger.db');
    const db = new Database(sqlite);
    t.after(() => db.close());
    db.exec(`CREATE TABLE launch_requests (launch_request_id TEXT, status TEXT, updated_at TEXT, terminal_at TEXT, failure_class TEXT);
      INSERT INTO launch_requests VALUES ('lrq_controller-test', 'running', NULL, NULL, NULL)`);
    const sim = simulate(t, {
      env: { AGENT_OS_CONFIG_PATH: '/dev/null', AGENT_OS_SESSION_LEDGER_BACKEND: backend,
        AGENT_OS_SESSION_LEDGER_POSTGRES_RUNTIME: undefined,
        AGENT_OS_SESSION_LEDGER_TARGET: backend === 'postgres' ? 'postgres://override.example/ledger' : undefined,
        AGENT_OS_SESSION_LEDGER_DB_PATH: backend === 'postgres' ? undefined : sqlite,
        SESSION_LEDGER_DB_PATH: undefined, AGENT_OS_SESSION_LEDGER_DSN: 'postgres://test.example/ledger',
        AGENT_OS_SESSION_LEDGER_CANONICAL_DSN: canonical },
      reads: async (n, _sim, args) => {
        if (n > 1) db.exec("UPDATE launch_requests SET status = 'canceled'");
        return readLaunchRequestStatusFromLedgerAsync({ ...args, dispatchSession: {dispatchLookup:async()=>{
          const row=launch(n===1?'running':'canceled').row;
          return {schema_version:1,status:'found',complete:true,roots:[row.launch_request_id],items:[row],retry_edges:[]};
        }} });
      },
    });
    const { status, receipt } = await sim.done;
    assert.equal(status, 143);
    assert.equal(receipt.reason, 'launch-ended');
    assert.ok(sim.readCalls.length >= 2);
    for (const read of sim.readCalls) {
      assert.equal(read.ledgerTarget, undefined);
      assert.equal(read.env.AGENT_OS_SESSION_LEDGER_DSN, 'postgres://test.example/ledger');
    }
    assert.equal(receipt.launchReadSource, 'app-sdk');
    for (const secret of ['runtime.example', 'test.example', 'override.example', sqlite]) {
      assert.ok(!JSON.stringify(receipt).includes(secret), 'registration must not retain connection details');
    }
  });
}

test('one failed launch read mid-run does not stop the round', async t => {
  const sim = simulate(t, { reads: n => (n === 3 ? unreadable() : launch('running')),
    onTick: s => { if (s.clock() >= 45_000) s.exit(0); } });
  const { status, receipt } = await sim.done;
  assert.equal(status, 0);
  assert.equal(receipt.reason, 'shell-exited');
  assert.deepEqual(sim.signals, []);
  assert.equal(receipt.launchReadFailures, 1);
  assert.equal(receipt.launchReadLastError, 'fixture-read-timeout');
  assert.ok(Number.isFinite(Date.parse(receipt.launchReadFirstFailureAt)));
});

test('a poll delayed beyond the grace window does not make a readable launch unreadable', async t => {
  const pollMs = LAUNCH_UNREADABLE_GRACE_MS + 1000;
  const sim = simulate(t, {
    pollMs,
    reads: () => launch('running'),
    onTick: s => { if (s.clock() >= 2 * pollMs) s.exit(0); },
  });
  const { status, receipt } = await sim.done;
  assert.equal(status, 0);
  assert.equal(receipt.reason, 'shell-exited');
  assert.equal(receipt.launchReadFailures, 0);
  assert.ok(sim.readCalls.length >= 2, 'a periodic read starts before its result is available');
  assert.deepEqual(sim.signals, []);
});

test('validator stop after a delayed poll cancels the registered round as validation-stopped', async t => {
  const sim = simulate(t, {
    pollMs: LAUNCH_UNREADABLE_GRACE_MS + 1000,
    reads: (n, s) => {
      // Queue the validator cancellation behind the resumed poll. The launch
      // remains readable throughout; elapsed scheduler time is not read failure.
      if (n === 2) setImmediate(() => s.control.push('stop\n'));
      return launch('running');
    },
  });
  const { status, receipt } = await sim.done;
  assert.equal(status, 143);
  assert.equal(receipt.reason, 'validation-stopped');
  assert.equal(receipt.state, 'quiescent');
  assert.equal(receipt.launchReadFailures, 0);
  assert.equal(sim.signals[0].signal, 'SIGTERM');
});

test('failed launch reads sustained past the grace window stop the round as unreadable', async t => {
  const sim = simulate(t, { reads: n => {
    if (n === 1) return launch('running');
    throw Object.assign(new Error('fixture read timeout'), { code: 'ETIMEDOUT' });
  } });
  const { status, receipt } = await sim.done;
  assert.equal(status, 143);
  assert.equal(receipt.reason, 'launch-unreadable');
  assert.equal(sim.signals[0].signal, 'SIGTERM');
  // No stop before the window, and none long after it.
  assert.ok(sim.signals[0].at >= LAUNCH_UNREADABLE_GRACE_MS, JSON.stringify(sim.signals));
  assert.ok(sim.signals[0].at <= LAUNCH_UNREADABLE_GRACE_MS + 2000, JSON.stringify(sim.signals));
  assert.ok(receipt.launchReadFailures >= 10 && receipt.launchReadFailures <= 12, String(receipt.launchReadFailures));
  assert.equal(receipt.launchReadLastError, 'ETIMEDOUT');
});

for (const status of ['canceled', 'blocked_needs_decision']) {
  test(`a readable ${status} launch stops the round at once`, async t => {
    const sim = simulate(t, { reads: n => launch(n === 3 ? status : 'running') });
    const result = await sim.done;
    assert.equal(result.status, 143);
    assert.equal(result.receipt.reason, 'launch-ended');
    assert.equal(sim.readCalls.length, 3);
    // The third read is due 20s in; the stop lands on the next pass.
    assert.ok(sim.signals[0].at <= 2 * LAUNCH_POLL_MS + 1000, JSON.stringify(sim.signals));
    assert.equal(result.receipt.launchReadFailures, 0);
  });
}

test('the launch read runs every 10 seconds, about 6 times a minute, never while one is in flight', async t => {
  let inFlight = 0, overlapped = false;
  const sim = simulate(t, {
    reads: async () => {
      if (++inFlight > 1) overlapped = true;
      await new Promise(resolve => setImmediate(resolve));
      inFlight -= 1;
      return launch('running');
    },
    onTick: s => { if (s.clock() >= 60_000) s.exit(0); },
  });
  assert.equal((await sim.done).status, 0);
  // The start read plus one every 10s; a 1s cadence would make about 60.
  assert.ok(sim.readCalls.length >= 6 && sim.readCalls.length <= 7, String(sim.readCalls.length));
  assert.deepEqual(sim.readCalls.slice(1, 6).map(read => read.at), [10_000, 20_000, 30_000, 40_000, 50_000]);
  assert.equal(overlapped, false);
});

test('each launch read uses the load-aware ledger timeout with a matching abort signal', async t => {
  const sim = simulate(t, { readTimeoutImpl: undefined, reads: () => launch('running'),
    onTick: s => { if (s.clock() >= 15_000) s.exit(0); } });
  assert.equal((await sim.done).status, 0);
  for (const read of sim.readCalls) {
    // The adapter's 30s nominal psql timeout, scaled up under load and never capped at 2s.
    assert.ok(read.timeoutMs >= 30_000, String(read.timeoutMs));
    assert.ok(read.signal instanceof AbortSignal);
  }
  // Abandoned reads cannot hold a finished controller open.
  assert.equal(sim.readCalls.at(-1).signal.aborted, true);
  const scaled = simulate(t, { readTimeoutImpl: () => 95_000, reads: () => launch('running'),
    onTick: s => { if (s.clock() >= 5_000) s.exit(0); } });
  assert.equal((await scaled.done).status, 0);
  assert.equal(scaled.readCalls[0].timeoutMs, 95_000);
});

test('start retries one failed launch read, then runs on a good one', async t => {
  const sim = simulate(t, { reads: n => (n === 1 ? unreadable() : launch('running')),
    onTick: s => { if (s.clock() >= 5_000) s.exit(0); } });
  const { status, receipt } = await sim.done;
  assert.equal(status, 0);
  assert.deepEqual(sim.readCalls.slice(0, 2).map(read => read.at), [0, 2000]);
  assert.equal(receipt.launchReadFailures, 1);
});

test('start refuses a terminal read at once and an unreadable launch after three reads', async t => {
  const { env } = fixture(t, 'exit 0');
  for (const [probe, expected] of [[launch('canceled'), 1], [unreadable(), 3]]) {
    let reads = 0;
    await assert.rejects(runHammerController('/does-not-run', [], { env, delayImpl: async () => {},
      readLaunchImpl: async () => { reads += 1; return probe; } }), /refusing controller start/);
    assert.equal(reads, expected);
  }
});

for (const [kind, gateRead, answer, reason] of [
  ['permitted', () => launch('running'), 'clear\n', 'shell-exited'],
  ['terminal', () => launch('canceled'), 'blocked\n', 'launch-ended'],
  ['unreadable', unreadable, 'blocked\n', 'shell-exited'],
]) {
  test(`a lease or merge step with a stale read takes a fresh read first: ${kind}`, async t => {
    let gateAt, readsAtGate;
    const sim = simulate(t, {
      // Periodic reads fail, so the newest permitted read (t=0) goes stale.
      reads: n => (n === 1 ? launch('running') : gateAt === undefined ? unreadable() : gateRead()),
      onTick: s => {
        if (gateAt === undefined && s.clock() >= 50_000) {
          gateAt = s.clock(); readsAtGate = s.readCalls.length;
          s.control.push(gateRequest);
        }
        // Failed gate reads are spaced 2 s then 5 s apart (HAMMERLAUNCHREAD-01).
        if (gateAt !== undefined && s.clock() >= gateAt + 20_000) s.exit(0);
      },
    });
    const { receipt } = await sim.done;
    assert.equal(gateReplies(sim)[0], answer.trim() + ':' + gateToken + '\n');
    assert.ok(sim.readCalls.length > readsAtGate, 'the step took a fresh read');
    assert.equal(receipt.reason, reason);
    // An unreadable gate blocks only the step; the grace window alone ends a round.
    if (kind === 'unreadable') assert.deepEqual(sim.signals, []);
  });
}

test('a lease or merge step with a fresh permitted read clears without another read', async t => {
  let readsAtGate, readsAtAnswer;
  const sim = simulate(t, {
    reads: () => launch('running'),
    onTick: s => {
      if (s.clock() === 3_000) { readsAtGate = s.readCalls.length; s.control.push(gateRequest); }
      if (readsAtAnswer === undefined && s.answers.length) readsAtAnswer = s.readCalls.length;
      if (s.clock() >= 8_000) s.exit(0);
    },
  });
  assert.equal((await sim.done).status, 0);
  assert.deepEqual(gateReplies(sim), [`clear:${gateToken}\n`]);
  assert.equal(readsAtAnswer, readsAtGate);
});

for (const readMs of [30_000, 90_000, 180_000]) {
  test(`a gate allows all three ${readMs}ms reads, including beyond the round grace`, async t => {
    let gateAt, pendingRead, attempts = 0;
    const sim = simulate(t, {
      readTimeoutImpl: () => readMs,
      reads: (n, s) => {
        if (n === 1) return launch('running');
        if (gateAt === undefined) return unreadable();
        if (gateReplies(s).length) return unreadable(); // Subsequent periodic read is outside the gate.
        attempts += 1;
        return new Promise(resolve => { pendingRead = { resolve, at: s.clock() + readMs, attempt: attempts }; });
      },
      onTick: s => {
        if (gateAt === undefined && s.clock() >= readMs + 20_000) {
          gateAt = s.clock(); s.control.push(gateRequest);
        }
        if (pendingRead && s.clock() >= pendingRead.at) {
          pendingRead.resolve(pendingRead.attempt === 3 ? launch('running') : unreadable());
          pendingRead = undefined;
        }
        if (gateReplies(s).length) s.exit(0);
      },
    });
    const result = await sim.done;
    assert.equal(result.status, 0);
    assert.equal(attempts, 3);
    assert.deepEqual(gateReplies(sim), [`clear:${gateToken}\n`]);
    assert.deepEqual(sim.signals, []);
    const advertised = Number(sim.answers[0].trim().split(':')[2]);
    assert.ok(advertised >= 3 * readMs + 10_000);
    assert.ok(sim.clock() >= gateAt + 3 * readMs);
  });
}

test('a read already in flight at the gate deadline resolves before a blocked reply', async t => {
  let gateAt, resolveRead, resolvedAt;
  const sim = simulate(t, {
    reads: n => {
      if (n === 1) return launch('running');
      if (gateAt === undefined) return unreadable();
      return new Promise(resolve => { resolveRead = resolve; });
    },
    onTick: s => {
      if (gateAt === undefined && s.clock() >= 50_000) {
        gateAt = s.clock(); s.control.push(gateRequest);
      }
      if (resolveRead && s.clock() >= gateAt + 100_000) {
        assert.deepEqual(gateReplies(s), [], 'no premature answer at the gate deadline');
        resolvedAt = s.clock(); resolveRead(unreadable()); resolveRead = undefined;
      }
      if (gateReplies(s).length) s.exit(0);
    },
  });
  await sim.done;
  assert.ok(resolvedAt >= gateAt + 100_000);
  assert.deepEqual(gateReplies(sim), [`blocked:${gateToken}\n`]);
});

test('an unreadable gate exhausts three load-scaled reads and then the round grace stops it', async t => {
  let gateAt, pendingRead, attempts = 0;
  const sim = simulate(t, {
    readTimeoutImpl: () => 90_000,
    reads: (n, s) => {
      if (n === 1) return launch('running');
      if (gateAt === undefined) return unreadable();
      if (gateReplies(s).length) return unreadable();
      attempts += 1;
      return new Promise(resolve => { pendingRead = { resolve, at: s.clock() + 90_000 }; });
    },
    onTick: s => {
      if (gateAt === undefined && s.clock() >= 110_000) { gateAt = s.clock(); s.control.push(gateRequest); }
      if (pendingRead && s.clock() >= pendingRead.at) { pendingRead.resolve(unreadable()); pendingRead = undefined; }
    },
  });
  const result = await sim.done;
  assert.equal(result.receipt.reason, 'launch-unreadable');
  assert.equal(attempts, 3);
  assert.deepEqual(gateReplies(sim), [`blocked:${gateToken}\n`]);
  assert.ok(sim.signals[0].at >= gateAt + 270_000);
});

test('HAMMERLAUNCHREAD-01: failed lease or merge gate reads are spaced, and still all three fit', async t => {
  let gateAt;
  const gateReadsAt = [];
  const sim = simulate(t, {
    reads: (n, s) => {
      if (n === 1) return launch('running');
      if (gateAt === undefined || gateReplies(s).length) return unreadable();
      gateReadsAt.push(s.clock());
      return unreadable();
    },
    onTick: s => {
      if (gateAt === undefined && s.clock() >= 50_000) { gateAt = s.clock(); s.control.push(gateRequest); }
      if (gateReplies(s).length) s.exit(0);
    },
  });
  await sim.done;
  assert.equal(gateReadsAt.length, LAUNCH_READ_ATTEMPTS);
  assert.ok(gateReadsAt[1] - gateReadsAt[0] >= 2000, JSON.stringify(gateReadsAt));
  assert.ok(gateReadsAt[2] - gateReadsAt[1] >= 5000, JSON.stringify(gateReadsAt));
  assert.deepEqual(gateReplies(sim), [`blocked:${gateToken}\n`]);
  const advertised = Number(sim.answers[0].trim().split(':')[2]);
  assert.ok(advertised >= LAUNCH_READ_ATTEMPTS * 30_000 + 7000 + 10_000);
});

for (const verb of ['complete', 'launch']) {
  test(`${verb} handshake discards stale replies and parses fragmented correlated frames`, { timeout: 5000 }, async t => {
    const helper = spawn(process.execPath, ['--input-type=module', '-e', `
      import { confirmControllerLaunch, confirmControllerValidation } from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
      process.exitCode = await ${verb === 'launch' ? 'confirmControllerLaunch' : 'confirmControllerValidation'}() ? 0 : 1;
    `], { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe'] });
    t.after(() => helper.kill());
    const closed = once(helper, 'close');
    let input = '';
    helper.stdio[4].on('data', chunk => {
      input += chunk;
      if (!input.includes('\n')) return;
      const [requestVerb, pid, token] = input.trim().split(':');
      assert.equal(requestVerb, verb);
      assert.equal(Number(pid), helper.pid);
      assert.match(token, /^[a-f0-9-]{36}$/);
      // Both stale negatives and stale positives must be ignored, even when
      // coalesced with a partial reply for this caller.
      helper.stdio[4].write(`blocked:${gateToken}\nclear:${gateToken}\nclear:${token.slice(0, 10)}`);
      setImmediate(() => helper.stdio[4].end(`${token.slice(10)}\n`));
    });
    assert.equal((await closed)[0], 0);
  });
}

test('a stale clear cannot override a correlated blocked handshake', { timeout: 5000 }, async t => {
  const helper = spawn(process.execPath, ['--input-type=module', '-e', `
    import { confirmControllerLaunch } from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
    process.exitCode = await confirmControllerLaunch() ? 1 : 0;
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe'] });
  t.after(() => helper.kill());
  const closed = once(helper, 'close');
  let input = '';
  helper.stdio[4].on('data', chunk => {
    input += chunk;
    if (!input.includes('\n')) return;
    const token = input.trim().split(':')[2];
    helper.stdio[4].end(`clear:${gateToken}\nwait:${token}:1000\nblocked:${token}\n`);
  });
  assert.equal((await closed)[0], 0);
});

test('a launch handshake adopts the controller advertised socket timeout', { timeout: 5000 }, async t => {
  const helper = spawn(process.execPath, ['--input-type=module', '-e', `
    import { confirmControllerLaunch } from ${JSON.stringify(new URL('../src/ama/hammer-controller.mjs', import.meta.url).href)};
    process.exitCode = await confirmControllerLaunch() ? 1 : 0;
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe'] });
  t.after(() => helper.kill());
  const closed = once(helper, 'close');
  let input = '';
  helper.stdio[4].on('data', chunk => {
    input += chunk;
    if (!input.includes('\n')) return;
    const token = input.trim().split(':')[2];
    // Keep the socket open: only adoption of this budget can end the wait.
    helper.stdio[4].write(`wait:${token}:20\n`);
  });
  assert.equal((await closed)[0], 0);
});

test('real shell: assert-launch clears on a fresh read and blocks a stale unreadable launch without ending the round',
  { timeout: 20000 }, async t => {
    const gate = `printf ready > "$HAM_RUN_DIR/ready"
      while [ ! -e "$HAM_RUN_DIR/go" ]; do sleep 0.05; done
      if "${process.execPath}" "${root}/bin/hammer-controller.mjs" assert-launch; then
        printf cleared > "$HAM_RUN_DIR/audit"
      else printf blocked > "$HAM_RUN_DIR/audit"; fi`;
    const clear = fixture(t, gate, { launchGateClock: true });
    // This case tests a fresh read, not startup deadline expiry. Match the
    // unreadable-read sibling's grace on loaded full-suite CI workers.
    clear.env.FIXTURE_GRACE_MS = '60000';
    writeFileSync(join(clear.dir, 'go'), 'go');
    const p = clear.start();
    assert.equal((await p.closed)[0], 0, `${p.output()} ${JSON.stringify(clear.receipt())}`);
    assert.equal(readFileSync(join(clear.dir, 'audit'), 'utf8'), 'cleared');
    assert.ok(JSON.parse(readFileSync(join(clear.dir, 'gate-clock.json'), 'utf8')).elapsedMs > 0,
      'successful probes must not freeze the synthetic clock');

    const blocked = fixture(t, gate, { launchGateClock: true });
    blocked.env.FIXTURE_GRACE_MS = '60000';
    const q = blocked.start();
    await until(() => existsSync(join(blocked.dir, 'ready')));
    blocked.cancel({ ok: false, reason: 'fixture-read-timeout' });
    await until(() => existsSync(join(blocked.dir, 'launch-stale')));
    writeFileSync(join(blocked.dir, 'go'), 'go');
    assert.equal((await q.closed)[0], 0, `${q.output()} ${JSON.stringify(blocked.receipt())}`);
    assert.equal(readFileSync(join(blocked.dir, 'audit'), 'utf8'), 'blocked');
    assert.equal(blocked.receipt().reason, 'shell-exited');
    assert.ok(blocked.receipt().launchReadFailures >= 1 + LAUNCH_READ_ATTEMPTS);
    assert.equal(JSON.parse(readFileSync(join(blocked.dir, 'gate-clock.json'), 'utf8')).gateFailures,
      LAUNCH_READ_ATTEMPTS, 'periodic failures do not change the gate retry budget');
    assert.equal(blocked.receipt().launchReadLastError, 'fixture-read-timeout');
  });

test('closing scripts take the lease and click merge only after assert-launch', () => {
  const acquire = readFileSync(join(root, 'bin/hammer-verify-head.sh'), 'utf8');
  const body = acquire.slice(acquire.indexOf('ham_acquire_merge_lease() {'));
  assert.ok(body.indexOf('assert-launch') < body.indexOf('merge-lease.mjs acquire'));
  const merge = readFileSync(join(root, 'bin/hammer-merge.sh'), 'utf8');
  const click = merge.indexOf('<<ROOT_DIR>>/bin/legacy-lane-write.mjs');
  // The gate follows the last pre-click recheck, so each retried click repeats it.
  assert.ok(click > 0 && merge.lastIndexOf('assert-launch', click) > merge.lastIndexOf('stacked-base-check.mjs', click));
});

test('bootstrap failure drains the controller group while readiness read is blocked', async t => {
  const f = fixture(t, 'exit 0');
  let alive = true, snapshots = 0;
  const signals = [];
  const child = Object.assign(new EventEmitter(), {
    pid: 4242, stdin: new PassThrough(), stdio: [null, null, null, null, new PassThrough()],
    kill() { assert.fail('a witnessed group uses the group cancel path'); }, unref() {},
  });
  const status = await runHammerController('/fixture', [], {
    env: f.env, pollMs: 5, graceMs: 30, drainMs: 100,
    readLaunchImpl: async () => launch('running'), spawnImpl: () => child,
    snapshotImpl() {
      if (++snapshots <= 2) throw new Error('synthetic bootstrap census failure');
      return alive ? [{ pid: 4242, birth: 'fixture-birth' }] : [];
    },
    signalGroupImpl(pgid, signal) {
      signals.push([pgid, signal]);
      assert.equal(child.stdin.readableLength, 0, 'ready was never released');
      alive = false;
      child.emit('exit', null, signal);
    },
    releaseImpl({ drained }) { assert.equal(drained, true); return { released: true }; },
  });
  assert.equal(status, 125);
  assert.deepEqual(signals, [[-4242, 'SIGTERM']]);
  assert.equal(f.receipt().state, 'quiescent');
  assert.equal(f.receipt().drained, true);
  assert.ok(snapshots >= 3, 'cancellation is followed by an empty census');
});

for (const mode of ['owned-group', 'refused-group', 'unreadable-census']) {
  test(`bootstrap drain deduplicates signals and escalates with ${mode}`, async t => {
    const f = fixture(t, 'exit 0');
    let now = 0, snapshots = 0, killedAt;
    const signals = [], directSignals = [], releases = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 4242, stdin: new PassThrough(), stdio: [null, null, null, null, new PassThrough()],
      kill(signal) {
        assert.notEqual(mode, 'owned-group', 'owned group requires no direct fallback');
        directSignals.push([signal, now]);
        if (signal === 'SIGKILL') killedAt = now;
        return true;
      },
      unref() {},
    });
    const status = await runHammerController('/fixture', [], {
      env: f.env, pollMs: 5, graceMs: 30, drainMs: 30,
      nowImpl: () => now,
      delayImpl: async ms => {
        now += ms;
        // Keep several polls between signal delivery and the reaped exit.
        if (killedAt !== undefined && now - killedAt === 15) child.emit('exit', null, 'SIGKILL');
      },
      readLaunchImpl: async () => launch('running'), spawnImpl: () => child,
      snapshotImpl() {
        assert.equal(child.stdin.readableLength, 0, 'ready was never released');
        if (++snapshots <= 2 || mode === 'unreadable-census') throw new Error('synthetic census failure');
        return killedAt !== undefined && now - killedAt >= 15 ? [] : [{ pid: 4242, birth: 'fixture-birth' }];
      },
      signalGroupImpl(pgid, signal) {
        assert.equal(pgid, -4242);
        signals.push([signal, now]);
        if (mode === 'refused-group') throw Object.assign(new Error('fixture group refusal'), { code: 'EPERM' });
        if (signal === 'SIGKILL') killedAt = now;
      },
      releaseImpl({ drained }) {
        releases.push(drained);
        return { released: true };
      },
    });
    assert.equal(status, 125);
    // Setup consumes its one 50 ms backoff; drain still keeps the full grace.
    const expected = [['SIGTERM', 50], ['SIGKILL', 80]];
    if (mode === 'owned-group') assert.deepEqual(signals, expected);
    else assert.deepEqual(directSignals, expected);
    if (mode === 'unreadable-census') assert.deepEqual(signals, []);
    if (mode === 'refused-group') assert.equal(f.receipt().signalError, 'EPERM');
    assert.equal(f.receipt().drained, mode !== 'unreadable-census');
    assert.equal(f.receipt().state, mode === 'unreadable-census' ? 'cleanup-unconfirmed' : 'quiescent');
    assert.deepEqual(releases, mode === 'unreadable-census' ? [] : [true]);
    if (mode === 'unreadable-census') assert.equal(f.receipt().leaseCleanup, undefined);
    if (mode !== 'owned-group') {
      assert.equal(f.receipt().directTermSent, true);
      assert.equal(f.receipt().directKillSent, true);
    }
  });
}

for (const fault of ['throw', 'missing-shell']) {
  test(`HAMSELFERRORS-01: controller setup backs off once before readiness after ${fault}`, async t => {
    const probeTimes = [];
    let ended = false, sim;
    sim = simulate(t, { reads: () => launch('running'),
      onTick(sim) {
        if (probeTimes.length < 2) return; // The setup backoff must not end the blocked shell.
        ended = true; sim.exit(0);
      },
      snapshotImpl() {
        probeTimes.push(sim.clock());
        if (probeTimes.length === 1) {
          if (fault === 'throw') throw new Error('synthetic transient setup failure');
          return [];
        }
        return ended ? [] : [{ pid: 4242, birth: 'fixture-birth' }];
      } });
    const result = await sim.done;
    assert.equal(result.status, 0);
    assert.equal(result.receipt.reason, 'shell-exited');
    assert.equal(result.receipt.drained, true);
    assert.deepEqual(probeTimes.slice(0, 2), [0, 50]);
    assert.ok(probeTimes.length >= 3);
    assert.deepEqual(sim.signals, []);
  });
}
