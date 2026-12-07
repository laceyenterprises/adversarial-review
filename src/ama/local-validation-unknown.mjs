// MRQ-20: a host-local validation has three results. PASS is a pass. A genuine
// local FAILURE blocks, and the hammer remediates it. UNKNOWN (the battery timed
// out, was killed for load, or was denied process inspection) is no verdict at
// all. UNKNOWN defers to GitHub CI on the exact head, and only when that
// repository's declared required contexts are all present and green. It never
// passes when they are red, pending, absent, or when none are declared.
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { classifyCheckRollup } from '../checks-summary.mjs';
import { resolveRequiredCheckContextsFromCfg } from './required-check-contexts.mjs';

// Stop reasons that mean "no local verdict" rather than "a check failed".
export const VALIDATION_ENVIRONMENT_FAILED = 'validation-environment-failed';
export const nativeLoadFailure = failure => typeof failure === 'string'
  && /^runtime ABI \d{1,5} cannot load native addon ABI \d{1,5}$/.test(failure);
export function nativeAbiMismatch(message) {
  const abi = /NODE_MODULE_VERSION (\d{1,5})\. This version of Node\.js requires\s+NODE_MODULE_VERSION (\d{1,5})\./.exec(message);
  if (abi && abi[1] !== abi[2]) return `runtime ABI ${abi[2]} cannot load native addon ABI ${abi[1]}`;
}

export function declaredValidationDependencies(root) {
  const names = new Set();
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const entries = manifest?.[field];
      if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
        for (const name of Object.keys(entries)) names.add(name);
      }
    }
  } catch { /* A missing declaration cannot establish a dependency provisioning fault. */ }
  return names;
}

export function missingDependencyError(line, dependencies) {
  const esm = /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package '([^']+)' imported from /.exec(line);
  const cjs = /^Error: Cannot find module '([^']+)'$/.exec(line);
  const specifier = (esm || cjs)?.[1];
  const barePackage = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/;
  if (!barePackage.test(specifier ?? '')) return;
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  if (dependencies.has(name)) return esm ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND';
}

export function startupLoaderFailure(stderr, dependencies) {
  // Use the terminal uncaught Node diagnostic, not a code printed earlier.
  const crash = /^(Error[^\r\n]*)(?:\r?\n(?!Error\b)[^\r\n]*)*?\r?\n[ \t]+code: '([A-Z_]+)'(?:,\r?\n[ \t]+requireStack: \[[\s\S]*?\])?\r?\n}(?:\r?\n){1,2}Node\.js v[\d.]+[ \t\r\n]*(?![\s\S])/m.exec(stderr);
  if (!crash) return;
  const [, header, code] = crash;
  if (code === 'ERR_DLOPEN_FAILED') return nativeAbiMismatch(crash[0]);
  if (missingDependencyError(header, dependencies) === code) return VALIDATION_ENVIRONMENT_FAILED;
}

export function zeroTestModuleLoadFailure(output, dependencies, beforeTap = false) {
  if (typeof output !== 'string') return false;
  if (beforeTap) return Boolean(startupLoaderFailure(output, dependencies));
  if (!/^# tests 0\r?$/m.test(output)) return false;
  const crashes = [...output.matchAll(/^(?:# ?)(?:Error[^\r\n]*)(?:\r?\n#(?: |$)[^\r\n]*)*?\r?\n# Node\.js v[\d.]+\r?$/gm)];
  const failed = Number(/^# fail (\d+)\r?$/m.exec(output)?.[1]);
  return failed > 0 && crashes.length === failed
    && crashes.every(([crash]) => startupLoaderFailure(crash.replace(/^# ?/gm, ''), dependencies));
}

// Older receipts retain names and a bounded TAP tail. Require complete coverage
// of the reported failures before discarding that verdict.
function legacyNativeTapFailure(tests, output) {
  if (typeof output !== 'string') return false;
  const failures = [...output.matchAll(/^[ \t]*not ok \d+ - ([^\r\n]+)\r?\n([\s\S]*?)^[ \t]*\.\.\.\r?$/gm)];
  return failures.length === Number(/^# fail (\d+)\r?$/m.exec(output)?.[1])
    && tests.every(test => failures.some(([, name]) => name === test))
    && failures.every(([, name, diagnostic]) => tests.includes(name)
      && /^[ \t]*code: 'ERR_DLOPEN_FAILED'\r?$/m.test(diagnostic)
      && /NODE_MODULE_VERSION (\d{1,5})\. This version of Node\.js requires\s+NODE_MODULE_VERSION (?!\1\.)\d{1,5}\./.test(diagnostic));
}

export const validationEnvironmentFailure = (failure, dependencies) => Array.isArray(failure?.tests) && (failure.tests.length
  ? failure.tests.every(nativeLoadFailure) || legacyNativeTapFailure(failure.tests, failure.outputTail)
  : zeroTestModuleLoadFailure(failure.outputTail, dependencies));

export const PROCESS_INSPECTION_UNAVAILABLE = 'process-inspection-unavailable';
export const processInspectionRefused = checks => checks?.some(
  check => check?.result === 'inconclusive' && check.localReason === PROCESS_INSPECTION_UNAVAILABLE,
) === true;
const CI_AUTHORITATIVE_UNKNOWN_REASONS = Object.freeze([
  'absolute-timeout',
  'no-progress-timeout',
  'child-check-timeout',
  'external-timeout:SIGALRM',
  'validation-budget-exceeded',
  'validation-killed',
  'node-pin-unavailable',
  'validation-drain-unconfirmed',
  'process-inspection-unavailable',
  'canonical-mirror-environment-unavailable',
  VALIDATION_ENVIRONMENT_FAILED,
  'harness-fault:socket-path',
]);

export const UNKNOWN_CONTEXTS_UNDECLARED = 'local-validation-unknown-required-contexts-undeclared';
export const UNKNOWN_CONTEXTS_NOT_GREEN = 'local-validation-unknown-required-contexts-not-green';

const declared = contexts => (Array.isArray(contexts) ? contexts : [])
  .filter(context => typeof context === 'string' && context.trim() !== '');

// The exact-head contexts an UNKNOWN result would defer to (global plus
// repository-scoped). Empty means UNKNOWN cannot defer for this repository.
export function declaredRequiredContexts(cfg, repository) {
  if (typeof repository !== 'string' || !repository.includes('/')) return [];
  return declared(resolveRequiredCheckContextsFromCfg(cfg, { repository }));
}

/**
 * Decide whether an UNKNOWN local result may hand its verdict to exact-head CI.
 * A failure already observed in the same battery keeps it blocking.
 *
 * @returns {{ciAuthoritative: boolean, publishable?: boolean, requiredContexts: string[], reason?: string}}
 */
export function unknownValidationDeferral({ reason, requiredContexts, localFailureObserved = false, forPublication = false }) {
  const contexts = declared(requiredContexts);
  const decision = { ciAuthoritative: false, requiredContexts: contexts, ...(forPublication ? { publishable: false } : {}) };
  if (localFailureObserved) return { ...decision, reason: 'local-failure-observed' };
  if (!CI_AUTHORITATIVE_UNKNOWN_REASONS.includes(reason)) {
    return { ...decision, reason: 'unknown-reason-not-deferrable' };
  }
  if (!forPublication && !contexts.length) return { ...decision, reason: UNKNOWN_CONTEXTS_UNDECLARED };
  return { ...decision, ciAuthoritative: contexts.length > 0, ...(forPublication ? { publishable: true } : {}) };
}

export const validationCheckFailed = check => !['pass', 'skipped'].includes(check?.result)
  && !check?.socketPathFault && Boolean(check?.failure || check?.result === 'fail');

/**
 * HAMCIAUTH-01: the whole UNKNOWN-defers-to-CI rule. Coverage may be partial:
 * checks a timed-out battery never reached are exactly what exact-head CI
 * runs. It applies under the HAM controller too. It requires a deferrable stop
 * reason, no local failure anywhere in the battery (flag or a failed check
 * row), a checkout that was clean at the exact validated head (the remediation
 * is committed, so it can be published) and declared required contexts.
 *
 * @returns {{ciAuthoritative: boolean, publishable?: boolean, requiredContexts: string[], reason?: string}}
 */
export function unknownDefersToCi({ reason, requiredContexts, localFailureObserved = false, checks = [], cleanCheckout, forPublication = false }) {
  const failed = localFailureObserved === true || (Array.isArray(checks) && checks.some(validationCheckFailed));
  const decision = unknownValidationDeferral({ reason, requiredContexts, localFailureObserved: failed, forPublication });
  if ((decision.ciAuthoritative || decision.publishable) && cleanCheckout !== true) {
    return { ...decision, ciAuthoritative: false, ...(forPublication ? { publishable: false } : {}),
      reason: 'checkout-not-clean-at-head' };
  }
  return decision;
}

/**
 * The merge-time half: with an UNKNOWN local result for this head, the declared
 * contexts must be non-empty and the shared classifier must read SUCCESS. An
 * absent declared context reads PENDING, so it is never green.
 *
 * @returns {{ok: boolean, reason?: string, conclusion?: string|null}}
 */
export function unknownValidationCiGate({ checks, requiredContexts }) {
  const contexts = declared(requiredContexts);
  if (!contexts.length) return { ok: false, reason: UNKNOWN_CONTEXTS_UNDECLARED, conclusion: null };
  const conclusion = classifyCheckRollup(checks, { requiredContexts: contexts });
  return conclusion === 'SUCCESS' ? { ok: true, conclusion }
    : { ok: false, reason: UNKNOWN_CONTEXTS_NOT_GREEN, conclusion };
}

// The run-local UNKNOWN receipt bin/hammer-validate.mjs writes for one head.
export function unknownValidationReceiptPath(runDir, head) {
  return runDir && /^[a-f0-9]{40}$/.test(head || '') ? join(runDir, `validation-deferred-${head}.json`) : null;
}

export function readUnknownValidationReceipt(runDir, head) {
  const path = unknownValidationReceiptPath(runDir, head);
  if (!path) return null;
  try {
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    return receipt && receipt.schemaVersion === 1 && receipt.head === head ? receipt : { unreadable: true };
  } catch (error) { return error.code === 'ENOENT' ? null : { unreadable: true }; }
}

// Read the private check receipt after its process group has drained.
export function readDeferredValidationChecks(runDir, head, recorded) {
  if (!recorded?.localValidationReceipt) return null;
  if (typeof recorded.localValidationReceipt !== 'string') throw new Error('invalid validation receipt path');
  const receiptPath = resolve(runDir, recorded.localValidationReceipt);
  const path = relative(runDir, receiptPath);
  if (!path || isAbsolute(path) || path.split(sep)[0] === '..') throw new Error('invalid validation receipt path');
  let evidence;
  try { evidence = JSON.parse(readFileSync(receiptPath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('invalid validation receipt', { cause: error });
  }
  if (evidence?.head !== head || !Array.isArray(evidence.checks)
    || evidence.checks.some(check => !check || typeof check !== 'object')) throw new Error('invalid validation receipt');
  return evidence;
}

// Re-judge a recorded UNKNOWN against current configuration. The current
// format requires an exact committed head and finished or explicitly unconfirmed
// cleanup. Historical coverage-only evidence requires confirmed cleanup.
export function hasUnknownValidationCheckoutEvidence(receipt) {
  return receipt?.localFailureObserved === false
    && (receipt.cleanCheckout === true && ['finished', 'unconfirmed'].includes(receipt.cleanup)
      || (receipt.cleanup === 'finished' && receipt.cleanCheckout === undefined && receipt.coverageComplete === true));
}

export function hasCompletedUnknownValidationEvidence(receipt) {
  return receipt?.ciAuthoritative === true && hasUnknownValidationCheckoutEvidence(receipt)
    && (receipt.requiredContexts === undefined || declared(receipt.requiredContexts).length > 0);
}

export function recordedUnknownDefersToCi(receipt, requiredContexts) {
  if (receipt?.validation !== 'unknown' || !hasCompletedUnknownValidationEvidence(receipt)) return false;
  return unknownValidationDeferral({ reason: receipt.reason, requiredContexts,
    localFailureObserved: receipt.localFailureObserved === true }).ciAuthoritative;
}

// Reuse the final check evidence at close, queue publication and merge.
export function finalizedUnknownDefersToCi(runDir, head, receipt, requiredContexts) {
  if (!recordedUnknownDefersToCi(receipt, requiredContexts)) return false;
  // Older complete-coverage receipts did not always carry a check reference.
  if (receipt.cleanCheckout === undefined && !receipt.localValidationReceipt) return true;
  try {
    const evidence = readDeferredValidationChecks(runDir, head, receipt);
    return Boolean(evidence && unknownDefersToCi({
      ...receipt, requiredContexts, checks: evidence.checks,
      cleanCheckout: receipt.cleanCheckout ?? receipt.coverageComplete,
    }).ciAuthoritative);
  } catch { return false; }
}
