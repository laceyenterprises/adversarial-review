import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';

export const MANAGED_PUBLICATION_PIN_CONTRACT = 'remediation-candidate-pin-v2';
export const PUBLICATION_HEAD_MOVED = 'remediation-publication-head-moved';

function publicationPinKey(workspace, originalHead) {
  const scope = createHash('sha256').update(workspace).update('\0').update(originalHead).digest('hex');
  return `ADV_REMEDIATION_PUBLICATION_PIN_${scope}`;
}

export function assertManagedPublicationCandidate({ candidate, originalHead, workspaceDir, env }) {
  // The wrapper sets HQ_PUSH_PINNED_HEAD only after scope validation.
  // A companion invoked from a connected hook is outside that validation.
  if (env.HQ_PUSH_PINNED_HEAD) return;
  const key = publicationPinKey(realpathSync(workspaceDir), originalHead);
  if (Object.hasOwn(env, key) && env[key] !== candidate) {
    throw Object.assign(new Error('Remediation head moved before the managed publisher pinned it.'),
      { code: PUBLICATION_HEAD_MOVED });
  }
}

function positivePrNumber(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^[0-9]+$/u.test(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function bindingFile(directory, name, refusal) {
  let binding;
  try {
    binding = JSON.parse(readFileSync(join(directory, name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    const problem = error instanceof SyntaxError ? 'invalid' : 'unreadable';
    throw refusal(`The managed remediation binding file ${name} is ${problem}.`);
  }
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw refusal(`The managed remediation binding file ${name} is invalid.`);
  }
  return binding;
}

export async function managedPublicationPin({ workspaceDir, repo, prNumber, branch, expectedRemoteSha,
  candidate, command, env, execFileImpl }) {
  const refusal = message => Object.assign(new Error(message), { code: 'remediation-publication-unproven' });
  let workspace;
  try { workspace = realpathSync(workspaceDir); }
  catch { throw refusal('The remediation worktree is unavailable.'); }
  const slot = dirname(workspace);
  const manifest = bindingFile(slot, 'workspace.json', refusal);
  if (!manifest && env.HQ_LAUNCH_REQUEST_ID && env.HQ_WORKER_ID === basename(slot)) {
    throw refusal('The managed remediation workspace manifest is unavailable.');
  }
  if (manifest?.taskKind !== 'coding' || manifest.expectedCompletionShape !== 'branch-push') return null;
  const launch = bindingFile(slot, 'launch-provenance.json', refusal);
  if (manifest.prNumber == null && launch?.prNumber == null) return null;
  const number = positivePrNumber(prNumber);
  if (number === null || number !== positivePrNumber(manifest.prNumber) || number !== positivePrNumber(launch?.prNumber)) {
    throw refusal('Managed remediation requires the same positive integer PR number in the request, workspace and launch.');
  }
  let recordedWorktree;
  try { recordedWorktree = realpathSync(manifest.worktreePath); }
  catch { throw refusal('The recorded managed remediation worktree is unavailable.'); }
  if (!launch || launch.operatorRescueRepair === true || !env.HQ_LAUNCH_REQUEST_ID
    || env.HQ_LAUNCH_REQUEST_ID !== manifest.launchRequestId
    || env.HQ_LAUNCH_REQUEST_ID !== launch.launchRequestId
    || env.HQ_WORKER_ID !== basename(slot) || manifest.workerId !== env.HQ_WORKER_ID
    || recordedWorktree !== workspace
    || typeof manifest.repo !== 'string' || !manifest.repo.trim() || launch.repo !== manifest.repo
    || typeof launch.prRepoFullName !== 'string'
    || launch.prRepoFullName.toLowerCase() !== repo.toLowerCase()
    || branch !== manifest.branch || branch !== launch.intendedBranch
    || expectedRemoteSha !== launch.prHeadSha) {
    throw refusal('Managed remediation requires the original launch repository, PR branch and exact launch lease.');
  }
  // managed_push resolves this companion from the same runtime as git-safe.
  // An older companion ignores the pin, so prove support before submitting HEAD.
  try {
    const wrapper = realpathSync(command);
    const runtime = resolve(dirname(wrapper), '../../..');
    if (wrapper !== join(runtime, 'modules/worker-pool/bin/git-safe')) throw new Error('unrecognized wrapper');
    const companion = join(runtime, 'tools/adversarial-review/bin/remediation-scope-check.mjs');
    const { stdout } = await execFileImpl('node', [companion, '--publication-pin-contract'],
      { cwd: workspace, env, timeout: loadAwareTimeoutMs(15_000), maxBuffer: 1024 * 1024 });
    if (stdout.trim() !== MANAGED_PUBLICATION_PIN_CONTRACT) throw new Error('unsupported companion');
  } catch {
    throw refusal('Managed remediation requires the deployed candidate-pin scope companion and git-safe.');
  }
  // Only the wrapper may mark the transition from scope validation to hooks.
  return { HQ_PUSH_PINNED_HEAD: '', [publicationPinKey(workspace, expectedRemoteSha)]: candidate };
}
