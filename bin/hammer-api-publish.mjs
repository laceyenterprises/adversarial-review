#!/usr/bin/env node
import { withHammerPublication } from '../src/ama/hammer-publication-ownership.mjs';
import { hammerNetworkCall, hammerLocalGit } from '../src/ama/hammer-api-network.mjs';
import { hammerPublicationFailureReason, publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { checkHammerRemediationScope, inspectHammerSource, readHammerSource, recordHammerScopeObservation } from '../src/ama/hammer-source-publication.mjs';
import { recordHammerScopeDisclosure } from '../src/ama/hammer-scope-evidence.mjs';
import { REMEDIATION_SCOPE_UNPROVEN } from '../src/remediation-scope.mjs';

const [repo, pr] = process.argv.slice(2);
const git = (...args) => hammerLocalGit(['--no-replace-objects', ...args]).toString();
const network = hammerNetworkCall;
const api = async (path, input) => JSON.parse((await network('gh',
  ['api', path, ...(input ? ['--input', '-'] : [])], input ? JSON.stringify(input) : undefined)).toString());
const number = String(pr).match(/\/pull\/([1-9]\d*)/)?.[1] || pr;
let previousHead, pushedHead, localHead, scopeAdmissions;
try {
  const result = await withHammerPublication({ repo, prNumber: number }, async beginMutation => {
    const source = await readHammerSource(repo, number);
    const { branch } = source;
    previousHead = source.previousHead;
    localHead = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
    const kind = await inspectHammerSource({ ...source, localHead });
    if (kind === 'unchanged') return { route: 'unchanged', head: localHead };
    const fallback = { route: 'git-fallback', branch, fallbackHead: previousHead, localHead };
    if (kind === 'rewrite' || git('rev-list', '--count', `${previousHead}..${localHead}`).trim() !== '1'
      || git('rev-list', '--parents', '-n', '1', localHead).trim().split(/\s+/).length !== 2) return fallback;
    const entries = ref => new Map(git('ls-tree', '-rz', ref).split('\0').filter(Boolean).map(entry => {
      const tab = entry.indexOf('\t');
      const meta = entry.slice(0, tab), path = entry.slice(tab + 1);
      const [mode, , oid] = meta.split(' ');
      return [path, { mode, oid }];
    }));
    const before = entries(previousHead), after = entries(localHead);
    const changes = [...new Set([...before.keys(), ...after.keys()])]
      .filter(path => before.get(path)?.oid !== after.get(path)?.oid || before.get(path)?.mode !== after.get(path)?.mode)
      .map(path => ({ path, oldMode: before.get(path)?.mode, mode: after.get(path)?.mode,
        contents: after.get(path)?.mode === '100644'
          ? hammerLocalGit(['--no-replace-objects', 'cat-file', 'blob', after.get(path).oid]).toString('base64') : undefined }));
    let scopeFailure, observation;
    const result = await publishHammerTree({ repo, branch, expectedHead: previousHead,
      localTree: git('rev-parse', `${localHead}^{tree}`).trim(), message: git('log', '-1', '--format=%B', localHead).trim(), changes,
      api: async (path, input) => {
        if (input) {
          // A fallback never writes here; its Git publisher owns the scope check.
          try {
            const scope = await checkHammerRemediationScope(source, localHead);
            observation = Array.isArray(scope) ? undefined : scope;
            scopeAdmissions = Array.isArray(scope) ? scope : scope?.scopeAdmissions;
          }
          catch (error) { scopeFailure = error; throw error; }
          beginMutation();
        }
        return api(path, input);
      } });
    // Keep the scope diagnostic rather than the API transport's generic refusal.
    if (scopeFailure) throw scopeFailure;
    if (result.route === 'published') {
      const scopeObservation = recordHammerScopeObservation(source, result.head, observation);
      if (scopeObservation) return { ...result, scopeObservation };
    }
    return result.route === 'git-fallback' ? { ...result, ...fallback } : result;
  });
  if (result.route === 'published') {
    pushedHead = result.head;
    recordHammerScopeDisclosure(process.env.HAM_RUN_DIR, pushedHead, scopeAdmissions);
    await network('git', ['fetch', '--no-recurse-submodules', 'origin', result.head]);
    if (git('rev-parse', `${result.head}^{tree}`).trim() !== result.tree) throw new Error('fetched tree mismatch');
    if (git('rev-parse', 'HEAD').trim() !== localHead || git('status', '--porcelain')) {
      throw new Error('scratch changed during API publication');
    }
    git('reset', '--hard', result.head);
  }
  process.stdout.write(`${JSON.stringify({ ...result, previousHead,
    ...(result.route === 'published' && scopeAdmissions?.length && { scopeAdmissions }) })}\n`);
} catch (error) {
  const scopeUnproven = error.code === REMEDIATION_SCOPE_UNPROVEN;
  process.stdout.write(`${JSON.stringify({ route: 'refused', reason: hammerPublicationFailureReason(error),
    phaseOutcome: error.gitCredentialRefreshFailed ? 'git-credential-refresh-failed'
      : scopeUnproven ? 'publish-head-read-failed' : error.phaseOutcome ?? 'source-publication-refused',
    ...((scopeUnproven || error.followUps) && { code: error.code, followUps: error.followUps }),
    pushedHead, previousHead, ...(pushedHead && scopeAdmissions?.length && { scopeAdmissions }) })}\n`);
}
