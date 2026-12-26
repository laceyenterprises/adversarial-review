import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const HAMMER_REVIEW_CYCLE_PARKED = 'hammer-review-cycle-parked';
const PARK_ACTOR = 'hammer-review-cycle-cap';

export function openHammerReviewParkDb(rootDir) {
  const path = join(rootDir, 'data', 'reviews.db');
  return existsSync(path) ? new Database(path, { readonly: true, fileMustExist: true }) : null;
}

export function readHammerReviewPark({ db, rootDir, repo, prNumber }) {
  let ownedDb;
  if (!repo || !prNumber) return null;
  if (!db) {
    db = ownedDb = openHammerReviewParkDb(rootDir);
    if (!db) return null;
  }
  try {
    return db.prepare(`SELECT * FROM explicit_review_intents WHERE repo = ? AND pr_number = ?
      AND actor = ? AND settled_at IS NULL`).get(repo, prNumber, PARK_ACTOR);
  } catch (error) {
    if (db.readonly && error.message === 'no such table: explicit_review_intents') return null;
    throw error;
  } finally { ownedDb?.close(); }
}

// Run inside the same IMMEDIATE transaction that accepts the handoff receipt.
export function parkOverBudgetHammerReview(db, { repo, prNumber, headSha, requestedAt, cap, context }) {
  const { count } = db.prepare(`SELECT COUNT(*) AS count FROM explicit_review_intents
    WHERE repo = ? AND pr_number = ? AND actor = 'hammer-review-handoff' AND requested_at >= COALESCE((
      SELECT MAX(settled_at) FROM explicit_review_intents WHERE repo = ? AND pr_number = ? AND actor = ?
    ), '')`).get(repo, prNumber, repo, prNumber, PARK_ACTOR);
  if (count < cap) return false;
  const { tokens } = db.prepare(`SELECT SUM(token_total) AS tokens FROM reviewer_passes
    WHERE repo = ? AND pr_number = ?`).get(repo, prNumber);
  db.prepare(`INSERT INTO explicit_review_intents
    (repo, pr_number, request_id, head_sha, actor, requested_at, expires_at, state, reason, context_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'parked', ?, ?)`)
    .run(repo, prNumber, `${PARK_ACTOR}:${requestedAt}:${headSha}`, headSha, PARK_ACTOR, requestedAt, requestedAt,
      `${count} hammer-to-review cycles (cap ${cap}); ${tokens ?? 'unknown'} recorded reviewer tokens. `
      + 'An operator must apply retrigger-review to the current head to resume.', JSON.stringify(context));
  return true;
}

export function releaseHammerReviewPark(db, park, requestedAt) {
  db.prepare(`UPDATE explicit_review_intents SET settled_at = ?
    WHERE repo = ? AND pr_number = ? AND request_id = ?`).run(requestedAt, park.repo, park.pr_number, park.request_id);
}
