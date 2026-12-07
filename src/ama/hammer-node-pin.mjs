import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import semver from 'semver';
import { loadAwareTimeoutSeconds } from '../load-aware-timeout.mjs';
import { loadConfigCached } from '../config-loader.mjs';
import { resolveExecutableOnPath } from '../merge-agent-hq-exec.mjs';
import { nativeLoadFailure, VALIDATION_ENVIRONMENT_FAILED } from './local-validation-unknown.mjs';

export const NODE_PIN_UNAVAILABLE = 'node-pin-unavailable';
export const NODE_PIN_UNDECLARED = 'node-pin-undeclared';
// Dedicated validator statuses preserve classification without a writable receipt.
export const NODE_PIN_UNAVAILABLE_EXIT = 80;
export const NODE_PIN_UNDECLARED_EXIT = 81;

export function strictNodePinRepository(env = process.env) {
  const owner = loadConfigCached({ env }).get('github.org').trim().toLowerCase();
  return new Set([`${owner}/agent-os`, `${owner}/adversarial-review`])
    .has((env.HAM_REPO || '').trim().toLowerCase());
}

function readOptional(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function declaredPin(root) {
  const manifest = readOptional(join(root, 'runtime/node/manifest.json'));
  if (manifest !== null) {
    const range = semver.valid(JSON.parse(manifest)?.version);
    if (range) return { range, exact: true };
  }
  const nvmrc = readOptional(join(root, '.nvmrc'));
  if (nvmrc !== null) {
    const version = nvmrc.split('#', 1)[0].trim();
    const range = /^v?\d+(?:\.\d+){0,2}$/.test(version) && semver.validRange(version);
    if (range) return { range, exact: semver.valid(version) !== null };
  }
  const pkg = readOptional(join(root, 'package.json'));
  if (pkg === null) return null;
  const range = semver.validRange(JSON.parse(pkg)?.engines?.node);
  return range && range !== '*' ? { range, exact: false } : null;
}

function nodeIdentity(node) {
  try { return realpathSync(node); }
  catch { return node; }
}

function matchingNode(node, range, timeout) {
  try {
    const version = semver.valid(execFileSync(node, ['--version'], { env: {}, cwd: '/', encoding: 'utf8',
      timeout, killSignal: 'SIGKILL', maxBuffer: 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    if (version && semver.satisfies(version, range)) return { node, version };
  } catch { /* A failed version read is not an installed match. */ }
}

export function resolveValidationNode(root, env = process.env, execPath = process.execPath,
  { rejected = new Set(), deadline = Infinity } = {}) {
  let pin, range, strict;
  if (env.HAM_CONTROLLER_RECORD && !/^[\w.-]+\/[\w.-]+$/.test(env.HAM_REPO || '')) {
    return { reason: NODE_PIN_UNAVAILABLE, detail: 'controller validation requires HAM_REPO owner/name' };
  }
  try { strict = strictNodePinRepository(env); }
  catch { return { reason: NODE_PIN_UNAVAILABLE, detail: 'cannot read the strict repository configuration' }; }
  const failure = (reason, detail) => strict || rejected.size > 0 ? { reason, detail }
    : { warning: `${reason}: ${detail}; using the service runtime for an unrelated repository` };
  try { pin = declaredPin(root); range = pin?.range; }
  catch (error) { return failure(error instanceof SyntaxError ? NODE_PIN_UNDECLARED : NODE_PIN_UNAVAILABLE,
    'cannot read the target Node declaration'); }
  if (!range && !strict) return {};
  if (!range) return { reason: NODE_PIN_UNDECLARED, detail: 'the target has no supported Node declaration' };
  // Use the worker's installation runtime first for Adversarial Review.
  const hydrationRuntime = strict && /\/adversarial-review$/i.test(env.HAM_REPO.trim());
  const initialHydration = hydrationRuntime && rejected.size === 0;
  const explicit = env.HAM_VALIDATION_NODE_BIN;
  const hydrationSource = explicit ? 'HAM_VALIDATION_NODE_BIN' : 'PATH';
  const absolutePath = (env.PATH || '').split(delimiter).filter(isAbsolute).join(delimiter);
  const installedNode = initialHydration
    ? explicit || resolveExecutableOnPath('node', { env: { PATH: absolutePath } })
    : null;
  const candidates = initialHydration ? [installedNode]
    : [explicit, env.HAM_NODE_BIN, execPath, env.AGENT_OS_NODE_BIN];
  const seen = new Set([...rejected].map(nodeIdentity));
  const timeout = loadAwareTimeoutSeconds(2) * 1000;
  for (const node of candidates) {
    if (typeof node !== 'string' || !isAbsolute(node) || basename(node) !== 'node') continue;
    let identity;
    try { identity = realpathSync(node); }
    catch { continue; }
    if (seen.has(identity)) continue;
    seen.add(identity);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { budgetExpired: true };
    const match = matchingNode(node, range, Math.min(timeout, remaining));
    if (Date.now() >= deadline) return { budgetExpired: true };
    if (match) return { ...match, ...(!pin.exact && { rangePin: true }),
      ...(initialHydration && { source: hydrationSource }) };
  }
  const detail = initialHydration
    ? `adversarial-review-hydration-node-unavailable: no usable ${hydrationSource} Node matches ${range}`
    : `no installed Node matches ${range}`;
  return { ...failure(NODE_PIN_UNAVAILABLE, detail), runtimeUnavailable: true };
}

export function readNodeEnvironmentFailures(path) {
  if (!path) return null;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(4097);
    const bytes = readSync(fd, buffer);
    if (bytes === buffer.length) return null;
    const failures = JSON.parse(buffer.toString('utf8', 0, bytes));
    return Array.isArray(failures) && failures.length && failures.every(failure =>
      nativeLoadFailure(failure) || failure === VALIDATION_ENVIRONMENT_FAILED) ? failures : null;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function validationNodeEnvironment(env, node, scratch) {
  if (!node) return env;
  const bin = join(scratch, 'node-bin');
  mkdirSync(bin, { mode: 0o700 });
  symlinkSync(node, join(bin, 'node'));
  return { ...env, HAM_NODE_BIN: node, PATH: [bin, env.PATH || ''].filter(Boolean).join(delimiter) };
}
