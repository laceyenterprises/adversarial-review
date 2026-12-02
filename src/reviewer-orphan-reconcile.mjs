import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { reconcileReviewerSessions } from './reviewer-reattach.mjs';
import { refreshWatcherGithubToken } from './reviewer-broker-refresh.mjs';
import { githubOwnerTokens, githubTokenRole } from './github-owner-token.mjs';
import { writeReviewerCleanupFinding } from './reviewer-cleanup-findings.mjs';
import { resolveReviewerTimeoutMs } from './reviewer-timeout.mjs';
import {
  DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS,
  computeReviewerLeaseExpiryAt,
  isReviewerLeaseExpired,
  resolveReviewerLeaseRecoveryEnabled,
} from './reviewer-lease.mjs';
import {
  hasReviewerCancellation,
  readReviewerRunRecord,
  settleReviewerRunRecord,
} from './adapters/reviewer-runtime/run-state.mjs';
import {
  db,
  stmtListFailedOrphanAutoReclaimCandidates,
  stmtAutoReclaimFailedOrphan,
  stmtMarkPosted,
  stmtReleaseUnsettledPostedReview,
  stmtMarkReviewerPgid,
} from './review-state-db.mjs';

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// ARC-18: REVIEWER_LEASE_RECOVERY_ENABLED and INFRA_AUTO_RECOVER_CAP remain
// watcher module consts referenced elsewhere in watcher.mjs; they are re-derived
// here from the same inputs (config.json + reviewer-lease defaults) so this leaf
// module avoids a src->watcher circular import while preserving their values.
const watcherConfig = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const REVIEWER_LEASE_RECOVERY_ENABLED = resolveReviewerLeaseRecoveryEnabled({ watcherConfig });
const INFRA_AUTO_RECOVER_CAP = DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS;
// Grace before a provably-dead reviewer's `reviewing` claim is fast-pathed into
// reconcile ahead of the full reviewer lease (see
// shouldReconcileStaleReviewerSession). Sized at one watcher poll interval
// (watcher default pollIntervalMs=300_000), re-derived here as a local const to
// avoid a leaf-module -> watcher circular import — the same pattern used for
// REVIEWER_LEASE_RECOVERY_ENABLED above. A claim only a poll or two old keeps
// its full lease; the fast path only fires once it is older than this grace.
const DEAD_REVIEWER_FAST_PATH_GRACE_MS = 300_000;
const NULL_PGID_LAUNCH_GRACE_MS = 60 * 1000;

// ── Reviewer session reconciliation (startup) ────────────────────────────────
//
// On startup, find any rows still in 'reviewing' from a previous
// watcher run that exited (watchdog timeout, crash, OOM, launchd
// restart) before transitioning them to 'posted' or 'failed'. Those
// rows mean a reviewer subprocess was in flight when the parent died
// — and may have posted a review to GitHub the parent never recorded.
//
// Rows created before reviewer handles existed still fall through to
// sticky failed-orphan so pollOnce skips them and the operator gets a
// clear, durable record. Rows with handles are probed first: a live,
// current reviewer remains 'reviewing', a dead reviewer with a posted
// GitHub review is recovered to 'posted', and dead/stale sessions move
// to retryable 'failed'.
//
//   1. Inspect the GitHub PR to see whether a review was already posted.
//   2. If yes: leave the row alone (it's effectively done) — or use
//      the operator tooling to mark it posted; either way the row
//      stops blocking.
//   3. If no: run `npm run retrigger-review --repo <slug> --pr <n>
//      --reason "verified no orphan review present"` to clear the
//      sticky state and re-arm review_status='pending'.
//
function lacksReattachRole(row, env) {
  return String(env.WATCHER_GH_AUTH_VIA_BROKER || '').trim() === 'true'
    && !githubTokenRole(env.GITHUB_TOKEN, env)
    && Boolean(githubOwnerTokens.routedOwner(row.repo));
}

// This remains the durable half of the duplicate-review guard; the
// cross-process claim CAS below is still the only place new reviewer
// subprocesses are admitted.
export async function reconcileOrphanedReviewing(octokit, {
  db: reviewDb = db,
  rootDir = ROOT,
  env = process.env,
  log = console,
  refreshGithubTokenImpl = refreshWatcherGithubToken,
  ...reconcileOptions
} = {}) {
  // Register the merge-agent token's role before recovery reads another owner's
  // PR. The shell seed has no role provenance in this process.
  let refresh;
  try {
    refresh = await refreshGithubTokenImpl({ env, log });
  } catch (err) {
    refresh = { failed: err?.message || String(err) };
    log.warn?.(`[watcher] startup service-token refresh failed: ${refresh.failed}`);
  }
  return reconcileReviewerSessions({
    rootDir,
    db: reviewDb,
    octokit,
    env,
    log,
    leaseRecoveryEnabled: REVIEWER_LEASE_RECOVERY_ENABLED,
    leaseRecoveryMaxAttempts: INFRA_AUTO_RECOVER_CAP,
    defaultBaseBranch: watcherConfig.adversarialGateBaseBranch,
    defaultBaseBranchByRepo: watcherConfig.adversarialGateBaseBranches,
    onTerminalDeadSession: ({ row, state, settledAt }) => settleDurableReviewerRunState({
      rootDir,
      sessionUuid: row?.reviewer_session_uuid,
      state,
      settledAt,
    }),
    onCleanupFinding: (finding) => writeReviewerCleanupFinding(rootDir, finding),
    ...reconcileOptions,
    shouldReconcileRow: (row) => {
      // A failed refresh (or its retry-cadence skip) cannot establish the shell
      // seed's role. Preserve cross-owner claims until a later tick refreshes
      // successfully; same-owner recovery can still use the existing token.
      if (lacksReattachRole(row, env)) {
        log.warn?.(
          `[watcher] reviewer_reattach_startup_auth_deferred repo=${row.repo} pr=${row.pr_number} ` +
          `reason=${refresh?.failed || refresh?.skipped || 'service-role-unavailable'}; leaving review_status='reviewing' for retry`
        );
        return false;
      }
      return true;
    },
  });
}

function reviewerClaimAgeMs(row, now) {
  const startedAtMs = Date.parse(row?.reviewer_started_at || '');
  if (Number.isFinite(startedAtMs)) return now.getTime() - startedAtMs;
  const claimedAtMs = Date.parse(row?.last_attempted_at || '');
  if (Number.isFinite(claimedAtMs)) return now.getTime() - claimedAtMs;
  return null;
}

export function shouldReconcileStaleReviewerSession(row, now, {
  reviewerTimeoutMs = resolveReviewerTimeoutMs(),
  leaseRecoveryEnabled = REVIEWER_LEASE_RECOVERY_ENABLED,
  probeGroupAliveImpl = probeReviewerProcessGroupAlive,
  fastPathGraceMs = DEAD_REVIEWER_FAST_PATH_GRACE_MS,
  nullPgidGraceMs = NULL_PGID_LAUNCH_GRACE_MS,
} = {}) {
  if (leaseRecoveryEnabled && isReviewerLeaseExpired(row, now, { reviewerTimeoutMs })) {
    return true;
  }
  // SEV (agent-os #5059): after a remediation advanced the PR head a fresh
  // review auto-armed, but the reviewer that claimed the `reviewing` row
  // DIED/HUNG without ever posting or releasing its single-owner claim. The
  // only per-poll path that releases a stuck `reviewing` claim
  // (reconcileReviewerSessions, invoked via this predicate) was gated solely
  // behind the full ~20-min reviewer lease, so a provably-dead reviewer stayed
  // invisible to recovery for the whole lease and the head sat un-reviewed for
  // ~30 min. Add a lease-INDEPENDENT fast path: once the claim is older than a
  // small grace (~one poll interval) AND the reviewer is PROVABLY DEAD — its
  // recorded process group is gone, checked with a cheap local kill(-pgid,0)
  // probe and no GitHub/network call — surface the row for reconcile now.
  // SAFETY INVARIANT: a provably-ALIVE reviewer with a persisted pgid keeps its
  // full lease untouched, so a legitimately slow review is never reclaimed.
  // A row with no pgid yet keeps only the short spawn-callback grace: after that
  // reconcileReviewerSessions scans for the session UUID, adopts any matching
  // child it finds, and only then decides whether the claim can be re-armed.
  // This avoids the 20-minute invisible interval for claims where the watcher
  // died before persistReviewerPgid ran, while preserving the duplicate-review
  // guard during the actual launch window.
  // reconcileReviewerSessions still re-probes and makes the actual release
  // decision (dead+head-moved -> releaseSuperseded->pending, dead+same-head ->
  // releasePending->pending); this only widens the poll filter, which the boot
  // reconcile path (reconcileOrphanedReviewing) already runs unfiltered on
  // every deploy.
  if (leaseRecoveryEnabled) {
    const pgid = row?.reviewer_pgid;
    const hasPgid = pgid !== null && pgid !== undefined && pgid !== '';
    const claimAgeMs = reviewerClaimAgeMs(row, now);
    const missingPgid = !hasPgid;
    if (
      hasPgid &&
      Number.isFinite(claimAgeMs) &&
      claimAgeMs > fastPathGraceMs &&
      !probeGroupAliveImpl(pgid)
    ) {
      return true;
    }
    if (
      missingPgid &&
      row?.reviewer_session_uuid &&
      Number.isFinite(claimAgeMs) &&
      claimAgeMs > Math.max(0, Number(nullPgidGraceMs) || 0)
    ) {
      return true;
    }
  }
  const persistedTimeoutMs = Number(row?.reviewer_timeout_ms);
  const effectiveTimeoutMs = Number.isInteger(persistedTimeoutMs) && persistedTimeoutMs > 0
    ? persistedTimeoutMs
    : reviewerTimeoutMs;
  const startedAtMs = Date.parse(row?.reviewer_started_at || '');
  if (!Number.isFinite(startedAtMs)) {
    const claimedAtMs = Date.parse(row?.last_attempted_at || '');
    if (Number.isFinite(claimedAtMs)) {
      return (claimedAtMs + effectiveTimeoutMs) <= now.getTime();
    }
    return true;
  }
  return (startedAtMs + effectiveTimeoutMs) <= now.getTime();
}

export function shouldReconcileAdoptedReviewerSession(row, {
  rootDir = ROOT,
  log = console,
} = {}) {
  if (!row?.reviewer_session_uuid) return false;
  try {
    const record = readReviewerRunRecord(rootDir, row.reviewer_session_uuid);
    return record?.adoptedAfterBounce === true;
  } catch (err) {
    log.warn?.(
      `[watcher] reviewer_run_state_read_failed session=${row.reviewer_session_uuid} ` +
      `error=${err?.message || err}`
    );
    return false;
  }
}

export function shouldReconcileReviewerSession(row, now, options = {}) {
  // A terminal PR no longer needs its active reviewer. Do not wait for the
  // reviewer lease to expire before reclaiming the model slot.
  const prState = String(row?.pr_state || '').trim().toLowerCase();
  if (prState === 'merged') return true;
  // A poll during broker backoff still has only the shell seed. Leave the
  // claim for a later tick, including closed rows that need a live PR read.
  if (row && lacksReattachRole(row, options.env ?? process.env)) return false;
  if (prState === 'closed') return true;
  if (hasReviewerCancellation(options.rootDir || ROOT, {
    sessionUuid: row?.reviewer_session_uuid,
    headSha: row?.reviewer_head_sha,
    pgid: row?.reviewer_pgid ?? null,
  })) return true;
  return shouldReconcileStaleReviewerSession(row, now, options) ||
    shouldReconcileAdoptedReviewerSession(row, options);
}

export function settleDurableReviewerRunState({
  rootDir = ROOT,
  sessionUuid,
  state,
  settledAt = new Date().toISOString(),
  log = console,
} = {}) {
  if (!sessionUuid || !state) return null;
  try {
    return settleReviewerRunRecord(rootDir, sessionUuid, { state, settledAt });
  } catch (err) {
    log.warn?.(
      `[watcher] reviewer_run_state_settle_failed session=${sessionUuid} state=${state} ` +
      `error=${err?.message || err}`
    );
    return null;
  }
}

function probeReviewerProcessGroupAlive(pgid) {
  const numericPgid = Number(pgid);
  if (!Number.isInteger(numericPgid) || numericPgid <= 0) return false;
  try {
    process.kill(-numericPgid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    if (err?.code === 'EPERM') return true;
    return false;
  }
}

export async function probeReviewerProcessSession({
  pgid,
  sessionUuid,
  execFileImpl = execFileAsync,
  probeGroupAliveImpl = probeReviewerProcessGroupAlive,
} = {}) {
  const alive = probeGroupAliveImpl(pgid);
  if (!alive) return { alive: false, matched: false };

  const numericPgid = Number(pgid);
  if (!Number.isInteger(numericPgid) || numericPgid <= 0 || !sessionUuid) {
    return { alive: true, matched: 'unknown' };
  }

  try {
    const { stdout } = await execFileImpl('ps', ['-ww', '-p', String(numericPgid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: loadAwareTimeoutMs(2_000),
    });
    return { alive: true, matched: stdout.includes(String(sessionUuid)) };
  } catch {
    return { alive: true, matched: 'unknown' };
  }
}

export async function failedOrphanAutoReclaimDecision(row, now = new Date(), {
  cap = INFRA_AUTO_RECOVER_CAP,
  probeSessionImpl = probeReviewerProcessSession,
  reviewerTimeoutMs = resolveReviewerTimeoutMs(),
} = {}) {
  if (!row || row.review_status && row.review_status !== 'failed-orphan') {
    return { reclaim: false, reason: 'not-failed-orphan' };
  }
  if (row.pr_state && row.pr_state !== 'open') {
    return { reclaim: false, reason: 'pr-not-open' };
  }
  const attempts = Number(row.infra_auto_recover_attempts || 0);
  if (attempts >= cap) {
    return { reclaim: false, reason: 'cap-exhausted' };
  }
  if (!isReviewerLeaseExpired(row, now, { reviewerTimeoutMs })) {
    return { reclaim: false, reason: 'lease-active' };
  }

  const sessionProbe = await probeSessionImpl({
    pgid: row.reviewer_pgid,
    sessionUuid: row.reviewer_session_uuid,
  });
  const alive = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.alive === true;
  const matched = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.matched;
  if (alive) {
    if (matched === false) {
      return { reclaim: true, reason: 'reviewer-session-mismatch' };
    }
    return {
      reclaim: false,
      reason: matched === true ? 'reviewer-live' : 'reviewer-liveness-unknown',
    };
  }

  return { reclaim: true, reason: 'lease-expired-reviewer-dead' };
}

export async function autoReclaimFailedOrphans({
  now = new Date(),
  cap = INFRA_AUTO_RECOVER_CAP,
  maxRows = 20,
  statements = {
    listCandidates: stmtListFailedOrphanAutoReclaimCandidates,
    reclaim: stmtAutoReclaimFailedOrphan,
    markPosted: stmtMarkPosted,
    releaseUnsettledPostedReview: stmtReleaseUnsettledPostedReview,
  },
  probeSessionImpl = probeReviewerProcessSession,
  findPostedReview = null,
  settleRunRecord = ({ sessionUuid, settledAt }) => settleDurableReviewerRunState({
    sessionUuid,
    state: 'cancelled',
    settledAt,
  }),
  log = console,
} = {}) {
  const limit = Number.isInteger(Number(maxRows)) && Number(maxRows) >= 0 ? Number(maxRows) : 20;
  const reclaimedAt = now.toISOString();
  const rows = statements.listCandidates.all(cap, limit);
  let reclaimed = 0;
  let skipped = 0;

  for (const row of rows) {
    const decision = await failedOrphanAutoReclaimDecision(row, now, {
      cap,
      probeSessionImpl,
    });
    if (!decision.reclaim) {
      skipped += 1;
      log.log?.(
        `[watcher] failed_orphan_auto_reclaim_skipped repo=${row.repo} pr=${row.pr_number} ` +
        `reason=${decision.reason} session=${row.reviewer_session_uuid || 'unknown'} ` +
        `pgid=${row.reviewer_pgid || 'unknown'}`
      );
      continue;
    }

    if (typeof findPostedReview === 'function') {
      try {
        const postedReview = await findPostedReview(row, { refresh: true });
        if (postedReview) {
          skipped += 1;
          const postedAt =
            postedReview.submitted_at || postedReview.submittedAt || reclaimedAt;
          const markPosted = statements.markPosted?.run;
          if (typeof markPosted === 'function') {
            const reviewedHead = String(postedReview.commit_id || row.reviewer_head_sha || '').trim() || null;
            const result = markPosted.call(statements.markPosted, postedAt, reviewedHead,
              row.repo, row.pr_number, row.reviewer_session_uuid ?? null, reviewedHead);
            if (result.changes !== 1) {
              const released = statements.releaseUnsettledPostedReview.run(
                reviewedHead, row.repo, row.pr_number, row.reviewer_session_uuid ?? null);
              log.warn?.(`[watcher] posted-settlement-claim-mismatch repo=${row.repo} pr=${row.pr_number} `
                + `released_to_pending=${released.changes === 1} source=failed-orphan-recovery`);
            }
            log.warn?.(
              `[watcher] failed_orphan_auto_reclaim_skipped repo=${row.repo} pr=${row.pr_number} ` +
              `reason=posted-review-found-reconciled session=${row.reviewer_session_uuid || 'unknown'} ` +
              `posted_at=${postedAt} mark_changes=${result?.changes ?? 'unknown'}`
            );
          } else {
            log.warn?.(
              `[watcher] failed_orphan_auto_reclaim_skipped repo=${row.repo} pr=${row.pr_number} ` +
              `reason=posted-review-found-mark-posted-unavailable ` +
              `session=${row.reviewer_session_uuid || 'unknown'} posted_at=${postedAt}`
            );
          }
          continue;
        }
      } catch (err) {
        skipped += 1;
        log.warn?.(
          `[watcher] failed_orphan_auto_reclaim_skipped repo=${row.repo} pr=${row.pr_number} ` +
          `reason=posted-review-probe-failed session=${row.reviewer_session_uuid || 'unknown'} ` +
          `error=${err?.message || err}`
        );
        continue;
      }
    }

    const message =
      `[failed-orphan-auto-reclaim] Lease expired and no live reviewer process group was found; ` +
      `re-arming review automatically (infra_auto_recover_attempts ${Number(row.infra_auto_recover_attempts || 0) + 1}/${cap}).`;
    const result = statements.reclaim.run(
      reclaimedAt,
      message,
      reclaimedAt,
      'auto-reclaim failed-orphan after expired lease and dead reviewer process',
      row.repo,
      row.pr_number,
      cap,
      row.reviewer_session_uuid || '',
      row.reviewer_pgid ?? '',
      row.reviewer_lease_expires_at || ''
    );
    if (result.changes !== 1) {
      skipped += 1;
      log.warn?.(
        `[watcher] failed_orphan_auto_reclaim_cas_miss repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid || 'unknown'} pgid=${row.reviewer_pgid || 'unknown'}`
      );
      continue;
    }

    reclaimed += 1;
    settleRunRecord({ sessionUuid: row.reviewer_session_uuid, settledAt: reclaimedAt, row });
    log.warn?.(
      `[watcher] failed_orphan_auto_reclaimed repo=${row.repo} pr=${row.pr_number} ` +
      `session=${row.reviewer_session_uuid || 'unknown'} pgid=${row.reviewer_pgid || 'unknown'} ` +
      `attempt=${Number(row.infra_auto_recover_attempts || 0) + 1}/${cap}`
    );
  }

  return { reclaimed, skipped };
}

export function persistReviewerPgid({
  pgid,
  reviewerSessionUuid,
  repoPath,
  prNumber,
  startedAt = new Date().toISOString(),
  reviewerTimeoutMs = resolveReviewerTimeoutMs(),
  log = console,
  handlePollErrorImpl,
}) {
  try {
    const leaseExpiresAt = computeReviewerLeaseExpiryAt(startedAt, reviewerTimeoutMs);
    const result = stmtMarkReviewerPgid.run(
      pgid,
      startedAt,
      leaseExpiresAt,
      reviewerSessionUuid,
      repoPath,
      prNumber
    );
    if (result.changes === 0) {
      log.warn?.(
        `[watcher] reviewer_session_handle_cas_miss repo=${repoPath} pr=${prNumber} ` +
        `session=${reviewerSessionUuid} pgid=${pgid}`
      );
      return false;
    }
    log.log?.(
      `[watcher] reviewer_session_handle_persisted repo=${repoPath} pr=${prNumber} ` +
      `session=${reviewerSessionUuid} pgid=${pgid}`
    );
    return true;
  } catch (err) {
    handlePollErrorImpl(err, 'stmtMarkReviewerPgid');
    log.warn?.(
      `[watcher] reviewer_session_handle_persist_failed repo=${repoPath} pr=${prNumber} ` +
      `session=${reviewerSessionUuid} pgid=${pgid} error=${err?.message || err}`
    );
    return false;
  }
}
