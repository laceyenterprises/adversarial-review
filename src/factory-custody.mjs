import { execFile, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { githubTargetRepo } from './github-owner-token.mjs';
import { DEFAULT_TOP_LEVEL_PATH } from './config-base.mjs';
import { loadConfigCached } from './config-loader.mjs';
import { localSibling, profileOverlaySibling } from './config-profile.mjs';

const slug = '([a-z0-9][a-z0-9-]{0,38})/([a-z0-9_.-]+)';
const repositoryPattern = new RegExp(`^${slug}$`, 'i');
const remotePattern = new RegExp(`^(?:https[:]//(?:[^\\s/?#@]+@)?github\\.com/|ssh[:]//(?:git@)?github\\.com/|(?:git@)?github\\.com:)${slug}(?:/pull/[1-9]\\d*/?(?:[?#][^\\s]*)?)?$`, 'i');

export function factoryCustodyRepository(target) {
  if (typeof target !== 'string') return null;
  const remote = target.replace(/^workerpush::/, '');
  const match = repositoryPattern.exec(target) || remotePattern.exec(remote);
  if (!match) return null;
  const name = remote === target && repositoryPattern.test(target) ? match[2] : match[2].replace(/\.git$/i, '');
  return name && !['.', '..'].includes(name) ? `${match[1]}/${name}`.toLowerCase() : null;
}

const policyOptions = { timeout: 3_000, killSignal: 'SIGKILL', maxBuffer: 16_384, encoding: 'utf8' };
export const FACTORY_CUSTODY_HOLD = 'factory-custody-held';
const previouslyScopedConfigs = new Set();
const configRetryClock = new Int32Array(new SharedArrayBuffer(4));
const unknownScopes = new Map();
const unknownScopeTtlMs = 1_000;

function configFileIdentity(path) {
  if (!path) return null;
  try {
    const target = statSync(path, { throwIfNoEntry: false });
    const file = target || lstatSync(path, { throwIfNoEntry: false });
    if (!file) return null;
    return `${target?.isFile() ? 'file' : 'invalid'}:${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`;
  } catch (error) {
    return `invalid:${error.code || 'unknown'}`;
  }
}

function custodyConfigPaths(topPath) {
  return [topPath, localSibling(topPath), profileOverlaySibling(topPath)];
}

// Arrays are observed scope; null is unknown and forces a repository policy
// check. Keep an unknown snapshot sticky across the controller's subprocesses.
export function factoryCustodyExclusions(env = process.env, fallback = []) {
  if (fallback === null) return null;
  const topPath = env.AGENT_OS_CONFIG_PATH || DEFAULT_TOP_LEVEL_PATH;
  const key = JSON.stringify([topPath, env.AGENT_OS_PROFILE || '']);
  const paths = custodyConfigPaths(topPath);
  let before = paths.map(configFileIdentity);
  if (!env.AGENT_OS_CONFIG_PATH && !previouslyScopedConfigs.has(key)
    && fallback.length === 0 && before.every(identity => identity === null)) return [];
  let identity = JSON.stringify(before);
  const cached = unknownScopes.get(key);
  if (cached?.identity === identity && cached.expires > performance.now()) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (before[0] && before.every(file => !file?.startsWith('invalid:'))) {
        const exclusions = loadConfigCached({ topPath, env }).get('factory_custody.excluded_repositories', []);
        if (paths.every((path, i) => configFileIdentity(path) === before[i])) {
          unknownScopes.delete(key);
          if (exclusions.length) {
            if (previouslyScopedConfigs.size >= 16) previouslyScopedConfigs.delete(previouslyScopedConfigs.values().next().value);
            previouslyScopedConfigs.add(key);
          } else previouslyScopedConfigs.delete(key);
          return exclusions;
        }
      }
    } catch { /* The policy owner handles unreadable or invalid config. */ }
    // The same reader serves synchronous transports and async admission.
    // Only a failed or unstable read incurs this bounded replacement grace.
    if (attempt === 0) {
      Atomics.wait(configRetryClock, 0, 0, 50);
      before = paths.map(configFileIdentity);
      identity = JSON.stringify(before);
    }
  }
  if (unknownScopes.size >= 16) unknownScopes.delete(unknownScopes.keys().next().value);
  unknownScopes.set(key, { identity, expires: performance.now() + unknownScopeTtlMs });
  return null;
}

export const factoryCustodyEnabled = (exclusions = factoryCustodyExclusions()) => exclusions === null || exclusions.length > 0;

export function factoryCustodyApplies(target, exclusions = factoryCustodyExclusions()) {
  const repository = factoryCustodyRepository(target);
  return exclusions === null || (exclusions.length > 0 && (!repository || exclusions.includes(repository)));
}

function policyCommand(repository, env) {
  const deploy = env.AGENT_OS_DEPLOY_CHECKOUT || env.AGENT_OS_ROOT;
  return [deploy ? join(deploy, 'modules/worker-pool/bin/hq') : 'hq',
    ['factory', 'custody', 'check', `--repo=${repository}`]];
}

function assess(repository, { stdout, status } = {}) {
  if (!repository) return { repository, generation: null, reason: 'custody-target-ambiguous' };
  let decision;
  try { decision = JSON.parse(stdout); } catch { /* No authoritative decision. */ }
  const generation = /^[a-f0-9]{64}$/.test(decision?.generation || '') ? decision.generation : null;
  const matches = typeof decision?.repository === 'string' && decision.repository.toLowerCase() === repository;
  if (matches && generation && status === 0 && decision.allowed === true && decision.reason === 'agent-os-custody') {
    return { repository, generation, allowed: true };
  }
  let reason = 'custody-config-unavailable';
  if (decision?.repository != null && !matches) reason = 'custody-target-ambiguous';
  else if (decision?.allowed === false && ['custody-target-ambiguous', 'custody-config-changing'].includes(decision.reason)) reason = decision.reason;
  else if (matches && generation && decision.allowed === false && decision.reason === 'custody-excluded') reason = decision.reason;
  return { repository, generation, reason };
}

function report(decision, surface, unknown = false) {
  if (decision.allowed) return null;
  const evidence = JSON.stringify({ surface, ...decision,
    ...(unknown && { reason: 'custody-config-unavailable' }) });
  console.warn(`factory custody hold ${evidence}`);
  return evidence;
}

function readPolicy(command, args, options) {
  return new Promise(resolveResult => execFile(command, args, options, (error, stdout) => {
    resolveResult({ status: error ? error.code : 0, stdout });
  }));
}

// Admission shares flights and briefly caches policy decisions. Transport
// always reads live and invalidates admission on a changed decision or generation.
const admissions = new Map();
const admissionTtlMs = 5_000;
function invalidateAdmission(key, decision) {
  const cached = admissions.get(key);
  if (cached && (cached.allowed !== Boolean(decision.allowed) || cached.generation !== decision.generation)) {
    admissions.delete(key);
  }
}

export async function factoryCustodyHold(target, surface, { env = process.env, run = readPolicy,
  signal, admission = false, fallbackExclusions, exclusions = factoryCustodyExclusions(env, fallbackExclusions) } = {}) {
  const repository = factoryCustodyRepository(target);
  const unknown = exclusions === null;
  if (!factoryCustodyApplies(repository, exclusions)) {
    if (repository) admissions.delete(`${policyCommand(repository, env)[0]}\0${repository}`);
    return null;
  }
  if (!repository) return report(assess(repository), surface, unknown);
  const [command, args] = policyCommand(repository, env);
  const read = async () => {
    try {
      return assess(repository, await run(command, args, { ...policyOptions, env, signal }));
    } catch { return assess(repository); }
  };
  const key = `${command}\0${repository}`;
  if (!admission || signal || run !== readPolicy || env !== process.env) {
    const decision = await read();
    if (run === readPolicy && env === process.env) invalidateAdmission(key, decision);
    return report(decision, surface, unknown);
  }
  const topPath = env.AGENT_OS_CONFIG_PATH || DEFAULT_TOP_LEVEL_PATH;
  const scope = JSON.stringify([unknown, topPath, env.AGENT_OS_PROFILE || '',
    custodyConfigPaths(topPath).map(configFileIdentity)]);
  const existing = admissions.get(key);
  if (existing?.scope === scope && existing.expires > performance.now()) {
    return report(await existing.proof, surface, unknown);
  }
  if (admissions.size >= 256) admissions.delete(admissions.keys().next().value);
  const entry = { scope, expires: Infinity };
  entry.proof = read().then(decision => {
    entry.generation = decision.generation;
    entry.allowed = Boolean(decision.allowed);
    entry.expires = decision.allowed || unknown ? performance.now() + admissionTtlMs : 0;
    return decision;
  });
  admissions.set(key, entry);
  return report(await entry.proof, surface, unknown);
}

function refuse(hold) {
  if (hold) throw Object.assign(new Error(`factory custody hold ${hold}`),
    { code: 'FACTORY_CUSTODY_HELD', factoryCustody: JSON.parse(hold) });
}

export async function requireFactoryCustody(target, surface, options) {
  refuse(await factoryCustodyHold(target, surface, options));
}

function requireFactoryCustodySync(target, surface, exclusions) {
  const repository = factoryCustodyRepository(target);
  if (!factoryCustodyApplies(repository, exclusions)) return;
  if (!repository) return refuse(report(assess(repository), surface, exclusions === null));
  const [command, args] = policyCommand(repository, process.env);
  const result = spawnSync(command, args, {
    ...policyOptions, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const decision = assess(repository, result);
  invalidateAdmission(`${command}\0${repository}`, decision);
  refuse(report(decision, surface, exclusions === null));
}

// Walk executable definitions and skip nested selections, variable defaults,
// strings and comments. A mixed read/write document always needs custody.
export function isGraphqlRead(document) {
  if (typeof document !== 'string') return false;
  const lexer = /(?:[\s,\uFEFF]+|#[^\r\n]*|"""(?:\\"""|(?!""")[\s\S])*"""|"(?:\\.|[^"\\\r\n])*"|[_A-Za-z][_0-9A-Za-z]*|.)/gy;
  const stack = [];
  let definition, query = false;
  while (lexer.lastIndex < document.length) {
    const token = lexer.exec(document)?.[0];
    if (!token) return false;
    if (/^[\s,\uFEFF#]/.test(token)) continue;
    if (!definition) {
      if (token === 'query' || token === '{') query = true;
      else if (token !== 'fragment') return false;
      definition = token;
    }
    if ('{(['.includes(token)) stack.push(token);
    if ('})]'.includes(token)) {
      if (stack.pop() !== { '}': '{', ')': '(', ']': '[' }[token]) return false;
      if (token === '}' && !stack.length) definition = undefined;
    }
  }
  return query && !definition;
}

function queryFile(path, cwd) {
  let fd;
  try {
    const root = cwd instanceof URL ? fileURLToPath(cwd) : cwd;
    fd = openSync(isAbsolute(path) ? path : resolve(root || process.cwd(), path), constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(65_537);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length);
      if (!count) return buffer.toString('utf8', 0, length);
      length += count;
    }
  } catch { /* Leave unreadable input subject to write admission. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

function githubCommand(args) {
  let command = 0;
  while (command < args.length) {
    const arg = args[command];
    if (['--repo', '-R', '--hostname'].includes(arg)) command += 2;
    else if (/^(?:--(?:repo|hostname)=|-R\S)/.test(arg)) command += 1;
    else break;
  }
  return command;
}

export function ghCreateRepositoryScope(args, fallbackExclusions) {
  const command = githubCommand(args);
  if (args[command] === 'pr' && args[command + 1] === 'create' && !args.some(arg =>
    /^(?:--repo(?:=|$)|-R)/.test(arg))) {
    return factoryCustodyExclusions(process.env, fallbackExclusions);
  }
}

function ghWrite(args, { input, cwd, env = process.env, factoryCustodyRepo } = {}) {
  const command = githubCommand(args);
  const [kind, action] = args.slice(command);
  let graphql = false;
  let transport = args;
  if (kind === 'api') {
    const methods = [], queries = [];
    let hasBody = false, inputPath, endpoint;
    for (let i = command + 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--') {
        endpoint ??= args[i + 1];
        break;
      }
      const flag = /^(--(?:method|raw-field|field|input)(?:=(.*))?|(-X|-f|-F)(.*))$/s.exec(arg);
      if (!flag) {
        if (['-H', '--header', '--hostname', '--jq', '-q', '--template', '-t', '--cache', '--preview'].includes(arg)) i++;
        else if (!arg.startsWith('-')) endpoint ??= arg;
        continue;
      }
      const [, full, equal, short, attached] = flag;
      const name = short || full.split('=', 1)[0];
      const start = i;
      const value = equal ?? (attached ? attached.replace(/^=/, '') : args[++i]);
      if (name === '--method' || name === '-X') methods.push(value);
      else {
        hasBody = true;
        if (name === '--input') inputPath = value;
        else if (value?.startsWith('query=')) {
          let query = value.slice(6);
          if (['-F', '--field'].includes(name) && query.startsWith('@')) {
            query = query !== '@-' ? queryFile(query.slice(1), cwd) : null;
            queries.push({ query, start, count: i - start + 1, file: true });
          } else queries.push({ query });
        }
      }
    }
    graphql = /^(?:\/?graphql|https:\/\/api\.github\.com\/graphql)$/.test(endpoint || '');
    if (methods.length ? methods.every(method => /^(GET|HEAD)$/i.test(method)) : !hasBody) return { transport };
    if (graphql) {
      if (inputPath !== undefined) {
        let query;
        try { if (inputPath === '-') query = JSON.parse(input).query; } catch { /* Hold unbound writes. */ }
        if (isGraphqlRead(query)) return { transport };
      } else if (queries.length === 1 && isGraphqlRead(queries[0].query)) {
        const { query, file, start, count } = queries[0];
        if (file) {
          // Send the same bytes we classified even if the file is replaced.
          transport = [...args.slice(0, start), '--raw-field', `query=${query}`, ...args.slice(start + count)];
        }
        return { transport };
      }
    }
  } else if (!(kind === 'pr' && ['close', 'comment', 'create', 'edit', 'merge', 'ready',
    'reopen', 'review', 'update-branch'].includes(action)) && !(kind === 'workflow' && action === 'run') &&
    !(kind === 'run' && ['cancel', 'rerun', 'delete'].includes(action)) &&
    !(kind === 'label' && ['create', 'delete', 'edit'].includes(action))) return { transport };

  const host = args.reduce((current, arg, i) => arg === '--hostname' ? args[i + 1]
    : arg.startsWith('--hostname=') ? arg.slice(11) : current, env.GH_HOST || 'github.com');
  const target = host?.toLowerCase() === 'github.com' ?
    githubTargetRepo(args, { preferRequestDestination: true }) || (graphql ? factoryCustodyRepo ?? null : null) : null;
  return { transport, target };
}

export async function checkGhFactoryWrite(args, options, scope = factoryCustodyExclusions) {
  if (Array.isArray(scope) && !factoryCustodyEnabled(scope)) return args;
  const { transport, target } = ghWrite(args, options);
  if (target === undefined) return transport;
  const exclusions = typeof scope === 'function' ? scope() : scope;
  await requireFactoryCustody(target, 'review-service-gh', { signal: options?.signal, exclusions });
  return transport;
}

export function checkGhFactoryWriteSync(args, options, scope = factoryCustodyExclusions) {
  if (Array.isArray(scope) && !factoryCustodyEnabled(scope)) return args;
  const { transport, target } = ghWrite(args, options);
  if (target === undefined) return transport;
  const exclusions = typeof scope === 'function' ? scope() : scope;
  requireFactoryCustodySync(target, 'review-service-gh', exclusions);
  return transport;
}
