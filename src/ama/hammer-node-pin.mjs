import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import semver from 'semver';
import { loadAwareTimeoutSeconds } from '../load-aware-timeout.mjs';
import { loadConfigCached } from '../config-loader.mjs';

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

function probe(command, args, env) {
  try {
    return execFileSync(command, args, { env, cwd: '/', encoding: 'utf8',
      timeout: loadAwareTimeoutSeconds(2) * 1000,
      stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}

function matchingNode(node, range, env) {
  if (!node || !isAbsolute(node) || basename(node) !== 'node') return;
  const version = semver.valid(probe(node, ['--version'], env));
  if (version && semver.satisfies(version, range)) return { node, version };
}

// Native addons bind to the ABI of the runtime that built the dependency tree,
// so a range pin must also pick a runtime that can load the tree it will test.
const ADDON_PROBE = `
const path = require('node:path');
const groups = new Map();
for (const file of process.argv.slice(1)) {
  const dir = path.dirname(file);
  if (!groups.has(dir)) groups.set(dir, []);
  groups.get(dir).push(file);
}
// Prebuilt layouts keep one file per ABI in a directory; one loadable file is enough.
for (const files of groups.values()) {
  let mismatch;
  let loaded = false;
  for (const file of files) {
    try { process.dlopen({ exports: {} }, file); loaded = true; break; }
    catch (error) {
      const abi = /NODE_MODULE_VERSION (\\d+)[\\s\\S]*?NODE_MODULE_VERSION (\\d+)/.exec(String(error && error.message));
      if (abi && !mismatch) mismatch = abi;
      else if (!abi) loaded = true;
    }
  }
  if (!loaded && mismatch) { console.log('abi-mismatch ' + mismatch[1] + ' ' + mismatch[2]); process.exit(1); }
}
`;

// Compiled addons shipped in the target's dependency tree. Symlinks are not followed.
function nativeAddons(root, budgetMs) {
  const deadline = Date.now() + budgetMs;
  const files = [];
  const pending = [join(root, 'node_modules')];
  while (pending.length) {
    if (Date.now() > deadline) return { incomplete: true, files };
    const dir = pending.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) continue;
      return { incomplete: true, files };
    }
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(join(dir, entry.name));
      else if (entry.isFile() && entry.name.endsWith('.node')) files.push(join(dir, entry.name));
    }
  }
  return { incomplete: false, files };
}

// Returns '' when the runtime can load every addon, otherwise the reason it cannot.
function addonIncompatibility(match, files, env) {
  try {
    execFileSync(match.node, ['-e', ADDON_PROBE, ...files], { env, cwd: '/', encoding: 'utf8',
      timeout: loadAwareTimeoutSeconds(2) * 1000, stdio: ['ignore', 'pipe', 'ignore'] });
    return '';
  } catch (error) {
    const abi = /^abi-mismatch (\d+) (\d+)/.exec(String(error.stdout || ''));
    return abi ? `v${match.version} runtime ABI ${abi[2]} cannot load native addon ABI ${abi[1]}`
      : `v${match.version} could not load the native addons`;
  }
}

export function resolveValidationNode(root, env = process.env, execPath = process.execPath, treeRoot = root) {
  let pin, range, strict;
  if (env.HAM_CONTROLLER_RECORD && !/^[\w.-]+\/[\w.-]+$/.test(env.HAM_REPO || '')) {
    return { reason: NODE_PIN_UNAVAILABLE, detail: 'controller validation requires HAM_REPO owner/name' };
  }
  try { strict = strictNodePinRepository(env); }
  catch { return { reason: NODE_PIN_UNAVAILABLE, detail: 'cannot read the strict repository configuration' }; }
  const failure = (reason, detail) => strict ? { reason, detail }
    : { warning: `${reason}: ${detail}; using the service runtime for an unrelated repository` };
  try { pin = declaredPin(root); range = pin?.range; }
  catch (error) { return failure(error instanceof SyntaxError ? NODE_PIN_UNDECLARED : NODE_PIN_UNAVAILABLE,
    'cannot read the target Node declaration'); }
  if (!range && !strict) return {};
  if (!range) return { reason: NODE_PIN_UNDECLARED, detail: 'the target has no supported Node declaration' };
  const candidates = new Set([env.HAM_VALIDATION_NODE_BIN, env.HAM_NODE_BIN, execPath, env.AGENT_OS_NODE_BIN]);
  let addons;
  const rejected = [];
  for (const node of candidates) {
    const match = matchingNode(node, range, env);
    if (!match) continue;
    if (!pin.exact) {
      addons ??= nativeAddons(treeRoot, loadAwareTimeoutSeconds(2) * 1000);
      if (addons.incomplete) { rejected.push('the native addon scan did not complete'); break; }
      const reason = addons.files.length ? addonIncompatibility(match, addons.files, env) : '';
      if (reason) { rejected.push(reason); continue; }
    }
    return match;
  }
  const detail = rejected.length
    ? `no installed Node matching ${range} can load the target's native addons (${[...new Set(rejected)].join('; ')})`
    : `no installed Node matches ${range}`;
  return { ...failure(NODE_PIN_UNAVAILABLE, detail), runtimeUnavailable: true };
}

export function validationNodeEnvironment(env, node, scratch) {
  if (!node) return env;
  const bin = join(scratch, 'node-bin');
  mkdirSync(bin, { mode: 0o700 });
  symlinkSync(node, join(bin, 'node'));
  return { ...env, HAM_NODE_BIN: node, PATH: [bin, env.PATH || ''].filter(Boolean).join(delimiter) };
}
