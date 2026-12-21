#!/usr/bin/env node
import { withHammerPublication } from '../src/ama/hammer-publication-ownership.mjs';
import { hammerNetworkCall, hammerLocalGit } from '../src/ama/hammer-api-network.mjs';
import { hammerPublicationFailureOutcome, hammerPublicationFailureReason, isHammerApiChange, publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { assertHammerSourceValidation, checkHammerRemediationScope, inspectHammerSource, readHammerSource, recordHammerScopeObservation } from '../src/ama/hammer-source-publication.mjs';
import { recordHammerScopeDisclosure } from '../src/ama/hammer-scope-evidence.mjs';
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';

const [repo, pr] = process.argv.slice(2);
const git = (...args) => hammerLocalGit(['--no-replace-objects', ...args]).toString();
const network = hammerNetworkCall;
const api = async (path, input, beforeFactoryMutation) => JSON.parse((await network('gh',
  ['api', path, ...(input ? ['--input', '-'] : [])], input ? JSON.stringify(input) : undefined,
  { factoryCustodyRepo: repo, beforeFactoryMutation })).toString());
const number = String(pr).match(/\/pull\/([1-9]\d*)/)?.[1] || pr;
let previousHead, pushedHead, localHead, scopeAdmissions;
let exclusions = {};
try {
  const result = await withHammerPublication({ repo, prNumber: number }, async (beginMutation, confirmPublication) => {
    const source = await readHammerSource(repo, number);
    const { branch } = source;
    previousHead = source.previousHead;
    localHead = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
    const kind = await inspectHammerSource({ ...source, localHead });
    if (kind === 'unchanged') return { route: 'unchanged', head: localHead };
    const fallback = { route: 'git-fallback', branch, fallbackHead: previousHead, localHead };
    if (isPublicHygieneRepo(repo) || kind === 'rewrite' || git('rev-list', '--count', `${previousHead}..${localHead}`).trim() !== '1'
      || git('rev-list', '--parents', '-n', '1', localHead).trim().split(/\s+/).length !== 2) return fallback;
    const entries = ref => new Map(git('ls-tree', '-rz', ref).split('\0').filter(Boolean).map(entry => {
      const tab = entry.indexOf('\t');
      const meta = entry.slice(0, tab), path = entry.slice(tab + 1);
      const [mode, , oid] = meta.split(' ');
      return [path, { mode, oid }];
    }));
    const before = entries(previousHead);
    const changesAt = after => [...new Set([...before.keys(), ...after.keys()])]
      .filter(path => before.get(path)?.oid !== after.get(path)?.oid || before.get(path)?.mode !== after.get(path)?.mode)
      .map(path => ({ path, oldMode: before.get(path)?.mode, mode: after.get(path)?.mode,
        contents: after.get(path)?.mode === '100644'
          ? hammerLocalGit(['--no-replace-objects', 'cat-file', 'blob', after.get(path).oid]).toString('base64') : undefined }));
    const initialChanges = changesAt(entries(localHead));
    if (!initialChanges.length || !initialChanges.every(isHammerApiChange)) return fallback;
    const { candidate, observation, ...excluded } = await checkHammerRemediationScope(source, localHead);
    exclusions = excluded;
    scopeAdmissions = observation.scopeAdmissions;
    let admissionFailure;
    const result = await publishHammerTree({ repo, branch, expectedHead: previousHead,
      localTree: git('rev-parse', `${candidate}^{tree}`).trim(), message: git('log', '-1', '--format=%B', candidate).trim(),
      changes: candidate === localHead ? initialChanges : changesAt(entries(candidate)),
      api: async (path, input) => {
        if (admissionFailure) throw admissionFailure;
        if (input) {
          try { assertHammerSourceValidation(localHead, previousHead, source); }
          catch (error) { admissionFailure = error; throw error; }
        }
        try { return await api(path, input, input ? beginMutation : undefined); }
        catch (error) {
          if (error.code === 'FACTORY_CUSTODY_HELD') admissionFailure = error;
          throw error;
        }
      } });
    if (admissionFailure) throw admissionFailure;
    if (result.route === 'published') {
      if (source.sameRepository) confirmPublication(previousHead, result.head);
      const scopeObservation = recordHammerScopeObservation(source, result.head, observation);
      return { ...result, ...exclusions, ...(scopeObservation && { scopeObservation }) };
    }
    return result.route === 'git-fallback' ? { ...result, ...fallback } : result;
  });
  if (result.route === 'published') {
    pushedHead = result.head;
    recordHammerScopeDisclosure(process.env.HAM_RUN_DIR, pushedHead, scopeAdmissions, exclusions);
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
  if (error.code === 'FACTORY_CUSTODY_HELD') {
    process.stdout.write(`${JSON.stringify({ route: 'held', phaseOutcome: 'factory-custody-held', reason: error.message,
      previousHead })}\n`);
  } else process.stdout.write(`${JSON.stringify({ route: 'refused', reason: hammerPublicationFailureReason(error),
    phaseOutcome: hammerPublicationFailureOutcome(error),
    ...(typeof error.code === 'string' && error.code.startsWith('remediation-') && { code: error.code }),
    pushedHead, previousHead, ...(pushedHead && { ...exclusions, scopeAdmissions }) })}\n`);
}
