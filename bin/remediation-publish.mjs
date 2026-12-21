#!/usr/bin/env node
// Production remediation publication boundary; no CI job or repository hook.
import { parseArgs } from 'node:util';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../src/atomic-write.mjs';
import { publicationBlocker, publishRemediation, runRemediationPublicationCommand } from '../src/remediation-publication.mjs';
import { OWNER_AUTH_HOLD } from '../src/remediation-owner-auth.mjs';
import { FACTORY_CUSTODY_HOLD } from '../src/factory-custody.mjs';
import { normalizePublicationPushDiagnostic, publicationPushDiagnosticText,
  redactGithubAuthRecoveryDetail } from '../src/remediation-publication-diagnostics.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { readRemediationJobFindingPaths } from '../src/remediation-scope.mjs';

const { values } = parseArgs({ options: {
  'base-branch': { type: 'string' }, 'previous-head': { type: 'string' },
  repo: { type: 'string' }, pr: { type: 'string' },
  branch: { type: 'string' }, 'expected-remote-sha': { type: 'string' },
  'job-id': { type: 'string' }, 'expected-candidate': { type: 'string' },
  'failure-path': { type: 'string' }, 'push-command': { type: 'string' },
  'worker-class': { type: 'string' }, 'reviewer-model': { type: 'string' }, 'reviewer-role': { type: 'string' },
  'requires-workflow-push': { type: 'boolean' },
} });
const previousHead = values['previous-head'];
const expectedRemoteSha = values['expected-remote-sha'] || previousHead;
const cancellation = new AbortController();
const cancel = () => cancellation.abort();
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
// Capture the tip before publication. A checkout move during error handling
// must never change which source the sidecar names.
let localCommit = null;
try {
  const { stdout } = await runRemediationPublicationCommand('git', ['--no-replace-objects', 'rev-parse', '--verify', 'HEAD^{commit}'],
    { timeout: loadAwareTimeoutMs(30_000), signal: cancellation.signal });
  localCommit = stdout.trim();
} catch { /* No verified local tip. */ }
try {
  const result = await publishRemediation({ baseBranch: values['base-branch'], previousHead,
    repo: values.repo, prNumber: values.pr, branch: values.branch, expectedRemoteSha,
    expectedCandidate: values['expected-candidate'] || localCommit,
    onCandidate: candidate => { localCommit = candidate; },
    pushCommand: values['push-command'], workerClass: values['worker-class'], reviewerModel: values['reviewer-model'],
    reviewerRole: values['reviewer-role'],
    readFindingPaths: () => readRemediationJobFindingPaths({
      rootDir: fileURLToPath(new URL('..', import.meta.url)), jobId: values['job-id'],
      repo: values.repo, prNumber: values.pr, previousHead,
    }),
    requiresWorkflowPush: values['requires-workflow-push'], signal: cancellation.signal });
  if (values['failure-path']) {
    try { unlinkSync(values['failure-path']); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (values['failure-path'].endsWith('.publication-failure.json')) {
      const report = values['failure-path'].replace(/\.publication-failure\.json$/u, '.scope-admissions.json');
      try {
        if (result.scopeAdmissions?.length || result.excludedProtectedPaths?.length) {
          writeFileAtomic(report, JSON.stringify({ jobId: values['job-id'], repo: values.repo, prNumber: Number(values.pr),
            previousHead: result.previousHead, headSha: result.headSha, scopeAdmissions: result.scopeAdmissions,
            excludedProtectedPaths: result.excludedProtectedPaths }), { mode: 0o600 });
        } else {
          unlinkSync(report);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') process.stderr.write('Unable to update the remediation scope disclosure.\n');
      }
    }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const code = (error.code === FACTORY_CUSTODY_HOLD || error.code === 'public-identity-refused'
    || String(error.code || '').startsWith('remediation-')) ? error.code : 'remediation-publication-unproven';
  const blocker = publicationBlocker({ code, localCommit, expectedRemoteSha });
  const diagnostic = normalizePublicationPushDiagnostic(error.pushDiagnostic);
  const detail = publicationPushDiagnosticText(diagnostic);
  // Child-process messages can echo raw argv, stdout and stderr. Use the
  // redacted stderr capture for push failures with an unstructured exit code.
  const reason = error.pushDiagnostic && code !== error.code ? blocker.finding : error.message || blocker.finding;
  const message = [redactGithubAuthRecoveryDetail(reason), detail].filter(Boolean).join(' ');
  const failure = { localCommit, code, message, blocker, ...diagnostic,
    jobId: values['job-id'], repo: values.repo, prNumber: Number(values.pr) || undefined,
    previousHead, expectedRemoteSha, refusedAt: new Date().toISOString(),
    ...(error.protectedPaths && { protectedPaths: error.protectedPaths }),
    ...(error.reducedCandidateEmpty && { reducedCandidateEmpty: true }),
    ...(code === FACTORY_CUSTODY_HOLD && { factoryCustody: error.factoryCustody }),
    ...(error.code === OWNER_AUTH_HOLD && { owner: error.owner, capability: error.capability, reason: error.reason }) };
  if (values['failure-path']) writeFileAtomic(values['failure-path'], JSON.stringify(failure));
  process.stderr.write(`${failure.code}: ${failure.message}\n`);
  process.exitCode = code === FACTORY_CUSTODY_HOLD ? 75 : 1;
} finally {
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
}
