import { createHash } from 'node:crypto';
import { ensureReviewStateSchema, openReviewStateDb, REVIEW_STATE_SCHEMA_VERSION } from './review-state.mjs';
import { withSqliteBusyRetrySync } from './sqlite-busy-retry.mjs';
import { findingBacklogMaxAgeMs } from './finding-backlog-window.mjs';
import { parseReviewFindings } from './kernel/review-findings.mjs';
import { persistReviewFindings } from './review-finding-records.mjs';
import { readCapturedPassForHead, readLatestCapturedPass } from './captured-reviewer-pass.mjs';

const short = value => (String(value ?? '').trim().slice(0, 8) || 'none');
const sha256 = text => createHash('sha256').update(String(text ?? '')).digest('hex');
const lineEndings = text => String(text ?? '').replace(/\r\n/g, '\n');

// The GitHub adapter replaces every secret-shaped span it emits with this literal marker, so a live
// review body can reach the gate redacted while the capture holds the original text.
const REDACTION_MARKER = '[REDACTED]';

// A redacted span may hold spaces and tabs but never a line break (ADVISORYSETTLE-06).
const isLineBreak = char => char === '\n' || char === '\r';

// True when `verified` is `captured` up to CRLF/LF line endings, with each `[REDACTED]` in `verified`
// standing for exactly one non-empty span of `captured` that contains no line break. Anchored and in
// order; every other character is exact. The capture offsets reachable after each literal segment are
// carried forward in ascending order, so an ambiguous split is decided without backtracking. A marker
// sweeps each line it can start on once: a later start on an already-swept line only reaches ends the
// first start already added, so it is skipped. No regex is built from body text.
function verifiedBodyIsCapture(verified, captured) {
  const [head, ...segments] = lineEndings(verified).split(REDACTION_MARKER);
  const body = lineEndings(captured);
  if (!body.startsWith(head)) return false;
  let offsets = [head.length];
  for (const segment of segments) {
    const next = [];
    // `lineEnd` is the line break (or body end) that closes the line holding the previous swept start.
    let lineEnd = -1;
    for (const start of offsets) {
      if (start <= lineEnd) continue;
      for (lineEnd = start; lineEnd < body.length && !isLineBreak(body[lineEnd]);) lineEnd += 1;
      if (start === lineEnd) continue;
      // The span is body[start, at): non-empty (at >= scan > start) and on one line (at <= lineEnd).
      // `indexOf` clamps a start past the end to the end, so `at >= scan` also ends the sweep there.
      for (let scan = start + 1, at = body.indexOf(segment, scan); at >= scan && at <= lineEnd; scan = at + 1, at = body.indexOf(segment, scan)) {
        next.push(at + segment.length);
      }
    }
    if (!next.length) return false;
    offsets = next;
  }
  return offsets.at(-1) === body.length;
}

// Every refusal names the predicate that failed and the 8-character prefixes of what was expected and
// found, so the daemon's one log line is diagnosable. Same error class and fail-closed behaviour.
function capturePredicateError(predicate, expected, found) {
  return Error(`findings-capture-not-current: ${predicate} (expected head ${short(expected.headSha)} version ${short(expected.version)}; `
    + `found head ${short(found.headSha)} version ${short(found.version)})`);
}

// A PR with captured passes only on other heads is a head mismatch; one with none at all has no captured pass.
function noPassOnHeadError(db, { repo, prNumber, headSha, version }) {
  const latest = readLatestCapturedPass(db, { repo, prNumber });
  return capturePredicateError(latest ? 'head-mismatch' : 'no-captured-pass', { headSha, version },
    { headSha: latest?.head_sha, version: latest ? sha256(latest.body_md) : null });
}

// The findings capture's identity, derived once: the captured pass on `headSha` (the same reader the gate
// settles from), accepted only when it is the body the gate verified its verdict and blockers from.
// `verifiedBody` is that body (the live review's, or the capture's when no live review was read); the
// capture stores GitHub's rewrite of it, so the two match up to CRLF to LF line endings, and the live
// read may carry the GitHub adapter's `[REDACTED]` marker in place of a secret-shaped span on one line
// (ADVISORYSETTLE-05/-06; see `verifiedBodyIsCapture`). Anything else (a newer review, an edit, a marker
// standing for a line break or nothing, no verdict-bearing body) is not the captured pass and refuses.
// The identity is always the capture's own head and digest, never the redacted body's.
export function resolveFindingsCaptureIdentity({ rootDir, repo, prNumber, headSha, verifiedBody }) {
  const db = openReviewStateDb(rootDir);
  try {
    const verifiedVersion = String(verifiedBody ?? '').trim() ? sha256(verifiedBody) : null;
    const pass = withSqliteBusyRetrySync(() => {
      if (db.pragma('main.user_version', { simple: true }) < REVIEW_STATE_SCHEMA_VERSION) {
        ensureReviewStateSchema(db);
      }
      return db.transaction(() => {
        const captured = readCapturedPassForHead(db, { repo, prNumber, headSha });
        if (!captured) throw noPassOnHeadError(db, { repo, prNumber, headSha, version: verifiedVersion });
        return captured;
      })();
    }, { label: 'resolve-findings-capture-identity' });
    const capturedVersion = sha256(pass.body_md);
    const expected = { headSha, version: verifiedVersion };
    const found = { headSha: pass.head_sha, version: capturedVersion };
    if (!verifiedVersion) throw capturePredicateError('missing-version', expected, found);
    if (!verifiedBodyIsCapture(verifiedBody, pass.body_md)) throw capturePredicateError('version-mismatch', expected, found);
    return { headSha: pass.head_sha, version: capturedVersion };
  } finally { db.close(); }
}

// Called at the merge command boundary. Missing/stale capture defers the merge,
// rather than spending a hammer or silently losing the findings.
export function captureReadyFindings({ rootDir, repo, prNumber, headSha, version, count, deferredFinding }) {
  const db = openReviewStateDb(rootDir);
  try {
    withSqliteBusyRetrySync(() => {
      if (db.pragma('main.user_version', { simple: true }) >= REVIEW_STATE_SCHEMA_VERSION) return;
      // Recheck under the write lock in case another process migrated after our read.
      db.transaction(() => {
        if (db.pragma('main.user_version', { simple: true }) < REVIEW_STATE_SCHEMA_VERSION) {
          ensureReviewStateSchema(db);
        }
      }).immediate();
    }, { label: 'upgrade-findings-capture-schema' });
    return db.transaction(() => {
      // The settling review must still be the PR's newest captured pass.
      const pass = readLatestCapturedPass(db, { repo, prNumber });
      if (!pass) throw capturePredicateError('no-captured-pass', { headSha, version }, { headSha: null, version: null });
      const foundVersion = sha256(pass.body_md);
      if (pass.head_sha !== headSha) throw capturePredicateError('head-mismatch', { headSha, version }, { headSha: pass.head_sha, version: foundVersion });
      if (!version) throw capturePredicateError('missing-version', { headSha, version }, { headSha: pass.head_sha, version: foundVersion });
      if (foundVersion !== version) throw capturePredicateError('version-mismatch', { headSha, version }, { headSha: pass.head_sha, version: foundVersion });
      persistReviewFindings(db, pass.pass_id);
      const actual = db.prepare('SELECT count(*) n FROM review_findings WHERE pass_id=? AND current_body=1 AND blocking=0')
        .get(pass.pass_id).n;
      if (actual !== count) throw Error('findings-capture-count-mismatch');
      if (deferredFinding) {
        const { findingNumber, reason } = deferredFinding;
        if (!Number.isSafeInteger(findingNumber) || findingNumber < 1
          || typeof reason !== 'string' || !reason.trim() || /[\r\n]/.test(reason)) {
          throw Error('findings-deferral-invalid');
        }
        const finding = db.prepare(`SELECT finding_id,content_sha256 FROM review_findings
          WHERE pass_id=? AND current_body=1 AND blocking=0 ORDER BY ordinal LIMIT 1 OFFSET ?`)
          .get(pass.pass_id, findingNumber - 1);
        if (!finding) throw Error('findings-deferral-not-found');
        const inserted = db.prepare(`INSERT OR IGNORE INTO finding_backlog
          (finding_id,repo,pr_number,head_sha,content_sha256,reviewer_family,area)
          SELECT * FROM finding_backlog_candidates WHERE finding_id=?`).run(finding.finding_id).changes;
        // `reason` is mutable queue state, not deferral history: settlement,
        // supersession and batch retries replace it. The hammer's head-bound
        // PR audit comment is the durable deferral record; it lists each
        // deferred finding/reason separately from remediated findings.
        const recorded = db.prepare(`UPDATE finding_backlog SET reason=?
          WHERE repo=? AND pr_number=? AND head_sha=? AND content_sha256=? AND outcome IS NULL`)
          .run(reason, repo, prNumber, headSha, finding.content_sha256).changes;
        if (!recorded) throw Error('findings-deferral-not-pending');
        return inserted;
      }
      const familyPasses = db.prepare(`SELECT pass_id,body_md FROM finding_backlog_passes
        WHERE repo=? AND pr_number=? AND head_sha=?`).all(repo, prNumber, headSha);
      const candidateCount = db.prepare(`SELECT count(*) n FROM finding_backlog_candidates c
        JOIN review_findings f USING(finding_id) WHERE f.pass_id=?`);
      if (candidateCount.get(pass.pass_id).n !== count) throw Error('findings-capture-count-mismatch');
      for (const other of familyPasses) {
        if (other.pass_id === pass.pass_id) continue;
        persistReviewFindings(db, other.pass_id);
        if (candidateCount.get(other.pass_id).n !== parseReviewFindings(other.body_md).nonBlocking.count) {
          throw Error('findings-capture-count-mismatch');
        }
      }
      // Prefer the verified settling pass for duplicates. Existing queue rows
      // retain the captured identity referenced by manifests and outcomes.
      return db.prepare(`INSERT OR IGNORE INTO finding_backlog
        (finding_id,repo,pr_number,head_sha,content_sha256,reviewer_family,area)
        SELECT c.* FROM finding_backlog_candidates c JOIN review_findings f USING(finding_id)
        WHERE c.repo=? AND c.pr_number=? AND c.head_sha=?
        ORDER BY (f.pass_id=?) DESC, f.pass_id DESC, f.ordinal, c.finding_id`).run(repo, prNumber, headSha, pass.pass_id).changes;
    }).immediate();
  } finally { db.close(); }
}

// Missing schema is unavailable evidence, never an empty/healthy backlog.
export function summarizeFindingBacklog(db, now = Date.now(), { maxAgeMs } = {}) {
  if (!db) return { available: false, error: 'review-store-unavailable', areas: null };
  try {
    maxAgeMs ??= findingBacklogMaxAgeMs();
    if (!Number.isFinite(now) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) throw Error('invalid backlog window');
    const cutoff = new Date(now - maxAgeMs).toISOString();
    const selectionScope = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_backlog') WHERE name='manifest_sha256'").get());
    const batchSelection = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_batches') WHERE name='manifest_sha256'").get());
    const historicalNotes = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_batch_notes') WHERE name='historical_projection'").get());
    const liveNote = historicalNotes ? 'n.historical_projection=0' : '1';
    const backlogScope = selectionScope ? 'manifest_sha256 IS NULL AND ' : '';
    const batchScope = batchSelection ? 'manifest_sha256 IS NULL AND ' : '';
    const areas = db.prepare(`WITH unresolved AS (
      SELECT b.repo,b.area,b.captured_at,b.batch_id,r.pr_state FROM finding_backlog b
      JOIN reviewed_prs r ON r.repo=b.repo AND r.pr_number=b.pr_number WHERE ${selectionScope ? 'b.manifest_sha256 IS NULL AND ' : ''}b.outcome IS NULL
      UNION ALL
      SELECT n.repo,coalesce(a.area,c.area,'_simplicity'),p.body_captured_at,n.batch_id,r.pr_state
      FROM finding_batch_notes n JOIN reviewer_passes p USING(pass_id)
      JOIN reviewed_prs r ON r.repo=n.repo AND r.pr_number=n.pr_number
      LEFT JOIN finding_batches a USING(batch_id)
      LEFT JOIN finding_batch_note_candidates c USING(note_id)
      WHERE n.dropped_reason IS NULL AND (n.batch_id IS NULL OR a.completed_at IS NULL)
        AND (n.batch_id IS NOT NULL OR (${liveNote}
          AND (r.pr_state<>'merged' OR julianday(r.merged_at) >= julianday(?))))
    ) SELECT b.repo,b.area,count(*) AS size,min(b.captured_at) AS oldestAt,
      sum(b.batch_id IS NOT NULL) AS inBatch,sum(b.pr_state<>'merged') AS waitingForMerge,
      max(a.error) AS error FROM unresolved b LEFT JOIN finding_batches a USING(batch_id)
      GROUP BY b.repo,b.area ORDER BY b.repo,b.area`).all(cutoff)
      .map(row => ({ ...row, oldestAgeMs: Math.max(0, now - Date.parse(row.oldestAt)) }));
    const open = db.prepare(`SELECT count(*) AS openCount,min(captured_at) AS oldestOpenAt,
      sum(batch_id IS NULL) AS unbatchedCount FROM finding_backlog WHERE ${backlogScope}outcome IS NULL`).get();
    // A store not yet migrated by the watcher retains its summary while
    // retry progress remains unavailable.
    const requeue = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_batches') WHERE name='released_at'").get());
    const livePackDeferral = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_backlog') WHERE name='live_pack_deferred'").get());
    const deferred = livePackDeferral ? db.prepare(`SELECT count(*) AS livePackDeferredCount,
      min(captured_at) AS oldestLivePackDeferredAt FROM finding_backlog
      WHERE ${backlogScope}outcome IS NULL AND batch_id IS NULL AND live_pack_deferred=1`).get()
      : { livePackDeferredCount: 0, oldestLivePackDeferredAt: null };
    const batchable = db.prepare(`SELECT count(*) AS batchableCount,min(b.captured_at) AS oldestBatchableAt
      FROM finding_backlog b JOIN reviewed_prs r USING(repo,pr_number)
      WHERE ${selectionScope ? 'b.manifest_sha256 IS NULL AND ' : ''}b.outcome IS NULL AND r.pr_state='merged'
        AND (b.batch_id IS NOT NULL OR ${requeue ? 'b.batch_attempts > 0 OR ' : ''}
          julianday(r.merged_at) >= julianday(?))
        ${livePackDeferral ? 'AND (b.batch_id IS NOT NULL OR b.live_pack_deferred=0)' : ''}`).get(cutoff);
    const excluded = db.prepare(`SELECT (SELECT count(*)
      FROM finding_backlog b JOIN reviewed_prs r USING(repo,pr_number)
      WHERE ${selectionScope ? 'b.manifest_sha256 IS NULL AND ' : ''}b.outcome IS NULL
        AND b.batch_id IS NULL AND ${requeue ? 'b.batch_attempts=0 AND ' : ''}r.pr_state='merged'
        ${livePackDeferral ? 'AND b.live_pack_deferred=0' : ''}
        AND (julianday(r.merged_at) IS NULL OR julianday(r.merged_at) < julianday(@cutoff))) AS outOfWindow,
      (SELECT count(*) FROM finding_batch_notes n JOIN reviewed_prs r USING(repo,pr_number)
        WHERE n.batch_id IS NULL AND n.dropped_reason IS NULL AND ${liveNote}
          AND r.pr_state='merged'
          AND (julianday(r.merged_at) IS NULL OR julianday(r.merged_at) < julianday(@cutoff))) AS notesOutOfWindow,
      (SELECT count(*) FROM finding_batch_notes
        WHERE batch_id IS NULL AND dropped_reason IS NULL AND ${historicalNotes ? 'historical_projection=1' : '0'}) AS notesHistorical`)
      .get({ cutoff });
    const perDay = db.prepare(`SELECT substr(resolved_at,1,10) AS day,
      sum(outcome='applied') AS applied,sum(outcome='dropped') AS dropped
      FROM finding_backlog WHERE ${backlogScope}outcome IS NOT NULL AND resolved_at IS NOT NULL
      GROUP BY day ORDER BY day DESC`).all();
    // Last-hour drain trend: capture above resolution means the backlog is
    // growing even while batches complete. The partial expression indexes in
    // 20261120_findings_rate_indexes.sql serve these normalized-time ranges.
    const rates = db.prepare(`SELECT
      (SELECT count(*) FROM finding_backlog WHERE ${backlogScope}julianday(captured_at) > julianday(@since)) AS capturedLastHour,
      (SELECT count(*) FROM finding_backlog WHERE ${backlogScope}outcome IS NOT NULL
        AND julianday(resolved_at) > julianday(@since)) AS resolvedLastHour,
      (SELECT count(*) FROM finding_batches WHERE ${batchScope}julianday(completed_at) > julianday(@since)) AS batchesCompletedLastHour`)
      .get({ since: new Date(now - 3600000).toISOString() });
    rates.netLastHour = rates.capturedLastHour - rates.resolvedLastHour;
    const batchErrors = db.prepare(`SELECT error,count(*) AS count FROM finding_batches
      WHERE ${batchScope}completed_at IS NULL ${requeue ? 'AND released_at IS NULL' : ''} AND error IS NOT NULL GROUP BY error ORDER BY error`).all();
    // Drain progress: open = unbatched + batched + stranded. Stranded findings
    // sit in an unsettled batch with an error; release returns them to the
    // queue (retrying) or drops them as exhausted. Drained means open is 0.
    const counts = requeue && db.prepare(`SELECT sum(b.outcome IS NULL) AS open,
      sum(b.outcome IS NULL AND b.batch_id IS NULL) AS unbatched,
      sum(b.outcome IS NULL AND b.batch_id IS NOT NULL AND a.error IS NULL) AS batched,
      sum(b.outcome IS NULL AND b.batch_id IS NOT NULL AND a.error IS NOT NULL) AS stranded,
      sum(b.outcome IS NULL AND b.batch_attempts > 0) AS retrying,
      sum(b.outcome='dropped' AND b.reason LIKE 'batch-retry-exhausted:%') AS exhausted
      FROM finding_backlog b LEFT JOIN finding_batches a ON a.batch_id=b.batch_id ${selectionScope ? 'WHERE b.manifest_sha256 IS NULL' : ''}`).get();
    const progress = counts ? { ...Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, value || 0])),
      releasedBatches: db.prepare(`SELECT count(*) AS n FROM finding_batches WHERE ${batchScope}released_at IS NOT NULL`).get().n } : null;
    // Selected work requires an explicit manifest rerun after dispatch failure
    // or release. Keep it visible separately from automatic-drain health.
    const selectedBacklog = selectionScope && batchSelection ? db.prepare(`
      SELECT b.manifest_sha256 AS manifestSha256,
        sum(b.outcome IS NULL) AS openCount,
        sum(b.outcome IS NULL AND b.batch_id IS NULL) AS unbatchedCount,
        sum(b.outcome IS NULL AND a.error IS NOT NULL) AS erroredCount,
        sum(b.outcome IS NULL AND b.batch_id IS NOT NULL AND a.launch_id IS NULL) AS undispatchedCount
      FROM finding_backlog b LEFT JOIN finding_batches a USING(batch_id)
      WHERE b.manifest_sha256 IS NOT NULL GROUP BY b.manifest_sha256
      ORDER BY b.manifest_sha256`).all() : null;
    // FINDINGSBATCHSTRAND-01: batches the collector holds for an operator, with
    // the reason it recorded. A hold whose error has since changed is stale.
    const holds = requeue && Boolean(db.prepare("SELECT 1 FROM pragma_table_info('finding_batches') WHERE name='hold_json'").get());
    const heldBatches = holds ? db.prepare(`SELECT batch_id AS batchId,repo,area,launch_id AS launchId,
        json_extract(hold_json,'$.reason') AS reason,error,json_extract(hold_json,'$.heldAt') AS heldAt,
        (SELECT count(*) FROM finding_backlog b WHERE b.batch_id=a.batch_id AND b.outcome IS NULL) AS openFindings
      FROM finding_batches a WHERE completed_at IS NULL AND released_at IS NULL AND json_valid(hold_json)
        AND error IS json_extract(hold_json,'$.error') AND json_extract(hold_json,'$.reason') IS NOT NULL
      ORDER BY heldAt,batch_id`).all() : [];
    return { available: true, areas, ...open, ...batchable, ...excluded, ...deferred,
      oldestLivePackDeferredAgeMs: deferred.oldestLivePackDeferredAt
        ? Math.max(0, now - Date.parse(deferred.oldestLivePackDeferredAt)) : 0, unbatchedCount: open.unbatchedCount || 0,
      oldestOpenAgeMs: open.oldestOpenAt ? Math.max(0, now - Date.parse(open.oldestOpenAt)) : 0,
      oldestBatchableAgeMs: batchable.oldestBatchableAt ? Math.max(0, now - Date.parse(batchable.oldestBatchableAt)) : 0,
      perDay, rates, batchErrors, progress, selectedBacklog, heldBatches,
      heldFindingCount: heldBatches.reduce((sum, batch) => sum + batch.openFindings, 0) };
  } catch (error) { return { available: false, error: error.message, areas: null }; }
}

// Operator disposition only: preserve the source observation, queue identity
// and terminal timestamp. Never release an owner or consume retry/selected work.
export function retireExpiredFindings(db, { repo, reason, limit = 100, apply = false, includeLivePackDeferred = false,
  now = Date.now(), maxAgeMs = findingBacklogMaxAgeMs() } = {}) {
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)
    || typeof reason !== 'string' || !reason.trim() || /[\r\n]/.test(reason) || reason.length > 1200
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 500
    || typeof apply !== 'boolean' || typeof includeLivePackDeferred !== 'boolean'
    || !Number.isFinite(now) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) {
    throw Error('invalid expired finding disposition');
  }
  const cutoff = new Date(now - maxAgeMs).toISOString();
  const disposition = `out-of-window: ${reason.trim()}`;
  const retire = db.transaction(() => {
    const findings = db.prepare(`SELECT b.finding_id FROM finding_backlog b
      JOIN reviewed_prs r USING(repo,pr_number)
      WHERE b.repo=@repo AND b.outcome IS NULL AND b.batch_id IS NULL
        AND b.batch_attempts=0 AND b.manifest_sha256 IS NULL AND r.pr_state='merged'
        AND (b.live_pack_deferred=0 OR (@includeLivePackDeferred=1 AND julianday(b.captured_at) < julianday(@cutoff)))
        AND (julianday(r.merged_at) IS NULL OR julianday(r.merged_at) < julianday(@cutoff))
      ORDER BY b.captured_at,b.finding_id LIMIT @limit`).all({ repo, cutoff, limit, includeLivePackDeferred: Number(includeLivePackDeferred) }).map(row => row.finding_id);
    if (apply) db.prepare(`UPDATE finding_backlog SET outcome='dropped',reason=?
      WHERE finding_id IN (SELECT value FROM json_each(?))`).run(disposition, JSON.stringify(findings));
    return { applied: apply, findings, retired: apply ? findings.length : 0, reason: disposition, cutoff };
  });
  return apply ? retire.immediate() : retire();
}

export function findingBacklogAlert(backlog, maxAgeMs = 48 * 3600000) {
  const held = backlog?.heldBatches || [];
  if (!backlog?.available || !(backlog.oldestBatchableAgeMs > maxAgeMs || backlog.outOfWindow > 0 || held.length)) return null;
  const holdActions = new Map([
    ['batch-dispatch-read-scope-denied', 'Grant the review app the named (project, repository) dispatch read.'],
    ['batch-kb-source-agent-unattributable', 'Inspect the KB hold detail. Restore GitHub commit reads if unavailable, or correct the source trailer or repository policy identified by the hold.'],
    ['batch-dispatch-receipt-unavailable', 'Restore keyed dispatch receipt reads and let the collector recover the launch or prove absence.'],
    ['batch-dispatch-prerequisite-missing', "Declare the repository's CI mirror checks or supply the named provision prerequisite, then release the batch with bin/findings-batch-release.mjs."],
    ['batch-dispatch-repo-unregistered', 'Register the repository with HQ, then release the batch with bin/findings-batch-release.mjs.'],
  ]);
  const guidance = [...new Set(held.map(({ reason }) => holdActions.get(reason.split(':', 1)[0])
    ?? 'Preview bin/findings-batch-release.mjs with --mode retry or drop and a --reason, then add --apply.'))];
  return {
    code: 'review:findings_backlog_overdue',
    tier: 'ticket',
    subject: 'Non-blocking findings backlog is overdue',
    message: `${backlog.batchableCount} batchable findings; ${backlog.outOfWindow || 0} unclaimed findings outside the merge-age window; oldest open finding is ${Math.floor(backlog.oldestOpenAgeMs / 3600000)} hours old`
      + (held.length ? `; ${held.length} batches (${backlog.heldFindingCount} findings) held for an operator` : ''),
    evidence: [`oldestBatchableAt=${backlog.oldestBatchableAt}`, `outOfWindow=${backlog.outOfWindow || 0}`, `maxAgeMs=${maxAgeMs}`,
      ...held.slice(0, 10).map(batch => `held=${batch.batchId}:${batch.reason}`)],
    recommendedAction: 'Inspect runner health, progress and batch errors; ended batches release automatically. The operator findings batch backfill can re-batch released findings regardless of source age. For never-claimed expired findings, preview review-findings retire-expired with an explicit DB, repo, limit and reason; operator-authorized --apply retains an out-of-window disposition. An explicit consensus-validated manifest can instead select verified real findings.'
      + (guidance.length ? ` ${guidance.join(' ')}` : ''),
    details: { ...backlog, maxAgeMs },
  };
}
