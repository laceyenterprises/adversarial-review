import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, basename, isAbsolute, posix } from 'node:path';
import { resolveAgentOsPython } from '../agent-os-python.mjs';
import { resolveDeployRoot } from '../deploy-root.mjs';

// HAMFOREIGNMIRROR-01: a repository that only declares its checks is run by
// the managed runtime's mirror, exactly as the managed pre-push hook runs it.
const DECLARED_MANIFEST = 'scripts/ci-mirror/checks.json';
const BINDING_FILE = '.git-hooks/ci-mirror-binding.json';
const BINDING_HELPER = 'modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py';
const MANAGED_RUNNER = 'scripts/ci-mirror/run-ci-mirror.py';
const BINDING_TIMEOUT_MS = 15_000;

// The declaration exists but the managed runtime or binding cannot run it.
export class ManagedMirrorUnavailableError extends Error {}

function rebaseRefreshRefusal(root, rebase) {
  if (!/^[0-9a-f]{40}$/.test(rebase.base || '')) return 'receipt has no valid base SHA';
  if (!/^[0-9a-f]{40}$/.test(rebase.head || '')) return 'receipt has no valid head SHA';
  try {
    const [head, candidate, base] = execFileSync('git', ['--no-replace-objects', 'rev-parse',
      'HEAD', `HEAD:${DECLARED_MANIFEST}`, `${rebase.base}:${DECLARED_MANIFEST}`], {
      cwd: root, encoding: 'utf8', timeout: BINDING_TIMEOUT_MS, killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n');
    if (head !== rebase.head) return 'checkout head differs from receipt';
    if (!candidate || !base || candidate === `HEAD:${DECLARED_MANIFEST}` || base === `${rebase.base}:${DECLARED_MANIFEST}`) {
      return 'checkout or base declaration object unavailable';
    }
    return candidate === base ? null : 'checkout declaration differs from receipt base';
  } catch {
    return 'checkout or base declaration object unavailable';
  }
}

function managedMirrorValidation(root, changedFiles, env, rebase) {
  const unavailable = what => new ManagedMirrorUnavailableError(`managed CI mirror unavailable: ${what}`);
  const runtime = resolveDeployRoot(env);
  if (!runtime || !isAbsolute(runtime)) throw unavailable('the managed runtime root is not configured');
  if (!existsSync(join(runtime, BINDING_HELPER))) throw unavailable('the managed runtime has no CI-mirror binding helper');
  if (!existsSync(join(root, BINDING_FILE))) throw unavailable(`the checkout has no ${BINDING_FILE}`);
  const { python, env: pythonEnv } = resolveAgentOsPython({ env, root: runtime });
  const bindingAction = action => execFileSync(python, ['-P', '-m', 'cwp_dispatch.ci_mirror_binding',
    action, realpathSync(root), runtime], {
    env: pythonEnv, cwd: runtime, encoding: 'utf8', timeout: BINDING_TIMEOUT_MS, killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  let bound;
  try {
    try { bound = bindingAction('resolve'); }
    catch (resolveError) {
      if (!rebase || !Number.isInteger(resolveError.status)) throw resolveError;
      const refusal = rebaseRefreshRefusal(root, rebase);
      if (refusal) {
        console.warn(`hammer-validate: CI-mirror binding refresh skipped: ${refusal}`);
        throw resolveError;
      }
      try { bindingAction('refresh-declared-manifest'); }
      catch { console.warn('hammer-validate: CI-mirror binding refresh failed; retrying strict resolution'); }
      bound = bindingAction('resolve');
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw unavailable('the managed Python runtime is not installed');
    const stderr = String(error.stderr || '').split('\n').map(line => line.trim()).filter(Boolean).join(' ');
    const fallback = typeof error.code === 'string' ? error.code : error.signal || `exit status ${error.status ?? 'unknown'}`;
    const suffix = stderr && (error.code || error.signal) ? `; ${fallback}` : '';
    const detailLimit = 300 - suffix.length;
    const headLimit = Math.floor((detailLimit - 3) / 2);
    const detail = stderr.length > detailLimit
      ? `${stderr.slice(0, headLimit)} … ${stderr.slice(-(detailLimit - headLimit - 3))}`
      : stderr;
    const reason = `${detail}${suffix}` || fallback;
    throw unavailable(`the CI-mirror binding did not resolve (${reason})`);
  }
  const runner = isAbsolute(bound) ? join(bound, MANAGED_RUNNER) : null;
  if (!runner || !existsSync(runner)) throw unavailable('the managed runtime has no CI-mirror runner');
  // No --repo-root: the runner resolves the checkout from its working
  // directory, so a baseline replay in a clone uses that clone.
  return { command: python, args: [runner, '--', ...changedFiles], mirror: true };
}

// Resolve repository-owned runners, never synthesize pytest or PYTHONPATH.
export function canonicalHammerValidation(root, changedFiles, { node = process.execPath, env = process.env, rebase } = {}) {
  if (!changedFiles.length) return null;
  if (changedFiles.some(file => typeof file !== 'string'
    || file.startsWith('-') || file.startsWith('/') || file.split('/').includes('..'))) {
    throw new TypeError('canonical validation requires repository-relative changed files');
  }
  if (existsSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'))) {
    return { command: env.HQ_PYTHON3 || env.AGENT_OS_PY || 'python3',
      args: ['scripts/ci-mirror/run-ci-mirror.py', '--', ...changedFiles] };
  }
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { /* Unsupported runner. */ }
  if (pkg?.name !== 'adversarial-review') {
    return existsSync(join(root, DECLARED_MANIFEST)) ? managedMirrorValidation(root, changedFiles, env, rebase) : null;
  }
  const tests = ['test', 'test/adapters'].flatMap(dir => existsSync(join(root, dir))
    ? readdirSync(join(root, dir)).filter(file => file.endsWith('.test.mjs')).map(file => `${dir}/${file}`) : []);
  const selected = tests.filter(file => {
    if (changedFiles.includes(file)) return true;
    const source = readFileSync(join(root, file), 'utf8');
    return changedFiles.some(changed => {
      const relative = posix.relative(posix.dirname(file), changed);
      const specifier = relative.startsWith('../') ? relative : `./${relative}`;
      return basename(changed).replace(/\.mjs$/, '.test.mjs') === basename(file)
        || source.includes(specifier);
    });
  });
  return selected.length ? {
    command: node,
    args: ['test/run-tests.mjs', ...selected],
    selectedTestFiles: selected.length,
  } : null;
}

export function repositoryPythonPackages(root) {
  const names = new Set();
  const collect = dir => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(dir, entry.name, '__init__.py'))) names.add(entry.name);
    }
  };
  collect(root);
  collect(join(root, 'src'));
  for (const parent of ['modules', 'platform']) {
    const dir = join(root, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      collect(join(dir, entry.name, 'src'));
      collect(join(dir, entry.name, 'lib/python'));
    }
  }
  return names;
}

export function ownPackageImportFault(output, packages) {
  const missing = [...output.matchAll(/(?:ModuleNotFoundError|ImportError): No module named ['"]([A-Za-z_]\w*)(?:\.[^'"]*)?['"]/g)];
  return missing.some(match => packages.has(match[1]));
}
