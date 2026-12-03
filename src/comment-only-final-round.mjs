import { repositoryObservationCache } from './repository-state-cache.mjs';
import { followUpJobFileFilter } from './follow-up-job-names.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
// A completed comment-only remediation may hand a descendant head to AMA.
// The job's reviewed head must still be the settled verdict head; an unrelated
// review or an unproven ancestry transition cannot grant closer authority.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeFollowUpJob, withFollowUpJobLock } from './follow-up-job-write.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
import { withCommentOnlyRecovery, RECOVERY_SOURCE_PATH } from './comment-only-recovery-record.mjs';
import { proveGeneratedIndexReplay } from './generated-index-replay.mjs';
import { normalizeEffectiveReviewVerdict } from './kernel/verdict.mjs';

const SHA = /^[0-9a-f]{40}$/iu;

export function suppressFinalRoundFollowUp(pushedHeads, headSha, reviewPostedAt) {
  return pushedHeads?.some((entry) => entry.workerPushedHeadSha === headSha &&
    (!entry.completedAt || Date.parse(reviewPostedAt) <= Date.parse(entry.completedAt))) || false;
}

// COMMENTCLOSE-01: the proof method recorded on a push proven by replay below.
export const FINAL_ROUND_REPLAY_PROOF = 'git-cherry-replay';

// A git failure the next attempt can clear: the network, or a lock another git
// process holds. The final round retries these instead of withholding its proof.
const TRANSIENT_GIT_FAILURE = /(?:unable to access|could not resolve host|failed to connect|connection (?:reset|timed out)|connection refused|network is unreachable|operation timed out|timed out|timeout|TLS|SSL|HTTP 5\d\d|The requested URL returned error: 5\d\d|remote end hung up unexpectedly|early EOF|RPC failed|temporary failure|temporarily unavailable|input\/output error|i\/o error|index\.lock|could not lock|cannot lock ref|unable to create [^\n]*lock)/iu;

export function isTransientGitFailure(text) {
  return TRANSIENT_GIT_FAILURE.test(String(text || ''));
}

function cherryEntries(stdout) {
  return String(stdout || '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = line.match(/^([+-])\s+([0-9a-f]{7,40})$/iu);
    if (!match) throw new Error('malformed git cherry evidence');
    return { sign: match[1], sha: match[2] };
  });
}

export function hasWorkerJobTrailer(message, jobId) {
  if (!jobId || /[\r\n]/u.test(jobId)) return false;
  const paragraph = String(message || '').trimEnd().split(/\r?\n\s*\r?\n/u).at(-1);
  const lines = paragraph.split(/\r?\n/u);
  return lines.every((line) => /^[A-Za-z][A-Za-z0-9-]*: .+$/u.test(line)) &&
    lines.filter((line) => line.startsWith('Worker-Job-Id:')).length === 1 &&
    lines.includes(`Worker-Job-Id: ${jobId}`);
}

/**
 * Prove that the live PR head is this final round's own push.
 *
 * Every remediator rebases onto a freshly fetched `origin/<base>` before it
 * edits, so its push is usually NOT a descendant of the reviewed head; GitHub
 * compare reports it `diverged`. The previous ancestry-only proof therefore
 * returned null, silently, for most final rounds that pushed (agent-os#7293 and
 * #7311 were `diverged`), which is why their pushed heads were reviewed again.
 *
 * The proof is local and structural instead. The live PR head must carry this
 * job's `Worker-Job-Id` trailer. When
 * it differs from the workspace HEAD, every local worker patch must also be
 * present on the live head (stable patch equivalence via `git cherry`):
 *   1. every reviewed commit has a patch-equivalent in HEAD
 *      (`git cherry HEAD <reviewed>` lists only `-`), so nothing reviewed was
 *      dropped or rewritten;
 *   2. HEAD adds no merge commit beyond the reviewed head and the base;
 *   3. every commit HEAD adds beyond the reviewed head and the base that is not
 *      such a replay carries this job's trailer
 *      (`git cherry <reviewed> HEAD origin/<base>`).
 * PMSC-14: known agent-os/main generated-index policy may instead prove an
 * ordered series of exact non-index binary patches, with the index unchanged
 * from the live authoritative base. This is not a cumulative endpoint diff.
 * Every success rechecks local HEAD/base and live head after immutable-SHA
 * inspection. Downstream merge still checks exact live head under its lease.
 * A human commit replayed under the worker's, a conflict-rewritten reviewed
 * commit, or a merge fails closed. Every withheld proof logs its reason; a
 * `gh` failure throws so the job stays in progress and the next reconcile
 * retries it. A git failure that `isTransientGitFailure` recognizes is withheld
 * with `transient: true`, as is a retryable produced-attestation read failure.
 *
 * @returns {Promise<{ workerPushedHeadSha: string|null, liveHeadSha: string|null,
 *   reason: string, proof?: object, transient?: boolean }>}
 */
export async function proveFinalRoundWorkerPush({
  repo, prNumber, jobId, reviewedHead, baseBranch, workspaceDir, execFileImpl,
  liveHeadSha = null, withheldBecause = null, publicationBranch = null, expectedLocalHead = null,
  verifyProducedHead = null, log = console, sleep,
}) {
  const readLiveHead = async () => {
    // HQ's registered branch can be a provisioning alias. Bind publication to
    // the actual destination PR's head and base refs in its repository.
    const args = publicationBranch ? ['api', `repos/${repo}/pulls/${prNumber}`]
      : ['pr', 'view', String(prNumber), '--repo', repo, '--json', 'headRefOid', '--jq', '.headRefOid'];
    const { stdout } = await execGhWithRetry({ execFileImpl, args, log, ...(sleep ? { sleep } : {}) });
    if (!publicationBranch) return String(stdout || '').trim();
    try {
      const pr = JSON.parse(stdout);
      if (pr.number === Number(prNumber) && pr.state === 'open'
        && pr.head?.repo?.full_name?.toLowerCase() === repo.toLowerCase()
        && pr.base?.repo?.full_name?.toLowerCase() === repo.toLowerCase()
        && pr.head.ref === publicationBranch && pr.base.ref === baseBranch
        && typeof pr.head.sha === 'string' && SHA.test(pr.head.sha)) return pr.head.sha;
    } catch { /* Incomplete destination evidence cannot prove publication. */ }
    return null;
  };
  if (liveHeadSha === null || publicationBranch) {
    try {
      const observed = await readLiveHead();
      if (liveHeadSha !== null && observed && observed !== liveHeadSha) withheldBecause ||= 'live-publication-target-changed';
      liveHeadSha = SHA.test(observed || '') ? observed : null;
    } catch (err) {
      log.warn?.(`[follow-up-remediation] Worker-push proof failed for ${repo}#${prNumber}: ${err?.message || err}`);
      throw err;
    }
  }
  const withheld = (reason) => {
    log.warn?.(
      `[follow-up-remediation] Withholding final-round push proof for ${repo}#${prNumber}: ${reason} ` +
        `(reviewed=${String(reviewedHead || 'none').slice(0, 12)} live=${String(liveHeadSha || 'none').slice(0, 12)})`
    );
    return { workerPushedHeadSha: null, liveHeadSha, reason };
  };
  if (withheldBecause) return withheld(withheldBecause);
  if (!workspaceDir) return withheld('publication-workspace-unavailable');
  if (publicationBranch && !liveHeadSha) return withheld('live-publication-target-unavailable');
  if (!SHA.test(String(reviewedHead || ''))) return withheld('reviewed-head-invalid');
  const deadline = Date.now() + loadAwareTimeoutMs(60000);
  const git = async (args) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('git-proof-deadline-exceeded');
    return String((await execFileImpl('git', ['--no-replace-objects', '-C', workspaceDir, ...args], {
      maxBuffer: 10 * 1024 * 1024, timeout: Math.min(15000, remaining),
    })).stdout || '');
  };
  const lookup = async (args) => {
    try {
      return await execGhWithRetry({ execFileImpl, args, log, ...(sleep ? { sleep } : {}) });
    } catch (err) { err.finalRoundLiveLookupFailure = true; throw err; }
  };
  try {
    const localSha = (await git(['rev-parse', 'HEAD'])).trim();
    if (!SHA.test(localSha) || !SHA.test(liveHeadSha)) return withheld(`live-head-mismatch local=${localSha || 'none'} live=${liveHeadSha || 'none'}`);
    if (expectedLocalHead !== null && localSha !== expectedLocalHead) {
      const uniqueLocalCommit = /^[a-f0-9]{7,39}$/u.test(expectedLocalHead)
        && localSha.startsWith(expectedLocalHead)
        && (await git(['rev-parse', `--disambiguate=${expectedLocalHead}`])).trim() === localSha;
      if (!uniqueLocalCommit) return withheld('retained-commit-mismatch');
    }
    if (localSha === reviewedHead) {
      return { workerPushedHeadSha: null, liveHeadSha,
        reason: publicationBranch && liveHeadSha !== reviewedHead ? 'live-head-moved-without-local-work' : 'no-push' };
    }
    const remainingMs = deadline - Date.now();
    if (verifyProducedHead && remainingMs <= 0) return withheld('git-proof-deadline-exceeded');
    const produced = verifyProducedHead ? await verifyProducedHead(liveHeadSha, remainingMs) : null;
    if (verifyProducedHead && !produced?.attestationId) {
      return { ...withheld(produced?.reason || 'produced-attestation-unverified'),
        transient: produced?.transient === true };
    }
    // Native HQ workers can publish with a signed branch-push receipt in
    // place of a job trailer at the tip. Other added commits still need
    // their own job trailer and every reviewed patch must survive replay.
    const workerOwns = async (sha) => (produced && sha === liveHeadSha)
      || hasWorkerJobTrailer(await git(['show', '-s', '--format=%B', sha]), jobId);
    if (!await workerOwns(localSha)) return withheld('head-not-worker-commit');
    if (localSha !== liveHeadSha) await git(['fetch', '--no-recurse-submodules', '--no-tags', 'origin', baseBranch]);
    const baseRef = `origin/${baseBranch}`;
    const base = (await git(['rev-parse', '--verify', `${baseRef}^{commit}`])).trim();
    if (publicationBranch && !SHA.test(base)) return withheld('base-head-invalid');
    // Inspect immutable live objects without changing the worker's checkout.
    // A publisher may have rebased in a separate checkout after this HEAD was
    // captured. Do not accept a trailer alone: all local work must survive.
    const head = liveHeadSha;
    if (head !== localSha) {
      try {
        await git(['cat-file', '-e', `${head}^{commit}`]);
      } catch {
        await git(['fetch', '--no-recurse-submodules', '--no-tags', 'origin', head]);
      }
      const localWork = cherryEntries(await git(['cherry', reviewedHead, localSha, base]))
        .filter(({ sign }) => sign !== '-');
      if (!localWork.length) return withheld(`no-local-worker-patches local=${localSha} live=${head}`);
      for (const { sha } of localWork) {
        if (!await workerOwns(sha)) return withheld(`foreign-local-commit ${sha}`);
      }
      const missing = cherryEntries(await git(['cherry', head, localSha, base]))
        .filter(({ sign }) => sign !== '-');
      if (missing.length) return withheld(`worker-patch-not-published local=${localSha} live=${head} missing=${missing[0].sha}`);
      if (!await workerOwns(head)) return withheld('live-head-not-worker-commit');
    }
    let governedProof = null;
    const dropped = cherryEntries(await git(['cherry', head, reviewedHead])).filter(({ sign }) => sign !== '-');
    if (dropped.length > 0) {
      governedProof = await proveGeneratedIndexReplay({ repo, baseBranch, base, head, reviewedHead, git, workerOwns });
      if (!governedProof) return withheld(`reviewed-commit-not-replayed ${dropped[0].sha.slice(0, 12)}`);
      const authoritative = await lookup(['api', `repos/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`, '--jq', '.object.sha']);
      if (String(authoritative.stdout || '').trim() !== base) return withheld('generated-index-base-not-current');
    }
    if ((await git(['rev-list', '--merges', head, `^${reviewedHead}`, `^${base}`])).trim()) {
      return withheld('merge-commit-in-push');
    }
    const pushed = cherryEntries(await git(['cherry', reviewedHead, head, base]));
    const added = pushed.filter(({ sign }) => sign !== '-');
    if (publicationBranch && !added.length) return withheld('no-published-worker-patches');
    for (const { sha } of governedProof ? [] : added) {
      if (!await workerOwns(sha)) {
        return withheld(`foreign-commit-in-push ${sha.slice(0, 12)}`);
      }
    }
    const reviewedCommitsReplayed = governedProof?.reviewedCommitsReplayed ?? pushed.length - added.length;
    if (publicationBranch) {
      const destination = await lookup(['api', `repos/${repo}/git/ref/heads/${encodeURIComponent(publicationBranch)}`]);
      let ref;
      try { ref = JSON.parse(destination.stdout); } catch { /* Ref proof must be machine-readable. */ }
      if (ref?.ref !== `refs/heads/${publicationBranch}` || ref?.object?.type !== 'commit' || ref.object.sha !== head) {
        return withheld('live-destination-ref-mismatch');
      }
    }
    const refreshed = await readLiveHead().catch(err => { err.finalRoundLiveLookupFailure = true; throw err; });
    if (governedProof) {
      const currentBase = await lookup(['api', `repos/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`, '--jq', '.object.sha']);
      if (String(currentBase.stdout || '').trim() !== base) return withheld('base-changed-during-proof');
    }
    if (refreshed !== head ||
        (await git(['rev-parse', 'HEAD'])).trim() !== localSha ||
        (await git(['rev-parse', baseRef])).trim() !== base) return withheld('head-or-base-changed-during-proof');
    return {
      workerPushedHeadSha: head,
      liveHeadSha,
      reason: reviewedCommitsReplayed > 0 ? 'replayed-onto-base' : 'descendant',
      proof: { method: FINAL_ROUND_REPLAY_PROOF, reviewedCommitsReplayed, workerCommits: added.length,
        ...(produced ? { producedAttestationId: produced.attestationId } : {}),
        ...(head !== localSha ? { localHeadSha: localSha, publication: 'patch-equivalent-live-head' } : {}), ...governedProof },
    };
  } catch (err) {
    if (err.finalRoundLiveLookupFailure) throw err;
    const diagnostic = String(err?.message || err).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).join(' ').slice(0, 2048);
    return { ...withheld(`git-proof-failed: ${diagnostic}`), transient: isTransientGitFailure(diagnostic) };
  }
}

// Directory metadata changes on the atomic rename used by job writes and moves.
// Cache parsed, PR-scoped records until that changes so watcher ticks do not
// repeatedly JSON-parse the (potentially large) completed job directory.
const jobScanCache = repositoryObservationCache(new Map());
const JOB_SCAN_CACHE_LIMIT = 128;

// Also the PR-scoped job scan behind one-follow-up-per-review (follow-up-review-claim.mjs).
export function scanPrFollowUpJobs(rootDir, status, repo, prNumber, log = console) {
  return scanCommentOnlyJobs(rootDir, status, repo, prNumber, log);
}

function scanCommentOnlyJobs(rootDir, status, repo, prNumber, log) {
  const dir = join(rootDir, 'data', 'follow-up-jobs', status);
  let stamp;
  try {
    const metadata = statSync(dir, { bigint: true });
    stamp = `${metadata.mtimeNs}:${metadata.ctimeNs}`;
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const key = `${dir}:${repo}:${Number(prNumber)}`;
  const cached = jobScanCache.get(key);
  if (cached?.stamp === stamp) return cached.jobs;
  const matches = followUpJobFileFilter({ rootDir, repo, prNumber });
  let names;
  try {
    names = readdirSync(dir).filter(matches);
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const jobs = [];
  for (const name of names) {
    let contents;
    try {
      contents = readFileSync(join(dir, name), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    try {
      const job = JSON.parse(contents);
      if (job?.repo === repo && Number(job?.prNumber) === Number(prNumber)) {
        Object.defineProperty(job, RECOVERY_SOURCE_PATH, { value: join(dir, name) });
        jobs.push(job);
      }
    } catch (err) {
      log.warn?.(`[comment-only-final-round] Skipping malformed job ${join(dir, name)}: ${err?.message || err}`);
    }
  }
  if (jobScanCache.size >= JOB_SCAN_CACHE_LIMIT) jobScanCache.delete(jobScanCache.keys().next().value);
  jobScanCache.set(key, { stamp, jobs });
  return jobs;
}

// The daemon sweeps stopped jobs older than a day into
// stopped-archived/<YYYY-MM>/ (archiveStoppedFollowUpJobs). An archived job keeps
// `status: 'stopped'` and keeps every authority it had in stopped/: its recorded
// push, its withheld head, and its one-follow-up-per-review key.
const ARCHIVED_STOPPED_DIR = 'stopped-archived';

function archivedStoppedJobDirs(rootDir) {
  try {
    return readdirSync(join(rootDir, 'data', 'follow-up-jobs', ARCHIVED_STOPPED_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => `${ARCHIVED_STOPPED_DIR}/${entry.name}`).sort();
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

export function scanArchivedStoppedFollowUpJobs(rootDir, repo, prNumber, log = console) {
  return archivedStoppedJobDirs(rootDir).flatMap((dir) => scanCommentOnlyJobs(rootDir, dir, repo, prNumber, log));
}

// Terminal jobs for the PR, archived stopped jobs included, as { status, job }.
function terminalFollowUpJobs(rootDir, repo, prNumber, log) {
  return [
    ...['completed', 'stopped', 'failed'].flatMap((status) =>
      scanCommentOnlyJobs(rootDir, status, repo, prNumber, log).map((job) => ({ status, job }))),
    ...scanArchivedStoppedFollowUpJobs(rootDir, repo, prNumber, log).map((job) => ({ status: 'stopped', job })),
  ].map((entry) => ({ ...entry, job: withCommentOnlyRecovery(rootDir, entry.job) }));
}

// NXA-04: the closeout writer binds final handoff intent to its independently
// observed worker push. A later/unrelated head cannot inherit this handoff.
function hasFinalRemediationPush(job, headSha) {
  if (job?.completion?.finalRemediationPush !== true
    || job.completion.workerPushedHeadSha !== headSha
    || job.reReview?.nextAction?.head !== headSha
    || job.reReview.requested !== false) return false;
  const advisoryProof = job.completion.advisoryCiRepair;
  if (advisoryProof) {
    const { failedHeadSha, reviewedHeadSha } = job.advisoryCiRecovery ?? {};
    return job.status === 'completed' && advisoryProof.headSha === headSha && advisoryProof.failedHeadSha === failedHeadSha
      && advisoryProof.reviewedHeadSha === reviewedHeadSha && SHA.test(reviewedHeadSha || '')
      && reviewedHeadSha === failedHeadSha && job.revisionRef === failedHeadSha
      && normalizeEffectiveReviewVerdict(job.advisoryCiRecovery.reviewBody) === 'comment-only'
      && job.remediationPlan?.rounds?.some(round => round.round === job.remediationPlan.currentRound
        && round.state === 'completed' && round.startHeadSha === failedHeadSha && round.publishedHeadSha === headSha
        && round.resultingHeadSha === headSha);
  }
  if (job.closureHandoff?.reason !== 'final-fix-all') return true;
  const proof = job.completion.workerPushProof;
  return job.status === 'completed'
    && SHA.test(String(job.revisionRef || '')) && job.revisionRef !== headSha
    && job.closureHandoff.headSha === job.revisionRef
    && job.completion.finalRoundOutcome?.completed === true
    && proof?.method === FINAL_ROUND_REPLAY_PROOF
    && Number.isInteger(proof.workerCommits) && proof.workerCommits > 0
    && typeof proof.producedAttestationId === 'string'
    && Boolean(proof.producedAttestationId.trim());
}

export function findFinalRemediationPushJob(rootDir, { repo, prNumber, headSha }, log = console) {
  if (!SHA.test(String(headSha || ''))) return null;
  const job = terminalFollowUpJobs(rootDir, repo, prNumber, log)
    .map(({ job }) => job)
    .filter(job => hasFinalRemediationPush(job, headSha))
    .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')))[0] || null;
  // Closer consumers of this selector use the source review. Keep the CI
  // work order intact in the persisted job for queue, ledger and audit readers.
  return job?.completion.advisoryCiRepair ? { ...job, reviewBody: job.advisoryCiRecovery.reviewBody } : job;
}

function isTerminalFinalRound(status, job) {
  return job?.status === status && job.finalRound === 'comment-only' &&
    job.reReview?.suppressed === 'comment-only-final-round';
}

export function isCompletedCommentOnlyFinalRoundJob(job) {
  return isTerminalFinalRound('completed', job);
}

// The protected completion writer proves the push before handing its exact
// head to the closer. A pending or requested review cannot authorize this edge.
export function completedCommentOnlyHandoff(job) {
  if (!job || typeof job !== 'object') return null;
  const { revisionRef: reviewedHead, jobId, completion, remediationWorker: worker, remediationPlan: plan } = job;
  const head = completion?.workerPushedHeadSha;
  const proof = completion?.workerPushProof;
  const finalFixAll = job.closureHandoff?.reason === 'final-fix-all';
  const suppression = finalFixAll ? 'shared-next-action' : 'comment-only-final-round';
  if (job.kind !== 'adversarial-review-follow-up'
    || job.status !== 'completed' || (!finalFixAll && job.finalRound !== 'comment-only')
    || job.reReview?.suppressed !== suppression || !hasFinalRemediationPush(job, head)
    || (job.reReview.status !== undefined && job.reReview.status !== 'suppressed')
    || job.nonBlockingOnly !== true || normalizeEffectiveReviewVerdict(job.reviewBody) !== 'comment-only'
    || typeof reviewedHead !== 'string' || !SHA.test(reviewedHead)
    || typeof head !== 'string' || !SHA.test(head) || head === reviewedHead
    || worker?.state !== 'completed' || completion.finalRoundOutcome?.completed !== true
    || !['descendant', 'replayed-onto-base'].includes(completion.finalRoundOutcome.push)
    || proof?.method !== FINAL_ROUND_REPLAY_PROOF
    || !Number.isSafeInteger(proof.workerCommits) || proof.workerCommits < 1
    || !Number.isSafeInteger(plan?.currentRound) || plan.currentRound < 1
    || !Array.isArray(plan.rounds)) return null;
  const hq = finalFixAll || worker.dispatchMode === 'hq' || worker.dispatchId
    || worker.requiresProducedAttestation || plan.dispatchPath === 'hq';
  if (hq) {
    if (!worker.dispatchId || !worker.launchRequestId) return null;
    if ((finalFixAll || worker.requiresProducedAttestation)
      && (typeof proof.producedAttestationId !== 'string' || !proof.producedAttestationId.trim())) return null;
  } else if (typeof jobId !== 'string' || !jobId || worker.launchRequestId !== jobId
    || proof.producedAttestationId !== undefined) return null;
  if (completion.finalRoundOutcome.push === 'replayed-onto-base'
    && (!Number.isSafeInteger(proof.reviewedCommitsReplayed) || proof.reviewedCommitsReplayed < 1)) return null;
  const matching = plan.rounds.filter(round => round?.round === plan.currentRound);
  const [settled] = matching;
  return matching.length === 1 && settled.state === 'completed' && settled.startHeadSha === reviewedHead
    && settled.resultingHeadSha === head && (settled.publishedHeadSha === undefined || settled.publishedHeadSha === head)
    ? settled : null;
}

// Only call on a protected completed job for the selected repo and PR. Local
// completion records this replay proof after verifying the job-owned commits,
// the reviewed patches and the live destination. HQ publication has a separate
// produced-attestation contract.
// Standalone local replay also requires the round's explicit published head
// as evidence of the live destination.
export function completedLocalCommentOnlyReplay(job) {
  if (!job || typeof job !== 'object') return null;
  const { revisionRef: reviewedHead, completion, remediationWorker: worker, remediationPlan: plan } = job;
  const head = completion?.workerPushedHeadSha;
  const settled = completedCommentOnlyHandoff(job);
  if (!settled || settled.publishedHeadSha !== head
    || typeof job.branch !== 'string' || !job.branch || typeof job.baseBranch !== 'string' || !job.baseBranch
    || worker.dispatchId || (worker.dispatchMode !== undefined && worker.dispatchMode !== 'local')
    || plan.dispatchPath === 'hq' || completion.finalRoundOutcome.push !== 'replayed-onto-base') return null;
  return { reviewedHead, head };
}

export function isCompletedFinalRemediationJob(job) {
  if (job?.status !== 'completed') return false;
  if (!job.completion?.advisoryCiRepair && job.closureHandoff?.reason !== 'final-fix-all'
    && isCompletedCommentOnlyFinalRoundJob(job)) return true;
  const headSha = job.completion?.workerPushedHeadSha;
  return SHA.test(String(headSha || '')) && hasFinalRemediationPush(job, headSha);
}

export function finalFixAllPublication(job, reviewedHead) {
  const action = job?.reReview?.nextAction;
  if (job?.closureHandoff?.reason !== 'final-fix-all' || job.revisionRef !== reviewedHead
    || !['hammer', 'wait-for-CI'].includes(action?.action) || action.reason !== 'suppressed-final-push'
    || !completedCommentOnlyHandoff(job)) return null;
  return { headSha: action.head, launchRequestId: job.remediationWorker.launchRequestId,
    deadlineAt: action.deadline?.at || null };
}

export function hasSettledCommentOnlyReviewHead(rootDir, { repo, prNumber, headSha }, log = console) {
  const settled = (job) => job.revisionRef === headSha && normalizeEffectiveReviewVerdict(job.reviewBody) === 'comment-only';
  return ['pending', 'in-progress'].some((status) => scanCommentOnlyJobs(rootDir, status, repo, prNumber, log).some(settled)) ||
    terminalFollowUpJobs(rootDir, repo, prNumber, log).some(({ job }) => settled(job));
}

// COMMENTCLOSE-01: a final round that stopped (for example on pending CI in an
// older reconciler) still pushed its head; that head is not re-reviewed either.
export function hasCommentOnlyFinalRoundPush(rootDir, { repo, prNumber, headSha }, log = console) {
  if (!SHA.test(String(headSha || ''))) return false;
  return terminalFollowUpJobs(rootDir, repo, prNumber, log).some(({ status, job }) =>
    isTerminalFinalRound(status, job) && job.completion?.workerPushedHeadSha === headSha);
}

// COMMENTCLOSE-01: a final round whose push could not be proven while the PR head
// moved records that live head as `completion.withheldPushHeadSha` for automatic exact-head recovery.
// Ordinary requests are held; watcher admission spends one audited exact-head
// recovery before returning to the normal verdict and closure paths.
export function hasUnprovenCommentOnlyFinalRoundHead(rootDir, { repo, prNumber, headSha }, log = console) {
  if (!SHA.test(String(headSha || ''))) return false;
  return terminalFollowUpJobs(rootDir, repo, prNumber, log).some(({ status, job }) =>
    isTerminalFinalRound(status, job) && job.completion?.withheldPushHeadSha === headSha &&
      job.completion?.workerPushedHeadSha !== headSha);
}

// COMMENTCLOSE-01: the terminal final-round job that pushed `workerPushedHeadSha`
// for `reviewedHead`. Its reviewBody is the settled Comment only review, so the
// AMA closer can read the verdict of a head the final round moved on from.
export function findCommentOnlyFinalRoundPushJob(rootDir, { repo, prNumber, reviewedHead, workerPushedHeadSha }, log = console) {
  if (!SHA.test(String(reviewedHead || '')) || !SHA.test(String(workerPushedHeadSha || ''))) return null;
  let found = null;
  let foundAt = '';
  for (const { status, job } of terminalFollowUpJobs(rootDir, repo, prNumber, log)) {
    if (!isTerminalFinalRound(status, job) || job.revisionRef !== reviewedHead ||
        job.completion?.workerPushedHeadSha !== workerPushedHeadSha) continue;
    const at = job.completedAt || job.stoppedAt || job.failedAt || '';
    if (!found || at > foundAt) {
      found = job;
      foundAt = at;
    }
  }
  return found;
}

// The watcher must leave the old review intact until reconcile either proves
// the pushed head or relinquishes the final-round handoff.
export function hasInProgressCommentOnlyFinalRound(rootDir, { repo, prNumber, reviewedHead }, log = console) {
  return scanCommentOnlyJobs(rootDir, 'in-progress', repo, prNumber, log).some((job) =>
    job.revisionRef === reviewedHead && job.finalRound === 'comment-only'
  );
}

export async function proveCommentOnlyFinalRoundHead({
  repo,
  reviewedHead,
  currentHead,
  completedRevisionRefs = [],
  completedPushedHeads = [],
  execFileImpl,
  logger = console,
  sleep,
  refreshGhAuthImpl,
}) {
  const entry = (Array.isArray(completedPushedHeads) ? completedPushedHeads : []).find((candidate) => (
    candidate?.reviewedHead === reviewedHead && candidate?.workerPushedHeadSha === currentHead
  ));
  if (!SHA.test(String(reviewedHead || '')) || !SHA.test(String(currentHead || '')) ||
      !(Array.isArray(completedRevisionRefs) && completedRevisionRefs.includes(reviewedHead)) || !entry ||
      typeof execFileImpl !== 'function') {
    return false;
  }
  if (reviewedHead === currentHead) return true;
  const { stdout } = await execGhWithRetry({
    execFileImpl,
    args: ['api', `repos/${repo}/compare/${reviewedHead}...${currentHead}`, '--jq', '.status'],
    log: logger,
    ...(sleep ? { sleep } : {}),
    ...(refreshGhAuthImpl ? { refreshGhAuthImpl } : {}),
  });
  const status = String(stdout || '').trim();
  // A replay-proven push (COMMENTCLOSE-01) is the reviewed commits replayed onto
  // the freshly fetched base plus the worker's own commits, so it is `diverged`
  // by construction. A legacy ancestry-only record still needs `ahead`.
  return status === 'ahead' || (status === 'diverged' && entry.pushProof === FINAL_ROUND_REPLAY_PROOF);
}

// Scan before BEGIN IMMEDIATE, and skip remote suppression probes once armed.
export function withheldHeadRecoveryCandidates(rootDir, { repo, prNumber, headSha, reviewRow }, log = console) {
  if (reviewRow?.reviewer_head_sha === headSha && ['posted', 'pending'].includes(reviewRow.review_status)) return [];
  return terminalFollowUpJobs(rootDir, repo, prNumber, log).filter(({ status, job }) =>
    isTerminalFinalRound(status, job) && job.completion?.withheldPushHeadSha === headSha);
}

// HELDHEAD-01: called in watcher admission, before ordinary budget suppression.
// The review-store transaction serializes callers. The file is a durable intent;
// only a matching database request or exact-head reviewer proves it was armed.
// Reuse an uncommitted intent after a rollback without spending another review.
export function recoverWithheldFinalRoundHead({ rootDir, repo, prNumber, headSha,
  reviewRow, owned = false, terminal = false, request, log = console,
  requestedAt = new Date().toISOString(), terminalFailure = false, matches: scannedMatches,
}) {
  if (terminal || owned || reviewRow?.review_status === 'reviewing') return null;
  if (reviewRow?.reviewer_head_sha === headSha && ['posted', 'pending'].includes(reviewRow.review_status)) {
    return { triggered: false, reason: 'already-reviewed' };
  }
  const matches = scannedMatches || terminalFollowUpJobs(rootDir, repo, prNumber, log).filter(({ status, job }) =>
    isTerminalFinalRound(status, job) && job.completion?.withheldPushHeadSha === headSha);
  if (!matches.length) return null;
  const prior = matches.find(({ job }) => job.completion?.withheldHeadReReview);
  const audit = prior?.job.completion.withheldHeadReReview;
  const reviewArmed = prior && (
    (reviewRow?.rereview_requested_at === audit.requestedAt && reviewRow?.revision_ref === headSha) ||
    reviewRow?.reviewer_head_sha === headSha);
  const failedRecovery = terminalFailure && reviewArmed && reviewRow?.review_status === 'failed' &&
    (reviewRow.reviewer_head_sha || reviewRow.revision_ref) === headSha;
  const page = failedRecovery && !audit.alertedAt;
  if (prior && (reviewArmed || audit.alertedAt) && !page) {
    return { triggered: false, reason: 'withheld-head-review-already-requested' };
  }
  if (reviewRow?.pr_state !== 'open') return null;
  if (page) return { triggered: false, page: true, reason: 'withheld-head-review-failed' };
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    const located = [];
    for (const { status, job } of matches) {
      let dir = status;
      if (!statExists(join(rootDir, 'data', 'follow-up-jobs', dir, `${job.jobId}.json`))) {
        dir = archivedStoppedJobDirs(rootDir)
          .find((candidate) => statExists(join(rootDir, 'data', 'follow-up-jobs', candidate, `${job.jobId}.json`)));
      }
      if (!dir) return { triggered: false, reason: 'terminal-job-missing' };
      // Re-read under the shared writer/archive lock; never overwrite a cached snapshot.
      const current = JSON.parse(readFileSync(join(rootDir, 'data', 'follow-up-jobs', dir, `${job.jobId}.json`), 'utf8'));
      located.push({ dir, job: current });
    }
    requestedAt = audit?.requestedAt || requestedAt;
    for (const { dir, job } of located) {
      writeFollowUpJob(join(rootDir, 'data', 'follow-up-jobs', dir, `${job.jobId}.json`),
        { ...job, completion: { ...job.completion,
          withheldHeadReReview: { ...(job.completion.withheldHeadReReview || {}), headSha, requestedAt, reason: 'system: unproven final-round push requires exact-head review' },
        } });
    }
    return request({ rootDir, repo, prNumber, targetRevisionRef: headSha, requestedAt,
      reason: 'system-held-head-review: unproven comment-only final-round push',
      automaticWithheldHeadRecovery: true });
  });
}

function statExists(path) {
  try { return statSync(path).isFile(); } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
