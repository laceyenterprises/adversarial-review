import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveRequiredCheckContextsFromCfg } from './ama/required-check-contexts.mjs';
import { resolveGateStatusContext } from './adversarial-gate-context.mjs';
import { checkItemState, latestCheckRollupItems, summarizeChecksConclusion } from './checks-summary.mjs';
import { checkInfrastructureReason, checkSteps, hasMissingActionsEvidence, infrastructureEvidencePending, enrichCiInfrastructureEvidence, infrastructureOnlyFailures } from './ci-infrastructure.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
import { isGhAuthFailure } from './github-auth-error.mjs';
import { isGitHubRateLimitError } from './rate-limit-throttle.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_ADVERSARIAL_GATE_CONTEXT = 'agent-os/adversarial-gate';
const SUCCESSFUL_CHECK_STATES = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const PENDING_CHECK_STATES = new Set([
  'PENDING',
  'IN_PROGRESS',
  'QUEUED',
  'EXPECTED',
  'WAITING',
  'REQUESTED',
]);

export function ciReadFailureKind(error) {
  if (typeof error === 'string') error = { message: error };
  if (isGitHubRateLimitError(error)) return null;
  if (/\bHTTP\s*403\b|\b(?:permission denied|resource not accessible by integration)\b/i
    .test([error?.stderr, error?.message].filter(Boolean).join('\n'))) {
    return 'permission-or-policy';
  }
  if (error?.authOutage || isGhAuthFailure(error)) {
    return 'authentication';
  }
  return null;
}

function ownGateContexts(env = process.env) {
  const contexts = new Set([DEFAULT_ADVERSARIAL_GATE_CONTEXT.toLowerCase()]);
  try {
    contexts.add(String(resolveGateStatusContext(env)).trim().toLowerCase());
  } catch {
    // Bad optional gate-context config must not prevent us from checking
    // external CI. The default self-gate context is still filtered.
  }
  return contexts;
}

function isOwnGateItem(item, env = process.env) {
  if (item?.__typename && item.__typename !== 'StatusContext') return false;
  const context = String(item?.context || '').trim().toLowerCase();
  return context ? ownGateContexts(env).has(context) : false;
}

function normalizeCheckState(item) {
  return checkItemState(item);
}

function checkName(item) {
  return String(item?.name || item?.context || item?.workflowName || 'unknown-check').trim();
}

function normalizeCheckForRecord(item) {
  return {
    name: checkName(item),
    state: normalizeCheckState(item) || 'UNKNOWN',
    workflowName: item?.workflowName || null,
    detailsUrl: item?.detailsUrl || item?.targetUrl || null,
    ...(checkInfrastructureReason(item) || Array.isArray(checkSteps(item)) ? { steps: checkSteps(item),
      output: item.output, annotations: item.job?.annotations || item.annotations } : {}),
  };
}

function summarizeExternalChecks(statusCheckRollup, { env = process.env, cfg = null, additionalRequiredContexts = [] } = {}) {
  const rollupKnown = Array.isArray(statusCheckRollup);
  const conclusion = summarizeChecksConclusion(statusCheckRollup, { env, cfg, additionalRequiredContexts });
  const items = rollupKnown ? statusCheckRollup : [];
  const external = latestCheckRollupItems(items.filter((item) => !isOwnGateItem(item, env)));
  const failedChecks = [];
  const pendingChecks = [];
  const reportedContexts = new Set(
    external
      .map((item) => String(item?.context || item?.name || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const requiredContexts = [...new Set([...resolveRequiredCheckContextsFromCfg(cfg), ...additionalRequiredContexts])]
    .map((context) => String(context).trim())
    .filter(Boolean);

  for (const item of external) {
    const state = normalizeCheckState(item);
    if (!state || PENDING_CHECK_STATES.has(state)) {
      pendingChecks.push(normalizeCheckForRecord(item));
      continue;
    }
    if (!SUCCESSFUL_CHECK_STATES.has(state)) {
      failedChecks.push(normalizeCheckForRecord(item));
    }
  }
  const missingRequiredContexts = requiredContexts.filter(context => !reportedContexts.has(context.toLowerCase()));
  for (const context of missingRequiredContexts) {
    pendingChecks.push({
      name: context,
      state: 'PENDING',
      workflowName: null,
      detailsUrl: null,
    });
  }

  return {
    conclusion,
    rollupKnown,
    failedChecks,
    pendingChecks,
    missingRequiredContexts,
    totalExternalChecks: external.length,
  };
}

async function fetchPullRequestChecks({
  repo,
  prNumber,
  execFileImpl = execFileAsync,
  env = process.env,
  log = console,
  includeMergeability = false,
} = {}) {
  const { stdout } = await execGhWithRetry({
    execFileImpl,
    env,
    log,
    args: [
      'pr',
      'view',
      String(prNumber),
      '--repo',
      repo,
      '--json',
      includeMergeability ? 'headRefOid,statusCheckRollup,mergeable,mergeStateStatus' : 'headRefOid,statusCheckRollup',
    ],
  });
  const parsed = JSON.parse(String(stdout || '{}'));
  return {
    headSha: parsed?.headRefOid || null,
    statusCheckRollup: Array.isArray(parsed?.statusCheckRollup) ? parsed.statusCheckRollup : null,
    ...(includeMergeability && { mergeability: {
      mergeable: parsed?.mergeable, mergeStateStatus: parsed?.mergeStateStatus,
    } }),
  };
}

async function inspectRemediationCiRegression({
  repo,
  prNumber,
  execFileImpl = execFileAsync,
  env = process.env,
  log = console,
  cfg = null,
  additionalRequiredContexts = [],
  includeMergeability = false,
} = {}) {
  let payload;
  try {
    payload = await fetchPullRequestChecks({ repo, prNumber, execFileImpl, env, log, includeMergeability });
  } catch (err) {
    return {
      state: 'unknown',
      conclusion: null,
      headSha: null,
      totalExternalChecks: 0,
      failedChecks: [],
      pendingChecks: [],
      readFailure: ciReadFailureKind(err),
      error: err?.message || String(err),
    };
  }

  payload.statusCheckRollup = await enrichCiInfrastructureEvidence({ rollup: payload.statusCheckRollup,
    repo, headSha: payload.headSha, execFileImpl, env });
  const summary = { ...summarizeExternalChecks(payload.statusCheckRollup, { env, cfg, additionalRequiredContexts }),
    rollup: payload.statusCheckRollup, ...(payload.mergeability && { mergeability: payload.mergeability }) };
  if (infrastructureOnlyFailures(summary.failedChecks)) return {
    ...summary, state: 'infrastructure', headSha: payload.headSha, infrastructureOnly: true,
  };
  if (infrastructureEvidencePending(summary.failedChecks)
    && hasMissingActionsEvidence(summary.failedChecks, repo)) return {
    ...summary, state: 'infrastructure', headSha: payload.headSha, infrastructureEvidencePending: true,
  };
  if (!summary.rollupKnown || summary.conclusion == null) {
    return {
      state: 'unknown',
      headSha: payload.headSha,
      ...summary,
    };
  }
  if (summary.failedChecks.length > 0) {
    return {
      state: 'failed',
      headSha: payload.headSha,
      ...summary,
    };
  }
  if (summary.pendingChecks.length > 0) {
    return {
      state: 'pending',
      headSha: payload.headSha,
      ...summary,
    };
  }
  return {
    state: 'green',
    headSha: payload.headSha,
    ...summary,
  };
}

export {
  inspectRemediationCiRegression,
  summarizeExternalChecks,
};
