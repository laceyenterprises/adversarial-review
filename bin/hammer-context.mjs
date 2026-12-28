#!/usr/bin/env node
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { recordHammerCiStop } from '../src/ama/hammer-ci-stop.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { reportHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
// One bounded GitHub snapshot; no Agent OS installation or local daemon required.
import { meteredExecFileSync } from '../src/metered-gh.mjs';
import { fetchHammerPr } from '../src/hammer-pr-read.mjs';
import { spawnSync } from 'node:child_process';
import { GH_LOOKUP_MAX_BUFFER } from '../src/gh-cli.mjs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSimplicityNote } from '../src/kernel/verdict.mjs';
import { CLOSURE_GATE_BUDGET_MS, closureGateClock, readClosureGateSync } from '../src/ama/closure-gate-read.mjs';
import { loadRoleConfig } from '../src/role-config.mjs';
import { isKbRepository } from '../src/kb-repository.mjs';
import { withGitHubBudgetScope } from '../src/rate-limit-throttle.mjs';

const [repo, number, flag, statePath] = process.argv.slice(2);
if (!/^[^/\s]+\/[^/\s]+$/.test(repo || '') || !/^[1-9]\d*$/.test(number || '') || (flag && (flag !== '--state-file' || !statePath))) {
  reportHammerEarlyFailure('invalid-pr-context-request');
  process.stderr.write('usage: hammer-context.mjs owner/repo pr [--state-file local-state.json]\n');
  process.exit(64);
}
function getOnce(args, deadline = Infinity) {
  const timeout = loadAwareTimeoutMs(15_000);
  const result = meteredExecFileSync((command, argv, options) => {
    const remaining = Math.floor(deadline - closureGateClock.now());
    if (remaining < 1) throw new Error('protection read budget elapsed');
    return spawnSync(command, argv, { ...options, timeout: Math.min(timeout, remaining) });
  }, 'gh', args, { hammerToken: true, encoding: 'utf8', maxBuffer: GH_LOOKUP_MAX_BUFFER,
    ...(Number.isFinite(deadline) && { credentialDeadlineMs: Date.now() + deadline - closureGateClock.now() }) });
  if (result.error || result.status !== 0) throw new Error(`${args[0]} ${args[1]} failed: ${(result.stderr || result.error?.message || '').slice(-500)}`);
  return JSON.parse(result.stdout);
}
// CLOSERGATES-01: each read retries transient failures in place with spaced
// backoff; the whole snapshot shares one closure budget. A definitive failure
// (or a 404 nobody contradicts) still fails the snapshot at once.
const contextDeadline = closureGateClock.now() + loadAwareTimeoutMs(CLOSURE_GATE_BUDGET_MS);
function readGate(read, options = {}) {
  const result = readClosureGateSync(read, { ...options,
    budgetMs: Math.max(0, contextDeadline - closureGateClock.now()) });
  if (result.ok) return result.value;
  throw Object.assign(new Error(result.detail || 'closure gate read failed'), { gate: result });
}
const get = args => readGate(() => getOnce(args));
function compact(value, max = 1200) {
  let result = '';
  let bytes = 0;
  for (const point of String(value || '')) {
    bytes += Buffer.byteLength(point);
    if (bytes > max) break;
    result += point;
  }
  return result;
}
try {
  const pr = get(['api', `repos/${repo}/pulls/${number}`]);
  if (!pr?.state || typeof pr?.head?.sha !== 'string' || !pr.head.sha.trim()) throw new Error('missing PR state');
  const reviews = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = get(['api', `repos/${repo}/pulls/${number}/reviews?per_page=100&page=${page}`]);
    if (!Array.isArray(batch)) throw new Error('review API did not return an array');
    reviews.push(...batch);
    if (batch.length < 100) break;
    if (page === 10) throw new Error('review pagination exceeded ten pages');
  }
  const noCi = process.env.HAM_REPO?.toLowerCase() === repo.toLowerCase()
    ? process.env.HAM_CONTEXT_NO_CI : undefined;
  let checksNotApplicable = noCi === '1';
  if (noCi !== '0' && !checksNotApplicable) {
    try {
      checksNotApplicable = isKbRepository(repo) || loadRoleConfig().getMergeAuthorityConfig().noCiRepositories
        .some(entry => entry.toLowerCase() === repo.toLowerCase());
    } catch {
      process.stderr.write('HAM no-CI configuration unavailable; reading CI context\n');
    }
  }
  let rollup = [];
  let protection = {};
  if (!checksNotApplicable) {
    const checks = await fetchHammerPr(repo, number, {
      read: path => path === `repos/${repo}/pulls/${number}` ? pr : get(['api', path]),
    });
    rollup = checks.statusCheckRollup || [];
    const infrastructureStop = await recordHammerCiStop({ pr: checks, repo, prNumber: Number(number),
      execFileImpl: promisify(execFile) });
    if (infrastructureStop) {
      process.stdout.write(`${JSON.stringify({ head: checks.headRefOid, noMerge: true, ...infrastructureStop })}\n`);
      process.exit(20);
    }
    // A protection 404 is retried while a branch read contradicts it.
    const base = typeof pr.base?.ref === 'string' && pr.base.ref ? pr.base.ref : null;
    try {
      if (!base) throw new Error('PR base ref unavailable');
      const branch = encodeURIComponent(base);
      // Leave time to emit the snapshot even when optional protection reads fail.
      const alarm = Number(process.env.HAM_CONTEXT_DEADLINE_MS);
      const now = closureGateClock.now();
      const deadline = Math.min(contextDeadline, now + loadAwareTimeoutMs(30_000),
        Number.isFinite(alarm) && alarm > 0 ? now + alarm - Date.now() - 5_000 : Infinity);
      const readProtection = suffix => {
        if (deadline <= closureGateClock.now()) throw new Error('protection read budget elapsed');
        return getOnce(['api', `repos/${repo}/branches/${branch}${suffix}`], deadline);
      };
      const result = withGitHubBudgetScope({}, () => readClosureGateSync(() => {
        try { return readProtection('/protection'); }
        catch (error) {
          if (/branch not protected|upgrade to github pro|make this repository public/i.test(error.message)) {
            return { required_status_checks: null };
          }
          throw error;
        }
      }, { budgetMs: deadline - now, confirmNotFound: () => {
        try { readProtection(''); return false; }
        catch (error) { if (/\b404\b/.test(error.message)) return true; throw error; }
      } }));
      protection = result.ok ? result.value : { required_status_checks: null, unavailable: true };
    } catch { protection = { required_status_checks: null, unavailable: true }; }
  }
  const head = pr.head?.sha || null;
  const currentReviews = Array.isArray(reviews) ? reviews.filter((r) => r.commit_id === head) : [];
  const verdict = currentReviews.filter((r) => /^## Adversarial Review\b/m.test(r.body || '')).at(-1);
  const findingsBytes = verdict ? Buffer.byteLength(verdict.body || '') : 0;
  const simplicityNote = extractSimplicityNote(verdict?.body);
  const localRoot = resolve(process.env.HAM_ROOT_DIR || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const state = statePath ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (!statePath) {
    const jobsDir = join(localRoot, 'data', 'follow-up-jobs', 'in-progress');
    if (existsSync(jobsDir)) {
      for (const name of readdirSync(jobsDir).filter((entry) => entry.endsWith('.json'))) {
        try {
          const job = JSON.parse(readFileSync(join(jobsDir, name), 'utf8'));
          if (String(job.repo).toLowerCase() === repo.toLowerCase() && Number(job.prNumber) === Number(number)) {
            state.activeRemediation = { jobId: job.jobId, status: job.status, workerClass: job.workerClass || null };
            break;
          }
        } catch { /* An unreadable job does not replace live PR evidence. */ }
      }
    }
    const slug = (value) => value.replace(/[^A-Za-z0-9._-]/g, '-');
    const leaseFile = join(localRoot, 'data', 'merge-leases', `${slug(repo.replace(/\//g, '__'))}__${slug(pr.base?.ref || 'main')}.json`);
    if (existsSync(leaseFile)) {
      try {
        const lease = JSON.parse(readFileSync(leaseFile, 'utf8'));
        state.activeLease = { leaseId: lease.leaseId, holderPr: lease.holderPr, holderHead: lease.holderHead, deadlineAt: lease.deadlineAt };
      } catch { /* Unreadable local lease is reported as unavailable below. */ }
    }
  }
  const output = {
    statedIntent: compact(pr.body, 800),
    pr: { repo, number: Number(number), state: pr.state, merged: Boolean(pr.merged_at), draft: Boolean(pr.draft), mergeable: pr.mergeable, mergeableState: pr.mergeable_state, base: pr.base?.ref },
    head,
    review: verdict ? { state: verdict.state, author: verdict.user?.login, submittedAt: verdict.submitted_at, simplicityNote: simplicityNote ? compact(simplicityNote, 1200) : null, simplicityNoteTruncated: Boolean(simplicityNote && Buffer.byteLength(simplicityNote) > Buffer.byteLength(compact(simplicityNote, 1200))), findings: compact(verdict.body, 1800), findingsBytes, findingsTruncated: findingsBytes > Buffer.byteLength(compact(verdict.body, 1800)) } : null,
    requiredChecks: protection.unavailable ? null
      : protection.required_status_checks?.contexts || protection.required_status_checks?.checks?.map((c) => c.context) || [],
    ...(protection.unavailable ? { requiredChecksUnavailable: true } : {}),
    ...(checksNotApplicable ? { checksNotApplicable: true } : {}),
    checks: rollup.slice(0, 40).map((c) => ({ name: c.name || c.context, conclusion: c.conclusion || c.state || c.status })),
    diffStat: { files: pr.changed_files ?? null, additions: pr.additions ?? null, deletions: pr.deletions ?? null },
    conflictsVersusBase: pr.mergeable == null ? null : pr.mergeable === false || pr.mergeable_state === 'dirty',
    activeRemediation: state.activeRemediation || null,
    activeLease: state.activeLease || null,
    localStateAvailable: Boolean(statePath || existsSync(join(localRoot, 'data'))),
  };
  let serialized = JSON.stringify(output);
  if (Buffer.byteLength(serialized) >= 8192) {
    output.snapshotTruncated = true;
    output.statedIntent = '';
    output.checks = output.checks.slice(0, 10).map((c) => ({ name: compact(c.name, 100), conclusion: compact(c.conclusion, 30) }));
    output.requiredChecks = output.requiredChecks?.slice(0, 10).map((c) => compact(c, 100)) ?? null;
    serialized = JSON.stringify(output);
  }
  if (Buffer.byteLength(serialized) >= 8192) throw new Error('snapshot exceeds 8192 bytes');
  process.stdout.write(`${serialized}\n`);
} catch {
  reportHammerEarlyFailure('pr-context-unavailable');
  process.stderr.write('HAM PR context unavailable\n');
  process.exitCode = 1;
}
