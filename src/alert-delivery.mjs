import { loadAwareTimeoutMs, timerDelayMs } from './load-aware-timeout.mjs';
import { HAMMER_OWNER_PAGE_EVENTS, hammerOwnerRouteForPageEvent } from './ama/review-cycle-cap-route.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { resolveHomePath } from './account-home.mjs';
import { basename, dirname, join, normalize } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawn as spawnChild } from 'node:child_process';
import { promisify } from 'node:util';
import * as nodeTest from 'node:test';

import { writeFileAtomic } from './atomic-write.mjs';
import { resolveNodeBin } from './node-interpreter.mjs';
import { resolveDeployRoot } from './deploy-root.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY_SECRETS_SUBPATH = ['agents', 'clio', 'credentials', 'local'];
const DEFAULT_ALERT_BUS_URL = 'http://127.0.0.1:18799/hooks/wake';
const DEFAULT_ALERT_NAME = 'Adversarial Watcher Health';
const DEFAULT_ALERT_AGENT_ID = 'main';
const DEFAULT_ALERT_CHANNEL = 'telegram';
const DEFAULT_HTTP_TIMEOUT_MS = 5_000;
const ALERT_ROUTE_READ_TIMEOUT_MS = 5_000;
const ALERT_ROUTE_CACHE_TTL_MS = 15 * 60_000;
const OP_RATE_LIMIT_HELPER = fileURLToPath(new URL('../scripts/lib/op-resolve-with-rate-limit-backoff.sh', import.meta.url));
const execFileAsync = promisify(execFile);
const DEFAULT_RETRY_DELAY_MS = 5_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
const DEFAULT_STALE_INFLIGHT_AGE_MS = 120_000;
const DEFAULT_MAX_DELIVERY_ATTEMPTS = 8;
const DEFAULT_ARCHIVE_RETENTION_DAYS = 30;
const DEFAULT_ARCHIVE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const REVIEW_STALL_EVENT = 'adversarial_review.reviewer_stalled';
const HTTP_TIMEOUT_MS = Number(
  process.env.ALERT_HTTP_TIMEOUT_MS || process.env.HTTP_TIMEOUT_MS || DEFAULT_HTTP_TIMEOUT_MS
);
const TEL_COMMS_TELEMETRY_URL = new URL(
  '../../../modules/agent-gateway/lib/tel-comms-telemetry.mjs',
  import.meta.url
);

let telTelemetryPromise;
let activeDrainPromise = null;
let scheduledDrainTimer = null;
let scheduledDrainAtMs = null;
const archiveSweepAtByRoot = new Map();
const alertRoutes = new Map();
const alertRouteBackoffByCredential = new Map();

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function finiteNonNegativeNumber(value, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function resolveDefaultHooksTokenFile(fsImpl = { existsSync }, env = process.env) {
  const defaultTokenFile = resolveHomePath(env, '.config', 'adversarial-review', 'secrets', 'litellm-alert-bridge.token');
  if (defaultTokenFile && fsImpl.existsSync(defaultTokenFile)) return defaultTokenFile;
  // The legacy location lives under the configured deployment checkout.
  const deployRoot = resolveDeployRoot(env);
  if (deployRoot) {
    const legacyTokenFile = join(deployRoot, ...LEGACY_SECRETS_SUBPATH, 'litellm-alert-bridge.token');
    if (fsImpl.existsSync(legacyTokenFile)) return legacyTokenFile;
  }
  return defaultTokenFile;
}

function resolveHooksTokenFileFromRoot(root, fsImpl = { existsSync }) {
  const trimmedRoot = typeof root === 'string' ? root.trim() : '';
  if (!trimmedRoot) return null;
  const candidateTokenFile = join(trimmedRoot, 'litellm-alert-bridge.token');
  return fsImpl.existsSync(candidateTokenFile) ? candidateTokenFile : null;
}

function legacyAgentHooksUrlToWake(url) {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return null;
  return trimmed.replace(/\/hooks\/agent\/?$/u, '/hooks/wake');
}

function parseYamlStringValue(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readAlertBusUrlFromConfig(env = process.env, fsImpl = { readFileSync }) {
  const topPath = env.AGENT_OS_CONFIG_PATH || resolveHomePath(env, 'agent-os', 'config.yaml');
  if (!topPath) return null;
  let raw = null;
  try {
    raw = fsImpl.readFileSync(topPath, 'utf8');
  } catch {
    return null;
  }
  const lines = String(raw).split(/\r?\n/u);
  let inAgentGateway = false;
  for (const line of lines) {
    if (!inAgentGateway) {
      if (/^\s*agent_gateway:\s*(?:#.*)?$/u.test(line)) {
        inAgentGateway = true;
      }
      continue;
    }
    if (/^\s*(?:#.*)?$/u.test(line)) continue;
    if (/^\S/u.test(line)) break;
    const keyMatch = line.match(/^\s+alert_bus_url:\s*([^\n#]+?)\s*$/u);
    if (keyMatch?.[1]) return parseYamlStringValue(keyMatch[1]);
  }
  return null;
}

function resolveAlertBusUrl(env, {
  loadConfigRuntimeImpl = null,
  fsImpl = { readFileSync },
} = {}) {
  const envUrl = firstNonEmpty(
    env.AGENT_OS_GBI_ALERT_BUS_URL,
    env.AGENT_OS_AGENT_GATEWAY_ALERT_BUS_URL,
    env.AGENT_GATEWAY_ALERT_BUS_URL,
    legacyAgentHooksUrlToWake(env.AGENT_GATEWAY_AGENT_HOOKS_URL),
    legacyAgentHooksUrlToWake(env.OPENCLAW_AGENT_HOOKS_URL)
  );
  if (envUrl) return envUrl;
  if (typeof loadConfigRuntimeImpl === 'function') {
    try {
      const cfg = loadConfigRuntimeImpl({ env });
      return cfg.get('agent_gateway.alert_bus_url', DEFAULT_ALERT_BUS_URL);
    } catch {
      return DEFAULT_ALERT_BUS_URL;
    }
  }
  return readAlertBusUrlFromConfig(env, fsImpl) || DEFAULT_ALERT_BUS_URL;
}

function alertSinkRoot(rootDir = ROOT) {
  const normalizedRoot = normalize(String(rootDir || ''));
  const withoutTrailingSeparators = normalizedRoot.length > 1
    ? normalizedRoot.replace(/[\\/]+$/gu, '')
    : normalizedRoot;
  return withoutTrailingSeparators.endsWith('/data/alert-delivery')
    ? withoutTrailingSeparators
    : join(withoutTrailingSeparators, 'data', 'alert-delivery');
}

function resolveAlertSinkStateRoot(env = process.env, rootDir = ROOT) {
  const configured = firstNonEmpty(
    env.ADVERSARIAL_ALERT_DELIVERY_ROOT,
    env.AGENT_OS_ALERT_DELIVERY_STATE_DIR
  );
  if (configured) return configured;
  const ownerRoot = rootDir === ROOT ? resolveHomePath(env, '.config', 'adversarial-review') : rootDir;
  if (!ownerRoot) throw new Error('Alert delivery state requires an absolute account home or an explicit state root');
  return alertSinkRoot(ownerRoot);
}

function pendingDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'pending');
}

function inflightDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'inflight');
}

function deliveredDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'delivered');
}

function quarantineDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'quarantine');
}

function deadLetterDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'dead-letter');
}

function receiptDir(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'receipts');
}

function healthPath(rootDir = ROOT) {
  return join(alertSinkRoot(rootDir), 'health.json');
}

function ensureAlertSinkDirs(rootDir = ROOT, {
  existsSyncImpl = existsSync,
  mkdirSyncImpl = mkdirSync,
  statSyncImpl = statSync,
  geteuidImpl = typeof process.geteuid === 'function' ? () => process.geteuid() : null,
} = {}) {
  const sinkRoot = alertSinkRoot(rootDir);
  const ownerOptions = { existsSyncImpl, statSyncImpl, geteuidImpl };
  assertAlertSinkOwner(rootDir, ownerOptions);
  mkdirSyncImpl(sinkRoot, { recursive: true });
  assertAlertSinkOwner(rootDir, ownerOptions);
  for (const child of ['pending', 'inflight', 'delivered', 'quarantine', 'dead-letter', 'receipts']) {
    const childPath = join(sinkRoot, child);
    mkdirSyncImpl(childPath, { recursive: true });
    assertOwnedAlertDirectory(childPath, ownerOptions);
  }
}

function assertOwnedAlertDirectory(directoryPath, {
  statSyncImpl = statSync,
  geteuidImpl = typeof process.geteuid === 'function' ? () => process.geteuid() : null,
} = {}) {
  const directoryStat = statSyncImpl(directoryPath);
  if (typeof directoryStat?.isDirectory === 'function' && !directoryStat.isDirectory()) {
    throw new Error(`Alert delivery path ${directoryPath} is not a directory`);
  }
  if (typeof geteuidImpl !== 'function') return;
  const effectiveUid = geteuidImpl();
  if (Number.isInteger(directoryStat?.uid) && directoryStat.uid !== effectiveUid) {
    throw new Error(
      `Alert delivery directory ${directoryPath} is owned by uid ${directoryStat.uid}; `
      + `refusing cross-user access as uid ${effectiveUid}`
    );
  }
}

function assertAlertSinkOwner(rootDir = ROOT, {
  existsSyncImpl = existsSync,
  statSyncImpl = statSync,
  geteuidImpl = typeof process.geteuid === 'function' ? () => process.geteuid() : null,
} = {}) {
  if (typeof geteuidImpl !== 'function') return;
  let ownerBoundary = alertSinkRoot(rootDir);
  while (!existsSyncImpl(ownerBoundary)) {
    const parent = dirname(ownerBoundary);
    if (parent === ownerBoundary) break;
    ownerBoundary = parent;
  }
  const sinkStat = statSyncImpl(ownerBoundary);
  if (typeof sinkStat?.isDirectory === 'function' && !sinkStat.isDirectory()) {
    throw new Error(`Alert delivery owner boundary ${ownerBoundary} is not a directory`);
  }
  const effectiveUid = geteuidImpl();
  if (Number.isInteger(sinkStat?.uid) && sinkStat.uid !== effectiveUid) {
    throw new Error(
      `Alert delivery owner boundary ${ownerBoundary} is owned by uid ${sinkStat.uid}; `
      + `refusing cross-user write as uid ${effectiveUid}`
    );
  }
}

function makeAlertId(now = new Date()) {
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString().replace(/[:.]/gu, '-');
  return `alert-${stamp}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
}

function alertDocPath(rootDir, state, id) {
  return join(
    state === 'pending' ? pendingDir(rootDir)
      : state === 'inflight' ? inflightDir(rootDir)
        : state === 'dead-letter' ? deadLetterDir(rootDir)
          : deliveredDir(rootDir),
    `${id}.json`
  );
}

function receiptPath(rootDir, id, phase, at, attempt = 0) {
  const base = `${String(at).replace(/[:.]/gu, '-')}-${id}-${phase}`;
  return join(receiptDir(rootDir), attempt === 0 ? `${base}.json` : `${base}-${attempt}.json`);
}

function writeReceipt(rootDir, doc, phase, at, extra = {}) {
  const stamp = typeof at === 'string' ? at : new Date(at).toISOString();
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const filePath = receiptPath(rootDir, doc.id, phase, stamp, attempt);
    try {
      writeFileAtomic(filePath, `${JSON.stringify({
        id: doc.id,
        phase,
        at: stamp,
        event: doc.event || null,
        text: doc.text,
        attemptCount: doc.attemptCount || 0,
        createdAt: doc.createdAt,
        ...extra,
      }, null, 2)}\n`, { overwrite: false });
      return filePath;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
  }
  throw new Error(`Unable to allocate alert receipt path for ${doc.id}`);
}

function readHealth(rootDir = ROOT) {
  try {
    return JSON.parse(readFileSync(healthPath(rootDir), 'utf8'));
  } catch {
    return {
      ready: true,
      pendingCount: 0,
      lastQueuedAt: null,
      lastDeliveredAt: null,
      lastFailureAt: null,
      lastFailureReason: null,
      lastQueuedEvent: null,
      lastQuarantinedAt: null,
      lastQuarantinedFile: null,
      quarantineCount: 0,
      deadLetterCount: 0,
      lastDeadLetteredAt: null,
      lastDeadLetteredFile: null,
    };
  }
}

function writeHealth(rootDir, next) {
  writeFileAtomic(healthPath(rootDir), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function listAlertEntries(dirPath, readdirSyncImpl = readdirSync) {
  try {
    return readdirSyncImpl(dirPath).filter(name => name.endsWith('.json'));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function countDirEntries(dirPath, { readdirSyncImpl } = {}) {
  return listAlertEntries(dirPath, readdirSyncImpl).length;
}

function sweepAlertArchiveRetention(rootDir, {
  now = new Date(),
  retentionDays = DEFAULT_ARCHIVE_RETENTION_DAYS,
  statSyncImpl = statSync,
  rmSyncImpl = rmSync,
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const cutoffMs = nowMs - (positiveInteger(retentionDays, DEFAULT_ARCHIVE_RETENTION_DAYS)
    * 24 * 60 * 60 * 1000);
  let removed = 0;
  for (const directory of [deliveredDir(rootDir), receiptDir(rootDir)]) {
    let names;
    try {
      names = readdirSync(directory).filter((name) => name.endsWith('.json'));
    } catch {
      continue;
    }
    for (const name of names) {
      // This receipt is the once-per-digest contract, not a timed reminder.
      if (name.startsWith(`${sanitizeAlertIdPrefix('reviewer.agy_pinned_copy_stale')}-`)) continue;
      const filePath = join(directory, name);
      try {
        if (statSyncImpl(filePath).mtimeMs >= cutoffMs) continue;
        rmSyncImpl(filePath, { force: true });
        removed += 1;
      } catch {
        // Retention is best effort. Delivery and queue health remain authoritative.
      }
    }
  }
  return removed;
}

function setHealthQueued(rootDir, doc) {
  const prior = readHealth(rootDir);
  return writeHealth(rootDir, {
    ...prior,
    ready: false,
    pendingCount: countDirEntries(pendingDir(rootDir)),
    lastQueuedAt: doc.createdAt,
    lastQueuedEvent: doc.event || null,
  });
}

function setHealthFailed(rootDir, doc, error, failedAt) {
  const prior = readHealth(rootDir);
  return writeHealth(rootDir, {
    ...prior,
    ready: false,
    pendingCount: countDirEntries(pendingDir(rootDir)),
    lastFailureAt: failedAt,
    lastFailureReason: String(error?.message || error),
    lastQueuedEvent: doc.event || null,
  });
}

function setHealthQuarantined(rootDir, filePath, error, quarantinedAt) {
  const prior = readHealth(rootDir);
  return writeHealth(rootDir, {
    ...prior,
    ready: false,
    pendingCount: countDirEntries(pendingDir(rootDir)),
    quarantineCount: countDirEntries(quarantineDir(rootDir)),
    lastFailureAt: quarantinedAt,
    lastFailureReason: `quarantined ${basename(filePath)}: ${String(error?.message || error)}`,
    lastQuarantinedAt: quarantinedAt,
    lastQuarantinedFile: basename(filePath),
  });
}

function setHealthDeadLettered(rootDir, doc, error, deadLetteredAt, fsImpl) {
  const prior = readHealth(rootDir);
  const sev1 = alertPresentationForDoc(doc).severity === 'SEV1';
  return writeHealth(rootDir, {
    ...prior,
    ...scanAlertReadiness(rootDir, prior.lastDeliveredAt, fsImpl),
    ready: false,
    lastFailureAt: deadLetteredAt,
    lastFailureReason: `dead-lettered ${doc.id} after ${doc.attemptCount} attempts: ${String(error?.message || error)}`,
    lastDeadLetteredAt: deadLetteredAt,
    lastDeadLetteredFile: `${doc.id}.json`,
    ...(sev1 ? {
      lastSev1DeliveryFailure: {
        signal: 'alert-delivery-failed',
        alertId: doc.id,
        event: doc.event || null,
        repo: doc.payload?.repo || null,
        pr: doc.payload?.prNumber ?? doc.payload?.pr ?? null,
        at: deadLetteredAt,
        attemptCount: doc.attemptCount,
        reason: String(error?.message || error).slice(0, 2000),
      },
    } : {}),
  });
}

// A constant-size local read for heartbeat writes, independent of the failed
// transport and queue scans. Retain the signal across polls and restarts.
function alertDeliveryHeartbeatStatus({ env = process.env } = {}) {
  return {
    alert_delivery_failure: readHealth(resolveAlertSinkStateRoot(env)).lastSev1DeliveryFailure ?? null,
  };
}

function readAlertReadinessEntries(rootDir, fsImpl = {}, checkDirectory = () => {}) {
  const entries = {};
  for (const [field, directory] of [
    ['pending', pendingDir(rootDir)], ['inflight', inflightDir(rootDir)],
    ['quarantine', quarantineDir(rootDir)], ['deadLetter', deadLetterDir(rootDir)],
  ]) {
    checkDirectory(directory);
    entries[field] = listAlertEntries(directory, fsImpl.readdirSync);
  }
  return entries;
}

function scanAlertReadiness(rootDir, lastDeliveredAt, { readdirSync: list } = {}) {
  try {
    const entries = readAlertReadinessEntries(rootDir, { readdirSync: list });
    return classifyAlertSinkReadiness(rootDir, entries, lastDeliveredAt);
  } catch (error) {
    return { ready: false, pendingCount: null, inflightCount: null, quarantineCount: null, deadLetterCount: null,
      newestResidueAt: null, healthCheckError: String(error?.message || error) };
  }
}

function setHealthDelivered(rootDir, deliveredAt, fsImpl) {
  const prior = readHealth(rootDir);
  const health = scanAlertReadiness(rootDir, deliveredAt, fsImpl);
  return writeHealth(rootDir, {
    ...prior,
    ...health,
    lastDeliveredAt: deliveredAt,
    lastFailureReason: health.ready ? null : prior.lastFailureReason,
    lastFailureAt: health.ready ? null : prior.lastFailureAt,
  });
}

// Quarantine and dead-letter entries are permanent history, so they cannot
// define readiness by existing. The sink is ready when nothing is pending or
// inflight, a successful delivery has been recorded, and no residue entry is
// at or after that delivery (a same-instant tie cannot be ordered, so it stays
// not ready). Both health paths share this one rule.
function classifyAlertSinkReadiness(rootDir, entries, lastDeliveredAt, fsImpl = {}) {
  const deliveredMs = Date.parse(lastDeliveredAt);
  const residue = newestAlertResidueMs(rootDir, entries, fsImpl);
  const residueSettled = !residue.unknown && (
    residue.newestMs === null || (Number.isFinite(deliveredMs) && residue.newestMs < deliveredMs)
  );
  return {
    ready: entries.pending.length === 0 && entries.inflight.length === 0
      && Number.isFinite(deliveredMs) && residueSettled,
    ...Object.fromEntries(Object.entries(entries).map(([field, names]) => [`${field}Count`, names.length])),
    newestResidueAt: residue.newestMs === null || residue.unknown ? null : new Date(residue.newestMs).toISOString(),
    healthCheckError: residue.unknown ? 'alert residue timestamp unavailable' : null,
  };
}

// Time the sink recorded for a residue entry: a dead-letter document's own
// deadLetteredAt, a quarantined file's name stamp (the quarantine convention),
// else the file mtime. An entry whose time cannot be read is "unknown" and
// blocks readiness rather than being assumed old.
const residueTimeCaches = new Map();
function newestAlertResidueMs(rootDir, entries, fsImpl = {}) {
  const read = fsImpl.readFileSync || readFileSync;
  const stat = fsImpl.statSync || statSync;
  const cache = residueTimeCaches.get(rootDir);
  const seen = new Map();
  let newestMs = null;
  let unknown = false;
  for (const [names, directoryPath, kind] of [
    [entries.quarantine, quarantineDir(rootDir), 'quarantine'],
    [entries.deadLetter, deadLetterDir(rootDir), 'dead-letter'],
  ]) {
    if (!names.length) continue;
    let generation;
    if (kind === 'dead-letter' && stat === statSync && read === readFileSync) {
      try {
        const { dev, ino, ctimeMs, mtimeMs } = stat(directoryPath);
        generation = `${dev}:${ino}:${ctimeMs}:${mtimeMs}`;
      } catch { /* Fall back to individual observations. */ }
    }
    for (const name of names) {
      const filePath = join(directoryPath, name);
      let entryMs = kind === 'quarantine' ? quarantineStampMs(name) : null;
      if (entryMs === null) {
        const cached = cache?.get(filePath);
        if (generation !== undefined && cached?.generation === generation && cached.recorded) {
          entryMs = cached.ms;
          seen.set(filePath, cached);
        } else {
          try {
            const { mtimeMs } = stat(filePath);
            let recorded = false;
            entryMs = mtimeMs;
            if (kind === 'dead-letter') {
              if (cached?.mtimeMs === mtimeMs && cached.read === read && cached.stat === stat && cached.recorded) {
                entryMs = cached.ms;
                recorded = true;
              } else {
                try {
                  const timestamp = Date.parse(JSON.parse(read(filePath, 'utf8')).deadLetteredAt);
                  if (Number.isFinite(timestamp)) { entryMs = timestamp; recorded = true; }
                } catch { /* No readable recorded time: the file mtime stands. */ }
              }
              if (recorded) seen.set(filePath, { generation, mtimeMs, read, stat, recorded, ms: entryMs });
            }
          } catch { /* An unreadable entry time stays unknown. */ }
        }
      }
      if (!Number.isFinite(entryMs)) { unknown = true; continue; }
      if (newestMs === null || entryMs > newestMs) newestMs = entryMs;
    }
  }
  // Preserve hot caches for alternating sinks and bound retention of old roots.
  residueTimeCaches.delete(rootDir);
  if (seen.size) residueTimeCaches.set(rootDir, seen);
  if (residueTimeCaches.size > 8) residueTimeCaches.delete(residueTimeCaches.keys().next().value);
  return { newestMs, unknown };
}

function quarantineStampMs(name) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/u.exec(name);
  const ms = match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

function resolveAlertTransportDefaults(env = process.env, {
  fsImpl = { existsSync },
  loadConfigRuntimeImpl = null,
  rootDir = ROOT,
} = {}) {
  return {
    alertBusUrl: resolveAlertBusUrl(env, {
      loadConfigRuntimeImpl,
      fsImpl: { readFileSync: fsImpl.readFileSync || readFileSync },
    }),
    hooksTokenFile:
      env.OPENCLAW_HOOKS_TOKEN_FILE ||
      env.HOOKS_TOKEN_FILE ||
      resolveHooksTokenFileFromRoot(env.ADV_SECRETS_ROOT, fsImpl) ||
      resolveHooksTokenFileFromRoot(env.LITELLM_SECRETS_ROOT, fsImpl) ||
      resolveDefaultHooksTokenFile(fsImpl, env),
    rootDir: resolveAlertSinkStateRoot(env, rootDir),
    retryDelayMs: finiteNonNegativeNumber(
      env.ADVERSARIAL_ALERT_DELIVERY_RETRY_DELAY_MS,
      DEFAULT_RETRY_DELAY_MS
    ),
    maxRetryDelayMs: finiteNonNegativeNumber(
      env.ADVERSARIAL_ALERT_DELIVERY_MAX_RETRY_DELAY_MS,
      DEFAULT_MAX_RETRY_DELAY_MS
    ),
    maxAttempts: positiveInteger(
      env.ADVERSARIAL_ALERT_DELIVERY_MAX_ATTEMPTS,
      DEFAULT_MAX_DELIVERY_ATTEMPTS
    ),
    archiveRetentionDays: positiveInteger(
      env.ADVERSARIAL_ALERT_DELIVERY_ARCHIVE_RETENTION_DAYS,
      DEFAULT_ARCHIVE_RETENTION_DAYS
    ),
  };
}

function alertRouting(env, alertTo) {
  return {
    alertName: env.ALERT_NAME || DEFAULT_ALERT_NAME,
    alertAgentId: env.ALERT_AGENT_ID || DEFAULT_ALERT_AGENT_ID,
    alertChannel: env.ALERT_CHANNEL || DEFAULT_ALERT_CHANNEL,
    alertTo,
  };
}

function resolveAlertDefaults(env = process.env, options = {}) {
  const alertTo = firstNonEmpty(env.ALERT_TO);
  if (!alertTo) {
    throw Object.assign(new Error('ALERT_TO must be configured for alert delivery'), {
      code: 'alert-routing-unconfigured',
    });
  }
  return { ...resolveAlertTransportDefaults(env, options), ...alertRouting(env, alertTo) };
}

async function resolveAlertRecipient(env) {
  const ref = [env.ADVERSARIAL_REVIEW_ALERT_TO_OP_REF, env.ALERT_TO_OP_REF]
    .map(value => firstNonEmpty(value)).find(value => value?.startsWith('op://'));
  const token = firstNonEmpty(env.OP_SERVICE_ACCOUNT_TOKEN);
  if (!ref || !token) return null;

  const cli = firstNonEmpty(env.ADVERSARIAL_REVIEW_OP_CLI, env.OP_CLI_PATH) || '';
  const credential = crypto.createHash('sha256').update(token).digest('hex');
  const key = JSON.stringify([credential, ref, cli, env.PATH]);
  const now = performance.now();
  const cached = alertRoutes.get(key);
  if (cached?.expiresAt > now) return cached.recipient;
  if (alertRouteBackoffByCredential.get(credential) > now) return null;

  for (const [route, entry] of alertRoutes) {
    if (entry.expiresAt <= now) alertRoutes.delete(route);
  }
  for (const [account, deadline] of alertRouteBackoffByCredential) {
    if (deadline <= now) alertRouteBackoffByCredential.delete(account);
  }
  const entry = { expiresAt: Infinity, recipient: readAlertRecipient(env, cli, ref, credential) };
  alertRoutes.set(key, entry);
  const recipient = await entry.recipient;
  entry.expiresAt = performance.now() + ALERT_ROUTE_CACHE_TTL_MS;
  return recipient;
}

async function readAlertRecipient(env, cli, ref, credential) {
  try {
    const { stdout } = await execFileAsync('/bin/bash', ['-c', `
      source "$1" || exit 1
      op_bin="$2"
      if [[ ! -x "$op_bin" ]]; then
        op_bin="$(command -v op)" || exit 1
      fi
      # The helper has already reaped the read and recognized the rate limit.
      # Hand its chosen cooldown back to Node so this caller can return.
      sleep() { printf 'alert-route-backoff-seconds=%s\\n' "$1" >&2; }
      op_resolve_with_rate_limit_backoff "$op_bin" read "$3"
    `, 'resolve-alert-recipient', OP_RATE_LIMIT_HELPER, cli, ref], {
      env, timeout: ALERT_ROUTE_READ_TIMEOUT_MS, maxBuffer: 16 * 1024,
    });
    return firstNonEmpty(stdout);
  } catch (error) {
    const seconds = Number(/^alert-route-backoff-seconds=(\d+)$/m.exec(error.stderr)?.[1]);
    const backoffMs = seconds * 1_000;
    if (Number.isSafeInteger(backoffMs) && backoffMs > 0) {
      const deadline = performance.now() + backoffMs;
      alertRouteBackoffByCredential.set(credential,
        Math.max(deadline, alertRouteBackoffByCredential.get(credential) || 0));
    }
    // Never forward CLI output or errors, which can contain routing material.
    return null;
  }
}

function readHooksToken({ env = process.env, fsImpl = { readFileSync, existsSync }, loadConfigRuntimeImpl = null } = {}) {
  const config = resolveAlertTransportDefaults(env, {
    fsImpl: { existsSync: fsImpl.existsSync || existsSync },
    loadConfigRuntimeImpl,
  });
  let tokenFromFile = null;
  try {
    if (config.hooksTokenFile) tokenFromFile = fsImpl.readFileSync(config.hooksTokenFile, 'utf8');
  } catch {
    tokenFromFile = null;
  }
  const token = firstNonEmpty(
    env.GATEWAY_DELIVERY_TOKEN,
    env.OPENCLAW_GATEWAY_TOKEN,
    env.OPENCLAW_HOOKS_TOKEN,
    env.HOOKS_TOKEN,
    tokenFromFile
  );
  if (!token) {
    throw new Error('Missing OpenClaw hooks token for alert delivery');
  }
  return token;
}

function notificationHookPath(urlString) {
  try {
    const url = new URL(urlString);
    return url.pathname || '/';
  } catch {
    return 'unknown';
  }
}

function telTelemetry() {
  if (!telTelemetryPromise) {
    telTelemetryPromise = import(TEL_COMMS_TELEMETRY_URL).catch(() => null);
  }
  return telTelemetryPromise;
}

async function emitNotificationBusDeliverSpan(attrs) {
  const telemetry = await telTelemetry();
  telemetry?.emitNotificationBusDeliverSpan?.(attrs);
}

function httpRequestText(urlString, {
  method = 'GET',
  headers = {},
  body,
  timeoutMs = loadAwareTimeoutMs(HTTP_TIMEOUT_MS),
} = {}) {
  const url = new URL(urlString);
  const payload = body != null ? JSON.stringify(body) : null;

  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        timeout: timeoutMs,
        headers: {
          ...headers,
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 800)}`));
            return;
          }
          resolve(data);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request to ${urlString} timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function buildQueuedAlertDoc(text, { event, payload, delivery, now }) {
  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString();
  return {
    version: 1,
    id: makeAlertId(now),
    createdAt,
    event: event || null,
    payload: payload || null,
    text,
    attemptCount: 0,
    lastAttemptAt: null,
    nextAttemptAfter: createdAt,
    delivery,
  };
}

// The pager carries unreadable fleet-stop state, stalled first-pass reviews, exhausted AMA recovery,
// bounded intent-preservation exhaustion and a hammer-owner route (review
// cycle cap, or CI-blocked with no remediation job left) that ended without a
// merge. Other pipeline notices remain durable digest entries.
function alertPresentationForDoc(doc) {
  const event = String(doc?.event || 'adversarial_review.notice');
  const payload = doc?.payload && typeof doc.payload === 'object' ? doc.payload : {};
  if (event === 'ama.repair_epoch_cap') {
    return { severity: 'SEV1', headline: 'Repair epoch cap reached',
      body: String(doc.text || ''), action: 'Inspect the repair history and take ownership of the PR.',
      detail: `Event: ${event}` };
  }
  if (event === 'adversarial_review.github_service_token_unavailable') {
    return {
      severity: 'SEV1',
      headline: 'Review service GitHub token unavailable',
      body: String(doc.text || event),
      action: 'Check the service token configuration and the reported adapter refresh failure.',
      detail: `Service: ${payload.service}; reason: ${payload.reason}`,
    };
  }
  if (event === 'adversarial_review.github_identity_boot_failed') {
    return {
      severity: 'SEV1',
      headline: 'Review service GitHub identity check failed',
      body: String(doc.text || event),
      action: 'Check the role configuration and broker installation for the reported owner.',
      detail: `Service: ${payload.service}; role: ${payload.role}; owner: ${payload.owner}; code: ${payload.code}`,
    };
  }
  if (event === 'fleet-stop-unreadable') {
    return {
      severity: 'SEV1',
      headline: 'Fleet-stop state unreadable — autonomous merges held',
      body: String(doc?.text || event),
      action: 'Restore state root and halt directory readability; retain the merge hold until readable.',
      detail: `Reason: ${event}; path class: ${payload.pathClass}; error code: ${payload.errorCode}`,
    };
  }
  if (event === 'adversarial-repository-discovery') {
    return {
      severity: 'SEV2',
      headline: 'Zero watched repositories — discovery coverage degraded',
      body: String(doc.text || event),
      action: 'Inspect watcher discovery errors, GitHub budget and repository-state lock contention; confirm scope recovers on the next eligible poll.',
      detail: `Organization: ${payload.org || 'static scope'}; empty since: ${payload.emptySince || 'unknown'}`,
    };
  }
  if (event === 'adversarial_review.pr_progress_stalled') {
    return { severity: 'SEV1', headline: 'Open PR progress stalled',
      body: String(doc.text || event),
      action: 'Inspect the named lane declines and restore ownership through the existing lanes.',
      detail: `${payload.repo}#${payload.prNumber} head=${payload.headSha || 'unknown'}` };
  }
  if (event === REVIEW_STALL_EVENT) {
    const ageMinutes = Math.max(1, Math.round(Number(payload.age_ms || 0) / 60_000));
    const pendingCount = Number.isFinite(Number(payload.pending_review_count))
      ? Number(payload.pending_review_count)
      : 'unknown';
    return {
      severity: 'SEV1',
      headline: 'Reviews stalled — restore reviewer dispatch',
      body: `No review posted for ${ageMinutes}m while ${pendingCount} open PR(s) await first pass.`,
      action: 'Check /v1/dispatch and watcher reviewer spawns.',
      detail: 'Freshness is based on published reviews, even when review_status is stale.',
    };
  }

  if (event === 'finalization.queue.infrastructure') {
    return { severity: 'SEV1', headline: 'Merge queue infrastructure patience expired',
      body: String(doc.text || ''), action: 'Restore the named dependency; preserve exact-head checks and existing merge gates.',
      detail: `PR: ${payload.repo}#${payload.pr}; dependency: ${payload.dependency}; head: ${payload.head}; base: ${payload.base}; reason: ${payload.reason}` };
  }

  if (event === 'ama.closure_lag.slo_breach') {
    const waits = [...(payload.blockers || []), ...(payload.completed || [])];
    if (payload.reason) waits.push({ pr: payload.pr, reason: payload.reason, lag_ms: payload.lag_ms });
    return { severity: 'SEV1', headline: 'AMA closure lag SLO breached',
      body: String(doc?.text || event).slice(0, 2000), action: 'Repair the named closure blocker; retain all safety gates.',
      detail: `${waits.slice(0, 10).map((wait) => `${wait.pr}: ${wait.reason} (${wait.lag_ms}ms)`).join('; ')}; +${(payload.blockers_omitted || 0) + (payload.completed_omitted || 0)} more`.slice(0, 1000) };
  }

  if (event === 'ama.automated_recovery.exhausted') {
    return { severity: 'SEV1', headline: 'AMA automated recovery exhausted',
      body: String(doc?.text || event), action: 'Restore the named automation failure; retain all safety gates.',
      detail: `PR: ${payload.repo}#${payload.pr}; head: ${payload.head}; attempts: ${payload.attempts}; reason: ${payload.reason}` };
  }

  if (event === 'ama_closer.pre_receipt_inspection_required') {
    return { severity: 'SEV1', headline: 'Closer intent requires inspection',
      body: String(doc.text || ''), action: 'Inspect the named intent and canonical receipt; retain its PR/head hold.',
      detail: `PR: ${payload.repo}#${payload.prNumber}; head: ${payload.headSha}; reason: ${payload.reason}` };
  }

  if (event === 'ama.orphan_recovery.exhausted') {
    return { severity: 'SEV1', headline: 'PR owner-of-last-resort recovery exhausted',
      body: String(doc.text || ''), action: 'Inspect the exact-head recovery evidence; retain all safety gates.',
      detail: `PR: ${payload.repo}#${payload.prNumber}; head: ${payload.headSha}; attempts: ${payload.attempts}; reasons: ${(payload.reasons || []).join(',')}` };
  }

  // CYCLECAPHAM-01 / CIBLOCKHAM-01: the hammer was the final adjudicator and
  // ended the route without a merge (no-merge decision or retry cap).
  const hammerOwnerRoute = hammerOwnerRouteForPageEvent(event);
  if (hammerOwnerRoute) {
    return { severity: 'SEV1', headline: hammerOwnerRoute.headline,
      body: String(doc.text || ''), action: 'Read the hammer closing status on the PR; retain all safety gates.',
      detail: `PR: ${payload.repo}#${payload.prNumber}; head: ${payload.headSha}; outcome: ${payload.outcome}; reason: ${payload.reason}` };
  }

  if (['ama_finding_dispute_exhausted', 'ama_primary_change_refusal_exhausted'].includes(event)) {
    return {
      severity: 'SEV1',
      headline: 'Intent-preservation remediation exhausted',
      body: `Autonomous finding resolution exhausted for ${payload.repo}#${payload.prNumber}.`,
      action: 'Inspect the finding evidence and exact-head review hold.',
      detail: String(doc.text || ''),
    };

  }

  if (event === 'reviewer.agy_pinned_copy_stale') {
    return { severity: 'SEV3', headline: 'Pinned reviewer copies need refresh',
      body: String(doc.text || ''), action: 'Run the setup and per-user verification commands from the deploy checkout.',
      detail: `Drift fingerprint: ${payload.fingerprint}` };
  }

  const recovered = event === 'watcher.recovered';
  const headlineByEvent = {
    'watcher.no_progress': 'Review dispatch delayed — monitor queue',
    'watcher.recovered': 'Review dispatch recovered — no action',
    'merge_agent.stuck_pre_spawn': 'Merge dispatch delayed — inspect queue',
    'merge_agent.fleet_wide_false_deferral': 'Merge guard degraded — inspect ledger',
    'merge_agent.fleet_wide_false_deferral_detector_degraded': 'Merge detector degraded — inspect state',
    'runtime.canary.failed': 'Fallback canary failed — inspect runtime',
  };
  return {
    severity: recovered ? 'SEV3' : 'SEV2',
    headline: headlineByEvent[event] || 'Review pipeline notice — inspect digest',
    body: String(doc?.text || event),
    action: recovered ? '' : 'Review the linked event evidence; this is not a page.',
    detail: `Event: ${event}`,
  };
}

const ALERT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;
const FIXED_RECOVERY_EVENTS = Object.freeze([
  'ama.automated_recovery.exhausted', 'ama.closure_lag.slo_breach',
  'ama_finding_dispute_exhausted', 'ama_primary_change_refusal_exhausted',
  'ama.orphan_recovery.exhausted', 'ama.orphan_recovery.ownership-uncertain',
  'ama.orphan_recovery.store-error', ...HAMMER_OWNER_PAGE_EVENTS,
  'ama.orphan_recovery.missing-transition',
  'ama_closer.pre_receipt_inspection_required', 'ama_closer.kb_attribution_refused',
  'finalization.queue.infrastructure',
  'reviewer.agy_pinned_copy_stale',
  'ama.repair_epoch_cap',
]);

function sanitizeAlertIdPrefix(prefix) {
  return String(prefix || 'alert').replace(/[^A-Za-z0-9_-]/gu, '-').replace(/^[^A-Za-z0-9]+/u, '').slice(0, 135) || 'alert';
}

function fixedAlertId(prefix, hash) {
  return `${sanitizeAlertIdPrefix(prefix)}-${hash}`;
}

function prProgressAlertId(repo, prNumber, headIdentityHash) {
  const repoName = String(repo ?? '');
  const slug = repoName.replace(/[^A-Za-z0-9]+/gu, '_').slice(0, 80).replace(/_$/u, '');
  // Keep a stable discriminator for repo names that sanitize to the same slug.
  // Word characters shield the repo and long PR numbers from revision normalization.
  const repoHash = crypto.createHash('sha256').update(repoName).digest('hex').slice(0, 16);
  const number = String(prNumber).replace(/^(\d{7,})$/u, '$1_');
  return fixedAlertId(`pr-progress-${slug}_r${repoHash}-${number}`, headIdentityHash);
}

function queueAlertDoc(rootDir, doc, { logger = console } = {}) {
  if (typeof doc.id !== 'string' || !ALERT_ID_PATTERN.test(doc.id)) {
    doc.id = fixedAlertId(doc.event, crypto.createHash('sha256').update(String(doc.id)).digest('hex'));
    logger.warn?.(`[alert-delivery] normalized unsafe alert id for event ${doc.event || 'unknown'}`);
  }
  validateAlertDocIdentity(`${doc.id}.json`, doc);
  ensureAlertSinkDirs(rootDir);
  const filePath = alertDocPath(rootDir, 'pending', doc.id);
  writeFileAtomic(filePath, `${JSON.stringify(doc, null, 2)}\n`, { overwrite: false });
  const receipt = writeReceipt(rootDir, doc, 'queued', doc.createdAt, { state: 'pending' });
  setHealthQueued(rootDir, doc);
  return { filePath, receipt };
}

function readAlertDoc(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function validateAlertDocIdentity(filePath, doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`Alert document ${basename(filePath)} must be a JSON object`);
  }
  const id = typeof doc.id === 'string' ? doc.id.trim() : '';
  if (doc.id !== id || !ALERT_ID_PATTERN.test(id)) {
    throw new Error(`Alert document ${basename(filePath)} has an unsafe id`);
  }
  const expectedName = `${id}.json`;
  if (basename(filePath) !== expectedName) {
    throw new Error(
      `Alert document id ${id} does not match queue filename ${basename(filePath)}`
    );
  }
  return doc;
}

function readQueuedAlert(filePath) {
  const doc = validateAlertDocIdentity(filePath, readAlertDoc(filePath));
  const delivery = doc.delivery;
  if (delivery?.state === 'pending-routing' && Object.keys(delivery).length === 1) return doc;
  for (const field of ['alertTo', 'alertChannel', 'alertName', 'alertAgentId']) {
    if (typeof delivery?.[field] !== 'string' || !delivery[field].trim()) {
      throw new Error(`Alert document ${basename(filePath)} is missing delivery.${field}`);
    }
  }
  return doc;
}

function quarantineAlertFile(rootDir, filePath, error, now = new Date()) {
  ensureAlertSinkDirs(rootDir);
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString().replace(/[:.]/gu, '-');
  const originalName = basename(filePath);
  let quarantinedPath = join(quarantineDir(rootDir), `${stamp}-${originalName}`);
  for (let attempt = 0; existsSync(quarantinedPath) && attempt < 1000; attempt += 1) {
    quarantinedPath = join(quarantineDir(rootDir), `${stamp}-${attempt}-${originalName}`);
  }
  renameSync(filePath, quarantinedPath);
  setHealthQuarantined(rootDir, filePath, error, (now instanceof Date ? now : new Date(now)).toISOString());
  return quarantinedPath;
}

function listPendingAlertPaths(rootDir = ROOT) {
  try {
    return readdirSync(pendingDir(rootDir))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => join(pendingDir(rootDir), name));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function listInflightAlertPaths(rootDir = ROOT) {
  try {
    return readdirSync(inflightDir(rootDir))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => join(inflightDir(rootDir), name));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function isDueForRetry(doc, nowMs) {
  const nextAttemptMs = Date.parse(doc?.nextAttemptAfter || '');
  return !Number.isFinite(nextAttemptMs) || nextAttemptMs <= nowMs;
}

function recoverStaleInflightAlerts(rootDir, {
  now = new Date(),
  staleInflightAgeMs = loadAwareTimeoutMs(DEFAULT_STALE_INFLIGHT_AGE_MS),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const results = [];
  for (const filePath of listInflightAlertPaths(rootDir)) {
    let doc;
    try {
      doc = validateAlertDocIdentity(filePath, readAlertDoc(filePath));
    } catch (error) {
      try {
        const quarantinedPath = quarantineAlertFile(rootDir, filePath, error, now);
        results.push({
          status: 'quarantined',
          filePath,
          quarantinePath: quarantinedPath,
          error: String(error?.message || error),
        });
      } catch (quarantineError) {
        results.push({
          status: 'failed',
          filePath,
          error: String(error?.message || error),
          quarantineError: String(quarantineError?.message || quarantineError),
        });
      }
      continue;
    }
    const lastAttemptMs = Date.parse(doc?.lastAttemptAt || doc?.createdAt || '');
    if (Number.isFinite(lastAttemptMs) && nowMs - lastAttemptMs < staleInflightAgeMs) continue;
    try {
      const terminalState = existsSync(alertDocPath(rootDir, 'delivered', doc.id))
        ? 'delivered'
        : existsSync(alertDocPath(rootDir, 'dead-letter', doc.id)) ? 'dead-letter' : null;
      if (terminalState) {
        rmSync(filePath, { force: true });
        results.push({
          status: 'terminal-cleaned',
          state: terminalState,
          id: doc.id,
          filePath,
        });
        continue;
      }
      if (doc.state === 'delivered' || doc.state === 'dead-letter') {
        const terminalPath = alertDocPath(rootDir, doc.state, doc.id);
        renameSync(filePath, terminalPath);
        results.push({
          status: 'terminal-finalized',
          state: doc.state,
          id: doc.id,
          filePath,
          terminalPath,
        });
        continue;
      }
      const pendingPath = alertDocPath(rootDir, 'pending', doc.id);
      if (existsSync(pendingPath)) {
        rmSync(filePath, { force: true });
        results.push({ status: 'pending-duplicate-cleaned', id: doc.id, filePath, pendingPath });
        continue;
      }
      writeFileAtomic(filePath, `${JSON.stringify({
        ...doc,
        state: 'pending',
      }, null, 2)}\n`);
      renameSync(filePath, pendingPath);
      results.push({ status: 'recovered', id: doc.id, filePath, pendingPath });
    } catch (error) {
      results.push({
        status: 'failed',
        id: doc.id,
        filePath,
        error: String(error?.message || error),
      });
    }
  }
  return results;
}

function movePendingToInflight(rootDir, filePath, doc) {
  const dest = alertDocPath(rootDir, 'inflight', doc.id);
  renameSync(filePath, dest);
  return dest;
}

function returnInflightToPending(rootDir, doc) {
  const inflightPath = alertDocPath(rootDir, 'inflight', doc.id);
  const pendingPath = alertDocPath(rootDir, 'pending', doc.id);
  writeFileAtomic(inflightPath, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(inflightPath, pendingPath);
  return pendingPath;
}

function markInflightDelivered(rootDir, doc) {
  const inflightPath = alertDocPath(rootDir, 'inflight', doc.id);
  const deliveredPath = alertDocPath(rootDir, 'delivered', doc.id);
  writeFileAtomic(inflightPath, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(inflightPath, deliveredPath);
  return deliveredPath;
}

function markInflightDeadLettered(rootDir, doc) {
  const inflightPath = alertDocPath(rootDir, 'inflight', doc.id);
  const deadLetterPath = alertDocPath(rootDir, 'dead-letter', doc.id);
  writeFileAtomic(inflightPath, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(inflightPath, deadLetterPath);
  return deadLetterPath;
}

// The canonical superproject alert-delivery script (scripts/alert-delivery.mjs)
// delivers via the CURRENT alerts bus — `sink: telegram-direct` in config.yaml,
// straight to the Telegram Bot API — the same path sentinel and the rest of the OS
// use. The watcher historically POSTed to the legacy agent-gateway bus
// (:18799/hooks/wake), whose rotated bridge token now returns HTTP 401, silently
// dead-lettering every operator page. Routing through the canonical script puts the
// watcher back on the live bus while keeping this module's durable queue / retry /
// dead-letter / health telemetry.
const CANONICAL_ALERT_SCRIPT_TIMEOUT_MS = 35_000;
const MAX_CANONICAL_ALERT_SCRIPT_TIMEOUT_MS = 5 * 60_000;
const CANONICAL_ALERT_SCRIPT_OUTPUT_LIMIT_BYTES = 100_000;

function canonicalAlertScriptTimeoutMs(loadOptions = {}) {
  // Scale the nominal once; enforce both bounds even if policy caps change.
  return timerDelayMs(Math.min(MAX_CANONICAL_ALERT_SCRIPT_TIMEOUT_MS,
    loadAwareTimeoutMs(CANONICAL_ALERT_SCRIPT_TIMEOUT_MS, loadOptions)));
}

function isPermanentDeliveryError(error) {
  if (error?.code === 'ETIMEDOUT') return false;
  const message = String(error?.message || error);
  const status = message.match(/\bHTTP(?:\s+status)?\s*[:=]?\s*([45]\d\d)\b/iu);
  if (status) {
    const code = Number(status[1]);
    return code < 500 && ![408, 409, 425, 429].includes(code);
  }
  return /\b(?:bad request|unknown sink|unsupported sink|invalid (?:url|recipient))\b/iu.test(message)
    || error?.code === 'ERR_INVALID_URL';
}

function appendBoundedOutput(current, chunk, limit = CANONICAL_ALERT_SCRIPT_OUTPUT_LIMIT_BYTES) {
  if (current.length >= limit) {
    return current;
  }
  const available = limit - current.length;
  return current + String(chunk).slice(0, available);
}

function underNodeTest() {
  // Node 22 test workers lack getTestContext and strip --test from execArgv.
  // The repository runner always starts those workers from a .test.mjs file.
  return Boolean(nodeTest.getTestContext?.() || process.execArgv.includes('--test')
    || process.argv[1]?.endsWith('.test.mjs'));
}

function requireTestAlertTransport(env, requestText, allowScript = true) {
  if (underNodeTest() && requestText === httpRequestText && !(allowScript && resolveCanonicalAlertScript(env))) {
    throw Object.assign(new Error('Offline tests must inject an alert transport'), {
      code: 'alert-test-transport-required',
    });
  }
}

// Resolve the canonical superproject script, or null when absent. Uses the REAL
// filesystem (not the injectable fsImpl, which controls token/config reads) because
// availability is a deployment-layout fact: present when the submodule is checked
// out under the superproject, absent in a standalone/CI clone (where the legacy bus
// fallback keeps this module self-contained). `AGENT_OS_ALERT_DELIVERY_SCRIPT`
// overrides the path; an empty override disables discovery for isolated tests.
const INHERITED_ALERT_DELIVERY_SCRIPT = process.env.AGENT_OS_ALERT_DELIVERY_SCRIPT;

function resolveCanonicalAlertScript(env = process.env) {
  const override = env.AGENT_OS_ALERT_DELIVERY_SCRIPT;
  if (underNodeTest() && (!override || override === INHERITED_ALERT_DELIVERY_SCRIPT)) return null;
  if (override !== undefined) {
    return override && existsSync(override) ? override : null;
  }
  // src/alert-delivery.mjs -> src -> adversarial-review -> tools -> <superproject root>
  const candidate = fileURLToPath(new URL('../../../scripts/alert-delivery.mjs', import.meta.url));
  return existsSync(candidate) ? candidate : null;
}

// Spawn `node <canonical script> --stdin-json`, feed the alert payload, and resolve
// with the exit code + captured output. Never rejects — a spawn error maps to a
// non-zero code so the caller's retry/dead-letter contract handles it uniformly.
function spawnCanonicalAlertScript(scriptPath, payload, env = process.env, {
  spawnImpl = spawnChild,
  loadOptions = {},
} = {}) {
  const timeoutMs = canonicalAlertScriptTimeoutMs(loadOptions);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(resolveNodeBin({ env }), [scriptPath, '--stdin-json'], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ code: 1, stdout: '', stderr: String(error?.message || error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      finish({
        code: 1,
        errorCode: 'ETIMEDOUT',
        stdout,
        stderr: `${stderr}\ncanonical alert-delivery timed out after ${timeoutMs}ms`.trim(),
      });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout = appendBoundedOutput(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = appendBoundedOutput(stderr, chunk);
    });
    child.on('error', (error) => {
      finish({ code: 1, stdout, stderr: stderr || String(error?.message || error) });
    });
    child.on('close', (code) => {
      finish({ code: code == null ? 1 : code, stdout, stderr });
    });
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      child.stdin.end();
    } catch (error) {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      finish({ code: 1, stdout, stderr: stderr || String(error?.message || error) });
    }
  });
}

async function deliverViaCanonicalAlertScript(scriptPath, doc, {
  env = process.env,
  runAlertScript = spawnCanonicalAlertScript,
} = {}) {
  const presentation = alertPresentationForDoc(doc);
  const message = `${presentation.headline}\n${presentation.body}`;
  const payload = {
    source: doc.event || 'adversarial-review',
    message,
    idempotencyKey: doc.id,
    metadata: {
      alertId: doc.id,
      event: doc.event || null,
      source: 'adversarial-review',
      deliveryClass: presentation.severity === 'SEV1' ? 'page' : 'digest',
      presentation,
    },
  };
  const result = await runAlertScript(scriptPath, payload, env);
  // Exit 0 = handled: the canonical script delivered OR intentionally suppressed
  // (rate-limit / dedup) — either way the alert is done, so clear it from the queue.
  // A non-zero exit is a real failure; throw so drainSingleAlert retries / dead-letters.
  if (!result || result.code !== 0) {
    const detail = String((result && (result.stderr || result.stdout)) || '').trim();
    const error = new Error(
      `canonical alert-delivery exited ${result ? result.code : 'null'}${detail ? `: ${detail}` : ''}`
    );
    error.code = result?.errorCode;
    throw error;
  }
  return { status: 'delivered', via: 'canonical-alert-script' };
}

async function postAlertDoc(doc, {
  env = process.env,
  requestText = httpRequestText,
  fsImpl = { readFileSync, existsSync },
  loadConfigRuntimeImpl = null,
  runAlertScript = spawnCanonicalAlertScript,
} = {}) {
  // Prefer the canonical superproject script (current telegram-direct bus). Fall
  // back to the legacy agent-gateway bus POST only when it is absent — a standalone
  // submodule / CI checkout with no superproject parent.
  const canonicalScript = resolveCanonicalAlertScript(env);
  if (canonicalScript) {
    const deliveryEnv = firstNonEmpty(env.ALERT_TO) ? env : { ...env, ALERT_TO: doc.delivery.alertTo };
    return deliverViaCanonicalAlertScript(canonicalScript, doc, { env: deliveryEnv, runAlertScript });
  }
  requireTestAlertTransport(env, requestText, false);
  const config = resolveAlertTransportDefaults(env, {
    fsImpl: { existsSync: fsImpl.existsSync || existsSync },
    loadConfigRuntimeImpl,
  });
  const token = readHooksToken({ env, fsImpl, loadConfigRuntimeImpl });
  const presentation = alertPresentationForDoc(doc);
  const page = presentation.severity === 'SEV1';
  return requestText(config.alertBusUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: {
      text: `${presentation.headline}\n${presentation.body}`,
      message: `${presentation.headline}\n${presentation.body}`,
      mode: page ? 'now' : 'digest',
      wakeMode: page ? 'now' : 'digest',
      deliver: true,
      channel: doc.delivery.alertChannel,
      to: doc.delivery.alertTo,
      name: doc.delivery.alertName,
      agentId: doc.delivery.alertAgentId,
      event: doc.event || undefined,
      payload: doc.payload || undefined,
      severity: page ? 'critical' : 'warning',
      source: 'adversarial-review',
      metadata: {
        alertId: doc.id,
        event: doc.event || null,
        deliveryClass: page ? 'page' : 'digest',
      },
    },
  });
}

async function drainSingleAlert(filePath, {
  env = process.env,
  now = new Date(),
  requestText = httpRequestText,
  fsImpl = { readFileSync, existsSync },
  loadConfigRuntimeImpl = null,
  runAlertScript = spawnCanonicalAlertScript,
} = {}) {
  const rootDir = ROOT;
  const config = resolveAlertTransportDefaults(env, {
    fsImpl: { existsSync: fsImpl.existsSync || existsSync },
    loadConfigRuntimeImpl,
    rootDir,
  });
  const alertRoot = config.rootDir;
  const hookPath = notificationHookPath(config.alertBusUrl);
  const producer = 'adversarial-review';
  const nowMs = new Date(now).getTime();
  let prior = readQueuedAlert(filePath);
  let resolvedRouting;
  if (prior.delivery.state === 'pending-routing' && isDueForRetry(prior, nowMs)) {
    const recipient = firstNonEmpty(env.ALERT_TO) || await resolveAlertRecipient(env);
    if (!recipient) {
      return { status: 'queued', reason: 'alert-routing-unconfigured', id: prior.id,
        attemptCount: prior.attemptCount };
    }
    resolvedRouting = alertRouting(env, recipient);
    // Another drain may have claimed the document during an asynchronous route read.
    try {
      prior = readQueuedAlert(filePath);
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'skipped', reason: 'already-claimed' };
      throw error;
    }
  }
  if (!isDueForRetry(prior, nowMs)) {
    return {
      status: 'skipped',
      reason: 'backoff-not-elapsed',
      id: prior.id,
      nextAttemptAfter: prior.nextAttemptAfter,
    };
  }
  const inflightPath = movePendingToInflight(alertRoot, filePath, prior);
  const attemptAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const doc = {
    ...prior,
    attemptCount: Number(prior.attemptCount || 0) + 1,
    lastAttemptAt: attemptAt,
    state: 'inflight',
  };
  writeFileAtomic(inflightPath, `${JSON.stringify(doc, null, 2)}\n`);
  const delivery = doc.delivery.state === 'pending-routing' ? resolvedRouting : doc.delivery;

  try {
    await postAlertDoc({ ...doc, delivery }, { env, requestText, fsImpl, loadConfigRuntimeImpl, runAlertScript });
    const deliveredAt = (now instanceof Date ? now : new Date(now)).toISOString();
    const delivered = {
      ...doc,
      state: 'delivered',
      deliveredAt,
    };
    markInflightDelivered(alertRoot, delivered);
    writeReceipt(alertRoot, delivered, 'delivered', deliveredAt, { state: 'delivered' });
    setHealthDelivered(alertRoot, deliveredAt, fsImpl);
    await emitNotificationBusDeliverSpan({ hookPath, producer, outcome: 'success' });
    return { status: 'delivered', id: delivered.id, attemptCount: delivered.attemptCount };
  } catch (error) {
    let lastError = String(error?.message || error);
    for (const recipient of [delivery.alertTo, firstNonEmpty(env.ALERT_TO)]) {
      if (!recipient) continue;
      const encoded = encodeURIComponent(recipient.toWellFormed());
      lastError = lastError.replaceAll(encoded, '[redacted]');
      if (encoded !== recipient) lastError = lastError.replaceAll(recipient, '[redacted]');
    }
    if (isPermanentDeliveryError(error) || doc.attemptCount >= config.maxAttempts) {
      const deadLetteredAt = attemptAt;
      const deadLettered = {
        ...doc,
        state: 'dead-letter',
        deadLetteredAt,
        lastError,
      };
      markInflightDeadLettered(alertRoot, deadLettered);
      writeReceipt(alertRoot, deadLettered, 'dead-lettered', deadLetteredAt, {
        state: 'dead-letter',
        error: deadLettered.lastError,
      });
      setHealthDeadLettered(alertRoot, deadLettered, lastError, deadLetteredAt, fsImpl);
      await emitNotificationBusDeliverSpan({ hookPath, producer, outcome: 'error' });
      return {
        status: 'dead-lettered',
        id: deadLettered.id,
        attemptCount: deadLettered.attemptCount,
        error: deadLettered.lastError,
      };
    }
    const nextAttemptAfter = new Date(
      nowMs + Math.min(
        config.maxRetryDelayMs,
        config.retryDelayMs * (2 ** Math.max(0, doc.attemptCount - 1))
      )
    ).toISOString();
    const retryDoc = {
      ...doc,
      state: 'pending',
      nextAttemptAfter,
      lastError,
    };
    returnInflightToPending(alertRoot, retryDoc);
    writeReceipt(alertRoot, retryDoc, 'failed', attemptAt, {
      state: 'pending',
      error: retryDoc.lastError,
      nextAttemptAfter,
    });
    setHealthFailed(alertRoot, retryDoc, lastError, attemptAt);
    await emitNotificationBusDeliverSpan({ hookPath, producer, outcome: 'error' });
    return {
      status: 'queued',
      id: retryDoc.id,
      attemptCount: retryDoc.attemptCount,
      error: retryDoc.lastError,
      nextAttemptAfter,
    };
  }
}

async function drainPendingAlerts({
  env = process.env,
  now = new Date(),
  requestText = httpRequestText,
  fsImpl = { readFileSync, existsSync },
  loadConfigRuntimeImpl = null,
  runAlertScript = spawnCanonicalAlertScript,
  maxItems = Infinity,
  archiveSweepIntervalMs = DEFAULT_ARCHIVE_SWEEP_INTERVAL_MS,
} = {}) {
  requireTestAlertTransport(env, requestText);
  const config = resolveAlertTransportDefaults(env, {
    fsImpl: { existsSync: fsImpl.existsSync || existsSync },
    loadConfigRuntimeImpl,
  });
  const rootDir = config.rootDir;
  ensureAlertSinkDirs(rootDir);
  const recoveredInflight = recoverStaleInflightAlerts(rootDir, { now });
  const pending = listPendingAlertPaths(rootDir);
  const results = [...recoveredInflight];
  for (const filePath of pending.slice(0, maxItems)) {
    try {
      results.push(await drainSingleAlert(filePath, {
        env,
        now,
        requestText,
        fsImpl,
        loadConfigRuntimeImpl,
        runAlertScript,
      }));
    } catch (error) {
      try {
        const quarantinedPath = quarantineAlertFile(rootDir, filePath, error, now);
        results.push({
          status: 'quarantined',
          filePath,
          quarantinePath: quarantinedPath,
          error: String(error?.message || error),
        });
      } catch (quarantineError) {
        results.push({
          status: 'failed',
          filePath,
          error: String(error?.message || error),
          quarantineError: String(quarantineError?.message || quarantineError),
        });
      }
    }
  }
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const priorArchiveSweepAtMs = archiveSweepAtByRoot.get(rootDir);
  const normalizedArchiveSweepIntervalMs = finiteNonNegativeNumber(
    archiveSweepIntervalMs,
    DEFAULT_ARCHIVE_SWEEP_INTERVAL_MS
  );
  const archiveRetentionSwept = !Number.isFinite(priorArchiveSweepAtMs)
    || nowMs - priorArchiveSweepAtMs >= normalizedArchiveSweepIntervalMs;
  let archiveRetentionRemoved = 0;
  if (archiveRetentionSwept) {
    archiveRetentionRemoved = sweepAlertArchiveRetention(rootDir, {
      now,
      retentionDays: config.archiveRetentionDays,
    });
    archiveSweepAtByRoot.set(rootDir, nowMs);
  }
  const nextAttemptAtMs = results.reduce((nearest, entry) => {
    const candidate = Date.parse(entry?.nextAttemptAfter || '');
    return Number.isFinite(candidate) && (nearest === null || candidate < nearest)
      ? candidate
      : nearest;
  }, null);
  return {
    status: results.some((entry) => (
      entry.status === 'failed' || entry.status === 'dead-lettered'
    )) ? 'error'
      : results.some((entry) => entry.status === 'queued' || entry.status === 'quarantined') ? 'queued'
        : 'ok',
    drained: results.filter((entry) => entry.status === 'delivered').length,
    queued: countDirEntries(pendingDir(rootDir)),
    nextAttemptAtMs,
    archiveRetentionRemoved,
    archiveRetentionSwept,
    results,
  };
}

function nextAlertDrainDelayMs(drainResult, retryDelayMs, nowMs = Date.now()) {
  const baseDelayMs = finiteNonNegativeNumber(retryDelayMs, DEFAULT_RETRY_DELAY_MS);
  const nextAttemptAtMs = Number(drainResult?.nextAttemptAtMs);
  if (!Number.isFinite(nextAttemptAtMs)) return baseDelayMs;
  return Math.max(baseDelayMs, nextAttemptAtMs - nowMs);
}

function scheduleAlertDrain({
  env = process.env,
  delayMs = 0,
  requestText = httpRequestText,
  fsImpl = { readFileSync, existsSync },
  loadConfigRuntimeImpl = null,
} = {}) {
  const normalizedDelayMs = finiteNonNegativeNumber(delayMs, 0);
  const fireAtMs = Date.now() + normalizedDelayMs;
  if (scheduledDrainTimer) {
    if (scheduledDrainAtMs !== null && scheduledDrainAtMs <= fireAtMs) return;
    clearTimeout(scheduledDrainTimer);
    scheduledDrainTimer = null;
    scheduledDrainAtMs = null;
  }
  scheduledDrainAtMs = fireAtMs;
  scheduledDrainTimer = setTimeout(() => {
    scheduledDrainTimer = null;
    scheduledDrainAtMs = null;
    if (activeDrainPromise) return;
    activeDrainPromise = drainPendingAlerts({
      env,
      requestText,
      fsImpl,
      loadConfigRuntimeImpl,
    });
    let completedDrain = null;
    activeDrainPromise = activeDrainPromise.catch((error) => {
      console.error?.('[alert-delivery] scheduled drain failed', error);
      return { status: 'error', drained: 0, queued: 0, results: [], error: String(error?.message || error) };
    }).then((result) => {
      completedDrain = result;
      return result;
    }).finally(() => {
      activeDrainPromise = null;
      try {
        const config = resolveAlertTransportDefaults(env, {
          fsImpl: { existsSync: fsImpl.existsSync || existsSync },
          loadConfigRuntimeImpl,
        });
        const pendingCount = countDirEntries(pendingDir(config.rootDir), {
          readdirSyncImpl: fsImpl.readdirSync || readdirSync,
        });
        if (pendingCount > 0) {
          scheduleAlertDrain({
            env,
            delayMs: nextAlertDrainDelayMs(completedDrain, config.retryDelayMs),
            requestText,
            fsImpl,
            loadConfigRuntimeImpl,
          });
        }
      } catch (error) {
        console.error?.('[alert-delivery] scheduled drain reschedule check failed', error);
      }
    }).catch((error) => {
      console.error?.('[alert-delivery] scheduled drain completion failed', error);
      return { status: 'error', drained: 0, queued: 0, results: [], error: String(error?.message || error) };
    });
  }, normalizedDelayMs);
  scheduledDrainTimer.unref?.();
}

function readAlertSinkHealth({
  env = process.env,
  loadConfigRuntimeImpl = null,
  fsImpl = { existsSync, readFileSync, readdirSync, statSync },
  geteuidImpl = typeof process.geteuid === 'function' ? () => process.geteuid() : null,
} = {}) {
  void loadConfigRuntimeImpl;
  const rootDir = resolveAlertSinkStateRoot(env);
  const health = readHealth(rootDir);
  try {
    const ownerOptions = {
      existsSyncImpl: fsImpl.existsSync || existsSync,
      statSyncImpl: fsImpl.statSync || statSync,
      geteuidImpl,
    };
    assertAlertSinkOwner(rootDir, ownerOptions);
    const entries = readAlertReadinessEntries(rootDir, fsImpl, directoryPath => {
      if ((fsImpl.existsSync || existsSync)(directoryPath)) {
        assertOwnedAlertDirectory(directoryPath, ownerOptions);
      }
    });
    return {
      ...health,
      rootDir,
      ...classifyAlertSinkReadiness(rootDir, entries, health.lastDeliveredAt, fsImpl),
      quarantineEventCounts: quarantineEventCounts(rootDir, entries.quarantine, fsImpl),
    };
  } catch (error) {
    return {
      ...health,
      rootDir,
      ready: false,
      pendingCount: null,
      inflightCount: null,
      quarantineCount: null,
      deadLetterCount: null,
      newestResidueAt: null,
      healthCheckError: String(error?.message || error),
      lastFailureReason: `alert sink health check failed: ${String(error?.message || error)}`,
    };
  }
}

// Bound diagnostic work and output: at most 1,000 documents and 20 event
// classes plus an overflow bucket. Quarantined files are never replayed.
// Retain only the last sink's breakdown; unchanged quarantine counts must not
// cause another batch of synchronous document reads on each watcher poll.
let quarantineEventCountsCache = null;
function quarantineEventCounts(rootDir, names, fsImpl) {
  const quarantineCount = names.length;
  if (quarantineCount === 0) {
    quarantineEventCountsCache = null;
    return {};
  }
  const read = fsImpl.readFileSync || readFileSync;
  const list = fsImpl.readdirSync || readdirSync;
  const cached = quarantineEventCountsCache;
  if (cached?.rootDir === rootDir && cached.quarantineCount === quarantineCount
    && cached.read === read && cached.list === list) return { ...cached.counts };
  const counts = Object.create(null);
  for (const name of [...names].sort().slice(0, 1000)) {
    let event = 'unknown';
    try {
      const doc = JSON.parse(read(join(quarantineDir(rootDir), name), 'utf8'));
      if (typeof doc.event === 'string') event = doc.event.slice(0, 120);
    } catch { /* Malformed documents still contribute to the unknown class. */ }
    if (!Object.hasOwn(counts, event) && Object.keys(counts).length >= 20) event = 'other';
    counts[event] = (counts[event] || 0) + 1;
  }
  const sortedCounts = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  quarantineEventCountsCache = { rootDir, quarantineCount, read, list, counts: sortedCounts };
  return { ...sortedCounts };
}

async function deliverAlert(text, {
  event = null,
  payload = null,
  dedupKey = null,
  env = process.env,
  fsImpl = { readFileSync, existsSync },
  receiptFsImpl = { existsSync },
  requestText = httpRequestText,
  now = new Date(),
  loadConfigRuntimeImpl = null,
} = {}) {
  if (event === 'ama.repair_epoch_cap' && (typeof dedupKey !== 'string' || !dedupKey.trim())) {
    throw Object.assign(new TypeError('ama.repair_epoch_cap requires a non-empty string dedupKey'), {
      code: 'alert-dedup-key-required',
    });
  }
  requireTestAlertTransport(env, requestText);
  const recipient = firstNonEmpty(env.ALERT_TO) || await resolveAlertRecipient(env);
  const rootDir = resolveAlertSinkStateRoot(env);
  const delivery = recipient ? alertRouting(env, recipient) : { state: 'pending-routing' };
  const doc = buildQueuedAlertDoc(text, { event, payload, delivery, now });
  const scheduleDrain = () => {
    if (recipient) scheduleAlertDrain({ env, requestText, fsImpl, loadConfigRuntimeImpl });
  };
  const routingWarning = recipient ? {} : { reason: 'alert-routing-unconfigured' };
  const reuseAlert = (state, queuePath, id = doc.id) => {
    const active = state === 'pending' || state === 'inflight';
    if (active) scheduleDrain();
    const result = { status: state, queued: false, id, queuePath };
    return active && !recipient ? { ...result, status: 'queued', ...routingWarning } : result;
  };
  // Deduplication must inspect the same real sink that queueAlertDoc writes.
  // fsImpl supplies token/config reads; virtual token presence is not a receipt.
  const progressStalled = event === 'adversarial_review.pr_progress_stalled';
  const budgetDeficit = event === 'adversarial-github-budget' && payload?.budget && payload?.since;
  // MRQ-02: one alert per unregistered closer stop code per UTC day.
  const stopCodeUnregistered = event === 'ama_closer.stop_code_unregistered' && payload?.code && payload?.day;
  const bootIdentity = event === 'adversarial_review.github_identity_boot_failed';
  if (event === 'reviewer.model_unavailable' || progressStalled || budgetDeficit || stopCodeUnregistered || bootIdentity) {
    const family = bootIdentity ? 'github-identity-boot' : progressStalled ? 'pr-progress' : budgetDeficit ? 'github-budget'
      : stopCodeUnregistered ? 'stop-code-unregistered' : 'reviewer-model';
    const identity = bootIdentity ? [payload?.service, payload?.role, payload?.owner, payload?.code, Math.floor(new Date(now).getTime() / (30 * 60_000))]
      : progressStalled ? [payload?.repo, payload?.prNumber, payload?.headSha]
      : budgetDeficit ? [payload.budget, payload.since]
        : stopCodeUnregistered ? [payload.code, payload.day]
          : [payload?.refusedModel, new Date(now).toISOString().slice(0, 10)];
    const hash = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const priorId = fixedAlertId(family, hash);
    doc.id = progressStalled ? prProgressAlertId(payload?.repo, payload?.prNumber, hash) : priorId;
    for (const state of ['pending', 'inflight', 'delivered', 'dead-letter']) {
      for (const id of progressStalled ? [doc.id, priorId] : [doc.id]) {
        const existingPath = alertDocPath(rootDir, state, id);
        if ((receiptFsImpl?.existsSync || existsSync)(existingPath)) {
          return reuseAlert(state, existingPath, id);
        }
      }
    }
  }
  if (event === 'adversarial_review.operator_decision_required' && payload?.decisionId && payload?.decisionSeriesId) {
    // A lane reset starts a new blocker series even when the PR head is unchanged.
    doc.id = fixedAlertId('review-decision', crypto.createHash('sha256').update(JSON.stringify([payload.decisionId, payload.decisionSeriesId])).digest('hex'));
    for (const state of ['pending', 'inflight', 'delivered', 'dead-letter']) {
      const existingPath = alertDocPath(rootDir, state, doc.id);
      if (existsSync(existingPath)) return reuseAlert(state, existingPath);
    }
  }
  if (FIXED_RECOVERY_EVENTS.includes(event)) {
    // Recovery retries after a crash or transport error reuse the same outbox
    // identity, even if the alert has already moved to a terminal directory.
    const legacyRecoveryId = event === 'ama.automated_recovery.exhausted'
      ? fixedAlertId('ama-recovery', crypto.createHash('sha256').update(`${payload?.repo}#${payload?.pr}@${payload?.head}`).digest('hex')) : null;
    if (legacyRecoveryId) {
      doc.id = fixedAlertId('ama-recovery', crypto.createHash('sha256').update(JSON.stringify([
        payload?.repo, payload?.pr, payload?.head, payload?.reason,
      ])).digest('hex'));
      // Honor pre-upgrade enqueue receipts only for the same exhaustion reason.
      // A crash after enqueue but before recovery saves its receipt must not
      // duplicate that page; a different reason must get a fresh identity.
      for (const state of ['pending', 'inflight', 'delivered', 'dead-letter']) {
        const existingPath = alertDocPath(rootDir, state, legacyRecoveryId);
        let existing;
        try { existing = JSON.parse(readFileSync(existingPath, 'utf8')); }
        catch (err) {
          if (err.code === 'ENOENT') continue;
          console.error?.(`[alert-delivery] legacy recovery receipt unreadable at ${existingPath}: ${err.message}; retaining deduplication`);
          return { status: state, queued: false, id: legacyRecoveryId, queuePath: existingPath };
        }
        if (existing.event !== event || existing.payload?.reason !== payload?.reason) continue;
        return reuseAlert(state, existingPath, legacyRecoveryId);
      }
    }
    if (event === 'ama.repair_epoch_cap') {
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(dedupKey).digest('hex'));
    } else if (event === 'ama.orphan_recovery.missing-transition') {
      const selected = payload?.nextAction;
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(JSON.stringify([
        payload?.repo, payload?.prNumber, payload?.headSha,
        selected?.row, selected?.action, selected?.actor, selected?.reason,
      ])).digest('hex'));
    } else if (event === 'reviewer.agy_pinned_copy_stale') {
      // The install is shared by all added identities. Keep the receipt across
      // watcher restarts and users; only changed drift digests warrant a page.
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(String(payload?.fingerprint)).digest('hex'));
    } else if (event === 'finalization.queue.infrastructure') {
      doc.id = fixedAlertId('queue-infrastructure', crypto.createHash('sha256').update(String(payload?.causeKey)).digest('hex'));
    } else if (event === 'ama_closer.kb_attribution_refused') {
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(`${payload?.repo}#${payload?.prNumber}@${payload?.headSha}`).digest('hex'));
    } else if (event === 'ama_closer.pre_receipt_inspection_required') {
      // Same attempt, including a crash after enqueue but before alertedAt.
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(JSON.stringify([
        payload?.repo, payload?.prNumber, payload?.headSha,
        payload?.dispatchIdempotencyKey || payload?.lastAttemptedAt,
      ])).digest('hex'));
    } else if (event === 'ama_finding_dispute_exhausted' || event === 'ama_primary_change_refusal_exhausted' || event.startsWith('ama.orphan_recovery.')
      || HAMMER_OWNER_PAGE_EVENTS.includes(event)) {
      doc.id = fixedAlertId(event, crypto.createHash('sha256').update(`${payload?.repo}#${payload?.prNumber}${event !== 'ama_finding_dispute_exhausted' ? `@${payload?.headSha}` : ''}`).digest('hex'));
    } else if (event !== 'ama.automated_recovery.exhausted') {
      doc.id = event === 'ama.closure_lag.slo_breach' ? fixedAlertId('ama-closure-lag', crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'))
        : fixedAlertId('ama-recovery', crypto.createHash('sha256').update(`${payload?.repo}#${payload?.pr}@${payload?.head}`).digest('hex'));
    }
    for (const state of ['pending', 'inflight', 'delivered', 'dead-letter']) {
      const existingPath = alertDocPath(rootDir, state, doc.id);
      if (existsSync(existingPath)) return reuseAlert(state, existingPath);
    }
  }
  const queued = queueAlertDoc(rootDir, doc);
  scheduleDrain();
  return {
    status: 'queued',
    queued: true,
    id: doc.id,
    queuePath: queued.filePath,
    receiptPath: queued.receipt,
    ...routingWarning,
  };
}

export {
  alertDeliveryHeartbeatStatus,
  canonicalAlertScriptTimeoutMs,
  spawnCanonicalAlertScript,
  FIXED_RECOVERY_EVENTS,
  queueAlertDoc,
  validateAlertDocIdentity,
  DEFAULT_ALERT_BUS_URL,
  assertAlertSinkOwner,
  alertSinkRoot,
  deliverAlert,
  drainPendingAlerts,
  ensureAlertSinkDirs,
  firstNonEmpty,
  healthPath,
  httpRequestText,
  nextAlertDrainDelayMs,
  pendingDir,
  readAlertSinkHealth,
  alertPresentationForDoc,
  readHooksToken,
  resolveAlertDefaults,
  resolveAlertTransportDefaults,
  scheduleAlertDrain,
  sanitizeAlertIdPrefix,
  sweepAlertArchiveRetention,
};
