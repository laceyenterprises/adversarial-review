// CI-only install reliability; runtime dependencies and locking are unchanged.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const version = process.versions.node;
const devdir = join(homedir(), '.cache', 'node-gyp');
const headers = join(devdir, version);
const env = {
  ...process.env,
  V: '1',
  // Lifecycle node-gyp uses these headers rather than fetching another copy.
  npm_package_config_node_gyp_nodedir: headers,
};

function run(command, args, { env = process.env, stdin = 'inherit', stderr = process.stderr } = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env, stdio: [stdin, 'pipe', 'pipe'] });
    let output = '';
    // Print progress immediately and retain the complete diagnostic for matching.
    // Stream decoding preserves characters split across subprocess writes.
    for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, stderr]]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        output += chunk;
        destination.write(chunk);
      });
    }
    child.on('error', error => console.error(error.message));
    child.on('close', status => resolve({ status, output }));
  });
}

// node-gyp 12.4.0's download.js unwraps fetch's .cause before logging err.stack.
// Undici reports exhausted retries on retryable HTTP responses as RequestRetryError.
// Match that specific message, the underlying network error, or install.js's HTTP status.
const transientDownloadError = /^gyp ERR! stack (?:(?:ConnectTimeoutError|HeadersTimeoutError|BodyTimeoutError):|SocketError: other side closed\b|RequestRetryError: Request failed\r?$|Error: (?:(?:connect |read |getaddrinfo )?(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN)\b|socket hang up\b|5\d\d +(?:response|status code) downloading\b))/m;

async function prepareHeaders() {
  const args = [
    '--yes', '--package=node-gyp@12.4.0', 'node-gyp', 'install', '--ensure',
    `--target=${version}`, `--devdir=${devdir}`, '--verbose',
  ];
  let result = await run('npx', args);
  // node-gyp rolls back failed downloads and verifies checksums before caching headers.
  if (result.status > 0 && transientDownloadError.test(stripVTControlCharacters(result.output))) {
    console.error('Transient Node header download failed; retrying preparation once in 1 second.');
    await delay(1_000);
    result = await run('npx', args);
  }
  return result.status === null || result.status < 0 ? 1 : result.status;
}

async function install() {
  const result = await run('npm', ['ci', '--foreground-scripts', '--loglevel', 'verbose'],
    { env, stdin: 'ignore', stderr: process.stdout });
  return { status: result.status ?? 1, output: result.output };
}

async function main() {
  let status = await prepareHeaders();
  if (status !== 0) return status;
  const first = await install();
  if (first.status === 0) return 0;
  // A registry, lockfile, or other package error must fail immediately. Require
  // node-gyp's failed working directory, not a mention in the dependency list.
  if (!/^.*gyp ERR! cwd .*[/\\]node_modules[/\\]fs-ext\s*$/m.test(stripVTControlCharacters(first.output))) {
    return first.status;
  }
  console.error('fs-ext build failed; refreshing Node headers and retrying npm ci once.');
  rmSync(headers, { recursive: true, force: true });
  status = await prepareHeaders();
  if (status !== 0) return status;
  return (await install()).status;
}

process.exitCode = await main();
