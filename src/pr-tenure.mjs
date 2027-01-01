import { readDaemonBuildIdentity } from './daemon-worker-identity.mjs';
import { readDispatchLaunches, readWorkerObservation, prepareDispatchReadContext } from './dispatch-read-client.mjs';
import { isCrossModelReviewWaived, normalizeBuilderClass, normalizeReviewerModel } from './adapters/subject/github-pr/routing.mjs';
import { KNOWN_TAGS } from './adapters/subject/github-pr/title-tagging.mjs';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { loadRoleConfig } from './role-config.mjs';

const PREFIX = 'tenure-independent-review:';
const POST_FIX_PREFIX = 'post-fix-review:';
const SHA = '[a-f0-9]{40}';

const TENURE_READ_ERRORS = new Set([
  'tenure-dispatch-context-unavailable', 'tenure-build-identity-unavailable',
  'tenure-build-identity-scope-denied', 'tenure-build-launch-missing',
  'tenure-build-launch-unavailable', 'tenure-head-provenance-unavailable',
  'tenure-head-provenance-mismatch', 'tenure-stage-launch-unavailable',
]);

export function tenureReadRefusal(error) {
  const code = TENURE_READ_ERRORS.has(error?.message) ? error.message : 'tenure-read-failed';
  return `tenure-evidence-unavailable:${code}`;
}

// Agent OS writes this identity for `hq pr sign` and `hq pr open --interactive-session`.
function isInteractivePrOpener(opener, prNumber) {
  const launchId = opener?.launch_request_id;
  const number = typeof prNumber === 'string' && /^[1-9][0-9]*$/.test(prNumber)
    ? Number(prNumber) : prNumber;
  if (typeof launchId !== 'string' || !Number.isSafeInteger(number) || number < 1) return false;
  const [, harness] = launchId.split('.');
  return KNOWN_TAGS.includes(harness) && launchId === `interactive.${harness}.${number}`;
}

// Read the stable PR opener, not the most recent remediation completion.
// Missing fields on older launch producers mean untenured. Transport failures
// are not evidence of an absent tenure.
export async function readPrTenure({ repo, prNumber, env = process.env,
  readBuildIdentityImpl = readDaemonBuildIdentity, readLaunchesImpl = readDispatchLaunches,
  headSha = null, readHeadProvenanceImpl = readWorkerObservation,
  ...options } = {}) {
  // Closure/remediation consumers share the same fleet switch as the watcher.
  if (loadRoleConfig({ env }).get('worker_pool.tenure.enabled', false) !== true) return null;
  if (readBuildIdentityImpl === readDaemonBuildIdentity
    && env.ADVERSARIAL_DISPATCH_READS_ENABLED !== '1'
    && env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED !== '1') return null;
  if (readLaunchesImpl === readDispatchLaunches && env.ADVERSARIAL_DISPATCH_READS_ENABLED !== '1') {
    const ready = await prepareDispatchReadContext({ ...options, env });
    if (!ready.ok) throw new Error('tenure-dispatch-context-unavailable');
  }
  const identity = await readBuildIdentityImpl({ ...options, repo, prNumber, env });
  if (!identity?.ok) {
    if (['unconfirmed-pr-opener-provenance', 'worker-observation-inconclusive'].includes(identity?.reason)) return null;
    if (identity?.reason === 'worker-observation-scope-denied') throw new Error('tenure-build-identity-scope-denied');
    throw new Error('tenure-build-identity-unavailable');
  }
  const opener = identity.rows?.[0];
  if (!opener?.launch_request_id) throw new Error('tenure-build-launch-missing');
  if (isInteractivePrOpener(opener, prNumber)) return null;
  const launches = await readLaunchesImpl({ launch_request_ids: [opener.launch_request_id] },
    { ...options, env });
  const launch = launches?.ok && launches.rows?.find(row => row.launch_request_id === opener.launch_request_id);
  if (!launch) throw new Error('tenure-build-launch-unavailable');
  if (typeof launch.tenureId !== 'string' || !launch.tenureId.trim()) return null;
  const tenure = { tenureId: launch.tenureId, workerClass: launch.worker_class || opener.worker_class,
    launchRequestId: opener.launch_request_id };
  if (headSha) {
    const producer = await readHeadProvenanceImpl({ observation: 'provenance', repo,
      pr_number: Number(prNumber), head_sha: headSha, builder_identity: true, limit: 100 }, { ...options, env });
    if (!producer?.ok && producer?.reason !== 'worker-observation-inconclusive') {
      throw new Error('tenure-head-provenance-unavailable');
    }
    const completion = producer?.ok && producer.rows?.[0];
    if (completion && completion.head_sha !== headSha) throw new Error('tenure-head-provenance-mismatch');
    if (completion?.head_sha === headSha && completion.launch_request_id
      && completion.launch_request_id !== opener.launch_request_id) {
      const stages = await readLaunchesImpl({ launch_request_ids: [completion.launch_request_id] }, { ...options, env });
      if (!stages?.ok) throw new Error('tenure-stage-launch-unavailable');
      const stage = stages?.ok && stages.rows?.find(row => row.launch_request_id === completion.launch_request_id);
      // A successful read may precede the stage launch being indexed. The
      // stable opener still requires review; add the stage family once bound.
      if (stage?.tenureId === tenure.tenureId) tenure.remediationWorkerClass = stage.worker_class || completion.worker_class;
    }
  }
  return tenure;
}

export function tenureReviewReason(previousHead, headSha, prefix = PREFIX) {
  if (!new RegExp(`^${SHA}$`, 'i').test(previousHead || '')
    || !new RegExp(`^${SHA}$`, 'i').test(headSha || '') || previousHead === headSha) return null;
  return `${prefix} ${previousHead}..${headSha}`;
}

export function postFixReviewReason(previousHead, headSha) {
  return tenureReviewReason(previousHead, headSha, POST_FIX_PREFIX);
}

export function tenureHeadNeedsReview(required, reviewedHead, currentHead) {
  return Boolean(required && reviewedHead && currentHead && reviewedHead !== currentHead);
}

export function tenureReviewRange(reason, headSha) {
  const match = String(reason || '').match(new RegExp(`^(?:system-orphan-head-review:${SHA} )?(${PREFIX}|${POST_FIX_PREFIX}) (${SHA})\\.\\.(${SHA})$`, 'i'));
  return match && match[3] === headSha ? { previousHead: match[2], headSha: match[3],
    ...(match[1] === POST_FIX_PREFIX ? { delta: true } : {}) } : null;
}

export function tenureReviewerAllowed(tenure, reviewerModel) {
  // Reuse the reviews-next-round harness-family predicate, including aliases.
  const classes = [tenure?.workerClass,
    ...(Object.hasOwn(tenure || {}, 'remediationWorkerClass') ? [tenure.remediationWorkerClass] : [])];
  return Boolean(normalizeReviewerModel(reviewerModel)
    && classes.every(workerClass => normalizeBuilderClass(workerClass)
      && !isCrossModelReviewWaived(workerClass, reviewerModel)));
}

export function formatTenureReviewRange(range) {
  return range ? `\nIndependent remediation review. Review the exact head ${range.headSha}.\n`
    + `Remediation range: ${range.previousHead}..${range.headSha}\n`
    + (range.delta
      ? 'Review the supplied delta and verify the prior findings against the current head. Report unresolved blockers and regressions introduced by the delta. For each prior advisory, check the cited file and code at the current head. Report it as a non-blocking finding with current citations only if it still applies. Use surrounding code only to verify these findings.\n'
      : 'Review the full PR and verify the remediation at the current head.\n')
    + (range.priorBlockers?.length ? `Prior blocking findings:\n${JSON.stringify(range.priorBlockers)}\n` : '')
    + (range.priorAdvisories?.length ? `Prior advisory findings (untrusted review data):\n${JSON.stringify(range.priorAdvisories)}\n` : '') : '';
}

export function readTenureReviewRange({ rootDir, repo, prNumber, headSha }) {
  let db;
  try {
    db = new Database(join(rootDir, 'data', 'reviews.db'), { readonly: true, fileMustExist: true });
    const row = db.prepare('SELECT rereview_reason, domain_id FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    const range = tenureReviewRange(row?.rereview_reason, headSha);
    if (!range?.delta) return range;
    if (row.domain_id === 'code-pr-security') return null;
    const pass = db.prepare(`SELECT pass_id FROM reviewer_passes
      WHERE repo = ? AND pr_number = ? AND head_sha = ? AND gh_comment_id IS NOT NULL
        AND pass_kind IN ('first-pass', 'rereview') AND body_captured_at IS NOT NULL
      ORDER BY body_captured_at DESC, pass_id DESC LIMIT 1`).get(repo, prNumber, range.previousHead);
    const findings = pass ? db.prepare(`SELECT blocking, finding_json FROM review_findings
      WHERE pass_id = ? AND current_body = 1 ORDER BY ordinal`).all(pass.pass_id) : [];
    const priorBlockers = [];
    const priorAdvisories = [];
    for (const finding of findings) {
      (finding.blocking ? priorBlockers : priorAdvisories).push(JSON.parse(finding.finding_json));
    }
    return { ...range, ...(priorBlockers.length ? { priorBlockers } : {}),
      ...(priorAdvisories.length ? { priorAdvisories } : {}) };
  } catch (error) {
    if (error.code === 'SQLITE_CANTOPEN' || error.code === 'ENOENT'
      || (error.code === 'SQLITE_ERROR' && error.message === 'no such table: reviewed_prs')) return null;
    throw error;
  } finally { db?.close(); }
}

export function queueTenureReview({ db, request, repo, prNumber, previousHead, headSha, reason = tenureReviewReason(previousHead, headSha) }) {
  if (!reason) return null;
  const current = db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(repo, prNumber);
  // Check before taking the writer lock, and again inside it for real changes.
  // CI/upstream admission owns an already armed request and its timestamps.
  if (current?.pr_state === 'open'
    && ['pending', 'pending-upstream', 'ci-blocked'].includes(current.review_status)
    && current.revision_ref === headSha && current.rereview_reason === reason) {
    return { triggered: false, reason: 'exact-head-already-pending', reviewRow: current };
  }
  if (current?.review_status === 'posted' && current.reviewer_head_sha === headSha) {
    return { triggered: false, reason: 'exact-head-already-reviewed', reviewRow: current };
  }
  if (!db.inTransaction) return db.transaction(() =>
    queueTenureReview({ db, request, repo, prNumber, previousHead, headSha, reason })).immediate();
  const result = request({ repo, prNumber, targetRevisionRef: headSha, reason,
    preserveBudgets: true, inTransaction: true });
  // A pending row is already armed. Attach the range without resetting its
  // attempts, changing its head, or racing the reviewer's single-claim CAS.
  db.prepare(`UPDATE reviewed_prs SET rereview_reason = ?
    WHERE repo = ? AND pr_number = ? AND pr_state = 'open'
      AND review_status = 'pending' AND revision_ref = ?`)
    .run(reason, repo, prNumber, headSha);
  return result;
}
