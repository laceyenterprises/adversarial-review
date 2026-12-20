import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
// Read-only app boundary. No local ledger or filesystem fallback is permitted.
import { loadAppSdkSync } from './app-sdk-loader.mjs';
import { isTransientAppContractError, withAppContractTransientRetry } from './app-contract-retry.mjs';
import { observeSynchronousChild } from './watcher-latency.mjs';
import { resolveHqRoot } from './hq-root.mjs';

let cachedSession;
const WORKER_REGISTRY_TTL_MS = 60_000;
// Only async app-session reads populate this cache. Sync model resolution must
// never register a session or issue a physical request, even after TTL expiry.
const workerRegistries = new Map();
const workerRegistryReads = new Map();
// Diagnostics never satisfy readiness or suppress a new async read. Keep only
// redacted evidence so a subsequent sync selection can name the last refusal.
const workerRegistryFailures = new Map();
function registryKey(args) {
  return sessionKey(options(args));
}
function registryEntry(store, key, session) {
  return store.get(key)?.get(session);
}
function setRegistryEntry(store, key, session, entry) {
  if (!store.has(key)) store.set(key, new Map());
  store.get(key).set(session, entry);
}
function deleteRegistryEntry(store, key, session, expected) {
  const entries = store.get(key);
  if (entries?.get(session) !== expected) return;
  entries.delete(session);
  if (entries.size === 0) store.delete(key);
}
function registryFresh(key, session, now = Date.now()) {
  const entry = registryEntry(workerRegistries, key, session);
  if (!entry) return null;
  if (now >= entry.at && now - entry.at < WORKER_REGISTRY_TTL_MS) return entry;
  deleteRegistryEntry(workerRegistries, key, session, entry);
  return null;
}
export function resolveDispatchHqRoot(args = {}) {
  const env = args.env ?? process.env;
  return args.connectOptions?.hq_root ?? (args.hqRoot
    || env.APP_CONTRACT_HQ_ROOT || env.HQ_ROOT || env.AGENT_OS_HQ_ROOT
    || process.env.APP_CONTRACT_HQ_ROOT || process.env.HQ_ROOT || resolveHqRoot(env));
}
function options(args) {
  const env = args.env ?? process.env;
  return { app_id: 'adversarial-review', mode: 'agent-os',
    endpoint_url: env.APP_CONTRACT_ENDPOINT_URL,
    ...args.connectOptions,
    hq_root: resolveDispatchHqRoot(args),
    request_timeout_ms: args.timeoutMs ?? loadAwareTimeoutMs(8_000) };
}
function synchronousOptions(args) {
  const config = options(args);
  const session = cachedSession?.key === sessionKey(config) ? cachedSession.session : null;
  return { ...config, session_token: config.session_token || session?.sessionToken,
    endpoint_url: config.endpoint_url || session?.endpoint_url };
}
function sessionKey(config) {
  return JSON.stringify(Object.fromEntries(Object.entries(config)
    .filter(([key]) => key !== 'request_timeout_ms')
    .sort(([a], [b]) => a.localeCompare(b))));
}
// The composition seam accepts a packaged SDK session (also used by offline
// consumer fixtures); policy callers never select a ledger backend.
export const dispatchReadTransport = {
  sdk: loadAppSdkSync,
  async lookup(selector, args = {}) {
    const env = args.env ?? process.env;
    if (!args.dispatchSession) {
      if (selector.observation) assertObservationsEnabled(env);
      else assertReadsEnabled(env);
    }
    const ownId = env.HQ_LAUNCH_REQUEST_ID;
    if (!args.dispatchSession && ownId && !selector.include_retry_chain
      && selector.launch_request_ids?.length === 1 && selector.launch_request_ids[0] === ownId
      && (env.HCP_TOKEN_PATH || env.HCP_TOKEN || env.HCP_BEARER_TOKEN)) {
      return dispatchReadTransport.sdk().readHcpDispatchLookup(selector, {token_path:env.HCP_TOKEN_PATH,
        token:env.HCP_TOKEN || env.HCP_BEARER_TOKEN, endpoint_url:env.HCP_BASE_URL,
        request_timeout_ms:args.timeoutMs ?? loadAwareTimeoutMs(8_000)});
    }
    const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
    if (args.dispatchSession) return args.dispatchSession.dispatchLookup(selector);
    const session = await registeredSession(args);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error('dispatch lookup timed out'), {code:'ETIMEDOUT'});
    // SDK 0.9.0 exposes a public token-based read with a per-request physical
    // HTTP timeout. Do not mutate a shared session's timeout across callers.
    return dispatchReadTransport.sdk().readSessionDispatchLookup(selector, {
      session_token: session.sessionToken, endpoint_url: session.endpoint_url,
      request_timeout_ms: remaining,
    });
  },
  observationSync(selector, args = {}) {
    if (!args.workerObservationSyncImpl) assertObservationsEnabled(args.env ?? process.env);
    // Reuse the SDK session established by async reads. Never register from a
    // synchronous accounting call or borrow a token from another endpoint.
    const config = synchronousOptions(args);
    const session = args.preparedObservationSession;
    if (session) {
      config.session_token = session.sessionToken;
      config.endpoint_url = session.endpoint_url ?? config.endpoint_url;
    }
    return observeSynchronousChild('node', () =>
      (args.workerObservationSyncImpl ?? dispatchReadTransport.sdk().readWorkerObservationsSync)(selector, config));
  },
  async hostServices(request, args = {}) {
    const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
    const read = async () => {
      if (args.dispatchSession) return args.dispatchSession.hostServices(request.action, request);
      const session = await registeredSession(args);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Object.assign(new Error('host observation timed out'), {code: 'ETIMEDOUT'});
      try {
        return await dispatchReadTransport.sdk().readSessionHostServices(request, {
          session_token: session.sessionToken, endpoint_url: session.endpoint_url,
          request_timeout_ms: remaining,
        });
      } catch (error) {
        if (cachedSession?.session === session) cachedSession = null;
        throw error;
      }
    };
    if (request.action !== 'worker_registry') return boundedCall(read, args);
    const key = registryKey(args);
    const session = args.dispatchSession;
    const cached = registryFresh(key, session);
    if (cached) return cached.reply;
    const pending = registryEntry(workerRegistryReads, key, session);
    if (pending) return pending.promise;
    const entry = {};
    setRegistryEntry(workerRegistryReads, key, session, entry);
    entry.promise = boundedCall(read, args).then(reply => {
      if (registryEntry(workerRegistryReads, key, session) === entry) {
        if (reply?.schema_version === 1 && reply.status === 'found'
          && reply.data?.classes && typeof reply.data.classes === 'object' && !Array.isArray(reply.data.classes)) {
          setRegistryEntry(workerRegistries, key, session, {at: Date.now(), reply});
          const failure = registryEntry(workerRegistryFailures, key, session);
          if (failure) deleteRegistryEntry(workerRegistryFailures, key, session, failure);
        } else {
          const prior = registryEntry(workerRegistries, key, session);
          if (prior) deleteRegistryEntry(workerRegistries, key, session, prior);
          setRegistryEntry(workerRegistryFailures, key, session, hostObservationFailure(reply));
        }
      }
      return reply;
    }).catch(error => {
      if (registryEntry(workerRegistryReads, key, session) === entry) {
        const prior = registryEntry(workerRegistries, key, session);
        if (prior) deleteRegistryEntry(workerRegistries, key, session, prior);
        setRegistryEntry(workerRegistryFailures, key, session, hostObservationFailure(error));
      }
      throw error;
    }).finally(() => deleteRegistryEntry(workerRegistryReads, key, session, entry));
    return entry.promise;
  },
  hostServicesSync(request, args = {}) {
    if (request.action === 'worker_registry') {
      const cached = registryFresh(registryKey(args), args.dispatchSession, args.nowMs ?? Date.now());
      if (!cached) {
        const failure = registryEntry(workerRegistryFailures, registryKey(args), args.dispatchSession)
          ?? hostObservationFailure();
        throw Object.assign(new Error(`worker registry read refused: ${failure.reason} (${failure.detail})`),
          failure, {code: 'registry-unavailable',
            failureClass: failure.retryable ? 'reviewer-model-unresolved' : 'reviewer-configuration-error'});
      }
      return cached.reply;
    }
    return dispatchReadTransport.sdk().readHostServicesSync(request, synchronousOptions(args));
  },
  lookupSync(selector, args = {}) {
    if (!args.dispatchLookupSyncImpl) assertReadsEnabled(args.env ?? process.env);
    return observeSynchronousChild('node', () =>
      (args.dispatchLookupSyncImpl ?? dispatchReadTransport.sdk().readDispatchLookupSync)(selector, synchronousOptions(args)));
  },
};
async function registeredSession(args) {
  const config = options(args);
  const key = sessionKey(config);
  if (config.session_token) return {sessionToken:config.session_token,
    endpoint_url:config.endpoint_url ?? (args.env ?? process.env).APP_CONTRACT_ENDPOINT_URL};
  if (cachedSession?.key !== key) {
    cachedSession = {key, config, promise:dispatchReadTransport.sdk().connect(config)};
  }
  const entry = cachedSession;
  try {
    const session = await entry.promise;
    if (cachedSession === entry) entry.session = session;
    return session;
  } catch (error) {
    if (cachedSession === entry) cachedSession = null;
    throw error;
  }
}

// Cold CLI composition roots register once before entering synchronous capture
// loops. Failure is explicit; no sync call registers or opens private OS state.
export async function prepareWorkerObservationSession(args = {}) {
  try {
    assertObservationsEnabled(args.env ?? process.env);
    const session = await boundedCall(() => registeredSession(args), args);
    return {ok:true, session};
  } catch (error) {
    // A caller's deadline or abort only ends its wait. The registration
    // promise owns cache cleanup when connecting actually fails.
    return unavailable(error);
  }
}

// Composition roots explicitly opt into the review app's existing read grants.
// The watcher and cold rescue CLI must warm the same session before sync reads.
export async function prepareDispatchReadContext(args = {}) {
  const env = args.env ?? process.env;
  const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
  try {
    // Opt-in retries share one caller deadline, including backoff and HTTP time.
    await boundedCall(() => withAppContractTransientRetry(() => {
      args.signal?.throwIfAborted();
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Object.assign(new Error('session bootstrap timed out'), { code: 'ETIMEDOUT' });
      return registeredSession({ ...args, timeoutMs: remaining });
    }, { maxAttempts: args.maxAttempts ?? 1 }), args);
    env.ADVERSARIAL_DISPATCH_READS_ENABLED = '1';
    env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED = '1';
    return {ok: true};
  } catch (error) {
    cachedSession = null;
    // Never return SDK messages: they can carry credentials or response data.
    const detail = error?.code === 'ENOENT'
      || error?.message === 'agent-os mode requires a bootstrap token or bootstrap token file'
      ? 'bootstrap-credential-missing'
      : ['EACCES', 'EPERM'].includes(error?.code) ? 'bootstrap-credential-unreadable'
        : error?.code === 'ETIMEDOUT' ? 'session-bootstrap-timeout' : 'session-bootstrap-failed';
    return {ok: false, reason: 'dispatch-context-unavailable', detail};
  }
}

export async function readDispatchLaunches(selector, args = {}) {
  try { return checked(await retryingDispatchLookup(selector, args), selector); }
  catch (error) {
    cachedSession = null;
    return dispatchLookupFailure(error);
  }
}
export function readDispatchLaunchesSync(selector, args = {}) {
  try { return checked(dispatchReadTransport.lookupSync(selector, args), selector); }
  catch (error) { return dispatchLookupFailure(error); }
}
function dispatchLookupFailure(error) {
  const failure = unavailable(error);
  if (error?.code === 'DISPATCH_READ_DISABLED') return { ...failure, dispatchReadDisabled: true };
  const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
  const scopeDenied = !failure.transient && !failure.timedOut
    && (status === 403
      || ['scope_denied', 'read_scope_denied', 'dispatch_read_scope_denied', 'dispatch_scope_denied'].includes(error?.code)
      || /^app-contract (?:403|scope_denied|read_scope_denied|dispatch_read_scope_denied|dispatch_scope_denied)\b/.test(error?.message ?? ''));
  // Keep only a fixed refusal signal; producer messages may contain secrets.
  const selectorRefused = !failure.transient && !failure.timedOut
    && ([400, 403].includes(status)
      || ['invalid_selector', 'unsupported_selector', 'scope_denied', 'read_scope_denied',
        'dispatch_read_scope_denied', 'dispatch_scope_denied'].includes(error?.code)
      || /^app-contract (?:400|403|invalid_selector|unsupported_selector|scope_denied|read_scope_denied|dispatch_read_scope_denied|dispatch_scope_denied)\b/.test(error?.message ?? ''));
  return selectorRefused ? { ...failure, selectorRefused: true, ...(scopeDenied ? { scopeDenied } : {}) } : failure;
}
function checked(result, selector) {
  const evidence = dispatchReadTransport.sdk().readDispatchLookupResult(result);
  if (!evidence.available) return {ok:false,reason:evidence.reason};
  // A grant-filtered reply cannot certify absence outside that grant. Retain
  // ownership until the producer can attest complete authorization scope.
  if (!evidence.found && !completeAbsence(result, selector)) return unprovenAbsence();
  return { ok: true, rows: result.items, roots: result.roots, retryEdges: result.retry_edges,
    ...(!evidence.found ? { absenceProof: result.absence_proof } : {}),
    target: { backend: 'app-contract', source: 'app-sdk' } };
}

// This additive producer envelope passes unchanged through released SDK 0.8/0.9
// transports. Traversal completeness, grants or emptiness alone are insufficient.
function completeAbsence(result, selector) {
  const proof = result.absence_proof;
  const keys = Object.keys(selector).sort();
  const scoped = keys.includes('project_ref') || keys.includes('repo');
  // The producer reserves this grant ID for an unfiltered canonical CWP key
  // lookup, including rows outside the caller's project and repo grants.
  // The producer owns the native submission-lock check; the envelope has no
  // separate lock attestation. This consumer validates the grant and selector.
  const cwpScope = keys.length === 2 && keys[0] === 'idempotency_key' && keys[1] === 'repo'
    && /^cwp-[0-9a-f]{24}$/.test(selector.idempotency_key)
    && proof?.grant_id === 'cwp-repository-dispatch-read';
  if (scoped && (typeof selector.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(selector.repo)
    || (!cwpScope && (typeof selector.project_ref !== 'string' || !selector.project_ref.trim())))) return false;
  const identityKeys = keys.filter(key => !scoped || !['project_ref', 'repo'].includes(key));
  const exactKey = identityKeys.length === 1 && identityKeys[0] === 'idempotency_key';
  const exactTicket = identityKeys.length === 2 && identityKeys[0] === 'requested_at_or_after' && identityKeys[1] === 'ticket_ref';
  if ((!exactKey && !exactTicket) || result.scope_complete !== true
    || proof?.version !== 1 || proof.kind !== 'canonical-exact-selector-absence'
    || typeof proof.grant_id !== 'string' || !proof.grant_id.trim() || proof.grant_id.length > 256
    || typeof proof.observed_at !== 'string' || !Number.isFinite(Date.parse(proof.observed_at))
    || !proof.selector || Object.keys(proof.selector).length !== keys.length) return false;
  return keys.every(key => Object.hasOwn(proof.selector, key)
    && selector[key] !== undefined && proof.selector[key] === selector[key]);
}
export function launchProbe(result, launchRequestId, includeRetryChain) {
  if (!result.ok) return result;
  const row = result.rows.find(row => row.launch_request_id === launchRequestId);
  if (!row) return { ...unprovenAbsence(), launchRequestId };
  return { ok: true, row, target: result.target, ...(includeRetryChain ? {
    retryChain: dispatchReadTransport.sdk().dispatchRetryDescendants(result.rows, result.retryEdges, launchRequestId),
    retryEdges: result.retryEdges,
  } : {}) };
}

// Bound caller settlement across registration and lookup. SDK HTTP requests
// also receive the remaining physical timeout. AbortSignal settlement does not
// imply physical cancellation; SDK 0.9.0 has no AbortSignal API.
// One retry shares the caller's original deadline, including registration and
// retry delay. Never grant another full timeout or retry after abort/expiry.
async function retryingDispatchLookup(selector, args) {
  const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
  return boundedCall(() => withAppContractTransientRetry(async () => {
    args.signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error('dispatch lookup timed out'), {code:'ETIMEDOUT'});
    try {
      return await dispatchReadTransport.lookup(selector, {...args, timeoutMs: remaining});
    } catch (error) {
      cachedSession = null;
      throw error;
    }
  }, {maxAttempts: 2}), args);
}

async function boundedLookup(selector, args) {
  return boundedCall(() => dispatchReadTransport.lookup(selector, args), args);
}
async function boundedCall(call, args) {
  const signal = args.signal;
  signal?.throwIfAborted();
  let timer, onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => reject(Object.assign(new Error('dispatch lookup timed out'),
      { code: 'ETIMEDOUT' })), args.timeoutMs ?? loadAwareTimeoutMs(8_000));
  });
  try { return await Promise.race([call(), stopped]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
}
function unavailable(error) {
  const transient = isTransientAppContractError(error);
  // Error messages can contain endpoint credentials or producer response data.
  return { ok: false, reason: 'dispatch-read-unavailable', transient,
    timedOut: error?.code === 'ETIMEDOUT',
    detail: error?.code === 'WORKER_OBSERVATION_DISABLED' ? 'worker observations disabled'
      : error?.code === 'DISPATCH_READ_DISABLED' ? 'dispatch lookup disabled'
      : error?.name === 'AbortError' ? 'dispatch lookup aborted'
      : transient ? 'transient dispatch lookup failure' : 'dispatch lookup failed' };
}

// As with unavailable(), never copy a message, response body, endpoint, token
// or arbitrary producer detail. The host-services contract has one required
// capability; emitting that fixed name cannot disclose producer-controlled text.
export function hostObservationFailure(value) {
  const code = value?.code ?? value?.error?.code;
  const status = Number(value?.statusCode ?? value?.response?.status ?? value?.status);
  const marker = String(value?.message ?? '').match(/^(?:app-contract )?(?:403 )?([a-z0-9_.-]+):/i)?.[1];
  const envelope = value?.schema_version === 1 ? value.status : undefined;
  const signals = [code, marker, envelope, value?.reason];
  if (signals.some(signal => ['entitlement_denied', 'entitlement-denied', 'not_entitled', 'not-entitled'].includes(signal))
    || [401, 403].includes(status) || ['401', '403'].includes(marker)) {
    return {ok: false, reason: 'entitlement-denied', detail: 'host.observations.read', retryable: false};
  }
  if (signals.some(signal => ['not_found', 'not-found'].includes(signal)) || status === 404 || marker === '404') {
    return {ok: false, reason: 'not-found', detail: 'host observation not found', retryable: false};
  }
  if (signals.some(signal => ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'timeout'].includes(signal))
    || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(value?.cause?.code)
    || value?.name === 'TimeoutError' || status === 408 || status === 504
    || /\b(?:timeout|timed out)\b/i.test(value?.message ?? '')) {
    return {ok: false, reason: 'timeout', detail: 'host observation timed out', retryable: true};
  }
  return {ok: false, reason: 'unavailable', detail: 'host observation unavailable', retryable: true};
}

function assertReadsEnabled(env) {
  if (env.ADVERSARIAL_DISPATCH_READS_ENABLED !== '1') {
    throw Object.assign(new Error('dispatch lookup disabled'), { code: 'DISPATCH_READ_DISABLED' });
  }
}

function assertObservationsEnabled(env) {
  if (env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED !== '1') {
    throw Object.assign(new Error('worker observations disabled'), {code:'WORKER_OBSERVATION_DISABLED'});
  }
}

function unprovenAbsence() {
  return { ok: false, reason: 'dispatch-read-unavailable', detail: 'dispatch absence scope unproven' };
}


// Workspace selectors are bounded by the producer's 10,001-slot inventory.
// An exact worker needs one page; branch/repo/presence scopes may exhaust that
// bounded inventory. Unscoped compatibility scans keep a 1,000-row budget.
function observationPaging(selector) {
  const limit = selector.limit ?? 100;
  const scoped = selector.observation === 'workspaces'
    && (selector.repo || selector.branch || selector.exclude_absent === true);
  const maxPages = selector.observation === 'workspaces' && selector.worker_id ? 1
    : scoped ? Math.ceil(10001 / limit) : selector.observation === 'workspaces' ? Math.ceil(1000 / limit) : 10;
  return {limit, maxPages};
}
function truncatedObservation(rows, observation, nextOffset, failure = {
  reason:'worker-observation-truncated', detail:'observation page limit reached',
}) {
  const result = observationRows(rows, observation);
  if (!result.ok) return result;
  // Partial rows remain inspectable, but existing custody/accounting callers
  // must explicitly opt in instead of treating ok as a complete inventory.
  return {...result, ...failure, ok:false, complete:false, truncated:true, nextOffset};
}

export async function readWorkerObservation(selector, args = {}) {
  const rows = [];
  let offset = 0;
  const incomplete = failure => args.includePartialWorkspaceRows === true
    && selector.observation === 'workspaces' && rows.length
    ? truncatedObservation(rows, selector.observation, offset, failure)
    : failure;
  try {
    const {limit, maxPages} = observationPaging(selector);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return {ok:false,reason:'worker-observation-unavailable'};
    const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
    for (let page = 0; page < maxPages; page++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return incomplete({ok:false,reason:'worker-observation-unavailable'});
      const reply = await boundedLookup({...selector, limit, offset}, {...args,timeoutMs:remaining});
      const evidence = checkedObservation(reply, selector, offset);
      if (!evidence.ok) return incomplete(evidence);
      if (evidence.notLive) return {...observationRows([], selector.observation),outcome:'not-live'};
      rows.push(...evidence.rows);
      if (reply.complete) return {...observationRows(rows, selector.observation),complete:true,truncated:false};
      offset = reply.next_offset;
    }
    return truncatedObservation(rows, selector.observation, offset);
  } catch (error) {
    if (!(args.preserveSessionOnTimeout === true && hostObservationFailure(error).reason === 'timeout')) {
      cachedSession = null;
    }
    return incomplete(observationFailure(error));
  }
}
export function readWorkerObservationSync(selector, args = {}) {
  try {
    const rows = [];
    const {limit, maxPages} = observationPaging(selector);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return {ok:false,reason:'worker-observation-unavailable'};
    let offset = 0;
    const deadline = Date.now() + (args.timeoutMs ?? loadAwareTimeoutMs(8_000));
    for (let page = 0; page < maxPages; page++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return {ok:false,reason:'worker-observation-unavailable'};
      const reply = dispatchReadTransport.observationSync({...selector,limit,offset}, {...args,timeoutMs:remaining});
      const evidence = checkedObservation(reply, selector, offset);
      if (!evidence.ok) return evidence;
      if (evidence.notLive) return {...observationRows([], selector.observation),outcome:'not-live'};
      rows.push(...evidence.rows);
      if (reply.complete) return {...observationRows(rows, selector.observation),complete:true,truncated:false};
      offset = reply.next_offset;
    }
    return truncatedObservation(rows, selector.observation, offset);
  } catch (error) { cachedSession = null; return observationFailure(error); }
}
function observationFailure(error) {
  if (Number(error?.status ?? error?.statusCode ?? error?.response?.status) === 403
    || ['scope_denied','read_scope_denied','dispatch_read_scope_denied','dag_read_scope_denied'].includes(error?.code)
    || /^app-contract (?:403|scope_denied|read_scope_denied|dispatch_read_scope_denied|dag_read_scope_denied)\b/.test(error?.message ?? '')) {
    return {ok:false,reason:'worker-observation-scope-denied'};
  }
  return unavailable(error);
}
function observationRows(rows, observation) {
  if (!rows.length && ['workers','sessions','provenance'].includes(observation)) return {ok:false,reason:'worker-observation-inconclusive',detail:'authorized observation returned no rows'};
  const identity = {workspaces:'workspace_id',workers:'run_id',sessions:'session_id',provenance:'launch_request_id',completions:'completion_id',dag_runs:'run_id',execution_verdicts:'verdictId',hardening_contracts:'contract_id',hardening_records:'record_id',hardening_exposure:'contract_id'}[observation];
  if (rows.some(row => typeof row?.[identity] !== 'string' || !row[identity].trim())
    || new Set(rows.map(row => row[identity])).size !== rows.length) return {ok:false,reason:'worker-observation-unavailable'};
  return {ok:true,rows,row:rows[0],target:{backend:'app-contract',source:'app-sdk'}};
}
function checkedObservation(reply, selector, offset) {
  // The producer's explicit refusal is distinct from an empty authorized page.
  // Unknown statuses always remain unavailable, including on later pages.
  if (reply?.schema_version === 1 && reply.observation === selector.observation
    && reply.status === 'scope_denied') return {ok:false,reason:'worker-observation-scope-denied'};
  if (reply?.schema_version === 1 && selector.observation === 'dag_runs'
    && reply.observation === 'dag_runs' && reply.status === 'not_live'
    && offset === 0 && reply.complete === true && reply.next_offset === null
    && reply.scope_complete === false && reply.mutation_authority === false
    && Array.isArray(reply.items) && reply.items.length === 0) return {ok:true,rows:[],notLive:true};
  const evidence = dispatchReadTransport.sdk().readWorkerObservations(reply);
  if (!evidence.available || reply.observation !== selector.observation
    || !reply.complete && (reply.next_offset !== offset + evidence.items.length || !evidence.items.length)) {
    return {ok:false, reason:'worker-observation-unavailable'};
  }
  return {ok:true,rows:evidence.items};
}

// Compatibility callers requesting the latest matching receipt do not claim a
// complete inventory. Keep the page's completeness distinct from row validity.
export async function readWorkerObservationPage(selector, args = {}) {
  const limit = selector.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return {ok:false,reason:'worker-observation-unavailable'};
  try {
    const reply = await boundedLookup({...selector, limit, offset:0}, args);
    const evidence = checkedObservation(reply, selector, 0);
    if (!evidence.ok) return evidence;
    if (evidence.rows.length > limit) return {ok:false,reason:'worker-observation-unavailable'};
    return {...observationRows(evidence.rows, selector.observation), complete:reply.complete};
  } catch (error) { cachedSession=null; return observationFailure(error); }
}
export async function readLatestReviewObservation(selector, args = {}) {
  return readWorkerObservationPage({...selector, limit:1}, args);
}
export function readLatestReviewObservationSync(selector, args = {}) {
  try {
    const reply=dispatchReadTransport.observationSync({...selector,limit:1,offset:0},args);
    const evidence=checkedObservation(reply,selector,0);
    if(!evidence.ok) return evidence;
    if(evidence.rows.length>1) return {ok:false,reason:'worker-observation-unavailable'};
    return {...observationRows(evidence.rows,selector.observation),complete:reply.complete};
  } catch(error) {cachedSession=null;return observationFailure(error);}
}
