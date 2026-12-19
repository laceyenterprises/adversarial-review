// CLOSERPROTECTED-01: the durable evidence and notice for a closer stop that the
// PR's builder, not another closer, must resolve. The notice rides the existing
// refusal record (`next`, `missingEvidence`), so the existing scoped PR-update
// route (automated-recovery -> safety-stop-repair) hands it to the builder.
// This module grants no edit, lease or merge authority and widens no scope: a
// closer still never edits a protected path outside the PR's diff.

import { DOC_CURRENCY_OWED, PROTECTED_PATH_REPAIR } from './hammer-stop-origin.mjs';

const MAX_CHECKS = 8;
const MAX_PATHS = 16;
const CHECK_LIMIT = 120;
const PATH_LIMIT = 200;
const SUMMARY_LIMIT = 400;

function redactHandoffSecrets(value) {
  return value
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{8,})/gu, '[redacted]')
    .replace(/\b(?:authorization\s*:\s*(?:basic|token)|bearer)\s+[^\s'"]+/giu, '[redacted]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,}]+)/giu, '[redacted]')
    // Reserve the fallback for opaque runs such as hex or mixed Base64-like
    // values. Length alone is common in check names and file names.
    .replace(/[A-Za-z0-9+]{32,}={0,2}/gu, run => {
      const opaque = /^[a-f0-9]+$/iu.test(run) || /^(.)\1+$/u.test(run) || /[+=]/u.test(run)
        || (/[A-Z]/u.test(run) && /[a-z]/u.test(run) && /\d/u.test(run));
      return opaque ? '[redacted]' : run;
    });
}

// The closer supplies a paraphrase. Redact before truncating so the length
// limit cannot cut a credential in half and leave part of it visible.
function boundedLine(value, limit) {
  if (typeof value !== 'string') return '';
  const text = redactHandoffSecrets(value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\bhttps?:\/\/\S+/giu, '[link]'))
    .replace(/\s+/gu, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function repoRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > PATH_LIMIT || /[^A-Za-z0-9._/-]/u.test(value)) return null;
  if (value.split('/').some(part => !part || part === '.' || part === '..')) return null;
  if (redactHandoffSecrets(value) !== value) return null;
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
export function builderOwnedStopRecord(reason, evidence) {
  if (reason === DOC_CURRENCY_OWED) {
    const next = 'Update this PR\'s own change set: canonical documentation that mandate 2c requires lies outside the closer\'s '
      + 'file scope or cannot be changed safely by a closer. As the PR builder, make the documentation update in the PR\'s '
      + 'own change set, push it and let the PR return to normal review.'
      + (evidence?.closerSummary ? ` Closer summary: ${evidence.closerSummary}` : '');
    return evidence?.closerSummary ? { next, missingEvidence: { summary: 'Canonical documentation update owed.',
      closerSummary: evidence.closerSummary } } : { next };
  }
  const checks = evidence?.failedChecks?.length ? `required check(s) ${list(evidence.failedChecks)} are red`
    : reason === PROTECTED_PATH_REPAIR ? '' : 'required checks are red';
  const paths = evidence?.protectedPaths?.length ? `protected path(s) ${list(evidence.protectedPaths)}`
    : 'a protected path';
  const protectedRepair = Boolean(evidence?.protectedPaths?.length) || reason === PROTECTED_PATH_REPAIR;
  const repair = `the repair lies in ${paths}`;
  const cause = protectedRepair ? `${checks ? `${checks}, and ` : ''}${repair} outside the PR diff, which a closer may never edit`
    : `${checks} and the closer cannot repair them`;
  const summary = [checks, protectedRepair ? repair : ''].filter(Boolean).join('; ');
  const next = `Update this PR's own change set: ${cause}. As the PR builder, change what the PR needs in its own change set, `
    + 'push the update and let the PR return to normal review.'
    + (evidence?.closerSummary ? ` Closer summary: ${evidence.closerSummary}` : '');
  if (!evidence) return { next };
  return { next, missingEvidence: { summary: `${summary[0].toUpperCase()}${summary.slice(1)}.`,
    ...(evidence.failedChecks?.length && { failedChecks: evidence.failedChecks }),
    ...(evidence.protectedPaths?.length && { protectedPaths: evidence.protectedPaths }),
    ...(evidence.closerSummary && { closerSummary: evidence.closerSummary }) } };
}
