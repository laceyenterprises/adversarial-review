#!/usr/bin/env node
import { existsSync, fstatSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { runBounded } from '../src/ama/bounded-command.mjs';
import { leaseValidationIdleMs, pytestValidationEnvironment } from '../src/ama/lease-validation.mjs';
import { loadAwareTimeoutSeconds } from '../src/load-aware-timeout.mjs';
import { nodeTestWorkerLimit } from '../src/node-test-concurrency.mjs';

import { reportHammerProgress, reportRemediationCommit } from '../src/ama/hammer-progress.mjs';
import { execFileSync } from 'node:child_process';
import { readRunClosureResume } from '../src/ama/closure-resume.mjs';
import { ManagedMirrorUnavailableError, canonicalHammerValidation, ownPackageImportFault, repositoryPythonPackages } from '../src/ama/hammer-canonical-validation.mjs';
import { recordHammerPhase } from '../src/ama/hammer-outcome.mjs';
import { reportHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { writeFileAtomic } from '../src/atomic-write.mjs';
import { loadEffectiveMergeAuthorityConfig } from '../src/ama/effective-policy.mjs';
import { conflictPublishBinding } from '../src/ama/hammer-conflict-binding.mjs';
import { createValidationScratch, reapValidationScratch, validationScratchEnv } from '../src/ama/hammer-validation-scratch.mjs';
import { compareMirrorFailures } from '../src/ama/hammer-validation-baseline.mjs';
import { classifyPreexistingFailures } from '../src/ama/hammer-preexisting-failures.mjs';
import { isSocketPathFailure, SOCKET_PATH_HARNESS_FAULT } from '../src/harness-fault.mjs';
import { PROCESS_INSPECTION_UNAVAILABLE, declaredRequiredContexts, declaredValidationDependencies,
  finalizedUnknownDefersToCi, processInspectionRefused, readDeferredValidationChecks, readUnknownValidationReceipt,
  unknownDefersToCi, unknownValidationReceiptPath, validationCheckFailed, validationEnvironmentFailure,
  missingDependencyError, VALIDATION_ENVIRONMENT_FAILED, zeroTestModuleLoadFailure } from '../src/ama/local-validation-unknown.mjs';
import { controllerLaunchId } from '../src/ama/hammer-controller.mjs';
import { NODE_PIN_UNAVAILABLE, NODE_PIN_UNDECLARED, NODE_PIN_UNAVAILABLE_EXIT, NODE_PIN_UNDECLARED_EXIT,
  readNodeEnvironmentFailures, resolveValidationNode, strictNodePinRepository,
  validationNodeEnvironment } from '../src/ama/hammer-node-pin.mjs';
import { validationFailureEvidence } from '../src/ama/validation-failure.mjs';

let closeReceipt = process.env.HAM_CLOSE_VALIDATION_RECEIPT;
const expectedHead = process.env.HAM_CLOSE_VALIDATION_HEAD;
const runDir = process.env.HAM_RUN_DIR;
const dependencies = declaredValidationDependencies(process.cwd());
const controllerRecord = process.env.HAM_CONTROLLER_RECORD && basename(process.env.HAM_CONTROLLER_RECORD);
const mirrorScript = 'scripts/ci-mirror/run-ci-mirror.py';
const isMirrorRunner = runner => runner?.mirror === true || runner?.args[0] === mirrorScript;
const deferredOutcome = 'canonical-validation-deferred';
const ciAuthoritativeOutcome = 'local-validation-unknown-github-required-gate-authoritative';
const environmentCiOutcome = 'local-battery-skipped-github-required-gate-authoritative';

function gitOutput(...args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

const localHead = gitOutput('rev-parse', '--verify', 'HEAD');
const head = /^[a-f0-9]{40}$/.test(localHead || '') ? localHead : undefined;
const deferredPath = unknownValidationReceiptPath(runDir, head);
const baselinePath = runDir && head && join(runDir, `validation-baseline-red-${head}.json`);
const receipt = { schemaVersion: 1, head, checks: [] };
try {
  const slot = JSON.parse(process.env.HAM_VALIDATION_SLOT || 'null');
  if (slot?.admission) receipt.validationSlot = slot;
} catch { /* A standalone validator can run without the managed runtime. */ }
function inheritedValidationSlot() {
  if (process.env.HAM_VALIDATION_SLOT_FD === '9' && receipt.validationSlot?.admission === 'acquired') {
    try {
      const lock = fstatSync(9, { bigint: true });
      if (`${lock.dev}:${lock.ino}` === process.env.HAM_VALIDATION_SLOT_ID) return 9;
    } catch { /* The parent may have omitted the descriptor. */ }
  }
  if (process.env.HAM_VALIDATION_SLOT_FD) {
    console.error('hammer-validate: validation slot descriptor 9 unavailable or does not match the admitted lock');
  }
  delete process.env.HAM_VALIDATION_SLOT_FD;
  delete process.env.HAM_VALIDATION_SLOT_ID;
}
const validationSlotFd = inheritedValidationSlot();
let validationUnknown = false;
let ownsDeferral = false;
let ownsReceipt = false;
let deferral;
let localTestFailure = false;
let output = '';
const failedTests = new Set();
// Base replay requires complete failure attribution from the selected runner.
const failedFiles = new Set();
let failedTestsIncomplete = false;
let failedFilesIncomplete = false;
const failureDetails = () => ({ tests: [...failedTests], outputTail: output.slice(-4096),
  liveHead: process.env.HAM_CLOSE_VALIDATION_REMOTE_HEAD || process.env.HAM_TARGET_REMEDIATION_SHA || process.env.HAM_REVIEWED_SHA });
let validationCleanup;
let startedClean = false;
let binding;
const cleanCheckout = () => gitOutput('status', '--porcelain', '--untracked-files=normal') === '';
const startedAtValidatedHead = () => startedClean && head && (!expectedHead || expectedHead === head)
  && gitOutput('rev-parse', '--verify', 'HEAD') === head;
const cleanAtValidatedHead = () => startedAtValidatedHead() && cleanCheckout();
let launchRequestId;
try { launchRequestId = controllerLaunchId(process.env); } catch { /* Standalone invocation. */ }

// MRQ-20: the exact-head contexts an UNKNOWN result defers to. An unreadable
// configuration declares none, so UNKNOWN keeps its existing deferral.
let requiredContextsCache;
function requiredContexts() {
  if (requiredContextsCache === undefined) {
    try { requiredContextsCache = declaredRequiredContexts(loadEffectiveMergeAuthorityConfig(), process.env.HAM_REPO); }
    catch { requiredContextsCache = []; }
  }
  return requiredContextsCache;
}

function conflictBinding() {
  const binding = conflictPublishBinding(runDir, () => head);
  return binding?.source !== head ? binding : null;
}

function controllerDrain(recorded) {
  const name = recorded.controllerRecord;
  if (!/^controller-[a-f0-9-]{36}\.json$/.test(name || '')) return 'blocked';
  try {
    const path = join(runDir, name);
    const controller = JSON.parse(readFileSync(path, 'utf8'));
    if (!launchRequestId || controller.launchRequestId !== launchRequestId) return 'blocked';
    if (path === process.env.HAM_CONTROLLER_RECORD && ['running', 'stopping'].includes(controller.state)) {
      return 'draining';
    }
    if (controller.state === 'quiescent' && controller.drained === true
      && ['validation-stopped', 'shell-exited'].includes(controller.reason)
      && (controller.leaseCleanup?.released === true
        || ['already-released', 'no-acquisition-receipt'].includes(controller.leaseCleanup?.reason))) return 'finished';
    if (controller.state === 'cleanup-unconfirmed' && ['validation-stopped', 'shell-exited'].includes(controller.reason)) {
      return 'unconfirmed';
    }
  } catch { /* An incomplete registration does not certify drain. */ }
  return 'blocked';
}

function completeCoverage(observed) {
  return observed?.head === head && observed.selectedCheckCount > 0
    && observed.selectedCheckCount === observed.checks.length
    && (observed.checks.some(check => check.status === 'ci-covered')
      ? observed.coverage?.head === head && observed.coverage.repo === process.env.HAM_REPO
        && observed.coverage.prNumber === Number(process.env.HAM_PR_NUMBER)
      : true)
    && observed.checks.every(check => check.status === 'ci-covered'
      ? check.reason === 'exact-head-ci-success' && check.result !== 'fail'
      : check.result === 'pass');
}

// Re-read the check evidence after the controller stops the battery, since a
// check can report a failure during teardown.
// CONFLICTCONVERGE-01: a conflict replay is committed in full and the validator
// only starts on a checkout that is clean at that head, so whatever a battery
// left behind (build output, caches) is its own debris, not unvalidated work.
// Once the controller confirms the battery's whole process group is gone and no
// local failure was observed, restore the exact committed head instead of
// refusing to publish it. The restore changes no commit; publication still
// binds to this head and its recorded source. Ordinary remediation heads and any
// observed failure keep the clean-checkout fence untouched.
function restoreReplayCheckout(recorded) {
  if (recorded.localFailureObserved !== false || typeof recorded.cleanCheckout !== 'boolean'
    || !conflictBinding() || gitOutput('rev-parse', '--verify', 'HEAD') !== head
    || !(recorded.cleanup === 'finished' || (recorded.controllerRecord && controllerDrain(recorded) === 'finished'))) return false;
  if (cleanCheckout()) return true;
  try {
    execFileSync('git', ['reset', '--hard', '--quiet', 'HEAD'], { timeout: 60_000, stdio: 'ignore' });
    execFileSync('git', ['clean', '-fdq'], { timeout: 60_000, stdio: 'ignore' });
  } catch { return false; }
  return gitOutput('rev-parse', '--verify', 'HEAD') === head && cleanCheckout();
}

function validationState() {
  let recorded = readUnknownValidationReceipt(runDir, head);
  if (!recorded) return 'validate';
  if (recorded.unreadable || (expectedHead && expectedHead !== head)) return 'blocked';
  let evidence;
  try { evidence = readDeferredValidationChecks(runDir, head, recorded); }
  catch { if (!recorded.localFailureObserved) return 'blocked'; }
  const failedChecks = evidence?.checks.filter(validationCheckFailed) ?? [];
  if (recorded.localFailureObserved && (!recorded.localValidationReceipt || evidence)
    && validationEnvironmentFailure(recorded.failure, dependencies)
    && failedChecks.every(check => validationEnvironmentFailure(check.failure, dependencies))) {
    // Legacy ordinary failures were written after the battery returned. A
    // deferred stop instead carried a reason and status, even before cleanup
    // was stored on failure receipts.
    const legacyCompletedFailure = recorded.cleanup === undefined && recorded.controllerRecord === undefined
      && recorded.reason === undefined && recorded.status === undefined;
    const cleanup = recorded.cleanup === 'finished' || legacyCompletedFailure ? 'finished' : controllerDrain(recorded);
    if (cleanup !== 'finished') return cleanup === 'draining' ? 'draining' : 'blocked';
    try { rmSync(deferredPath, { force: true }); return 'validate'; }
    catch { return 'blocked'; }
  }
  if (recorded.localFailureObserved || failedChecks.length) {
    deferral = { ...recorded, localFailureObserved: true, publishable: false, ciAuthoritative: false };
    writeDeferral(true);
    recordFailure(evidence, recorded.failure);
    return 'failed';
  }
  if (recorded.validation !== 'unknown' || !evidence) return 'blocked';
  if (recorded.cleanCheckout === undefined && cleanCheckout()
    && finalizedUnknownDefersToCi(runDir, head, recorded, requiredContexts())) return 'ci';
  const cleanup = recorded.cleanup === 'finished' || recorded.cleanup === 'unconfirmed' ? recorded.cleanup
    : recorded.controllerRecord ? controllerDrain(recorded) : recorded.cleanup;
  if (cleanup === 'draining') return 'draining';
  if (!['finished', 'unconfirmed'].includes(cleanup)) return 'blocked';
  const decision = unknownDefersToCi({ reason: recorded.reason, requiredContexts: requiredContexts(),
    checks: evidence.checks, cleanCheckout: true, forPublication: true });
  if (!decision.publishable) return 'blocked';
  const checkoutClean = cleanCheckout();
  const restored = (!checkoutClean || recorded.cleanCheckout === false) && restoreReplayCheckout(recorded);
  if (!restored && (!checkoutClean || recorded.cleanCheckout !== true)) return 'blocked';
  if (!restored && finalizedUnknownDefersToCi(runDir, head, recorded, requiredContexts())) return 'ci';
  const finalized = { ...decision, cleanup, cleanCheckout: true, coverageComplete: completeCoverage(evidence) };
  const unchanged = !restored && Object.entries(finalized).every(([key, value]) => isDeepStrictEqual(recorded[key], value));
  if (!unchanged) {
    deferral = { ...recorded, ...finalized };
    if (!writeDeferral(true)) return 'blocked';
  }
  return decision.ciAuthoritative ? 'ci' : 'publishable';
}

function validationDeferred() {
  const state = validationState();
  if (state === 'validate') return false;
  if (state === 'ci' || state === 'publishable') {
    const outcome = state === 'ci' ? ciAuthoritativeOutcome : deferredOutcome;
    console.error(`hammer-validate: ${outcome}: ${deferredPath}`);
    process.exitCode = 0;
  } else {
    process.exitCode = state === 'failed' ? 1 : 75;
    console.error(`hammer-validate: ${state === 'failed' ? 'validation-failed' : deferredOutcome}: ${deferredPath}`);
  }
  return true;
}

function recordFailure(evidence, failure) {
  reportHammerEarlyFailure('validation-failed', {
    headSha: failure?.liveHead || process.env.HAM_CLOSE_VALIDATION_REMOTE_HEAD || process.env.HAM_TARGET_REMEDIATION_SHA
      || process.env.HAM_REVIEWED_SHA || head,
    validationFailure: validationFailureEvidence(evidence, failure),
  });
}

// A mirror check can confirm failure independently of the battery's exit.
// TAP text is provisional until the runner exits.
function localFailureObserved(runnerExit) {
  return (Number.isInteger(runnerExit) && runnerExit !== 0 && localTestFailure) || readValidationReceipt().checks?.some(validationCheckFailed) === true;
}

function writeDeferral(overwrite) {
  if (!deferredPath) return true;
  try {
    writeFileAtomic(deferredPath, JSON.stringify({
      schemaVersion: 1, head, outcome: 'deferred', validation: 'unknown', ...deferral,
      ...(closeReceipt && !deferral.localValidationReceipt ? { localValidationReceipt: closeReceipt } : {}),
      cleanupOwner: deferral.cleanupOwner || (process.env.HAM_CONTROLLER_RECORD ? 'controller' : 'bounded-command'),
    }), { mode: 0o600, overwrite });
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    console.error('hammer-validate: deferred validation receipt unavailable');
    return false;
  }
  return true;
}

function deferValidation(reason, status) {
  if (validationUnknown) return;
  validationUnknown = true;
  const localFailure = localFailureObserved(status);
  deferral = { reason, status, publishable: false, ciAuthoritative: false, requiredContexts: requiredContexts(),
    localFailureObserved: localFailure, failure: failureDetails() };
  // HAMCIAUTH-01: CI can only judge a committed remediation at this exact head.
  deferral.cleanCheckout = Boolean(cleanAtValidatedHead());
  if (controllerRecord) deferral.controllerRecord = controllerRecord;
  process.exitCode = status || 75;
  if (startedAtValidatedHead()) {
    ownsReceipt = writeDeferral(false);
    if (!ownsReceipt && readUnknownValidationReceipt(runDir, head)) return;
  }
  ownsDeferral = true;
  console.error(`hammer-validate: ${deferredOutcome}: ${reason}; validation unknown. Check the existing cleanup receipt and hand off without retrying this head.`);
  // The controller can terminate this helper during teardown. Keep the
  // progress reason now and leave the potentially locked audit until after it.
  if (process.env.HAM_CONTROLLER_RECORD) {
    try { recordHammerPhase(deferredOutcome); } catch { /* The private receipt still records the reason. */ }
  }
}

function writeValidationReceipt(value) {
  try { writeFileAtomic(closeReceipt, JSON.stringify(value), { mode: 0o600 }); return true; }
  catch { console.error('hammer-validate: local validation receipt unavailable'); return false; }
}

async function withMirrorSupport(runner, scratch, env) {
  const controlledReceipt = Boolean(process.env.HAM_CLOSE_VALIDATION_RECEIPT);
  const enabled = process.env.HAM_LOCAL_VALIDATION_CI_DEDUP !== '0'
    && (controlledReceipt || Boolean(runDir && head && /^[1-9]\d*$/.test(process.env.HAM_PR_NUMBER || '')));
  // A pre-close validation may include uncommitted remediation. Hosted jobs
  // cannot cover that checkout, even if Git HEAD still matches the PR.
  const matchingHead = enabled && startedClean && (!controlledReceipt || head === expectedHead);
  const planFile = join(scratch, 'ci-coverage.json');
  try {
    const { hammerValidationCoverage } = await import('../src/ama/hammer-validation-coverage.mjs');
    const plan = await hammerValidationCoverage({
      root: process.cwd(), repo: process.env.HAM_REPO, prNumber: process.env.HAM_PR_NUMBER,
      head: matchingHead ? head : undefined, enabled,
      // This optional probe reports unavailable coverage through validation.
      // Keep credential failures provisional, like a managed helper attempt.
      env: { ...env, HAM_HELPER_FAILURE_FILE: join(scratch, 'coverage-auth-failure') },
    });
    const checkoutMoved = matchingHead
      && (gitOutput('rev-parse', '--verify', 'HEAD') !== head || !cleanCheckout());
    writeFileAtomic(planFile, JSON.stringify(checkoutMoved
      ? { reason: 'validation-head-unavailable', manifests: {} } : plan), { mode: 0o600 });
  } catch { /* The wrapper runs locally without coverage and still retains diagnostics. */ }
  return { ...runner, args: [fileURLToPath(new URL('./hammer-ci-mirror-validation.py', import.meta.url)),
    planFile, closeReceipt, ...runner.args] };
}

function readCheckReceipt({ requireHead = false } = {}) {
  try {
    const observed = JSON.parse(readFileSync(closeReceipt, 'utf8'));
    if ((observed?.head === head || (!requireHead && observed?.head === undefined))
      && Array.isArray(observed?.checks)
      && observed.checks.every(check => check && typeof check === 'object')) return observed;
  } catch { /* A lost receipt cannot certify the final check state. */ }
  return null;
}

const readExactValidationReceipt = () => readCheckReceipt({ requireHead: true });
const readValidationReceipt = () => readCheckReceipt() ?? receipt;

function finishValidationReceipt(runner, runnerExit, fallbackReason, socketPathDiagnostic,
  observed = validationUnknown ? readCheckReceipt() : readValidationReceipt()) {
  // Preserve diagnostic rows from mirrors that could not carry the initial
  // head forward. They retain their missing identity and cannot certify CI.
  if (!observed) return false;
  const status = process.exitCode;
  if (!observed.checks.length && (!observed.perCheck || runnerExit !== 0)) {
    observed.checks.push({
      name: isMirrorRunner(runner) ? 'CI mirror' : 'canonical validator',
      status: runnerExit === 0 ? 'run' : validationUnknown ? 'interrupted' : 'failed',
      reason: deferral?.reason || fallbackReason || (runner ? 'no-per-check-evidence' : 'validation-runner-unavailable'),
      ...(validationUnknown ? { result: 'inconclusive' } : {}),
      ...(runnerExit === undefined ? {} : { exitStatus: runnerExit }),
    });
  }
  delete observed.perCheck;
  // A timeout can kill the mirror before its last check records a result.
  for (const check of observed.checks) {
    if (socketPathDiagnostic && check.socketPathFault) {
      check.result = 'inconclusive';
      check.localReason = SOCKET_PATH_HARNESS_FAULT;
    }
    if (check.status === 'run' && !check.result && runnerExit !== 0) {
      check.status = validationUnknown ? 'interrupted' : 'failed';
      if (validationUnknown) check.result = 'inconclusive';
      check.exitStatus = runnerExit;
      check.localReason = 'validation-interrupted';
    }
  }
  // Only an owned canonical deferral keeps the raw runner status. Scratch
  // setup and socket faults retain their classified 78/75 exit status.
  const receiptStatus = ownsDeferral ? (socketPathDiagnostic ? deferral.status : runnerExit ?? deferral.status) : status;
  return writeValidationReceipt({ ...observed, status: receiptStatus,
    ...(receipt.validationSlot && { validationSlot: receipt.validationSlot }),
    ...(validationUnknown ? { validation: 'unknown' } : {}),
    ...([NODE_PIN_UNAVAILABLE, NODE_PIN_UNDECLARED].includes(fallbackReason) ? { outcome: fallbackReason } : {}),
    ...(socketPathDiagnostic ? { outcome: SOCKET_PATH_HARNESS_FAULT, socketPathDiagnostic } : {}) });
}

function recordSocketPathFault(detail) {
  console.error(`hammer-validate: ${SOCKET_PATH_HARNESS_FAULT}: ${detail}`);
  process.exitCode = 75;
  validationUnknown = true;
  // A local rebase can have an unpublished HEAD. Count the stop against the
  // dispatch target while the validation receipt keeps the tested head.
  reportHammerEarlyFailure(SOCKET_PATH_HARNESS_FAULT, {
    headSha: process.env.HAM_TARGET_REMEDIATION_SHA || process.env.HAM_REVIEWED_SHA || head,
  });
}

// CLOSERGATES-01: a closure-resume launch validated nothing new. While the
// checkout is still the receipt's validated head, that launch's evidence
// stands and the suite is not re-run. Any other head validates normally.
const closureResumeReceipt = () => runDir && head ? readRunClosureResume(runDir, head) : null;

const args = process.argv.slice(2);
const checkDeferred = args.length === 1 && args[0] === '--check-deferred';
const queueValidation = args.length === 2 && args[0] === '--queue-validation-result';
const usage = 'usage: hammer-validate.mjs --canonical [--nominal-timeout 1..3600] -- <changed repository-relative files>';
let pytest = false;
let strictNodePin = false;
try { strictNodePin = strictNodePinRepository(); } catch { /* The resolver reports unreadable configuration. */ }
let canonical = strictNodePin;
let nominalSeconds = 360;
let valid = true;
while (!checkDeferred && !queueValidation && args.length && args[0] !== '--') {
  const flag = args.shift();
  if (flag === '--pytest') pytest = true;
  else if (flag === '--canonical') canonical = true;
  else if (flag === '--nominal-timeout') {
    const raw = args.shift();
    nominalSeconds = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw || '') || !Number.isSafeInteger(nominalSeconds) || nominalSeconds > 3600) valid = false;
  } else { valid = false; break; }
}
let resumed;
if (queueValidation) {
  try {
    if (!runDir || !head || args[1] !== head) throw new Error('validation head mismatch');
    if (existsSync(baselinePath)) throw new Error('baseline-red validation evidence cannot be handed to queue-v2');
    const recorded = readUnknownValidationReceipt(runDir, head);
    if (!recorded) console.log('ordinary');
    else {
      if (!cleanCheckout() || !finalizedUnknownDefersToCi(runDir, head, recorded, requiredContexts())) {
        throw new Error('UNKNOWN validation evidence cannot defer to CI');
      }
      console.log('unknown');
    }
  } catch (error) {
    console.error(`hammer-validate: ${error.message}`);
    process.exitCode = 75;
  }
} else if (checkDeferred) {
  if (expectedHead && expectedHead !== head) process.exitCode = 75;
  else validationDeferred();
} else if (!valid || args.shift() !== '--' || !args.length) {
  console.error(usage);
  process.exitCode = 64;
} else if (canonical && (process.env.HAM_CONTROLLER_RECORD || cleanCheckout()) && validationDeferred()) {
  // The exact head already has a handoff. Preserve its original evidence.
} else if ((!canonical || cleanCheckout()) && (resumed = closureResumeReceipt())) {
  const receipt = resumed;
  console.error(`hammer-validate: closure resume: head ${receipt.validatedHead} was validated by launch ${receipt.launchRequestId || 'unknown'}; reusing that evidence, not re-running validation.`);
} else {
  await validate();
}

async function validate() {
  let scratch;
  let runner, runnerExit, fallbackReason, socketPathDiagnostic;
  let baselineComparison, preexisting, canceled = false;
  const runWithSlot = (command, args, options) => runBounded(command, args, { ...options, validationSlotFd });
  function stopForNodePin(reason, detail, runtimeUnavailable) {
    fallbackReason = reason;
    console.error(`hammer-validate: ${reason}: ${detail}`);
    if (reason === NODE_PIN_UNAVAILABLE && runtimeUnavailable && canonical && head) {
      runnerExit = 75;
      deferValidation(reason, runnerExit);
      if (!deferral.controllerRecord) validationCleanup = { cleanup: 'finished' };
      return;
    }
    validationUnknown = true;
    process.exitCode = reason === NODE_PIN_UNDECLARED ? NODE_PIN_UNDECLARED_EXIT : NODE_PIN_UNAVAILABLE_EXIT;
    try { recordHammerPhase(reason); }
    catch { /* Preserve the infrastructure exit and validation receipt. */ }
  }
  startedClean = cleanCheckout();
  binding = conflictBinding();
  if (canonical && !closeReceipt && head) {
    closeReceipt = join(await mkdtemp(join(runDir || tmpdir(), 'ham-validation-evidence-')), 'local-validation.json');
    console.error(`hammer-validate: local validation evidence: ${closeReceipt}`);
  }
  if (closeReceipt) writeValidationReceipt(receipt);
  try {
    if (canonical && baselinePath && cleanAtValidatedHead()) rmSync(baselinePath, { force: true });
    let nodePin = !canonical && pytest && !process.env.HAM_CONTROLLER_RECORD ? {} : resolveValidationNode(process.cwd());
    if (nodePin.warning) console.error(`hammer-validate: ${nodePin.warning}`);
    if (nodePin.reason) return stopForNodePin(nodePin.reason, nodePin.detail, nodePin.runtimeUnavailable);
    if (nodePin.node) {
      const source = nodePin.source ? ` via ${nodePin.source}` : '';
      console.error(`hammer-validate: target Node v${nodePin.version} (${nodePin.node})${source}`);
    }
    try { scratch = await createValidationScratch(); }
    catch (error) {
      validationCleanup = { cleanup: 'finished' };
      const prefix = `${SOCKET_PATH_HARNESS_FAULT}: `;
      if (error.message.startsWith(prefix)) {
        fallbackReason = SOCKET_PATH_HARNESS_FAULT;
        process.exitCode = 75;
        socketPathDiagnostic = error.message.slice(prefix.length);
        if (canonical) deferValidation(fallbackReason, 75);
        else recordSocketPathFault(socketPathDiagnostic);
      } else {
        fallbackReason = VALIDATION_ENVIRONMENT_FAILED;
        process.exitCode = 78;
        console.error(`hammer-validate: ${fallbackReason}: unable to prepare validation scratch (${error.code || 'setup failed'})`);
        if (canonical) deferValidation(fallbackReason, 78);
        else { validationUnknown = true; recordHammerPhase(fallbackReason); }
      }
      return;
    }
    reportRemediationCommit();
    let scratchEnv;
    try { scratchEnv = validationScratchEnv(validationNodeEnvironment(process.env, nodePin.node, scratch), scratch); }
    catch (error) {
      validationCleanup = { cleanup: 'finished' };
      fallbackReason = VALIDATION_ENVIRONMENT_FAILED;
      process.exitCode = 78;
      console.error(`hammer-validate: ${fallbackReason}: unable to prepare target Node PATH (${error.code || 'setup failed'})`);
      if (canonical) deferValidation(fallbackReason, 78);
      else { validationUnknown = true; recordHammerPhase(fallbackReason); }
      return;
    }
    let env = !canonical && pytest ? pytestValidationEnvironment(scratchEnv, scratch,
      join(dirname(fileURLToPath(import.meta.url)), 'pytest')) : scratchEnv;
    if (canonical) {
      // Older callers passed commands. Always derive changed paths from Git in
      // that compatibility case instead of executing a hand-built validator.
      try {
        const paths = process.argv.includes('--canonical') ? args
          : execFileSync('git', ['diff', '--name-only',
            `${process.env.HAM_REVIEWED_SHA || 'origin/main'}...HEAD`],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n').filter(Boolean);
        runner = canonicalHammerValidation(process.cwd(), paths, {
          node: nodePin.node, rebase: binding && startedAtValidatedHead() ? binding : null,
        });
      }
      catch (error) {
        if (error instanceof ManagedMirrorUnavailableError) {
          console.error(error.message);
        } else if (error instanceof TypeError) {
          console.error(usage);
          process.exitCode = 64;
          valid = false;
        }
        // Git/filesystem/setup failures say nothing about the PR's tests.
        runner = null;
      }
    } else runner = { command: pytest ? 'python3' : args.shift(),
      args: pytest ? ['-u', '-m', 'pytest', '-p', 'ham_pytest_progress', ...args] : args };
    if (valid && runner && canonical && !startedClean) {
      console.error('hammer-validate: validating an uncommitted checkout. A timeout here cannot defer to exact-head CI'
        + '; commit the remediation first.');
    }
    if (valid) {
      let packageImportFault = false, targetedRunnerFault = false, sawTap = false, outputKind, stopReason;
      const pending = { stdout: '', stderr: '' };
      const observeLine = (line, stream) => {
        sawTap ||= /^(?:TAP version |\s*(?:not )?ok \d+)/.test(line);
        const tap = line.match(/^\s*not ok \d+(?:\s*-\s*(.+))?/);
        if (tap && !/\s+#\s*(?:TODO|SKIP)\b/i.test(line)) {
          localTestFailure = true;
          const name = tap[1]?.trim();
          if (!name || name.length > 240 || (runner?.selectedTestFiles && stream !== 'stdout')) failedTestsIncomplete = true;
          else if (failedTests.size < 20) failedTests.add(name);
          else if (!failedTests.has(name)) failedTestsIncomplete = true;
        }
        const failedFile = stream === 'stderr' && line.match(/^Failed test file: (\S+)(?: \(.*\))?$/);
        if (failedFile && failedFiles.size < 50) failedFiles.add(failedFile[1]);
        else if (failedFile && !failedFiles.has(failedFile[1])) failedFilesIncomplete = true;
        if (/^[ \t]*$/.test(line)) return;
        targetedRunnerFault ||= stream === 'stderr'
          && /^(?:Test suite wrote into the checkout|Test deadline reached|(?:[A-Za-z]+)?Error(?: \[[A-Z_]+\])?:)/.test(line)
          && !missingDependencyError(line, dependencies);
        outputKind = !outputKind && stream === 'stderr' && isSocketPathFailure(line) ? 'socket-only' : 'other';
      };
      let packages = new Set();
      try { if (canonical) packages = repositoryPythonPackages(process.cwd()); }
      catch { runner = null; }
      const observeOutput = (chunk, stream = 'stdout') => {
        output += String(chunk);
        packageImportFault ||= ownPackageImportFault(output, packages);
        output = output.slice(-8192);
        const lines = (pending[stream] + String(chunk)).split(/\r\n?|\n/);
        pending[stream] = lines.pop().slice(0, 8192);
        const previousFailureCount = failedTests.size;
        for (const line of lines) observeLine(line, stream);
        if (ownsReceipt && localTestFailure && (!deferral.localFailureObserved || failedTests.size > previousFailureCount)) {
          deferral.localFailureObserved = true;
          deferral.failure = failureDetails();
          writeDeferral(true);
        }
      };
      const mirror = isMirrorRunner(runner);
      if ((canonical || mirror) && !closeReceipt) {
        // Evidence must survive removal of the validator's disposable scratch.
        const evidenceRoot = process.env.HAM_RUN_DIR || tmpdir();
        closeReceipt = join(await mkdtemp(join(evidenceRoot, 'ham-validation-evidence-')), 'local-validation.json');
        writeValidationReceipt(receipt);
        console.error(`hammer-validate: ${mirror ? 'CI mirror' : 'local validation'} evidence: ${closeReceipt}`);
      }
      let execution = mirror ? await withMirrorSupport(runner, scratch, env) : runner;
      if (!execution) validationCleanup = { cleanup: 'finished' };
      const timeoutMs = loadAwareTimeoutSeconds(nominalSeconds) * 1000;
      const deadline = Date.now() + timeoutMs;
      const validationStart = performance.now();
      const rejectedNodes = new Set();
      const nativeDiagnostics = [];
      const retryNative = Boolean(canonical && runner?.selectedTestFiles);
      for (let attempt = 0; ; attempt++) {
        const nativeReport = retryNative ? join(scratch, `native-load-${attempt}.json`) : null;
        const attemptEnv = { ...env, AR_TEST_NO_SHARE: '1',
          ...(nativeReport && { AR_TEST_NATIVE_ADDON_REPORT: nativeReport, AR_TEST_NATIVE_ADDON_ROOT: process.cwd() }),
        };
        const remainingMs = Math.max(1, deadline - Date.now());
        process.exitCode = execution ? await runWithSlot(execution.command, execution.args,
          { env: attemptEnv,
            timeoutMs: remainingMs, idleMs: leaseValidationIdleMs(remainingMs),
            observeOutput, stopOnTimeoutExit: canonical,
            // A check that exits on its own deadline has already ended. Ask the
            // controller to confirm the drain and keep this validator alive to
            // record the result, instead of ending the whole group with it.
            confirmDrainOnTimeout: canonical ? ['child-check-timeout'] : false,
            reusableControllerChannel: canonical && (mirror || retryNative || Boolean(runner?.selectedTestFiles)),
            observeCleanup: result => { validationCleanup = result; },
            observeStop: (reason, status) => {
              for (const stream of ['stdout', 'stderr']) {
                observeLine(pending[stream], stream);
                pending[stream] = '';
              }
              stopReason = reason;
              if (canonical && (status === 124 || status === 125)) deferValidation(reason, status);
            } }) : 127;
        for (const stream of ['stdout', 'stderr']) {
          observeLine(pending[stream], stream);
          pending[stream] = '';
        }
        if (process.exitCode !== 1 || stopReason || targetedRunnerFault || validationCleanup?.cleanup !== 'finished') break;
        const failures = readNodeEnvironmentFailures(nativeReport);
        if (failures?.includes(VALIDATION_ENVIRONMENT_FAILED)) {
          localTestFailure = false;
          failedTests.clear();
          deferValidation(VALIDATION_ENVIRONMENT_FAILED, process.exitCode);
          return;
        }
        if (!failures || !nodePin.rangePin) break;
        if (startedClean && (!cleanCheckout() || gitOutput('rev-parse', '--verify', 'HEAD') !== head)) break;

        // Only retry completed suites whose failing cases all identify an ABI mismatch.
        // Other runners and mixed failures keep their ordinary evidence.
        rejectedNodes.add(nodePin.node);
        nativeDiagnostics.push(`v${nodePin.version}: ${failures.join(', ')}`);
        console.error(`hammer-validate: selected Node tests could not load a binding (${nativeDiagnostics.at(-1)}).`);
        const next = resolveValidationNode(process.cwd(), process.env, process.execPath, { rejected: rejectedNodes, deadline });
        if (!next.node && !next.budgetExpired && !(strictNodePin && next.runtimeUnavailable)) break;
        if (next.node) {
          try {
            env = validationScratchEnv(validationNodeEnvironment(process.env, next.node,
              await mkdtemp(join(scratch, 'runtime-'))), scratch);
          } catch (error) {
            console.error(`hammer-validate: unable to prepare fallback Node PATH (${error.code || 'setup failed'})`);
            break;
          }
        }
        localTestFailure = false;
        failedTests.clear();
        failedFiles.clear();
        failedTestsIncomplete = false;
        failedFilesIncomplete = false;
        output = '';
        outputKind = undefined;
        if (next.budgetExpired || (next.node && Date.now() >= deadline)) {
          process.exitCode = runnerExit = 124;
          deferValidation('absolute-timeout', runnerExit);
          return;
        }
        if (!next.node) {
          stopForNodePin(NODE_PIN_UNAVAILABLE, nativeDiagnostics.join('; '), true);
          return;
        }
        nodePin = next;
        console.error(`hammer-validate: retrying selected Node tests with v${next.version} (${next.node}).`);
        runner = execution = { ...runner, command: next.node };
      }
      runnerExit = process.exitCode;
      canceled = stopReason?.startsWith('canceled:') === true;
      if (canonical && runnerExit === 1 && !stopReason && validationCleanup?.cleanup === 'finished'
        && runner?.selectedTestFiles && !sawTap && !targetedRunnerFault && !localFailureObserved()
        && zeroTestModuleLoadFailure(output, dependencies, true)) {
        deferValidation(VALIDATION_ENVIRONMENT_FAILED, runnerExit);
        return;
      }
      // Reserve the pin exits for preflight. Keep the battery's raw status in
      // its check evidence without sending the controller down a pin-stop path.
      if (runnerExit === NODE_PIN_UNAVAILABLE_EXIT || runnerExit === NODE_PIN_UNDECLARED_EXIT) {
        process.exitCode = 1;
      }
      const failedMirrorChecks = mirror ? readValidationReceipt().checks.filter(check => check.result === 'fail') : [];
      // Output from a test reporter or other command makes attribution ambiguous.
      const confirmedSocketPathFault = mirror
        ? runnerExit === 42 && failedMirrorChecks.length > 0 && failedMirrorChecks.every(check => check.socketPathFault)
        : outputKind === 'socket-only';
      if (!stopReason && runnerExit > 0 && runnerExit < 124
        && confirmedSocketPathFault) {
        fallbackReason = SOCKET_PATH_HARNESS_FAULT;
        socketPathDiagnostic = `local validation reported an overlong Unix socket path (validation scratch: ${scratch}).`;
        if (canonical && !localFailureObserved(runnerExit)) deferValidation(fallbackReason, 75);
        else if (!canonical) recordSocketPathFault(socketPathDiagnostic);
        else process.exitCode = 1;
        return;
      }
      const inspectionUnavailable = mirror && processInspectionRefused(readValidationReceipt().checks);
      if (env.HAM_FINALIZATION_EXECUTOR !== 'queue-v2'
        && canonical && mirror && runnerExit === 42 && !stopReason && !inspectionUnavailable && !validationUnknown
        && validationCleanup?.cleanup === 'finished' && startedClean && cleanCheckout()
        && gitOutput('rev-parse', '--verify', 'HEAD') === head && (!expectedHead || expectedHead === head)) {
        const capturedBase = (expectedHead === head && process.env.HAM_VALIDATION_TARGET_BASE) || binding?.base;
        const comparison = await compareMirrorFailures({ observed: readExactValidationReceipt(), capturedBase,
          candidateReceipt: closeReceipt, env, node: nodePin.node, deadline, execution,
          prepareReplay: () => finishValidationReceipt(runner, runnerExit),
          deferReplay: (reason, status, observed) => {
            if (!cleanAtValidatedHead() || observed.checks.some(validationCheckFailed)) return;
            if (status === 125) validationCleanup = { cleanup: 'unconfirmed' };
            if (validationUnknown || !writeValidationReceipt(observed)) return;
            localTestFailure = false;
            runnerExit = status;
            deferValidation(reason, status);
          },
          runBounded: runWithSlot });
        if (validationUnknown) return;
        if (comparison && cleanCheckout() && gitOutput('rev-parse', '--verify', 'HEAD') === head) {
          if (comparison.canContinue && baselinePath) {
            const checks = comparison.checks.filter(check => check.result === 'baseline-red')
              .map(({ name, candidate, base }) => ({ name, candidate, base }));
            try {
              writeFileAtomic(baselinePath, JSON.stringify({ head, checks }), { mode: 0o600 });
              baselineComparison = comparison;
            } catch {
              console.error('hammer-validate: baseline-red disclosure unavailable');
            }
          } else {
            baselineComparison = comparison;
          }
          if (baselineComparison?.canContinue) return;
        }
      }
      // HAMBASERED-01: selected files that already fail or hang on the merge base
      // say nothing about this PR. A failure absent on the base still fails.
      if (canonical && !mirror && runner?.selectedTestFiles && runnerExit > 0 && runnerExit < 124 && failedFiles.size
        && !stopReason && !targetedRunnerFault && !validationUnknown && validationCleanup?.cleanup === 'finished'
        && startedClean && cleanCheckout() && gitOutput('rev-parse', '--verify', 'HEAD') === head
        && (!expectedHead || expectedHead === head)) {
        const comparison = await classifyPreexistingFailures({
          failedFiles: [...failedFiles], failedTests: [...failedTests],
          attributionIncomplete: failedTestsIncomplete || failedFilesIncomplete,
          checkout: gitOutput('rev-parse', '--show-toplevel'), cacheRoot: runDir,
          targetBase: (expectedHead === head && process.env.HAM_VALIDATION_TARGET_BASE) || binding?.base,
          env, node: nodePin.node || process.execPath, nodeVersion: nodePin.version || process.version,
          deadline, runBounded: runWithSlot });
        if (comparison.declined) console.error(`hammer-validate: target-base comparison declined (${comparison.declined})`);
        if (!comparison.declined && comparison.preexistingFailures.length && !comparison.blockingFailures.length
          && cleanCheckout() && gitOutput('rev-parse', '--verify', 'HEAD') === head) {
          preexisting = comparison;
          console.error(`hammer-validate: ${comparison.preexistingFailures.join(', ')} already failed on target base ${comparison.baseSha}; not blocking.`);
          localTestFailure = false;
          failedTests.clear();
          failedFiles.clear();
          process.exitCode = runnerExit = 0;
        }
      }
      if (inspectionUnavailable) deferValidation(PROCESS_INSPECTION_UNAVAILABLE, runnerExit);
      if (canonical && runnerExit === 125 && !stopReason?.startsWith('canceled:')) {
        deferValidation('validation-drain-unconfirmed', runnerExit);
      }
      // MRQ-20: the mirror's own budget stop, and a battery killed by a signal
      // this validator did not send, are no verdict rather than failed checks.
      if (canonical && mirror && runnerExit === 75 && !inspectionUnavailable && !localFailureObserved(runnerExit)) {
        deferValidation('validation-budget-exceeded', runnerExit);
      }
      if (canonical && !stopReason && [137, 143].includes(runnerExit) && !localFailureObserved(runnerExit)) {
        deferValidation('validation-killed', runnerExit);
      }
      if (runner?.selectedTestFiles) {
        const wallMs = Math.round(performance.now() - validationStart);
        console.error(`hammer-validate: targeted Node validation files=${runner.selectedTestFiles}`
          + ` workerLimit=${nodeTestWorkerLimit(env)} wallMs=${wallMs} budgetMs=${timeoutMs} exitStatus=${runnerExit}`);
      }
      // The mirror's explicit failed-check status remains red if the receipt
      // could not be read. A later inconclusive result can also follow a red check.
      const realMirrorFailure = mirror && (runnerExit === 42
        || readValidationReceipt().checks.some(check => check.result === 'fail'));
      const environmentFault = canonical && !validationUnknown && !realMirrorFailure
        && (!runner || [76, 78, 127].includes(process.exitCode)
          || (process.exitCode !== 0 && process.exitCode < 124 && packageImportFault));
      if (environmentFault) deferValidation('canonical-mirror-environment-unavailable', runnerExit);
      // Timeouts, cleanup uncertainty, signals and spawn failures are unknown.
      if (!environmentFault && !validationUnknown && process.env.HQ_WORKER_RUN_ID
        && (process.exitCode === 0 || !canonical || cleanAtValidatedHead())
        && process.exitCode >= 0 && process.exitCode < 124) {
        reportHammerProgress(process.exitCode === 0 ? 'validation-passed' : 'validation-failed');
      }
    }
  } finally {
    const { canContinue, ...evidence } = baselineComparison ?? {};
    if (canContinue) {
      process.exitCode = 0;
      console.error(`hammer-validate: the same checks failed on target base ${evidence.baseSha}.`);
    }
    const receiptWritten = closeReceipt && finishValidationReceipt(runner, runnerExit, fallbackReason, socketPathDiagnostic,
      baselineComparison ? evidence : preexisting ? { ...readValidationReceipt(),
        preexistingFailures: preexisting.preexistingFailures, baseSha: preexisting.baseSha } : undefined);
    if (canonical && !canContinue && !canceled) {
      const observed = readValidationReceipt();
      const failed = localFailureObserved(runnerExit) || (isMirrorRunner(runner) && runnerExit === 42 && !validationUnknown)
        || (!validationUnknown && !fallbackReason && runnerExit > 0 && runnerExit < 124);
      const atHead = Boolean(cleanAtValidatedHead());
      if (ownsReceipt && !atHead && deferredPath) {
        // The check evidence may now include changes outside the recorded head.
        deferral = { ...deferral, cleanCheckout: false, ciAuthoritative: false };
        writeDeferral(true);
      }
      if (failed) {
        const attributable = startedAtValidatedHead();
        if (ownsReceipt || attributable) {
          deferral = { ...deferral, localFailureObserved: true, publishable: false,
            ciAuthoritative: false, cleanCheckout: atHead,
            ...(controllerRecord && { controllerRecord }),
            ...(!validationUnknown && { cleanup: validationCleanup?.cleanup || 'unconfirmed' }),
            failure: failureDetails() };
          if (deferredPath) writeDeferral(true);
          if (attributable) recordFailure(observed, deferral.failure);
        }
        process.exitCode = 1;
      } else if (ownsDeferral && atHead) {
        const cleanup = deferral.controllerRecord && (runnerExit === 75 || runnerExit === 137 || runnerExit === 143
          || validationCleanup?.cleanup !== 'finished') ? 'controller-owned' : validationCleanup?.cleanup || 'unconfirmed';
        const decision = unknownDefersToCi({ reason: deferral.reason, requiredContexts: requiredContexts(),
          checks: observed.checks, cleanCheckout: atHead, forPublication: true });
        const publishable = receiptWritten && ownsReceipt && cleanup !== 'controller-owned' && decision.publishable;
        deferral = { ...deferral, localFailureObserved: false, publishable,
          ciAuthoritative: publishable && decision.ciAuthoritative, cleanCheckout: atHead,
          coverageComplete: completeCoverage(observed), cleanup };
        const canPublish = ownsReceipt && writeDeferral(true) && publishable;
        process.exitCode = canPublish ? 0 : 75;
        const phase = canPublish && deferral.ciAuthoritative ? (deferral.reason === 'canonical-mirror-environment-unavailable'
          ? environmentCiOutcome : ciAuthoritativeOutcome) : deferredOutcome;
        if (canPublish) {
          const next = deferral.ciAuthoritative ? 'wait for exact-head GitHub checks.'
            : 'candidate can publish; required GitHub check contexts are undeclared.';
          console.error(`hammer-validate: ${phase}; ${next}`);
        }
        if (!process.env.HAM_CONTROLLER_RECORD) {
          try { recordHammerPhase(phase); }
          catch { /* The private receipt records the reason. */ }
        }
      } else if (ownsDeferral) {
        process.exitCode = deferral.status || 75;
        if (!process.env.HAM_CONTROLLER_RECORD) {
          try { recordHammerPhase(deferredOutcome); }
          catch { /* Preserve the validation exit even if progress recording fails. */ }
        }
      }
    }
    if (scratch) {
      if (process.exitCode === undefined || process.exitCode === 125 || validationCleanup?.cleanup === 'unconfirmed') {
        console.error(`hammer-validate: scratch retained for orphan cleanup: ${scratch}`);
      } else {
        try { await rm(scratch, { recursive: true, force: true }); }
        catch (error) { console.error(`hammer-validate: scratch cleanup deferred (${error.code})`); }
      }
      try { await reapValidationScratch(dirname(scratch)); }
      catch (error) { console.warn(`hammer-validate: orphan scratch cleanup deferred (${error.code || error.name})`); }
    }
  }
}
