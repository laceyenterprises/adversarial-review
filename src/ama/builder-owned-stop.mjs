// CLOSERPROTECTED-01: the durable evidence and notice for a closer stop that the
// PR's builder, not another closer, must resolve. The notice rides the existing
// refusal record (`next`, `missingEvidence`), so the existing scoped PR-update
// route (automated-recovery -> safety-stop-repair) hands it to the builder.
// This module grants no edit, lease or merge authority and widens no scope: a
// closer still never edits a protected path outside the PR's diff.

const MAX_CHECKS = 8;
const MAX_PATHS = 16;
const CHECK_LIMIT = 120;
const PATH_LIMIT = 200;
const SUMMARY_LIMIT = 400;

// The closer supplies a paraphrase. Whatever else arrives is reduced to one
// bounded line with links and token-like runs removed, so raw transport or
// log output cannot ride into the durable record or the builder's brief.
function boundedLine(value, limit) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\bhttps?:\/\/\S+/giu, '[link]')
    .replace(/[A-Za-z0-9+/_=-]{32,}/gu, '[redacted]')
    .replace(/\s+/gu, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function repoRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > PATH_LIMIT || /[\p{Cc}\p{Cf}\\]/u.test(value)) return null;
  if (value.startsWith('/') || value.split('/').some(part => part === '..' || part === '')) return null;
  return value;
}

/**
 * Normalize the closer's account of the stop. Unknown or malformed entries are
 * dropped; an absent or unusable account yields null.
 */
export function builderHandoffEvidence(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const failedChecks = (Array.isArray(details.failedChecks) ? details.failedChecks : [])
    .map(name => boundedLine(name, CHECK_LIMIT)).filter(Boolean).slice(0, MAX_CHECKS);
  const protectedPaths = (Array.isArray(details.protectedPaths) ? details.protectedPaths : [])
    .map(repoRelativePath).filter(Boolean).slice(0, MAX_PATHS);
  const closerSummary = boundedLine(details.summary, SUMMARY_LIMIT);
  if (!failedChecks.length && !protectedPaths.length && !closerSummary) return null;
  return { failedChecks, protectedPaths, closerSummary };
}

const list = items => items.map(item => `"${item}"`).join(', ');

/** The refusal's `next` text and `missingEvidence` for a builder-owned stop. */
export function builderOwnedStopRecord(evidence) {
  const checks = evidence?.failedChecks?.length ? `required check(s) ${list(evidence.failedChecks)} are red`
    : 'required checks are red';
  const paths = evidence?.protectedPaths?.length ? `protected path(s) ${list(evidence.protectedPaths)}`
    : 'a protected path';
  const next = `Update this PR's own change set: ${checks}, and the repair lies in ${paths} outside the PR diff, `
    + 'which a closer may never edit. As the PR builder, change what the PR needs in its own change set, '
    + 'push the update and let the PR return to normal review.'
    + (evidence?.closerSummary ? ` Closer summary: ${evidence.closerSummary}` : '');
  if (!evidence) return { next };
  return { next, missingEvidence: { summary: `${checks[0].toUpperCase()}${checks.slice(1)}; repair lies in ${paths}.`,
    ...(evidence.failedChecks.length && { failedChecks: evidence.failedChecks }),
    ...(evidence.protectedPaths.length && { protectedPaths: evidence.protectedPaths }),
    ...(evidence.closerSummary && { closerSummary: evidence.closerSummary }) } };
}
