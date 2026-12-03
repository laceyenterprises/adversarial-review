import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function fixture(t, scenario, headerError = '') {
  const root = mkdtempSync(join(tmpdir(), 'ci-install-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // TMPDIR may sit inside an ES-module package; the executable stubs use require.
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const stub = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const tool = path.basename(process.argv[1]);
const root = process.env.HOME;
const trace = path.join(root, 'trace.json');
const calls = fs.existsSync(trace) ? JSON.parse(fs.readFileSync(trace)) : [];
const headers = path.join(root, '.cache/node-gyp', process.versions.node);
const sibling = path.join(root, '.cache/node-gyp', 'other-version');
calls.push({tool, args: process.argv.slice(2), V: process.env.V,
  nodedir: process.env.npm_package_config_node_gyp_nodedir,
  stale: fs.existsSync(path.join(headers, 'stale')),
  sibling: fs.existsSync(sibling)});
fs.writeFileSync(trace, JSON.stringify(calls));
const count = calls.filter(c => c.tool === tool).length;
const scenario = process.env.INSTALL_SCENARIO;
if (tool === 'npx') {
  if (scenario === 'headers' || (scenario === 'refresh' && count === 2)) process.exit(19);
  if (scenario === 'header-error' && count === 1) {
    console.error(process.env.HEADER_ERROR);
    process.exit(19);
  }
  if (scenario === 'checksum-mismatch') {
    console.error('gyp ERR! stack Error: node-headers.tar.gz local checksum aa not match remote bb');
    process.exit(19);
  }
  if ((scenario === 'header-timeout' && count === 1)
      || scenario === 'persistent-header-timeout'
      || (scenario === 'refresh-timeout' && count === 2)) {
    console.error('gyp http GET https://nodejs.org/download/release/v'
      + process.versions.node + '/SHASUMS256.txt');
    console.error('gyp ERR! stack ConnectTimeoutError: Connect Timeout Error (timeout 10000ms)');
    process.exit(18 + count);
  }
  fs.mkdirSync(headers, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  process.exit(0);
}
console.log('compiler-output-' + count);
if (scenario === 'stream') {
  // Finish only after the parent has observed our output while we are alive.
  setTimeout(() => process.exit(24), 5_000).unref();
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(root, 'progress-observed'))) {
      clearInterval(timer);
      process.exit(0);
    }
  }, 10);
} else {
  if (['ok', 'header-timeout', 'header-error'].includes(scenario)
      || (['retry', 'ansi-retry', 'refresh-timeout'].includes(scenario) && count === 2)) process.exit(0);
  fs.writeFileSync(path.join(headers, 'stale'), 'synthetic');
  if (scenario === 'unrelated') console.error('npm error registry unavailable; fs-ext is a dependency');
  else if (scenario === 'other-addon') console.error('gyp ERR! cwd /synthetic/node_modules/other-addon');
  else if (scenario === 'ansi-other-addon') console.error('\\x1b[31mgyp\\x1b[0m ERR! cwd /synthetic/node_modules/other-addon\\x1b[0m');
  else {
    console.error(scenario === 'ansi-retry'
      ? '\\x1b[31mgyp\\x1b[0m ERR! cwd /synthetic/node_modules/fs-ext\\x1b[0m'
      : 'gyp ERR! cwd /synthetic/node_modules/fs-ext');
    console.error('gyp ERR! build error');
  }
  process.exit(23);
}
`;
  for (const name of ['npm', 'npx']) writeFileSync(join(bin, name), stub, { mode: 0o700 });
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../bin/ci-install.mjs')], {
    cwd: root,
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`,
      INSTALL_SCENARIO: scenario, HEADER_ERROR: headerError },
    timeout: 15_000,
    killSignal: 'SIGKILL',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdout += chunk;
    if (scenario === 'stream' && stdout.includes('compiler-output-1')) {
      writeFileSync(join(root, 'progress-observed'), '');
    }
  });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const result = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  const calls = JSON.parse(readFileSync(join(root, 'trace.json'), 'utf8'));
  return { result, calls, root };
}

test('prepares exact-version headers before one verbose foreground install', async t => {
  const { result, calls, root } = await fixture(t, 'ok');
  assert.equal(result.status, 0);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm']);
  assert.deepEqual(calls[0].args, [
    '--yes', '--package=node-gyp@12.4.0', 'node-gyp', 'install', '--ensure',
    `--target=${process.versions.node}`, `--devdir=${join(root, '.cache/node-gyp')}`, '--verbose',
  ]);
  assert.deepEqual(calls[1].args, ['ci', '--foreground-scripts', '--loglevel', 'verbose']);
  assert.equal(calls[1].V, '1');
  assert.equal(calls[1].nodedir, join(root, '.cache/node-gyp', process.versions.node));
});

for (const scenario of ['retry', 'ansi-retry']) {
  test(`${scenario}: fs-ext failure prints both compiler logs and refreshes only current headers`, async t => {
    const { result, calls } = await fixture(t, scenario);
    assert.equal(result.status, 0);
    assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm', 'npx', 'npm']);
    assert.equal(calls[2].stale, false);
    assert.equal(calls[2].sibling, true);
    assert.match(result.stdout, /compiler-output-1[\s\S]*gyp ERR! build error[\s\S]*compiler-output-2/);
    if (scenario === 'ansi-retry') assert.ok(result.stdout.includes('\x1b[31m'));
  });
}

test('compiler progress is visible before the install finishes', async t => {
  const { result, calls } = await fixture(t, 'stream');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm']);
});

for (const scenario of ['unrelated', 'other-addon', 'ansi-other-addon']) {
  test(`${scenario} install failure is not retried`, async t => {
    const { result, calls } = await fixture(t, scenario);
    assert.equal(result.status, 23);
    assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm']);
  });
}

test('a second fs-ext failure remains red with no third attempt', async t => {
  const { result, calls } = await fixture(t, 'persistent');
  assert.equal(result.status, 23);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm', 'npx', 'npm']);
  assert.match(result.stdout, /compiler-output-2/);
});

for (const scenario of ['headers', 'refresh', 'checksum-mismatch']) {
  test(`${scenario} preparation failure stops before another npm install`, async t => {
    const { result, calls } = await fixture(t, scenario);
    assert.equal(result.status, 19);
    assert.deepEqual(calls.map(c => c.tool),
      scenario === 'refresh' ? ['npx', 'npm', 'npx'] : ['npx']);
  });
}

test('checksum download timeout retries exact-version preparation before npm ci', async t => {
  const { result, calls } = await fixture(t, 'header-timeout');
  assert.equal(result.status, 0);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npx', 'npm']);
  assert.deepEqual(calls[1].args, calls[0].args);
  assert.match(result.stderr, /SHASUMS256\.txt[\s\S]*ConnectTimeoutError[\s\S]*retrying preparation once/);
});

// Trimmed actual node-gyp 12.4.0 output, reproduced with:
// node-gyp install --ensure --target=22.22.3 --devdir=<empty temp directory>
//   --dist-url=http://127.0.0.1:<closed port> --verbose
// download.js throws fetch's underlying cause; bin/node-gyp.js logs its stack.
const refusedDownloadLog = `gyp info using node-gyp@12.4.0
gyp http GET http://127.0.0.1:63666/v22.22.3/node-v22.22.3-headers.tar.gz
gyp WARN install got an error, rolling back install
gyp ERR! install error
gyp ERR! stack Error: connect ECONNREFUSED 127.0.0.1:63666
gyp ERR! stack at TCPConnectWrap.afterConnect [as oncomplete] (node:net:2083:16)`;

// Trimmed actual node-gyp 12.4.0 / undici 6.29.1 output from the same command
// against a loopback server returning only 503; cache paths are normalized.
const unavailableDownloadLog = `gyp http GET http://127.0.0.1:55051/v22.22.3/node-v22.22.3-headers.tar.gz
gyp WARN install got an error, rolling back install
gyp ERR! install error
gyp ERR! stack RequestRetryError: Request failed
gyp ERR! stack at RetryHandler.onHeaders (<node-gyp>/node_modules/undici/lib/handler/retry-handler.js:222:11)`;

for (const [name, diagnostic] of Object.entries({
  'real node-gyp connection refusal': refusedDownloadLog,
  'connect timeout errno': 'gyp ERR! stack Error: connect ETIMEDOUT 127.0.0.1:443',
  'read reset errno': 'gyp ERR! stack Error: read ECONNRESET',
  'DNS retry errno': 'gyp ERR! stack Error: getaddrinfo EAI_AGAIN nodejs.org',
  'bare timeout errno': 'gyp ERR! stack Error: ETIMEDOUT',
  'headers timeout': 'gyp ERR! stack HeadersTimeoutError: Headers Timeout Error',
  'body timeout': 'gyp ERR! stack BodyTimeoutError: Body Timeout Error',
  'socket hang up': 'gyp ERR! stack Error: socket hang up',
  'undici socket closure': 'gyp ERR! stack SocketError: other side closed',
  'HTTP 503 after undici retry exhaustion': unavailableDownloadLog,
  'tarball 503': 'gyp ERR! stack Error: 503 response downloading https://nodejs.org/headers.tar.gz',
  'checksum 500': 'gyp ERR! stack Error: 500  status code downloading checksum',
  'node.lib 599': 'gyp ERR! stack Error: 599 status code downloading node.lib',
  'ANSI connect timeout': '\x1b[37;40mgyp\x1b[0m \x1b[31;40mERR!\x1b[0m \x1b[35mstack\x1b[0m Error: connect ETIMEDOUT 127.0.0.1:443',
})) {
  test(`${name} retries header preparation once before installing`, async t => {
    const { result, calls } = await fixture(t, 'header-error', diagnostic);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls.map(c => c.tool), ['npx', 'npx', 'npm']);
    assert.deepEqual(calls[1].args, calls[0].args);
    assert.ok(result.stderr.includes(diagnostic));
    assert.match(result.stderr, /retrying preparation once/);
  });
}

for (const [name, diagnostic] of Object.entries({
  'errno near miss': 'gyp ERR! stack Error: connect ETIMEDOUTX',
  'undici retry message near miss': unavailableDownloadLog.replace('Request failed', 'Request failedX'),
  'undici content mismatch': 'gyp ERR! stack RequestRetryError: Content-Length mismatch',
  'HTTP 404': 'gyp ERR! stack Error: 404 response downloading https://nodejs.org/headers.tar.gz',
  'checksum mismatch mentioning errno': 'gyp ERR! stack Error: ETIMEDOUTX local checksum aa not match remote bb',
  'unclassified fetch error': 'gyp ERR! stack TypeError: fetch failed',
})) {
  test(`${name} fails header preparation without retrying`, async t => {
    const { result, calls } = await fixture(t, 'header-error', diagnostic);
    assert.equal(result.status, 19);
    assert.deepEqual(calls.map(c => c.tool), ['npx']);
    assert.doesNotMatch(result.stderr, /retrying preparation once/);
  });
}

test('persistent header timeout retains both diagnostics and the second exit status', async t => {
  const { result, calls } = await fixture(t, 'persistent-header-timeout');
  assert.equal(result.status, 20);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npx']);
  assert.match(result.stderr, /ConnectTimeoutError[\s\S]*retrying preparation once[\s\S]*ConnectTimeoutError/);
});

test('header timeout during fs-ext refresh retries preparation and permits one build retry', async t => {
  const { result, calls } = await fixture(t, 'refresh-timeout');
  assert.equal(result.status, 0);
  assert.deepEqual(calls.map(c => c.tool), ['npx', 'npm', 'npx', 'npx', 'npm']);
  assert.deepEqual(calls[3].args, calls[2].args);
  assert.equal(calls[3].stale, false);
  assert.equal(calls[3].sibling, true);
});
