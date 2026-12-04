import { readPrimaryReversalReview, verifyPrimaryReversalReview } from './primary-reversal-review.mjs';
import { followUpJobFileFilter } from '../follow-up-job-names.mjs';
import { findingLocations } from '../kernel/finding-lines.mjs';
import { checkReversalFinding } from './reversal-finding.mjs';
import { readCompletedRemediationRounds, exactHammerValidation } from './hammer-head-validation.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { storedPrimaryChange, primaryChangeStoreOwned, verifiedReversalRecord } from './primary-change-store.mjs';
import { createHistoryReader } from './history-reader.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { HISTORY_CONTEXT_TIMEOUT_MS, historyReadFailureReason, historyReadTimeoutEvidence, withHistoryReadBudget } from './history-read-policy.mjs';
import { fetchCiCost, checkCiCost } from './ci-cost.mjs';
import { fetchGuardReversals, verifiedGuardReversals } from './guard-reversal.mjs';
import { amaAllAuthoritativeReviewerLogins, amaReviewerFamilyForLogin, isCurrentAuthoritativeFamilyReview } from './reviewer-authority.mjs';
import { isTransientGhError } from '../gh-cli.mjs';
import { isGitHubRateLimitError } from '../rate-limit-throttle.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from '../kernel/review-findings.mjs';
import { normalizeEffectiveReviewVerdict } from '../kernel/verdict.mjs';
import { hamCommitIdentityMatches, isHamWorkerTicket, parseCommitTrailers, parseCommitTrailerValues } from './ham-provenance.mjs';
import { isRemediationCommit, readLaneReversalOwners, laneReversalOwner,
  laneReversalIdentityMatches, laneReversalIdentityFailureDetail, readLaneReversalIdentity } from './lane-reversal.mjs';
import { proveSourceRemediationParent } from './source-remediation-parent.mjs';
import { provePrimaryChangeLaunchRebase } from './primary-change-launch-rebase.mjs';
import { proveDerivedArtifacts, proveGeneratedBlocks } from './derived-artifacts.mjs';
import { proveLegacyGeneratedPreservation, verifiedLegacyGeneratedPreservation } from './legacy-generated-preservation.mjs';
import { proveMigrationRenumbers, verifiedMigrationRenumbers } from './migration-renumber.mjs';
import { CATALOG_PATH, CATALOG_REPO, proveCatalogFieldMove } from './catalog-field-move.mjs';
import { proveCatalogProjection, verifiedCatalogProjection } from './catalog-projection-preservation.mjs';
import { classifyOccurrence, deadCodeLanguage, dynamicHazard, parseDeadCodeDeclaration, symbolOccurrences } from './dead-code-symbols.mjs';
// HAMINTENT-01: trusted GitHub history, never the hammer's claimed intent.
const SHA = /^[0-9a-f]{40}$/i;
const isHammer = (commit) => /^hammer(?:-corp|-claude)?$/i.test(
  parseCommitTrailers(commit?.commit?.message || '')['worker-class'] || '');
// REVERSALPROV-01: a linked HAM author may survive a pipeline rebase, but
// clearing the committer is only a shape check, never authorization by itself.
// Keep duplicate identity claims and unsigned web-flow commits fail-closed.
const isRecommittedHammer = commit => Boolean(commit?.author?.login && commit?.committer?.login)
  && commit.committer.login.trim().toLowerCase() !== 'web-flow'
  && !hamCommitIdentityMatches(commit)
  && hamCommitIdentityMatches({ ...commit, committer: null });

function reversalCommitIdentityMatches(authorization, cache) {
  if (cache?.has(authorization)) return cache.get(authorization);
  const { commit, rebased, originalAuthorization } = authorization;
  if (hamCommitIdentityMatches(commit)) return true;
  if (!rebased || !isRecommittedHammer(commit)) return false;
  if (commit.reversalAppAttested === true) return true;
  const original = originalAuthorization?.commit;
  const matches = Boolean(original && isHammer(original) && hamCommitIdentityMatches(original)
    && reversalTrailerIdentity(original) === reversalTrailerIdentity(commit)
    && reversalCommitPatchIdentity(original.files) === reversalCommitPatchIdentity(commit.files));
  cache?.set(authorization, matches);
  return matches;
}

function reversalTrailerIdentity(commit) {
  return JSON.stringify(Object.entries(parseCommitTrailerValues(commit?.commit?.message || ''))
    .map(([key, values]) => [key, [...values].sort()]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
const isHammerCommit = (commit, loginProvenance = false) => {
  const trailers = parseCommitTrailers(commit?.commit?.message || '');
  // A comment-author login alone cannot distinguish a builder from a hammer.
  // Reversal authorization still requires the stricter worker-class provenance.
  if (trailers['worker-class'] && !isHammer(commit)) return false;
  return isHammer(commit) || (loginProvenance && hamCommitIdentityMatches(commit))
    || trailers['closed-by'] === 'hammer (adversarial-pipe-mode)';
};

export function primaryChangeRoot({ rootDir, env = process.env } = {}) {
  return resolve(rootDir || env.HAM_ROOT_DIR || fileURLToPath(new URL('../../', import.meta.url)));
}

// Trusted dispatcher records establish the pre-push boundary, never commit trailers.
export function readPrimaryChangeLaunchHead(rootDir, repo, prNumber) {
  const directory = join(rootDir, 'data', 'follow-up-jobs', 'ama-closer-dispatches');
  let names;
  try { names = readdirSync(directory); } catch (error) {
    if (error.code === 'ENOENT') return null;
    error.primaryChangeReadFailed = true;
    throw error;
  }
  const matches = followUpJobFileFilter({ rootDir, repo, prNumber });
  const records = [];
  for (const name of names.filter(matches)) {
    let text;
    try { text = readFileSync(join(directory, name), 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') continue; // Atomic replacement raced the listing.
      error.primaryChangeReadFailed = true;
      throw error;
    }
    let record;
    try { record = JSON.parse(text); } catch { continue; }
    if (record?.repo === repo && Number(record.prNumber) === Number(prNumber)
      && /^hammer(?:-corp|-claude)?$/.test(record.workerClass || '')
      && record.dispatchedAt && SHA.test(record.targetRemediationSha || '')) records.push(record);
  }
  records.sort((a, b) => String(a.dispatchedAt).localeCompare(String(b.dispatchedAt)));
  return records[0]?.targetRemediationSha || null;
}

// Test fixtures are covered by their enclosing test directory. Root fixtures
// and production files merely containing 'test' remain intent-carrying.
export function isTestPath(path) {
  return /(?:^|\/)(?:test|tests|__tests__)(?:\/|$)/.test(path)
    || /\.test\.(?:mjs|js)$/.test(path);
}

function evidencePaths(primary, files) {
  return new Set([...primary.keys(), ...(files || [])
    .filter((file) => isTestPath(file.filename)).map((file) => file.filename)]);
}

function projectedPatchScope(primaryFiles) {
  const paths = new Set(primaryFiles.flatMap(file => [file.filename, file.previous_filename]));
  return path => paths.has(path) || isTestPath(path);
}

// A missing compare entry proves absence only for an added primary file. For
// a modified or renamed file it means restoration to the base, unless a
// removal/rename explicitly proves that the base name is gone.
function primaryPathAbsent(file, finalFiles) {
  if (!['added', 'modified', 'renamed'].includes(file.status)) return false;
  const old = finalFiles.find(entry => entry.filename === file.filename);
  if (old && old.status !== 'removed') return false;
  if (file.status === 'renamed') return !!file.previous_filename && finalFiles.some(entry =>
    entry.status === 'removed' && entry.filename === file.previous_filename
    || entry.status === 'renamed' && entry.previous_filename === file.previous_filename);
  if (!old && file.status !== 'added' && !finalFiles.some(entry =>
    entry.status === 'renamed' && entry.previous_filename === file.filename)) return false;
  return true;
}

function renameDestinations(file, finalFiles) {
  if (!primaryPathAbsent(file, finalFiles) || !SHA.test(file.sha || '')) return [];
  return finalFiles.filter(entry => entry.filename !== file.filename && entry.sha === file.sha
    && (!isTestPath(entry.filename) || isTestPath(file.filename))
    && ['added', 'renamed'].includes(entry.status));
}

function commitRenamesBlob(commit, source, destination, blob) {
  if (!Array.isArray(commit.files) || (commit.files.length >= 300 && commit.filesComplete !== true)) return false;
  const introduced = commit.files.find(file => file.filename === destination && file.sha === blob);
  if (introduced?.status === 'renamed') {
    return introduced.previous_filename === source && introduced.additions === 0 && introduced.deletions === 0;
  }
  return introduced?.status === 'added' && commit.files.some(file =>
    file.filename === source && file.status === 'removed' && file.sha === blob);
}

function identicalHammerRename(evidence, file) {
  if (!evidence.renameProofs?.length) return false;
  const destinations = renameDestinations(file, evidence.finalFiles);
  return (evidence.renameProofs || []).some(({ source, destination, commit, baseParentProof }) => {
    const range = evidence.diagnosticCommitRange || [];
    const index = range.findIndex(entry => entry.sha === commit?.sha);
    const parent = commit?.parents?.[0]?.sha;
    return source === file.filename && destinations.some(entry => entry.filename === destination)
      && SHA.test(commit?.sha || '') && isHammerCommit(commit, true) && hamCommitIdentityMatches(commit)
      && [1, 2].includes(commit.parents?.length) && SHA.test(parent || '') && index >= 0
      && (parent === evidence.primaryHead || range.slice(0, index).some(entry => entry.sha === parent))
      && (commit.parents.length === 1 || baseParentProof?.parentSha === commit.parents[1].sha
        && SHA.test(commit.parents[1].sha || '') && SHA.test(baseParentProof.baseSha || '')
        && ['ahead', 'identical'].includes(baseParentProof.status))
      && commitRenamesBlob(commit, source, destination, file.sha);
  });
}

function testRegionsChanged(primary, final) {
  return [...new Set([...primary.keys(), ...final.keys()])]
    .filter((path) => isTestPath(path)
      && (!primary.has(path) || isTestPath(primary.get(path).filename))
      && (!final.has(path) || isTestPath(final.get(path).filename)))
    .map((path) => ({ path, primaryRegions: (primary.get(path)?.regions || []).map(({ start, end }) => ({ start, end })),
      finalRegions: (final.get(path)?.regions || []).map(({ start, end }) => ({ start, end })) }));
}

// Compare changed regions in merge-base coordinates, rather than requiring the
// author's added text to survive verbatim. Repairs may replace that text; a
// region which disappears from the final diff has returned to the base.
function changes(files, paths = null, aliases = new Map(), { collectHeadLines = false } = {}) {
  if (!Array.isArray(files)) throw new Error('missing or capped file list');
  const result = new Map();
  for (const file of files) {
    const original = file.previous_filename || file.filename;
    const path = aliases.get(original) || original;
    if (paths && !paths.has(path) && !paths.has(file.filename)) continue;
    if (!file.filename) throw new Error('missing filename');
    if (typeof file.patch !== 'string') {
      // Identical trusted blobs also prove preservation when GitHub omits patches.
      if (SHA.test(file.sha || '') && ['added', 'modified', 'removed', 'renamed'].includes(file.status)) {
        result.set(path, { filename: file.filename, renamed: file.status === 'renamed',
          opaque: true, sha: file.sha, status: file.status, regions: [], removed: new Map() });
        continue;
      }
      if (file.status !== 'renamed' || file.additions !== 0 || file.deletions !== 0) {
        throw new Error('unsupported or missing patch');
      }
    }
    const regions = [];
    const removed = new Map();
    const emptyContext = new Set();
    const headLines = collectHeadLines ? new Map() : null;
    const contextPositions = collectHeadLines ? new Map() : null;
    let additions = 0;
    let deletions = 0;
    let oldLine = null;
    let newLine = null;
    let baseHunk;
    let addedSlot = 0;
    let region = null;
    for (const line of (file.patch || '').split('\n')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]);
        // A zero-context insertion names the preceding base line.
        if (hunk[2] === '0') oldLine += 1;
        if (collectHeadLines) baseHunk = { start: oldLine, end: oldLine + Number(hunk[2] ?? 1) };
        newLine = Number(hunk[3]);
        region = null;
        continue;
      }
      if (line.startsWith('+') || line.startsWith('-')) {
        if (oldLine === null) throw new Error('missing hunk header');
        if (!region) {
          region = { start: oldLine, end: oldLine, removed: new Map(), removedLines: [], addedLines: [] };
          if (collectHeadLines) region.baseHunk = baseHunk;
          regions.push(region);
          addedSlot = 0;
        }
        if (line.startsWith('+')) {
          additions += 1;
          region.addedLines.push(line.slice(1));
          if (headLines) {
            const raw = line.slice(1);
            const text = normalizeMoveLine(raw);
            const run = regions.length - 1;
            headLines.set(newLine, { raw, text, run, ...(text && { slot: `${run}:${addedSlot++}` }) });
            newLine += 1;
          }
        } else {
          const normalized = line.slice(1).trim().replace(/\s+/g, ' ');
          removed.set(normalized, (removed.get(normalized) || 0) + 1);
          region.removedLines.push({ text: normalized, content: line.slice(1), position: oldLine });
          region.removed.set(normalized, (region.removed.get(normalized) || 0) + 1);
          deletions += 1;
          oldLine += 1;
          region.end = oldLine;
        }
      } else if (line.startsWith(' ')) {
        if (line === ' ') emptyContext.add(oldLine);
        if (headLines && newLine !== null) {
          const raw = line.slice(1);
          if (!headLines.has(newLine)) headLines.set(newLine, { raw, text: normalizeMoveLine(raw) });
          contextPositions.set(oldLine, newLine);
          newLine += 1;
        }
        oldLine += 1;
        region = null;
      }
    }
    if (additions !== file.additions || deletions !== file.deletions) throw new Error('truncated patch');
    result.set(path, { filename: file.filename, sha: file.sha, status: file.status,
      renamed: file.status === 'renamed', regions, removed, emptyContext, headLines, contextPositions });
  }
  return result;
}

// Normalize preservation comparisons only. Authorization and rebase proofs
// continue to use the original patch, including whitespace and multiplicity.
// The final side keeps mixed-region blank units: they only add coverage.
function preservationChanges(files, paths = null, aliases = new Map(), { ignoreBlankRemovals = true } = {}) {
  const result = changes(files, paths, aliases);
  for (const change of result.values()) {
    if (change.opaque) continue;
    change.removed = new Map();
    change.whitespaceOnlyUnitsIgnored = 0;
    for (const region of change.regions) {
      const units = regionUnits(region);
      const whitespaceOnly = [...region.addedLines, ...region.removedLines.map(line => line.content)]
        .every(line => line.trim() === '');
      const trailingOnly = region.removedLines.length === region.addedLines.length
        && region.removedLines.every((line, index) => line.content.trimEnd() === region.addedLines[index].trimEnd());
      const trailingPositions = new Set(region.removedLines.filter((line, index) =>
        region.removedLines.length === region.addedLines.length
        && line.content !== region.addedLines[index]
        && line.content.trimEnd() === region.addedLines[index].trimEnd()).map(line => line.position));
      // BLANKLINEREVERT-01: a removed blank line is layout, never a protected
      // unit, even beside content: a formatter may restore it. Content
      // removals keep their own units. If only layout units were removed,
      // retain protection for the content added over the remaining blank span.
      const blankRemovalsOnly = ignoreBlankRemovals || region.addedLines.every(line => line.trim() === '');
      const blankPositions = new Set(region.removedLines.filter(line => !line.text).map(line => line.position));
      const kept = whitespaceOnly || trailingOnly ? []
        : units.filter(unit => !trailingPositions.has(unit.start)
          && (!blankRemovalsOnly || !blankPositions.has(unit.start)));
      const blankReplacement = ignoreBlankRemovals && !whitespaceOnly && !trailingOnly && kept.length === 0;
      const contentUnits = units.filter(unit => !trailingPositions.has(unit.start));
      const preservationSpan = blankReplacement
        ? { start: contentUnits[0].start, end: contentUnits.at(-1).end } : null;
      // Coverage may span restored blanks, but reversal citations must still
      // authorize each original base-line unit independently.
      region.preservationUnits = blankReplacement
        ? contentUnits.map(unit => ({ ...unit, preservationSpan })) : kept;
      change.whitespaceOnlyUnitsIgnored += units.length - kept.length;
      region.removedLines = whitespaceOnly || trailingOnly ? []
        : region.removedLines.filter(line => line.text && !trailingPositions.has(line.position));
      for (const { text } of region.removedLines) change.removed.set(text, (change.removed.get(text) || 0) + 1);
    }
  }
  return result;
}

// Patch segments are maximal -/+ runs in base (old) and head (next) lines.
// Each keeps its patch lines so a rebase can match the same protected change.
function patchSegments(files, path, cache) {
  if (!cache.has(files)) cache.set(files, { changes: changes(files), paths: new Map() });
  const parsed = cache.get(files);
  // Completeness is checked once per comparison in this evaluation.

  const file = files.find((entry) => (entry.previous_filename || entry.filename) === path);
  if (!file) return { file: null, segments: [] };
  if (typeof file.patch !== 'string') throw new Error('opaque authorization');
  let segments = parsed.paths.get(path);
  if (!segments) {
    segments = [];
    let old = 0;
    let next = 0;
    let segment = null;
    for (const line of file.patch.split('\n')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        old = Number(hunk[1]) + (hunk[2] === '0' ? 1 : 0);
        next = Number(hunk[3]) + (hunk[4] === '0' ? 1 : 0);
        segment = null;
      } else if (line.startsWith('-') || line.startsWith('+')) {
        if (!segment) { segment = { old, next, oldEnd: old, nextEnd: next, lines: [] }; segments.push(segment); }
        if (line.startsWith('-')) old += 1;
        else next += 1;
        segment.oldEnd = old;
        segment.nextEnd = next;
        segment.lines.push(line);
      } else if (line.startsWith(' ')) { old += 1; next += 1; segment = null; }
    }
    parsed.paths.set(path, segments);
  }
  return { file, segments };
}

function insertionContentSpan(insertion) {
  const hasContent = line => line.slice(1).trim() !== '';
  const first = insertion?.lines.findIndex(hasContent) ?? -1;
  if (first < 0) return null;
  return { start: insertion.next + first, end: insertion.next + insertion.lines.findLastIndex(hasContent) };
}

// Project a base-coordinate region into a reviewed/parent head. Missing or
// truncated diffs cannot authorize anything. Findings use inclusive head lines.
function projectRegion(files, path, region, cache, { ignoreInsertionPadding = false } = {}) {
  const { file, segments } = patchSegments(files, path, cache);
  if (!file) return { ...region, filename: path };
  if (ignoreInsertionPadding && region.start === region.end) {
    const insertion = segments.find(segment => segment.old === region.start && segment.oldEnd === region.end);
    // The parent-state patch proof still uses the full insertion, including
    // its blanks.
    const span = insertionContentSpan(insertion);
    if (span) return { filename: file.filename, ...span };
  }
  const project = (line, end) => {
    let offset = 0;
    for (const segment of segments) {
      if (line < segment.old) break;
      if (line < segment.oldEnd || segment.old === segment.oldEnd && line === segment.old) {
        // Equal-length replacements have a positional line mapping. Unequal
        // replacements remain ambiguous: each base line maps to the full span,
        // which must be cited in full before any of it can be waived.
        if (segment.oldEnd - segment.old === segment.nextEnd - segment.next) {
          return segment.next + line - segment.old;
        }
        return end ? Math.max(segment.next, segment.nextEnd - 1) : segment.next;
      }
      offset = segment.nextEnd - segment.oldEnd;
    }
    return line + offset;
  };
  return { start: project(region.start, false), end: project(Math.max(region.start, region.end - 1), true), filename: file.filename };
}

// REVERSALPROV-02: context, hunk boundaries and offsets are not authority.
// Match the protected changed content, retaining multiplicity and uniqueness.
function lineMultiset(lines) {
  const counts = new Map();
  for (const line of lines) counts.set(line, (counts.get(line) || 0) + 1);
  return counts;
}

function contentIdentity(lines) {
  return JSON.stringify([...lineMultiset(lines)].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function segmentContentIdentity(segment) {
  return segment.changedIdentity ??= contentIdentity(segment.lines);
}

function protectedSegment(files, path, region, cache) {
  return patchSegments(files, path, cache).segments.find(entry =>
    region.start === region.end ? entry.old === region.start && entry.oldEnd === region.end
      : entry.old <= region.start && region.end <= entry.oldEnd && entry.old < entry.oldEnd);
}

function rebasedRegion(parentFiles, reviewedFiles, path, region, cache) {
  // REVAUTHVERIFY-01: the parent and primary use the same merge-base lines.
  // Select the protected lines there, then match their *parent-state* segment
  // to the reviewed patch. Earlier HAM repairs need not retain author text.
  const parentSegments = patchSegments(parentFiles, path, cache).segments;
  const segment = protectedSegment(parentFiles, path, region, cache);
  if (!segment) throw new Error('region-moved');
  const removed = entry => entry.removals ??= entry.lines.filter(line => line.startsWith('-'));
  const sameContent = entry => segmentContentIdentity(entry) === segmentContentIdentity(segment);
  const matches = patchSegments(reviewedFiles, path, cache).segments.filter(sameContent);
  if (!matches.length) throw new Error('content-changed-by-author');
  const candidates = Math.max(matches.length, parentSegments.filter(sameContent).length);
  if (candidates > 1) throw new Error(`ambiguous:${candidates}`);
  if (region.start === region.end) return { start: matches[0].old, end: matches[0].old };
  // Map each removed occurrence, even when equal-content lines were reordered.
  segment.rebasedPositions ??= new Map();
  if (!segment.rebasedPositions.has(matches[0])) {
    const targets = new Map();
    removed(matches[0]).forEach((line, index) => {
      if (!targets.has(line)) targets.set(line, []);
      targets.get(line).push(matches[0].old + index);
    });
    const occurrences = new Map();
    segment.rebasedPositions.set(matches[0], removed(segment).map(line => {
      const occurrence = occurrences.get(line) || 0;
      occurrences.set(line, occurrence + 1);
      return targets.get(line)[occurrence];
    }));
  }
  const positions = segment.rebasedPositions.get(matches[0])
    .slice(region.start - segment.old, region.end - segment.old);
  return { start: Math.min(...positions), end: Math.max(...positions) + 1 };
}

function projectRebasedRegion(parentFiles, reviewedFiles, path, region, cache) {
  return projectRegion(reviewedFiles, path, rebasedRegion(parentFiles, reviewedFiles, path, region, cache), cache);
}

// A final insertion beside or between restored blank lines still carries the
// content that replaced them. Other units need an overlapping final change.
function unitCovered(unit, other) {
  const { start, end } = unit.preservationSpan || unit;
  if (start === end) return other.start <= start && other.end >= start;
  return (other.start < end && other.end > start) || (unit.preservationSpan
    && other.start === other.end && other.start >= start && other.start <= end);
}

// Git can anchor a pure insertion on the other side of an empty base line
// after one empty line is added to the output. Match the exact inserted lines
// after transferring that empty line to the opposite edge of the patch run.
// Keep this alignment local to preservation; citations use the raw anchors.
function shiftedInsertionRegion(region, primary, final) {
  if (region.start !== region.end || !final) return undefined;
  return final.regions.find(other => {
    if (other.start !== other.end || Math.abs(other.start - region.start) !== 1
      || other.addedLines.length !== region.addedLines.length + 1) return false;
    const between = Math.min(other.start, region.start);
    if (!primary.emptyContext.has(between) || !final.emptyContext.has(between)) return false;
    // Do not share this candidate with another protected unit (including a
    // blank replacement's span), or a neighboring insertion that could shift.
    if (primary.regions.some(entry => entry !== region && regionUnits(entry).some(unit =>
      unitCovered(unit, other) || (entry.start === entry.end && Math.abs(entry.start - other.start) <= 1)))) return false;
    return other.start > region.start
      ? other.addedLines.at(-1) === '' && isDeepStrictEqual(region.addedLines, other.addedLines.slice(0, -1))
      : other.addedLines[0] === '' && isDeepStrictEqual(region.addedLines, other.addedLines.slice(1));
  });
}

function regionUnits(region) {
  if (region.preservationUnits) return region.preservationUnits;
  return region.start === region.end ? [{ start: region.start, end: region.end }]
    : Array.from({ length: region.end - region.start }, (_, index) => ({
      start: region.start + index, end: region.start + index + 1,
    }));
}

function reversalCitations(message) {
  return (parseCommitTrailerValues(message)['reversal-authorized-by'] || [])
    .map((value) => /^(\S+) finding=([1-9]\d*)(?: kind=(blocking|non-blocking))?$/.exec(value))
    .filter(Boolean);
}

// Review order is GitHub evidence; author and committer dates are worker input.
function firstSupersedingReview(review, reviews) {
  const family = amaReviewerFamilyForLogin(review?.user?.login);
  const index = reviews.indexOf(review);
  if (!family || index < 0) throw new Error('unknown review family');
  return reviews.slice(index + 1).find((entry) => {
    const other = amaReviewerFamilyForLogin(entry.user?.login);
    return other && ['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'APPROVED'].includes(entry.state)
      && (other === family || entry.commit_id !== review.commit_id);
  });
}

function reversalAuthorized(evidence, path, region, cache, strictNonBlockingRemediation, restoringDeletion = false, renameUnit = null) {
  return (evidence.reversalAuthorizations || []).some((authorization) => {
    let citation;
    const reject = (reason) => {
      if (!cache.has('rejectedReversals')) cache.set('rejectedReversals', new Map());
      // REVERSALRENAME-01: a refusal before a citation is chosen names every
      // citation on the commit rather than recording nothing.
      for (const cite of citation ? [citation] : reversalCitations(authorization.commit?.commit?.message || '')) {
        const entry = { commit: authorization.commit.sha, review: cite[1], finding: Number(cite[2]),
          kind: cite[3] || 'blocking', reason };
        cache.get('rejectedReversals').set(JSON.stringify(entry), entry);
      }
      return false;
    };
    try {
      const { commit, review, reviewedFiles, parentFiles, rebased } = authorization;
      if (authorization.completeFileLists !== true && [reviewedFiles, parentFiles, commit?.files]
        .some(files => files?.length >= 300)) return reject('capped-file-list');
      if (!cache.has(review)) cache.set(review, {
        verdict: normalizeEffectiveReviewVerdict(review.body),
        findings: { blocking: parseBlockingFindingsSection(review.body),
          'non-blocking': parseNonBlockingFindingsSection(review.body) },
      });
      const parsedReview = cache.get(review);
      const lane = !isHammer(commit) && laneReversalIdentityMatches(authorization);
      if ((!lane && (!isHammer(commit) || !reversalCommitIdentityMatches(authorization, cache)
        || (rebased && !commit.author?.login && commit.reversalAppAttested !== true))) || !SHA.test(commit.sha || '') || !SHA.test(review.commit_id || '')
        || !['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'APPROVED'].includes(review.state)
        || !['request-changes', 'approved', 'comment-only'].includes(parsedReview.verdict)
        || !amaAllAuthoritativeReviewerLogins().includes(String(review.user?.login || '').replace(/\[bot\]$/, ''))) {
        return reject('citation-provenance-or-reviewer-not-authoritative');
      }
      if (!cache.has(commit)) cache.set(commit, {
        trailers: parseCommitTrailers(commit.commit.message), citations: reversalCitations(commit.commit.message),
      });
      const { trailers, citations } = cache.get(commit);
      if ((!lane && !isHamWorkerTicket(trailers['worker-ticket'])) || trailers['reviewed-head'] !== review.commit_id) {
        return reject('worker-ticket-or-reviewed-head-mismatch');
      }
      return citations.some((cite) => {
        if (lane && !cite[3]) return false;
        if (![review.node_id, review.html_url].filter(Boolean).includes(cite[1])) return false;
        citation = cite;
        if (authorization.verifiedRegions && (!Array.isArray(authorization.verifiedRegions)
          || !authorization.verifiedRegions.length || !authorization.originalAuthorization
          || verifiedReversalIdentity(commit, cite[1])
            !== verifiedReversalIdentity(authorization.originalAuthorization.commit, cite[1]))) {
          return reject('verified-reversal-patch-differs');
        }
        // Unqualified legacy citations retain their blocking-section meaning.
        const kind = cite[3] || 'blocking';
        const admissible = checkReversalFinding(parsedReview, kind, Number(cite[2]), strictNonBlockingRemediation);
        if (!admissible.ok) return reject(admissible.reason);
        const { locations } = admissible;
        if (renameUnit) {
          // This narrow structural proof uses exact, direct-parent coordinates.
          // Rebase/previously verified line waivers do not authorize a move.
          if (rebased || authorization.originalAuthorization || authorization.verifiedRegions
            || review.commit_id !== evidence.primaryHead || commit.parents?.length !== 1
            || commit.parents[0].sha !== evidence.primaryHead
            || authorization.mergeBase !== evidence.mergeBase
            || !evidence.diagnosticCommitRange?.some(entry => entry.sha === commit.sha)) return false;
          const source = evidence.primaryFiles.find(file => file.filename === path);
          if (![reviewedFiles, parentFiles].every(files => files?.some(file =>
            isDeepStrictEqual(file, source)))) return false;
          const moved = commit.files?.find(file => file.filename === renameUnit.destination);
          if (!isDeepStrictEqual(moved, renameUnit.file)) return false;
          const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const request = new RegExp(`\\b[Rr][Ee][Nn][Aa][Mm][Ee]\\s+(?:\`${escape(path)}\`|${escape(path)}(?=\\s))\\s+[Tt][Oo]\\s+(?:\`${escape(moved.filename)}\`|${escape(moved.filename)}(?=[\\s;,]|$|\\.(?:\\s|$)))`);
          if (!request.test(admissible.finding.recommendedFix || '')
            || !locations.some(location => location.path === path && location.ranges.some(cited =>
              cited.start <= renameUnit.start && cited.end >= renameUnit.end))) {
            return reject('not-covered-by-cited-finding');
          }
          if (!cache.has('verifiedReversals')) cache.set('verifiedReversals', new Set());
          cache.get('verifiedReversals').add(`${commit.sha}:${cite[1]}:${cite[2]}:${kind}`);
          return true;
        }
        // A path-scoped move recommendation cannot also waive deletion of
        // its source after its structural proof fails. Legacy unqualified
        // whole-file findings retain their existing deletion authority.
        const pathScopedMove = /`[^`\n]+`|(?:[\w.-]+\/)+[\w.-]+|\b[\w-]+\.[\w-]+\b/.test(
          admissible.finding.recommendedFix || '');
        if (pathScopedMove && commit.files?.some(file =>
          file.status === 'renamed' && file.previous_filename === path)) {
          return reject('rename-structural-proof-required');
        }
        // REVERSALPARENT-01: an immutable original reversal pins its actual
        // parent, including repairs between the review and that parent. Map
        // to that state first; recursion below checks the original finding.
        const originalParentProof = rebased && authorization.originalAuthorization;
        if (originalParentProof && (originalParentProof.review?.node_id !== review.node_id
          || reversalTrailerIdentity(originalParentProof.commit) !== reversalTrailerIdentity(commit))) {
          return reject('original-authorization-identity-differs');
        }
        const reviewed = authorization.verifiedRegions || originalParentProof ? null : rebased === true
          ? projectRebasedRegion(parentFiles, reviewedFiles, path, region, cache)
          : projectRegion(reviewedFiles, path, region, cache, { ignoreInsertionPadding: !lane });
        if (rebased && !authorization.verifiedRegions) {
          const expectedParent = originalParentProof ? originalParentProof.parentFiles : reviewedFiles;
          const observedParent = authorization.sourceRemediationPaths && !originalParentProof
            ? parentFiles.filter(file => !authorization.sourceRemediationPaths.includes(file.filename)) : parentFiles;
          if (reversalPatchIdentity(expectedParent, cache) !== reversalPatchIdentity(observedParent, cache)) return reject('reviewed-parent-patch-differs');
        }
        // Direct ancestry already establishes shared base coordinates. Earlier
        // HAM repairs may change the segment; whole-segment equality cannot
        // attribute those changes to the author. Retain finding coverage and
        // the authorizing HAM patch's parent-state content proof below.
        if (reviewed && !locations.some(location => location.path === reviewed.filename
          && location.ranges.some(cited => cited.start <= reviewed.start && cited.end >= reviewed.end))) {
          return reject('not-covered-by-cited-finding');
        }
        if (authorization.originalAuthorization) {
          // Evaluate the same unit against the immutable original HAM patch,
          // in the reviewed merge-base coordinates, with the ordinary guards.
          const originalFiles = authorization.originalAuthorization.parentFiles;
          // An unchanged immutable parent/base keeps exact coordinates, even
          // with duplicate segments elsewhere. Rewritten parents need the
          // ordinary unique content mapping.
          const original = authorization.originalAuthorization;
          const sameParent = authorization.verifiedRegions && SHA.test(authorization.mergeBase || '')
            && authorization.mergeBase === original.mergeBase
            && commit.parents?.[0]?.sha === original.commit.parents?.[0]?.sha;
          const originalRegion = sameParent ? region : rebasedRegion(parentFiles, originalFiles, path, region, cache);
          if (authorization.verifiedRegions) {
            if (!cache.has(authorization.verifiedRegions)) cache.set(authorization.verifiedRegions,
              new Set(authorization.verifiedRegions.map(entry =>
                JSON.stringify([entry.path, entry.start, entry.end, entry.restoringDeletion]))));
            if (!cache.get(authorization.verifiedRegions).has(
              JSON.stringify([path, originalRegion.start, originalRegion.end, restoringDeletion]))) {
              return reject('region-not-previously-verified');
            }
          }
          if (!reversalAuthorized({ primaryFiles: originalFiles, reversalAuthorizations: [authorization.originalAuthorization] },
            path, originalRegion, new Map(), strictNonBlockingRemediation, restoringDeletion)) {
            return reject('original-authorization-does-not-cover-region');
          }
        }
        const parent = projectRegion(parentFiles, path, region, cache);
        // Refuse production-to-test moves before removal coverage: a rename
        // may remove every protected line. A removed+added identical blob is
        // the other supported representation of a move.
        const removedSource = commit.files.find(file => file.filename === parent.filename && file.status === 'removed');
        if (!isTestPath(parent.filename) && commit.files.some(file => isTestPath(file.filename)
          && (file.status === 'renamed' && file.previous_filename === parent.filename
            || file.status === 'added' && SHA.test(file.sha || '') && file.sha === removedSource?.sha))) {
          return reject('production-to-test-rename');
        }
        const segment = protectedSegment(parentFiles, path, region, cache);
        if (!segment) return reject('hammer-patch-does-not-touch-region');
        const added = segment.addedLines ??= segment.lines.filter(line => line.startsWith('+')).map(line => line.slice(1));
        // Restored base lines need addition coverage, including in mixed
        // replacements. Disappearing insertion regions need removal coverage.
        const prefix = restoringDeletion || added.length === 0 ? '+' : '-';
        const content = prefix === '+'
          ? segment.lines.filter(line => line.startsWith('-')).map(line => line.slice(1)) : added;
        // Equal-length replacements can authorize a single base unit. An
        // expansion maps each unit to the complete introduced span, as above.
        const positional = content.length === segment.oldEnd - segment.old;
        const key = `${prefix}:${positional ? `${region.start}:${region.end}` : 'all'}`;
        segment.protectedContent ??= new Map();
        if (!segment.protectedContent.has(key)) segment.protectedContent.set(key, lineMultiset(
          positional ? content.slice(region.start - segment.old, region.end - segment.old) : content));
        const protectedLines = segment.protectedContent.get(key);
        if (!cache.has('reversalContentCoverage')) cache.set('reversalContentCoverage', new Map());
        const coverageByCommit = cache.get('reversalContentCoverage');
        const coverageKey = `${commit.sha}:${parent.filename}:${prefix}`;
        if (!coverageByCommit.has(coverageKey)) coverageByCommit.set(coverageKey, new Set());
        const coverage = coverageByCommit.get(coverageKey);
        // Unequal replacements share one full-span multiset across base units.
        // Do not re-scan it for every unit after this commit has covered it.
        // REVERSALRENAME-01: a rename entry lists only the edited lines, but
        // the old path of an added file no longer holds any of its content.
        const renamedAway = parentFiles.some(file => file.filename === parent.filename && file.status === 'added')
          && commit.files.some(file => file.status === 'renamed' && file.previous_filename === parent.filename);
        if (!renamedAway && !coverage.has(protectedLines)) {
          const { segments } = patchSegments(commit.files, parent.filename, cache);
          const overlapping = segments.filter(entry => entry.old <= parent.end
            && Math.max(entry.old, entry.oldEnd - 1) >= parent.start);
          const authorizingLines = overlapping.flatMap(entry => {
            let old = entry.old;
            return entry.lines.filter(line => {
              const position = old;
              if (line.startsWith('-')) old++;
              return line.startsWith(prefix) && (prefix === '+'
                || position >= parent.start && position <= parent.end);
            }).map(line => line.slice(1));
          });
          const removed = lineMultiset(authorizingLines);
          if (!protectedLines.size || [...protectedLines].some(([line, count]) => (removed.get(line) || 0) < count)) {
            return reject('hammer-patch-does-not-touch-region');
          }
          coverage.add(protectedLines);
        }
        if (!cache.has('verifiedReversals')) cache.set('verifiedReversals', new Set());
        cache.get('verifiedReversals').add(`${commit.sha}:${cite[1]}:${cite[2]}:${kind}`);
        return true;
      });
    } catch (error) { return reject(error.message); }
  });
}

// An edited move cannot use the identical-blob shortcut. Reconstruct the whole
// added file from its trusted parent and HAM patch, then pin it to the final
// added destination. Every edit and the move itself must be finding-authorized.
// Existing files, chained moves and rebases retain their ordinary fail-closed
// behavior; their coordinate/path ancestry needs a separate structural proof.
function findingAuthorizedAddedRename(evidence, source, cache, strictNonBlockingRemediation) {
  if (source?.status !== 'added' || source.previous_filename || !SHA.test(source.sha || '')
    || !primaryPathAbsent(source, evidence.finalFiles)) return false;
  try {
    const sourceSegments = patchSegments([source], source.filename, cache).segments;
    if (sourceSegments.length !== 1 || sourceSegments[0].old !== 1 || sourceSegments[0].oldEnd !== 1
      || sourceSegments[0].next !== 1 || source.deletions !== 0) return false;
    const original = sourceSegments[0].lines.map(line => line.slice(1));
    return (evidence.reversalAuthorizations || []).some(authorization => {
      const commit = authorization.commit;
      const moves = commit?.files?.filter(file => file.previous_filename === source.filename && file.status === 'renamed') || [];
      if (moves.length !== 1) return false;
      const moved = moves[0];
      if (isTestPath(moved.filename) || moved.filename === source.filename || !SHA.test(moved.sha || '')
        || evidence.primaryFiles.some(file => file.filename === moved.filename || file.previous_filename === moved.filename)) return false;
      const final = evidence.finalFiles.filter(file => file.filename === moved.filename);
      if (final.length !== 1 || final[0].status !== 'added' || final[0].sha !== moved.sha) return false;
      const segments = patchSegments(commit.files, source.filename, cache).segments;
      const result = [...original];
      let offset = 0;
      const units = [];
      for (const segment of segments) {
        const removed = segment.lines.filter(line => line.startsWith('-')).map(line => line.slice(1));
        const added = segment.lines.filter(line => line.startsWith('+')).map(line => line.slice(1));
        const index = segment.old - 1 + offset;
        if (index < 0 || index > result.length
          || !isDeepStrictEqual(result.slice(index, index + removed.length), removed)) return false;
        result.splice(index, removed.length, ...added);
        offset += added.length - removed.length;
        // EOF insertions have no original line at their coordinate. Require
        // coverage of the last original line, while keeping other bounds exact.
        const start = segment.old === segment.oldEnd && segment.old === original.length + 1
          ? original.length : segment.old;
        units.push({ start, end: Math.max(start, segment.oldEnd - 1) });
      }
      if (units.some(unit => unit.start < 1 || unit.end > original.length)) return false;
      const finalSegments = patchSegments(final, moved.filename, cache).segments;
      if (finalSegments.length !== 1 || finalSegments[0].old !== 1 || finalSegments[0].oldEnd !== 1
        || finalSegments[0].next !== 1 || final[0].deletions !== 0
        || !isDeepStrictEqual(finalSegments[0].lines.map(line => line.slice(1)), result)) return false;
      // A pure move still needs an explicit request on a real source line.
      if (!units.length) units.push({ start: 1, end: 1 });
      return units.every(unit => reversalAuthorized({ ...evidence, reversalAuthorizations: [authorization] },
        source.filename, null, cache, strictNonBlockingRemediation, false,
        { ...unit, destination: moved.filename, file: moved }));
    });
  } catch { return false; }
}

function deadCodeSource(evidence, path, ref) {
  return (evidence.deadCodeSources || []).find(source => source.path === path && source.ref === ref);
}

// PRIMARYDEADCODE-01: a finding-authorized deletion can leave an import or
// module binding dead outside the cited lines. The removal of that insertion
// is part of the authorized deletion only when the files prove it: in the
// pre-change file every other reference lies in a unit the same commit
// removes under its citation, and the head file no longer names the symbol.
// Lines outside the declaration grammar return false without a reason.
function deadCodeAuthorized(evidence, path, unit, primary, cache, strictNonBlockingRemediation) {
  const change = primary.get(path);
  const language = deadCodeLanguage(path);
  if (!language || !change || change.opaque || change.renamed || change.status !== 'modified'
    || !change.regions.some(region => region.start === region.end && region.start === unit.start && unit.end === unit.start)) return false;
  return (evidence.reversalAuthorizations || []).some((authorization) => {
    const { commit, parentFiles } = authorization;
    const cite = isHammer(commit) && commit?.commit?.message ? reversalCitations(commit.commit.message)[0] : null;
    if (!cite || !Array.isArray(parentFiles) || !Array.isArray(commit.files)) return false;
    let line = null;
    const reject = (why, symbol) => {
      if (!cache.has('rejectedReversals')) cache.set('rejectedReversals', new Map());
      const entry = { commit: commit.sha, review: cite[1], finding: Number(cite[2]), kind: cite[3] || 'blocking',
        reason: `dead-code-proof-failed:${why}`, ...(line ? { detail: `${path}:${line}${symbol ? ` ${symbol}` : ''}` } : {}) };
      cache.get('rejectedReversals').set(JSON.stringify(entry), entry);
      return false;
    };
    try {
      // The dead unit is a pure author insertion in the commit's parent too.
      const segment = protectedSegment(parentFiles, path, unit, cache);
      if (!segment || segment.lines.some(entry => entry.startsWith('-'))) return false;
      const removedByCommit = new Map();
      for (const entry of patchSegments(commit.files, path, cache).segments) {
        let old = entry.old;
        for (const text of entry.lines) if (text.startsWith('-')) removedByCommit.set(old++, text.slice(1));
      }
      const span = Array.from({ length: segment.nextEnd - segment.next }, (_, index) => segment.next + index);
      if (!span.length || span.some(position => !removedByCommit.has(position))) return false;
      const declarations = [];
      for (const position of span) {
        const text = removedByCommit.get(position);
        if (!text.trim()) continue;
        const parsed = parseDeadCodeDeclaration(language, text);
        if (!parsed) return false;
        line = position;
        if (parsed.error) return reject(parsed.error);
        declarations.push({ line: position, symbols: parsed.symbols });
      }
      if (!declarations.length) return false;
      line = declarations[0].line;
      if (/(^|\/)__init__\.pyi?$/.test(path)) return reject('re-export');
      const before = deadCodeSource(evidence, path, commit.parents?.[0]?.sha);
      const finalName = evidence.finalFiles.find(file => (file.previous_filename || file.filename) === path)?.filename || path;
      const after = deadCodeSource(evidence, finalName, evidence.headSha);
      if (!before || !after) return reject('source-unavailable');
      if (typeof before.text !== 'string' || typeof after.text !== 'string') return reject(before.error || after.error || 'unparseable');
      const beforeLines = before.text.split('\n');
      if (span.some(position => beforeLines[position - 1] !== removedByCommit.get(position))) return reject('source-mismatch');
      if (dynamicHazard(language, after.text)) return reject('dynamic-reference');
      // Authorized lines: removed by this commit inside a unit it authorizes.
      if (!cache.has('deadCodeAuthorizationCache')) cache.set('deadCodeAuthorizationCache', new Map());
      const proofCache = cache.get('deadCodeAuthorizationCache');
      const units = change.regions.flatMap(regionUnits).filter(other => other.start !== unit.start || other.end !== unit.end);
      const covered = position => removedByCommit.has(position) && units.some(other => {
        const projected = projectRegion(parentFiles, path, other, proofCache);
        return projected.start <= position && position <= projected.end
          && reversalAuthorized({ ...evidence, reversalAuthorizations: [authorization] }, path, other, proofCache,
            strictNonBlockingRemediation);
      });
      const afterLines = after.text.split('\n');
      const proofs = [];
      for (const declaration of declarations) {
        line = declaration.line;
        for (const symbol of declaration.symbols) {
          const references = symbolOccurrences(beforeLines, symbol).filter(position => !span.includes(position));
          const outside = references.find(position => !covered(position));
          if (outside) {
            line = outside;
            return reject(classifyOccurrence(beforeLines[outside - 1], symbol), symbol);
          }
          if (!references.length) return reject('no-authorized-reference', symbol);
          if (symbolOccurrences(afterLines, symbol).length) return reject('reference-remains', symbol);
          proofs.push({ path, line: declaration.line, symbol, commit: commit.sha, referencesCovered: references });
        }
      }
      if (!cache.has('derivedDeadCode')) cache.set('derivedDeadCode', new Map());
      for (const proof of proofs) cache.get('derivedDeadCode').set(JSON.stringify(proof), proof);
      return true;
    } catch (error) { return reject(`unparseable: ${String(error?.message || error).slice(0, 200)}`); }
  });
}

// Content reads for the dead-code proof: each authorizing commit's parent
// and the head. Returns only new reads; failures are recorded, not thrown.
export async function fetchDeadCodeSources({ repo, get, signal }, evidence, path, regions = null) {
  const language = deadCodeLanguage(path);
  if (!language || !SHA.test(evidence.headSha || '')) return [];
  if (regions) {
    // Read nothing unless a refused unit is a declaration-only insertion.
    const change = changes(evidence.primaryFiles).get(path);
    const candidate = change?.regions.some(region => region.start === region.end
      && regions.some(entry => entry.start === region.start && entry.end === region.end)
      && region.addedLines.some(line => line.trim())
      && region.addedLines.every(line => !line.trim() || parseDeadCodeDeclaration(language, line)));
    if (!candidate) return [];
  }
  const finalName = (evidence.finalFiles || []).find(file => (file.previous_filename || file.filename) === path)?.filename || path;
  const wanted = [[finalName, evidence.headSha]];
  for (const { commit } of evidence.reversalAuthorizations || []) {
    const parent = commit?.parents?.[0]?.sha;
    if (SHA.test(parent || '') && commit.files?.some(file => file.filename === path && !file.previous_filename)) wanted.push([path, parent]);
  }
  const sources = [];
  for (const [name, ref] of wanted) {
    if (deadCodeSource(evidence, name, ref) || sources.some(source => source.path === name && source.ref === ref)) continue;
    signal?.throwIfAborted();
    try {
      const data = await get(`repos/${repo}/contents/${name.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`);
      const text = data?.type === 'file' && data.encoding === 'base64' && typeof data.content === 'string'
        ? Buffer.from(data.content, 'base64').toString('utf8') : null;
      sources.push(text === null || text.includes('\0') || text.includes('�')
        ? { path: name, ref, error: 'unparseable' } : { path: name, ref, text });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.authOutage === true) throw error;
      sources.push({ path: name, ref, error: 'source-unavailable' });
    }
  }
  return sources;
}

// A replacement hunk can delete/re-add unchanged base lines (GitHub's
// three-line clone command is one such hunk). Exact context at the same base
// coordinate in the final patch proves those lines were never reversed. Do
// not infer preservation from text elsewhere or from omitted context.
function hasRebasedReversalProof(evidence, path) {
  return (evidence.reversalAuthorizations || []).some(authorization => {
    const { commit, review, reviewedFiles, parentFiles, rebased } = authorization;
    try {
      const lane = !isHammer(commit) && laneReversalIdentityMatches(authorization);
      if (!rebased || (!lane && (!isHammer(commit) || !reversalCommitIdentityMatches(authorization)
        || (!commit.author?.login && commit.reversalAppAttested !== true)))
        || commit.parents?.length !== 1
        || !amaAllAuthoritativeReviewerLogins().includes(String(review.user?.login || '').replace(/\[bot\]$/, ''))
        || parseCommitTrailers(commit.commit.message)['reviewed-head'] !== review.commit_id
        || reversalPatchIdentity(reviewedFiles) !== reversalPatchIdentity(parentFiles)) return false;
      return reversalCitations(commit.commit.message).some(cite => {
        if (lane && !cite[3]) return false;
        if (![review.node_id, review.html_url].includes(cite[1])) return false;
        const findings = cite[3] === 'non-blocking' ? parseNonBlockingFindingsSection(review.body) : parseBlockingFindingsSection(review.body);
        const finding = findings[Number(cite[2]) - 1];
        return findingLocations(finding?.file, finding?.lines).some(location => location.path === path);
      });
    } catch { return false; }
  });
}

function unchangedReplacementPositions(primaryFiles, finalFiles, path) {
  const primary = primaryFiles.find(file => (file.previous_filename || file.filename) === path);
  const final = finalFiles.find(file => (file.previous_filename || file.filename) === path);
  const positions = new Set();
  if (!primary?.patch || !final?.patch) return positions;
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  const segments = patchSegments(primaryFiles, path, new Map()).segments;
  const contexts = new Map();
  let old = 0;
  for (const line of final.patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+/.exec(line);
    if (hunk) old = Number(hunk[1]);
    else if (line.startsWith(' ')) { contexts.set(old++, normalize(line.slice(1))); }
    else if (line.startsWith('-')) old++;
  }
  for (const line of primary.patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+/.exec(line);
    if (hunk) old = Number(hunk[1]);
    else if (line.startsWith('-')) {
      const text = normalize(line.slice(1));
      const readdedInReplacement = segments.some(segment => segment.old <= old && old < segment.oldEnd
        && segment.lines.some(added => added.startsWith('+') && normalize(added.slice(1)) === text));
      if (readdedInReplacement && contexts.get(old) === text) positions.add(old);
      old++;
    } else if (line.startsWith(' ')) old++;
  }
  return positions;
}

function isMoveInsertion(region) {
  return region.addedLines.some(line => line.trim()) && !region.removedLines.length;
}

const normalizeMoveLine = line => line.trim().replace(/\s+/g, ' ');
const normalizedMoveLines = lines => lines.map(normalizeMoveLine).filter(Boolean);

function patchMoveRuns(patchLines) {
  const runs = [];
  let previous = -1;
  for (const [position, line] of [...patchLines].sort(([a], [b]) => a - b)) {
    // Omitted lines are unknown. Observed blank lines still join a span.
    if (position !== previous + 1) runs.push([]);
    if (line.text) runs.at(-1).push(line);
    previous = position;
  }
  return runs;
}

function* moveDestinations(run, lines, used, reanchored) {
  const available = (line, text) => line?.text === text && !used.has(line) && !reanchored.has(line.run);
  for (let start = 0; start <= run.length - lines.length; start++) {
    if (!lines.every((text, offset) => available(run[start + offset], text))) continue;
    const end = start + lines.length;
    const span = run.slice(start, end);
    const contextCount = span.filter(line => line.slot === undefined).length;
    if (contextCount === 0) {
      yield span;
      continue;
    }

    // Git may align an unchanged edge with either of two identical copies.
    // Swap that edge only with an adjacent added copy, so the base context
    // stays in order and every moved line consumes its own addition.
    for (const contextFirst of [true, false]) {
      const context = contextFirst ? span.slice(0, contextCount) : span.slice(-contextCount);
      if (context.some(line => line.slot !== undefined)) continue;
      const backingStart = contextFirst ? end : start - contextCount;
      if (context.every(({ text }, offset) => {
        const line = run[backingStart + offset];
        return line?.slot !== undefined && available(line, text);
      })) yield contextFirst ? run.slice(start, end + contextCount) : run.slice(backingStart, end);
    }
  }
}

function uniqueMoveDestination(runs, lines, used, reanchored) {
  let match;
  let slots;
  for (const run of runs) {
    for (const candidate of moveDestinations(run, lines, used, reanchored)) {
      // Git alignment can describe the same added slots in two ways.
      const candidateSlots = candidate.filter(line => line.slot !== undefined).map(line => line.slot).join(',');
      if (match && candidateSlots !== slots) return null;
      if (!match || candidate.length < match.length) {
        match = candidate;
        slots = candidateSlots;
      }
    }
  }
  return match;
}

// A replacement just before an insertion can make Myers align the insertion's
// tail with the preceding base context. Recover that exact insertion only
// when it still ends immediately before its original following base line.
function insertionAlignedWithContext(region, primary, primaryPatch, finalPatch, used) {
  const anchor = region.start;
  const after = finalPatch.contextPositions.get(anchor);
  const following = finalPatch.headLines.get(after)?.raw;
  if (!following?.trim() || following !== primaryPatch.headLines.get(primaryPatch.contextPositions.get(anchor))?.raw) {
    return undefined;
  }
  const lines = region.addedLines;
  const start = after - lines.length;
  const matchesAt = position => lines.every((raw, index) => finalPatch.headLines.get(position + index)?.raw === raw);
  if (!matchesAt(start)) return undefined;
  const run = finalPatch.headLines.get(start).run;
  const replacement = finalPatch.regions[run];
  if (!replacement || replacement.start === replacement.end || replacement.end >= anchor) return undefined;
  const suffixLength = anchor - replacement.end;
  const prefixLength = lines.length - suffixLength;
  if (prefixLength <= 0 || !lines.slice(prefixLength).some(line => line.trim())) return undefined;
  for (let index = 0; index < suffixLength; index++) {
    const baseLine = replacement.end + index;
    const position = start + prefixLength + index;
    if (finalPatch.contextPositions.get(baseLine) !== position
      || primaryPatch.headLines.get(primaryPatch.contextPositions.get(baseLine))?.raw !== lines[prefixLength + index]) {
      return undefined;
    }
  }
  const prefix = lines.slice(0, prefixLength).map((_, index) => finalPatch.headLines.get(start + index));
  if (!prefix.some(line => line.slot !== undefined) || prefix.some(line => line.run !== run)) return undefined;

  // A competing copy must contain added content. Use each added slot once,
  // as with ordinary move proof.
  if (prefix.some(line => used.has(line))
    || primary.regions.some(other => other !== region && regionUnits(other).some(unit =>
      unitCovered(unit, { start: replacement.start, end: anchor })))
    || [...finalPatch.headLines.keys()].some(position => position !== start && matchesAt(position)
      && lines.some((_, index) => finalPatch.headLines.get(position + index)?.slot !== undefined))) return null;
  return prefix;
}

// A move must add a new copy to a production path in the final diff. An
// existing copy, context line, or copy already introduced by the author is
// insufficient. Consume each destination span at most once per evaluation.
function crossFileMoveCoverage(evidence, primary, final, usedDestinations) {
  const sequences = change => (change?.regions || []).map(region => normalizedMoveLines(region.addedLines));
  let destinations;
  const readDestinations = () => {
    destinations = new Map();
    for (const file of evidence.finalFiles) {
      if (file.previous_filename || isTestPath(file.filename) || typeof file.patch !== 'string'
        || !['added', 'modified'].includes(file.status)) continue;
      try {
        const baseline = evidence.primaryFiles.find(entry => entry.filename === file.filename);
        if (baseline && (baseline.previous_filename || typeof baseline.patch !== 'string')) continue;
        destinations.set(file.filename, {
          before: sequences(baseline && changes([baseline]).get(file.filename)),
          after: sequences(changes([file]).get(file.filename)),
          used: new Set(),
        });
      } catch { /* An unreadable destination supplies no move evidence. */ }
    }
    return destinations;
  };
  const coverage = new Map();
  for (const [path, change] of primary) {
    const actual = final.get(path);
    // Whole-file removals and renames retain their structural proof.
    if (change.renamed || change.opaque || isTestPath(path) || actual?.renamed || actual?.status === 'removed'
      || (change.status === 'added' && !actual?.regions.length)) continue;
    const finalUnits = actual?.regions.flatMap(regionUnits) || [];
    for (const region of change.regions) {
      if (!isMoveInsertion(region)) continue;
      const units = regionUnits(region);
      if (!units.length || units.some(unit => finalUnits.some(other => unitCovered(unit, other)))
        || shiftedInsertionRegion(region, change, actual)) continue;
      const lines = normalizedMoveLines(region.addedLines);
      const occurrences = runs => runs.flatMap((run, runIndex) => run.flatMap((line, index) =>
        line === lines[0] && lines.every((text, offset) => run[index + offset] === text)
          ? [{ runIndex, index }] : []));
      for (const [destination, { before, after, used }] of (destinations ?? readDestinations())) {
        if (destination === change.filename) continue;
        const matches = occurrences(after);
        // Multiple possible copies cannot identify which instance is new.
        if (matches.length !== 1 || occurrences(before).length) continue;
        const [{ runIndex, index }] = matches;
        const slots = lines.map((_, offset) => `${runIndex}:${index + offset}`);
        if (slots.some(slot => used.has(slot))) continue;
        slots.forEach(slot => used.add(slot));
        usedDestinations.set(destination, used);
        if (!coverage.has(path)) coverage.set(path, new Set());
        units.forEach(unit => coverage.get(path).add(unit.start));
        break;
      }
    }
  }
  return coverage;
}

function sameFileMoveCoverage(evidence, primary, final, crossFileMoves, usedDestinations) {
  const coverage = new Map();
  for (const [path, change] of primary) {
    // Catalog field reordering has a dedicated projection and identity proof.
    if (path === CATALOG_PATH) continue;
    const actual = final.get(path);
    if (change.renamed || change.opaque || isTestPath(path) || !actual || actual.renamed || actual.opaque
      || actual.filename !== path || change.filename !== path || !['added', 'modified'].includes(actual.status)) continue;

    const finalUnitsByRegion = actual.regions.map(regionUnits);
    const finalUnits = finalUnitsByRegion.flat();
    const stationary = [];
    const displaced = [];
    for (const region of change.regions) {
      const units = regionUnits(region);
      const lines = normalizedMoveLines(region.addedLines);
      if (!units.length || !lines.length) continue;
      const shifted = shiftedInsertionRegion(region, change, actual);
      const coveredUnits = units.filter(unit => finalUnits.some(other => unitCovered(unit, other)));
      if (shifted || coveredUnits.length) stationary.push({ units: coveredUnits, lines, shifted });
      if (!shifted && coveredUnits.length < units.length
        && !units.every(unit => crossFileMoves.get(path)?.has(unit.start))) {
        // A matching removal elsewhere in the patch can satisfy the
        // removed-text count without preserving this particular deletion.
        const additions = units.filter(unit => !region.removedLines.some(line => line.position === unit.start));
        if (additions.length) displaced.push({ region, units: additions, lines });
      }
    }
    if (!displaced.length) continue;

    const file = evidence.finalFiles.findLast(entry => entry.filename === path && !entry.previous_filename);
    if (!file) continue;
    const patch = changes([file], null, new Map(), { collectHeadLines: true }).get(path);
    const destinationRuns = patchMoveRuns(patch.headLines);
    const destination = destinationRuns.flat();
    const used = new Set(destination.filter(line => usedDestinations.get(path)?.has(line.slot)));
    let primaryPatch;

    // Reserve surviving copies at their original regions before looking for
    // moved ones. An in-place edit can keep only some of its original lines.
    for (const { units, lines, shifted } of stationary) {
      const remaining = new Map();
      for (const text of lines) remaining.set(text, (remaining.get(text) || 0) + 1);
      for (const line of destination) {
        const region = actual.regions[line.run];
        if (!region || used.has(line) || !remaining.get(line.text)) continue;
        if (region !== shifted
          && !units.some(unit => finalUnitsByRegion[line.run].some(other => unitCovered(unit, other)))) continue;
        remaining.set(line.text, remaining.get(line.text) - 1);
        used.add(line);
      }
    }

    // Shorter regions can also match the beginning of longer ones.
    displaced.sort((a, b) => b.lines.length - a.lines.length);
    for (const { region, units, lines } of displaced) {
      // Moving a blank within the same base hunk can change Git's insertion
      // anchor. For that shape, keep the byte-exact shifted-insertion proof.
      const reanchored = new Set();
      if (region.start === region.end) {
        for (const [index, other] of patch.regions.entries()) {
          if (other.start === other.end && other.baseHunk.start <= region.start
            && region.start <= other.baseHunk.end && other.addedLines.some(line => !line.trim())
            && isDeepStrictEqual(normalizedMoveLines(other.addedLines), lines)) reanchored.add(index);
        }
      }
      let aligned;
      if (evidence.completeFileLists === true && change.status === 'modified' && actual.status === 'modified'
        && region.start === region.end && !region.removedLines.length) {
        primaryPatch ??= changes(evidence.primaryFiles.filter(entry => entry.filename === path),
          null, new Map(), { collectHeadLines: true }).get(path);
        if (primaryPatch) aligned = insertionAlignedWithContext(region, change, primaryPatch, patch, used);
      }
      if (aligned === null) continue;
      const match = aligned || uniqueMoveDestination(destinationRuns, lines, used, reanchored);
      if (!match) continue;
      match.forEach(line => used.add(line));
      if (!coverage.has(path)) coverage.set(path, new Set());
      units.forEach(unit => coverage.get(path).add(unit.start));
    }
  }
  return coverage;
}

// Diagnostic coordinates use the same base and units as the refusal. This
// describes missing regions without granting any additional authorization.
function refusedRegions(primary, final, authorized) {
  const result = [];
  const finalUnits = final?.regions.flatMap(regionUnits);
  for (const region of primary.regions) {
    const shiftedInsertion = shiftedInsertionRegion(region, primary, final);
    for (const unit of regionUnits(region)) {
      const overlaps = shiftedInsertion || finalUnits?.some(other => unitCovered(unit, other));
      const lostRemoval = region.removedLines.some(line => line.position === unit.start
        && (final?.removed.get(line.text) || 0) < primary.removed.get(line.text));
      if (overlaps && !lostRemoval) continue;
      try { if (!authorized(unit, lostRemoval)) result.push({ start: unit.start, end: unit.end }); }
      catch { result.push({ start: unit.start, end: unit.end }); } // Diagnostic uncertainty cannot change the verdict.
    }
  }
  return result;
}

// A zero-width base anchor can land on a blank line in the primary head.
// Report the actual inserted content separately from the authorization units.
function primaryHeadInsertionSpans(evidence, path, regions, cache) {
  const anchors = new Set(regions.filter(({ start, end }) => start === end).map(({ start }) => start));
  if (!anchors.size) return [];
  const { file, segments } = patchSegments(evidence.primaryFiles, path, cache);
  return segments.flatMap(segment => {
    if (segment.old !== segment.oldEnd || !anchors.has(segment.old)) return [];
    const span = insertionContentSpan(segment);
    return span ? [{ filename: file.filename, ...span }] : [];
  });
}

// REVERSALREBASE-01: a refusal names the one piece of evidence it lacks, and
// every trailer citation the collector found but could not verify.
function missingReversalEvidence(evidence, path, missing, cache, regions, diagnosticCache = new Map()) {
  const rejected = [...(evidence.rejectedReversalAuthorizations || []),
    ...(cache.get('rejectedReversals')?.values() || [])];
  // The diagnostic pass evaluates units the verdict pass never reached; its
  // reason is shown only for a citation nothing else already explains.
  const cited = (entry, other) => entry.commit === other.commit && entry.review === other.review
    && entry.finding === other.finding && entry.kind === other.kind;
  for (const entry of diagnosticCache.get('rejectedReversals')?.values() || []) {
    if (!rejected.some(other => cited(entry, other))) rejected.push(entry);
  }
  const accepted = cache.get('verifiedReversals')?.size || 0;
  // REVERSALRENAME-01: a citation the collector kept but nothing applied to
  // this refusal is still listed, never an unexplained "0 accepted, 0 rejected".
  for (const authorization of evidence.reversalAuthorizations || []) {
    for (const cite of reversalCitations(authorization.commit?.commit?.message || '')) {
      const kind = cite[3] || 'blocking';
      if ([cache, diagnosticCache].some(entry => entry.get('verifiedReversals')?.has(
        `${authorization.commit.sha}:${cite[1]}:${cite[2]}:${kind}`))
        || rejected.some(entry => cited(entry, { commit: authorization.commit.sha, review: cite[1],
          finding: Number(cite[2]), kind }))) continue;
      rejected.push({ commit: authorization.commit.sha, review: cite[1], finding: Number(cite[2]), kind,
        reason: 'not-applied-to-reverted-region' });
    }
  }
  rejected.splice(10);
  const diagnosticTimeout = evidence.revertedRegionDiagnostics?.some(entry => entry.path === path
    && entry.error?.includes('diagnostic time budget exhausted'));
  let summary = missing === 'reversal-authorization'
    ? `no verified Reversal-Authorized-By covers the reverted ${path} region (${accepted} verified`
      + `${diagnosticTimeout ? '; region diagnostic time budget exhausted' : ''}`
      + `${rejected.length ? `; rejected: ${rejected.map((entry) => `${entry.review} finding=${entry.finding} kind=${entry.kind} on ${String(entry.commit).slice(0, 12)} (${entry.reason}${entry.detail ? `: ${entry.detail}` : ''})`).join(', ')}` : ''})`
    : `the reverted ${path} change cannot be authorized by a finding (${missing})`
      + `${diagnosticTimeout ? '; region diagnostic time budget exhausted' : ''}`;
  const regionDiagnostics = [...(evidence.revertedRegionDiagnostics || []), ...(evidence.primaryPathChanges || [])]
    .filter(entry => entry.path === path);
  let primaryHeadInsertions = [];
  try { primaryHeadInsertions = primaryHeadInsertionSpans(evidence, path, regions, diagnosticCache); }
  catch { /* The refusal and its original coordinates remain available. */ }
  if (primaryHeadInsertions.length) {
    const [{ filename, start, end }] = primaryHeadInsertions;
    const count = primaryHeadInsertions.length - 1;
    summary += `. Protected insertion on ${evidence.primaryHead.slice(0, 12)} at ${filename}:${start}-${end}`
      + (count ? ` and ${count} more` : '');
  }
  if (regionDiagnostics.length) summary += '; region history: ' + regionDiagnostics.map(entry =>
    `${entry.start === null ? 'file-level' : `${entry.start}-${entry.end}`}: ${entry.commits.map(commit =>
      `${commit.sha} author=${commit.author || 'unlinked'} pipeline-repair=${commit.pipelineRepair === true ? 'yes' : commit.pipelineRepair === false ? 'no' : 'unknown'}${commit.repairKind ? ` (${commit.repairKind})` : ''}`).join(', ') || 'unavailable'}${entry.error ? ` (${entry.error})` : ''}`).join('; ');
  return { evidence: missing, path, accepted, rejected, summary: boundedReversalText(summary, 4096), regions, regionDiagnostics,
    ...(primaryHeadInsertions.length ? { primaryHeadInsertions: { headSha: evidence.primaryHead, spans: primaryHeadInsertions } } : {}) };
}

// The exact-head re-review is the one automatic action that can supply a
// missing finding citation: it is requested only for a HAM head whose own
// exact-head self-certification failed on nothing but that authorization.
export function primaryChangeExactReviewEvidence(trace) {
  const missing = trace?.primaryChange?.missingEvidence;
  const ham = trace?.hamTerminalRemediation;
  if (trace?.primaryChange?.reason !== 'primary-change-reverted' || missing?.evidence !== 'reversal-authorization'
    || ham?.active !== true || ham.checks?.primaryChange !== false) return null;
  return ['workerClass', 'head', 'parent', 'commitIdentity', 'nonEmptyCommit']
    .every((name) => ham.checks[name] === true) ? missing : null;
}

// Non-blocking waivers require an explicit effective strict-mode policy.
export function checkPrimaryChange(evidence, headSha, { strictNonBlockingRemediation = false } = {}) {
  const options = { strictNonBlockingRemediation };
  const answer = evaluatePrimaryChange(evidence, headSha, options);
  const review = evidence?.primaryReversalReview;
  if (answer.reason !== 'primary-change-reverted' || review?.headSha !== headSha) return answer;
  const scope = primaryReversalScope(evidence, headSha, options);
  if (!scope || scope.scope !== review.scope) return answer;
  if (review.state === 'remediation') return { ...answer, reversalReview: review };
  if (review.state !== 'authorized') return answer;
  return { ...evaluatePrimaryChange(evidence, headSha, options, new Set(scope.paths.map(path => path.path))),
    reversalAuthorization: { authorization: review.authorization, reviewId: review.reviewId, headSha,
      scope: scope.scope, paths: scope.paths } };
}

function primaryReversalScope(evidence, headSha, options) {
  try {
    const repair = describePrimaryChangeRepair(evidence, headSha, options);
    if (!repair.paths.length || repair.paths.some(path => path.evidence !== 'reversal-authorization' || !path.regions.length)) return null;
    const paths = repair.paths.map(({ path, regions }) => ({ path, regions }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return { paths, scope: createHash('sha256').update(JSON.stringify([
      headSha, repair.reviewedHead, repair.mergeBase, paths,
    ])).digest('hex') };
  } catch { return null; }
}

export async function buildPrimaryReversalReviewContext(args, evidence, options) {
  if (!SHA.test(args.headSha || '') || !SHA.test(evidence?.primaryHead || '')) return null;
  const scope = primaryReversalScope(evidence, args.headSha, options);
  if (!scope) return null;
  const cache = new Map();
  const reads = new Map();
  const get = path => {
    if (!reads.has(path)) reads.set(path, args.get(path));
    return reads.get(path);
  };
  const regions = [];
  for (const path of scope.paths) {
    const diagnostics = await describeRevertedRegions({ ...args, get }, evidence,
      { path: path.path, missingEvidence: path }, { locateRemoval: true });
    for (const entry of diagnostics) {
      if (entry.error || !SHA.test(entry.removalCommit || '')) return null;
      const { filename, start, end } = projectRegion(evidence.primaryFiles, entry.path, entry, cache,
        { ignoreInsertionPadding: true });
      if (!regions.some(region => region.file === filename && region.start === start
        && region.end === end && region.commit === entry.removalCommit)) {
        regions.push({ file: filename, start, end, commit: entry.removalCommit });
      }
    }
  }
  return regions.length ? { headSha: args.headSha, primaryHead: evidence.primaryHead, scope: scope.scope, regions } : null;
}

// Diagnostic traversal only: keep the complete attribution/authorization
// context, then inspect the next path after each refusal. Merge callers cannot
// supply a skip list and always receive the first failing predicate.
export function describePrimaryChangeRepair(evidence, headSha, options = {}) {
  const skipped = new Set();
  const paths = [];
  for (;;) {
    const answer = evaluatePrimaryChange(evidence, headSha, options, skipped);
    if (answer.ok) return { headSha, reviewedHead: evidence.primaryHead, mergeBase: evidence.mergeBase, paths };
    if (answer.reason !== 'primary-change-reverted' || !answer.path || skipped.has(answer.path)) {
      throw new Error(`primary-change repair evidence unavailable: ${answer.reason}`);
    }
    paths.push(answer.missingEvidence);
    skipped.add(answer.path);
  }
}

function evaluatePrimaryChange(evidence, headSha, { strictNonBlockingRemediation = false } = {}, diagnosticSkipPaths = new Set()) {
  if (evidence && [true, false].includes(evidence.hasHammerCommits)) {
    const cost = checkCiCost(evidence.ciCost, headSha);
    if (!cost.ok) return cost;
  }
  if (!evidence) return { ok: false, reason: 'primary-change-unknown', detail: 'missing primary-change evidence' };
  if (evidence.headSha !== headSha || evidence.headMismatch) return { ok: false, reason: 'primary-change-read-failed' };
  if (evidence.historyReadFailed === true) return { ok: false, reason: 'history-read-failed', detail: evidence.reason };
  if (evidence.readFailed === true) return { ok: false, reason: 'primary-change-read-failed', detail: evidence.reason };
  if (evidence.hasHammerCommits === false) return { ok: true, applicable: false };
  try {
    if (evidence.hasHammerCommits !== true || !SHA.test(evidence.primaryHead || '')
      || !SHA.test(evidence.mergeBase || '')) throw new Error('unknown primary change');
    if (evidence.completeFileLists !== true && [evidence.primaryFiles, evidence.finalFiles]
      .some(files => files?.length >= 300)) throw new Error('missing or capped file list');
    const authorizationCache = new Map();
    const guardReversals = verifiedGuardReversals(evidence, headSha);
    const derivedChanges = verifiedMigrationRenumbers(evidence, headSha);
    const primary = preservationChanges(evidence.primaryFiles);
    // Only verified output in this exact merge-base/head pair is derived.
    // Keep marker lines, renames, opaque files and every outside unit protected.
    for (const [path, change] of primary) {
      if (change.opaque || change.renamed || change.status !== 'modified') continue;
      const blocks = (evidence.generatedBlockProofs || []).filter(proof => proof.path === path
        && proof.headSha === headSha && proof.mergeBase === evidence.mergeBase
        && (!proof.primaryHead || proof.primaryHead === evidence.primaryHead)
        && Number.isSafeInteger(proof.start) && Number.isSafeInteger(proof.end)
        && proof.start > 0 && proof.end >= proof.start);
      const derived = (unit, region) => blocks.some(block => unit.start >= block.start && unit.end <= block.end
        && (block.insertionLine === undefined || (path === CATALOG_PATH && block.primaryHead === evidence.primaryHead
          && unit.start === unit.end && !region.removedLines.length
          && region.addedLines.length === 1 && region.addedLines[0] === block.insertionLine)));
      change.removed = new Map();
      for (const region of change.regions) {
        region.preservationUnits = regionUnits(region).filter(unit => !derived(unit, region));
        region.removedLines = region.removedLines.filter(line => !derived({ start: line.position, end: line.position + 1 }, region));
        for (const { text } of region.removedLines) change.removed.set(text, (change.removed.get(text) || 0) + 1);
      }
      change.derivedOnly = blocks.length > 0 && change.regions.every(region => regionUnits(region).length === 0);
    }
    const aliases = new Map([...primary].map(([path, change]) => [change.filename, path]));
    const final = preservationChanges(evidence.finalFiles, evidencePaths(primary, evidence.finalFiles), aliases,
      { ignoreBlankRemovals: false });
    const ignored = [...primary.values()].reduce((count, change) => count + (change.whitespaceOnlyUnitsIgnored || 0), 0);
    const whitespaceEvidence = ignored ? { whitespaceOnlyUnitsIgnored: ignored } : {};
    if (![...primary.values()].some(({ regions, renamed, opaque }) => regions.length > 0 || renamed || opaque)) {
      throw new Error('empty primary change');
    }
    const testChanges = testRegionsChanged(primary, final);
    const usedMoveDestinations = new Map();
    const moves = crossFileMoveCoverage(evidence, primary, final, usedMoveDestinations);
    const sameFileMoves = sameFileMoveCoverage(evidence, primary, final, moves, usedMoveDestinations);
    // Restorations of author deletions never qualify as moves or derived dead code.
    const authorized = (path, unit, cache, restoringDeletion = false) =>
      (!restoringDeletion && (moves.get(path)?.has(unit.start) || sameFileMoves.get(path)?.has(unit.start)))
      || reversalAuthorized(evidence, path, unit, cache, strictNonBlockingRemediation, restoringDeletion)
      || (!restoringDeletion && deadCodeAuthorized(evidence, path, unit, primary, cache, strictNonBlockingRemediation));
    const reverted = (path, missing = 'reversal-authorization') => {
      const diagnosticCache = new Map();
      return { ok: false, reason: 'primary-change-reverted', path, ...whitespaceEvidence,
        ...(evidence.migrationRenumberDiagnostics?.length ? { migrationRenumberDiagnostics: evidence.migrationRenumberDiagnostics } : {}),
        testRegionsChanged: testChanges, missingEvidence: missingReversalEvidence(evidence, path, missing, authorizationCache,
          refusedRegions(primary.get(path), final.get(path), (unit, restoringDeletion) =>
            authorized(path, unit, diagnosticCache, restoringDeletion)), diagnosticCache) };
    };
    const legacyGeneratedPreservation = [];
    let catalogProjectionPreservation;
    for (const [path, change] of primary) {
      if (diagnosticSkipPaths.has(path)) continue;
      if (guardReversals.some(proof => proof.path === path)) continue;
      if (derivedChanges.some(proof => proof.path === change.filename || proof.registryPath === change.filename
        || proof.modulePath === change.filename || proof.sqlPath === change.filename)) continue;
      const actual = final.get(path);
      const catalogProjection = verifiedCatalogProjection(evidence, path);
      if (catalogProjection) {
        catalogProjectionPreservation = catalogProjection;
        continue;
      }
      const legacyProof = verifiedLegacyGeneratedPreservation(evidence, path);
      if (legacyProof) {
        legacyGeneratedPreservation.push(legacyProof.tuple);
        continue;
      }
      if (change.derivedOnly && (!actual || actual.filename === change.filename) && actual?.status !== 'removed') continue;
      if (isTestPath(path) && isTestPath(change.filename)
        && (!actual || isTestPath(actual.filename))) continue;
      if (!isTestPath(change.filename) && actual && isTestPath(actual.filename)) {
        return reverted(path, 'rename-preservation');
      }
      const file = evidence.primaryFiles.find(entry => (entry.previous_filename || entry.filename) === path);
      if (identicalHammerRename(evidence, file)) continue;
      if (findingAuthorizedAddedRename(evidence, file, authorizationCache, strictNonBlockingRemediation)) continue;
      if ((change.renamed && actual?.filename === path)
        || (change.status === 'added' && actual && !actual.opaque && actual.regions.length === 0) || (!actual
        && !(change.regions.length > 0 && !change.opaque && !change.renamed
          && change.regions.every((region) => regionUnits(region).every((unit) => authorized(path, unit, authorizationCache)))))) {
        return reverted(path, change.renamed ? 'rename-preservation' : change.opaque ? 'opaque-file-preservation' : 'reversal-authorization');
      }
      if (!actual) continue;
      if (change.opaque) {
        if (actual.sha !== change.sha || actual.status !== change.status) {
          if (actual.status === change.status && actual.filename === change.filename
            && ['added', 'modified'].includes(change.status)
            && evidence.derivedArtifacts?.some(proof => proof.headSha === headSha
              && proof.primaryHead === evidence.primaryHead && proof.path === change.filename
              && proof.primaryBlob === change.sha && proof.blob === actual.sha
              && (!proof.recipe || (proof.recipe === 'npm-pack-ignore-scripts-v1'
                && proof.mergeBase === evidence.mergeBase && ['blocking', 'non-blocking'].includes(proof.kind)
                && (proof.kind === 'blocking' || strictNonBlockingRemediation === true)))
              && proof.comparison === 'git-blob-sha1')) continue;
          return { ok: false, reason: 'primary-change-unknown', detail: 'opaque file changed without readable patch', path, testRegionsChanged: testChanges, ...whitespaceEvidence };
        }
        continue;
      }
      const unchanged = hasRebasedReversalProof(evidence, path)
        ? unchangedReplacementPositions(evidence.primaryFiles, evidence.finalFiles, path) : new Set();
      const actualUnits = actual.regions.flatMap(regionUnits);
      const actualPositionsByText = new Map();
      for (const entry of actual.regions.flatMap((region) => region.removedLines)) {
        if (!actualPositionsByText.has(entry.text)) actualPositionsByText.set(entry.text, new Set());
        actualPositionsByText.get(entry.text).add(entry.position);
      }
      const authorizedByText = new Map();
      const authorizedRestorations = new Set();
      for (const entry of change.regions.flatMap((region) => region.removedLines)) {
        if (unchanged.has(entry.position) || (!actualPositionsByText.get(entry.text)?.has(entry.position)
          && reversalAuthorized(evidence, path, { start: entry.position, end: entry.position + 1 }, authorizationCache, strictNonBlockingRemediation, true))) {
          authorizedByText.set(entry.text, (authorizedByText.get(entry.text) || 0) + 1);
          authorizedRestorations.add(entry.position);
        }
      }
      for (const [line, count] of change.removed) {
        const authorizedCount = authorizedByText.get(line) || 0;
        if ((actual.removed.get(line) || 0) + authorizedCount < count) {
          return reverted(path);
        }
      }
      for (const region of change.regions) {
        const shiftedInsertion = shiftedInsertionRegion(region, change, actual);
        for (const unit of regionUnits(region)) {
          if (!unchanged.has(unit.start) && !authorizedRestorations.has(unit.start)
            && !shiftedInsertion
            && !actualUnits.some((other) => unitCovered(unit, other))
            && !authorized(path, unit, authorizationCache)) {
            return reverted(path);
          }
        }
      }
    }
    const derivedDeadCode = [...(authorizationCache.get('derivedDeadCode')?.values() || [])];
    return { ok: true, applicable: true, testRegionsChanged: testChanges, ...whitespaceEvidence,
      ...(derivedChanges.length ? { derivedChanges } : {}),
      ...(catalogProjectionPreservation ? { catalogProjectionPreservation } : {}),
      ...(legacyGeneratedPreservation.length ? { legacyGeneratedPreservation } : {}),
      ...(derivedDeadCode.length ? { derivedDeadCode } : {}),
      ...(guardReversals.length ? { guardReversals: guardReversals.map(({ authorization, path, failedRun, passingRun }) => ({
        authorization, paths: [path], failedCheckRun: failedRun.id, passingCheckRun: passingRun.id,
        failedHead: failedRun.head_sha, passingHead: passingRun.head_sha,
      })) } : {}) };
  } catch (error) {
    return { ok: false, reason: 'primary-change-unknown', detail: evidence.reason || error.message };
  }
}

// Bind changed content with multiplicity per path. Rebase context, positions,
// ordering and hunk partitioning do not change the removal authorization.
function reversalPatchIdentity(files, cache) {
  if (cache?.get(files)?.reversalIdentity) return cache.get(files).reversalIdentity;
  const parsed = cache?.get(files) || { changes: changes(files), paths: new Map() };
  const identity = JSON.stringify(files.map(file => {
    if (typeof file.patch !== 'string') throw new Error('opaque original reversal');
    return [file.filename, file.previous_filename || '', file.status,
      contentIdentity(file.patch.split('\n').filter(line => /^[+\\-]/.test(line)))];
  }).sort((a, b) => a[0].localeCompare(b[0])));
  parsed.reversalIdentity = identity;
  cache?.set(files, parsed);
  return identity;
}

// Immutable original-commit provenance retains ordered edits, context-run/hunk
// boundaries and newline-marker attachment. Only rebase context and offsets drift.
function reversalCommitPatchIdentity(files) {
  changes(files);
  return JSON.stringify(files.map(file => {
    if (typeof file.patch !== 'string') throw new Error('opaque original reversal');
    const lines = [];
    for (const line of file.patch.split('\n')) {
      if (line.startsWith('@@ ')) lines.push('@@');
      else if (line.startsWith(' ')) {
        if (lines.at(-1) !== ' ') lines.push(' ');
      } else if (/^[+\\-]/.test(line)) lines.push(line);
    }
    return [file.filename, file.previous_filename || '', file.status, lines];
  }).sort((a, b) => a[0].localeCompare(b[0])));
}

function verifiedReversalIdentity(commit, reviewRef) {
  return JSON.stringify([reviewRef, reversalTrailerIdentity(commit), reversalCommitPatchIdentity(commit.files)]);
}

function verifiedReversalRegions(primaryFiles, authorization) {
  const regions = [];
  const cache = new Map();
  for (const [path, change] of preservationChanges(primaryFiles)) {
    if (isTestPath(path) || change.opaque) continue;
    for (const region of change.regions) for (const unit of regionUnits(region)) {
      for (const restoringDeletion of [false, true]) {
        if (reversalAuthorized({ reversalAuthorizations: [authorization] }, path, unit, cache, true, restoringDeletion)) {
          regions.push({ path, ...unit, restoringDeletion });
        }
      }
    }
  }
  return regions;
}

function boundedReversalText(text, limit = 1200) {
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function reversalMismatchPaths(expected, actual) {
  const byPath = identity => new Map(JSON.parse(identity).map(file => [file[0], JSON.stringify(file)]));
  const left = byPath(expected), right = byPath(actual);
  return [...new Set([...left.keys(), ...right.keys()])].sort()
    .filter(path => left.get(path) !== right.get(path));
}

function normalizedRebaseHunks(patch) {
  let firstOld, firstNew;
  return patch.split('\n').map(line => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (!hunk) return line;
    firstOld ??= Number(hunk[1]); firstNew ??= Number(hunk[3]);
    return [Number(hunk[1]) - firstOld, Number(hunk[2] ?? 1), Number(hunk[3]) - firstNew, Number(hunk[4] ?? 1), hunk[5]];
  });
}

function rebasePatchIdentity(files) {
  changes(files);
  return JSON.stringify(files.map(file => {
    if (typeof file.patch !== 'string') throw new Error('opaque rebase proof');
    return [file.filename, file.previous_filename || '', file.status, file.additions, file.deletions,
      normalizedRebaseHunks(file.patch)];
  }).sort((a, b) => a[0].localeCompare(b[0])));
}

// Carry an approval only over the same reviewed patch, modulo a base rebase
// and whole-path reversals independently authorized by live required guards.
export function guardRepairReviewCoverage(evidence, reviewedHead, currentHead) {
  if (evidence?.finalPatchesScoped) return false;
  const proofs = verifiedGuardReversals(evidence, currentHead);
  if (!reviewedHead || !proofs.length || !checkPrimaryChange(evidence, currentHead).ok) return false;
  const direct = reviewedHead === evidence.primaryHead;
  const snapshot = evidence.guardReviewSnapshots?.find(snapshot => snapshot.headSha === reviewedHead);
  const reviewed = direct ? evidence.primaryFiles : snapshot?.files;
  if (!Array.isArray(reviewed)) return false;
  if (!direct && (snapshot.reviewToPrimary !== 'diverged' || snapshot.baseAncestry !== 'ahead'
    || snapshot.fromBase === evidence.mergeBase)) return false;
  const paths = new Set(proofs.map(proof => proof.path));
  const remaining = files => files.filter(file => !paths.has(file.filename) && !paths.has(file.previous_filename));
  try {
    if (direct) {
      const identity = files => JSON.stringify(remaining(files).map(file => [file.filename, file.previous_filename,
        file.status, file.sha, file.patch]).sort((a, b) => a[0].localeCompare(b[0])));
      return identity(reviewed) === identity(evidence.finalFiles);
    }
    return rebasePatchIdentity(remaining(reviewed)) === rebasePatchIdentity(remaining(evidence.finalFiles));
  } catch { return false; }
}

async function fetchGuardReviewSnapshots(args, evidence) {
  if (!verifiedGuardReversals(evidence, args.headSha).length) return {};
  try {
    const reviews = await args.get(`repos/${args.repo}/pulls/${args.prNumber}/reviews?per_page=100`);
    if (!Array.isArray(reviews) || reviews.length >= 100) return {};
    // Later notes by the same family must not erase an earlier approval head.
    const reviewedCommits = new Set();
    for (const review of reviews) {
      const family = amaReviewerFamilyForLogin(review.user?.login);
      if (family && SHA.test(review.commit_id || '') && review.commit_id !== args.headSha) reviewedCommits.add(review.commit_id);
    }
    if (!reviewedCommits.size) return {};
    // Full patches serve only optional carry-forward from an older review.
    // Keep scoped preservation evidence intact if this enrichment fails.
    const coverage = {};
    if (evidence.finalPatchesScoped) {
      if (!args.get.compareFiles) return {};
      const final = await args.get.compareFiles(`repos/${args.repo}/compare/${evidence.mergeBase}...${args.headSha}`);
      if (final.filesComplete !== true || !Array.isArray(final.files)
        || final.merge_base_commit?.sha !== evidence.mergeBase) return {};
      coverage.finalFiles = final.files;
      coverage.finalPatchesScoped = false;
    }
    const guardReviewSnapshots = [];
    for (const reviewedHead of reviewedCommits) {
      if (reviewedHead === evidence.primaryHead) continue;
      const snapshot = await args.get(`repos/${args.repo}/compare/${evidence.baseSha}...${reviewedHead}`);
      if (Array.isArray(snapshot.files) && (snapshot.filesComplete === true || snapshot.files.length < 300)
        && SHA.test(snapshot.merge_base_commit?.sha || '')) {
        const metadata = args.get.metadata || args.get;
        const reviewToPrimary = await metadata(`repos/${args.repo}/compare/${reviewedHead}...${evidence.primaryHead}`);
        const baseAncestry = await metadata(`repos/${args.repo}/compare/${snapshot.merge_base_commit.sha}...${evidence.mergeBase}`);
        guardReviewSnapshots.push({ headSha: reviewedHead, files: snapshot.files,
          fromBase: snapshot.merge_base_commit.sha, toBase: evidence.mergeBase,
          reviewToPrimary: reviewToPrimary.status, baseAncestry: baseAncestry.status });
      }
    }
    return { ...coverage, guardReviewSnapshots };
  } catch (error) {
    args.signal.throwIfAborted();
    if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
      || error?.name === 'TimeoutError' || historyReadTimeoutEvidence(error).historyReadTimedOut) throw error;
    return {}; // Missing coverage leaves exact-head review mandatory.
  }
}

async function attestedReversal(commit, repo, read, prNumber) {
  const comments = await read(`repos/${repo}/issues/${prNumber}/comments?per_page=100`);
  return Array.isArray(comments) && comments.length < 100 && comments.some(comment => exactHammerValidation(comment, commit.sha));
}

async function originalReversalAuthorization({ repo, review, reviews, superseding, commit, reviewed, mergeBase, read, readFiles, readCommitHistory = read, readCommit, metadata, prNumber, matchTrailers = false,
  laneOwners = [], readLaneIdentityImpl = readLaneReversalIdentity, rootDir }) {
  if (!SHA.test(superseding.commit_id || '')) return { detail: 'invalid superseding review head' };
  // This range locates candidate commits. Only their exact patches and parent
  // snapshots can prove a reversal, so the range's aggregate diff is unused.
  const snapshot = await readCommitHistory(`repos/${repo}/compare/${review.commit_id}...${superseding.commit_id}`);
  if (!['ahead', 'diverged'].includes(snapshot.status) || !Array.isArray(snapshot.commits)
    || snapshot.commits.length !== snapshot.total_commits) return { detail: 'incomplete or unsupported superseding snapshot' };
  const identity = reversalCommitPatchIdentity(commit.files);
  const sameMessage = snapshot.commits.filter(entry => matchTrailers
    ? reversalTrailerIdentity(entry) === reversalTrailerIdentity(commit)
    : entry.commit?.message === commit.commit.message);
  if (!sameMessage.length) return { detail: matchTrailers ? 'no candidate with the same trailer set' : 'no candidate with the same commit message' };
  const lane = !isHammer(commit);
  const candidates = sameMessage.filter(entry => (lane ? isRemediationCommit(entry) : isHammer(entry)) && SHA.test(entry.sha || ''));
  if (!candidates.length) return { detail: 'commit-provenance: no valid same-message candidate identity' };
  const failures = [];
  for (const candidate of candidates) {
    const reject = detail => {
      if (failures.length < 10) failures.push(`${candidate.sha}: ${detail}`);
    };
    const original = await readCommit(`repos/${repo}/commits/${candidate.sha}`);
    const laneOwner = lane ? laneReversalOwner(original, laneOwners) : null;
    const laneIdentity = lane && laneOwner ? await readLaneIdentityImpl({
      repo, prNumber, currentHeadSha: original.sha, rootDir,
    }) : null;
    const laneProof = lane ? { laneOwner, laneIdentity } : {};
    if (original.sha !== candidate.sha || original.commit?.message !== candidate.commit.message
      || (lane ? !laneReversalIdentityMatches({ commit: original, ...laneProof }) : !hamCommitIdentityMatches(original)) || original.parents?.length !== 1
      || !SHA.test(original.parents[0].sha || '')) {
      const detail = lane ? laneReversalIdentityFailureDetail(laneIdentity) : null;
      reject(`commit-provenance${detail ? `: ${detail}` : ''}`); continue;
    }
    let originalIdentity;
    try {
      originalIdentity = reversalCommitPatchIdentity(original.files);
    } catch {
      reject('opaque or malformed original patch');
      continue;
    }
    if (originalIdentity !== identity) {
      const paths = reversalMismatchPaths(identity, originalIdentity);
      reject(`change-line mismatch on paths: ${paths.slice(0, 5).map(path => boundedReversalText(path, 160)).join(', ')}${paths.length > 5 ? ` (+${paths.length - 5} more)` : ''}`);
      continue;
    }
    const parentSha = original.parents[0].sha;
    const current = await isCurrentAuthoritativeFamilyReview(review, reviews.slice(0, reviews.indexOf(superseding)), parentSha,
      (from, to) => metadata(`repos/${repo}/compare/${from}...${to}`));
    const rebased = !current;
    if (!lane && rebased && !original.author?.login) {
      if (!await attestedReversal(original, repo, read, prNumber)) { reject('commit-provenance: missing App attestation'); continue; }
      original.reversalAppAttested = true;
    }
    if (rebased && (await metadata(`repos/${repo}/compare/${review.commit_id}...${parentSha}`)).status !== 'diverged') {
      reject('review-not-current'); continue;
    }
    // An immutable later review pins the original App commit even when that
    // commit's parent is a rebase of the cited head. Use the same region proof
    // as the unsuperseded path; dates and ancestry to later heads prove nothing.
    const parent = await readFiles(`repos/${repo}/compare/${rebased ? mergeBase : reviewed.merge_base_commit.sha}...${parentSha}`);
    if (parent.merge_base_commit?.sha !== (rebased ? mergeBase : reviewed.merge_base_commit.sha)) {
      reject('merge-base-mismatch'); continue;
    }
    try {
      changes(parent.files);
      if (rebased && reversalPatchIdentity(reviewed.files) !== reversalPatchIdentity(parent.files)) {
        reject('parent-is-not-reviewed-head-rebase'); continue;
      }
    } catch {
      // Opaque or malformed patches decline this snapshot, not later candidates.
      reject('opaque or malformed parent patch');
      continue;
    }
    return { authorization: { commit: original, review, reviewedFiles: reviewed.files, parentFiles: parent.files,
      ...laneProof,
      ...(rebased ? { rebased: true } : {}),
      completeFileLists: original.filesComplete === true && reviewed.filesComplete === true && parent.filesComplete === true } };
  }
  return { detail: boundedReversalText(failures.join('; ')) };
}

// A review of an intermediate head can precede the remediation commit. That
// snapshot cannot contain the reversal; later immutable snapshots may pin it.
// Each candidate still proves that the citation was current at its own parent.
async function recordedReversalAuthorization(args) {
  const start = Math.max(0, args.reviews.indexOf(args.superseding));
  let firstFailure;
  for (const superseding of args.reviews.slice(start)) {
    if (!amaReviewerFamilyForLogin(superseding.user?.login)
      || !['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'APPROVED'].includes(superseding.state)) continue;
    const proof = await originalReversalAuthorization({ ...args, superseding });
    if (proof.authorization) return proof;
    firstFailure ||= proof;
  }
  return firstFailure || { detail: 'no authoritative superseding snapshot' };
}

// get is an injected bounded JSON API reader. Compare caps are errors, not empty diffs.
async function fetchPrimaryChangeHistory({ repo, prNumber, headSha, get, rootDir, builderHead, persistAuthorizations = false, historyOnly = false,
  readLaneIdentityImpl = readLaneReversalIdentity, historyEnv }) {
  // Reuse only within this evaluation. The in-lease evaluation must re-read live state.
  const responses = new Map();
  const laneIdentityReads = new Map();
  const readLaneIdentity = args => {
    if (!laneIdentityReads.has(args.currentHeadSha)) {
      laneIdentityReads.set(args.currentHeadSha, Promise.resolve().then(() => readLaneIdentityImpl(args)));
    }
    return laneIdentityReads.get(args.currentHeadSha);
  };
  const read = (path) => {
    if (!responses.has(path)) responses.set(path, Promise.resolve().then(() => get(path)).then(result => {
      if (Array.isArray(result?.files) && result.files.length >= 300 && result.filesComplete !== true) {
        throw new Error(`incomplete file list: ${path}`);
      }
      return result;
    }));
    return responses.get(path);
  };
  // Bounded history reads omit signature payloads. Hydrate verification only
  // for web-flow provenance, binding it to the immutable commit in every proof.
  // Share successes and failures across proof scans without mutating raw reads.
  const commits = new Map();
  const readCommit = path => {
    if (!commits.has(path)) commits.set(path, read(path).then(async commit => {
      if (commit.committer?.login === 'web-flow' && get.commitVerification) {
        const verification = await get.commitVerification(path);
        if (verification.sha !== commit.sha) throw Object.assign(new Error('commit verification SHA mismatch'),
          { code: 'COMMIT_VERIFICATION_SHA_MISMATCH' });
        return { ...commit, commit: { ...commit.commit, verification: verification.verification } };
      }
      return commit;
    }));
    return commits.get(path);
  };
  const metadata = path => get.metadata ? get.metadata(path) : read(path);
  const readCommitHistory = path => get.commitHistory ? get.commitHistory(path) : read(path);
  // Patch-only snapshots need their exact merge base and complete inventory,
  // but their commit pages do not establish provenance. Keep those reads
  // separate from the full history and reuse snapshots across citations.
  // Reconstruct the inventory from trees, as with a full history read.
  const snapshots = new Map();
  const readFiles = path => {
    if (!get.compareFiles || !get.commitHistory) return read(path);
    if (!snapshots.has(path)) snapshots.set(path, get.compareFiles(path, undefined, { reuseProjection: false }).then(snapshot => {
      if (snapshot.filesComplete !== true || !Array.isArray(snapshot.files)) {
        throw new Error(`incomplete file list: ${path}`);
      }
      return snapshot;
    }));
    return snapshots.get(path);
  };
  const unknown = (reason, extra = {}) => ({ headSha, hasHammerCommits: null, reason, ...extra });
  try {
    if (!SHA.test(headSha || '')) return unknown('invalid head SHA');
    const pr = await read(`repos/${repo}/pulls/${prNumber}`);
    if (pr.head?.sha !== headSha) return unknown('live head changed during history read', { headMismatch: true });
    if (!SHA.test(pr.base?.sha || '')) return unknown('missing base SHA');
    const historyPath = `repos/${repo}/compare/${pr.base.sha}...${headSha}`;
    const history = await readCommitHistory(historyPath);
    if (!Array.isArray(history.commits) || history.commits.length !== history.total_commits
      || history.commits.some((commit) => !SHA.test(commit?.sha || '')
        || typeof commit?.commit?.message !== 'string')) return unknown('missing, malformed or capped commit history');
    let launchIndex = -1;
    let builderBoundary = null;
    let builderRebase = false;
    const untagged = history.commits.some((commit) => !isHammerCommit(commit)
      && hamCommitIdentityMatches(commit));
    if (untagged) {
      const launchHead = readPrimaryChangeLaunchHead(primaryChangeRoot({ rootDir }), repo, prNumber);
      if (launchHead) {
        // The opening identity is pinned by the build-completion ledger. CLI /
        // sibling callers fall back to the earliest GitHub review, not a head
        // named by a hammer-authored commit trailer or a later review.
        let boundary = builderHead;
        if (!SHA.test(boundary || '')) {
          const reviews = await read(`repos/${repo}/pulls/${prNumber}/reviews?per_page=100`);
          if (!Array.isArray(reviews) || reviews.length >= 100) return unknown('missing or capped builder review history');
          boundary = reviews.filter((review) => amaAllAuthoritativeReviewerLogins().includes(
            String(review.user?.login || '').replace(/\[bot\]$/, ''))).sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)))[0]?.commit_id;
        }
        if (!SHA.test(boundary || '')) return unknown('missing builder head for untagged hammer provenance');
        const ancestry = boundary === launchHead ? { status: 'identical' }
          : await metadata(`repos/${repo}/compare/${boundary}...${launchHead}`);
        if (!['ahead', 'identical'].includes(ancestry.status)) {
          return unknown('untagged hammer launch is outside builder history');
        }
        launchIndex = history.commits.findIndex((commit) => commit.sha === launchHead);
        if (launchIndex < 0) {
          launchIndex = await provePrimaryChangeLaunchRebase({ repo, prNumber, launchHead, history, read, readCommitHistory,
            metadata, exactFileChanges: get.exactFileChanges });
          if (launchIndex < 0) return unknown('untagged hammer launch is outside builder history');
          builderRebase = true;
        }
        builderBoundary = boundary;
      }
    }
    const hasLaneCandidates = history.commits.some(commit => isRemediationCommit(commit)
      || parseCommitTrailerValues(commit.commit.message)['worker-job-id']?.length);
    const laneOwners = hasLaneCandidates ? readLaneReversalOwners(primaryChangeRoot({ rootDir }), repo, prNumber) : [];
    // Known fix-all work remains protected without citations. Claimed waivers
    // also enter checking when the owner is missing, so they fail closed.
    // Ordinary builder remediation retains its existing classification.
    const isLaneClosure = commit => laneOwners.some(job =>
      (parseCommitTrailerValues(commit.commit.message)['worker-job-id'] || []).includes(job.jobId))
      || isRemediationCommit(commit) && parseCommitTrailers(commit.commit.message)['reversal-authorized-by'];
    const first = history.commits.find((commit, index) => isHammerCommit(commit,
      launchIndex >= 0 && index > launchIndex) || isLaneClosure(commit));
    const laneHistory = { ...(hasLaneCandidates && { laneReversalHistory: true }),
      ...(builderRebase && { builderRebase: true, builderBoundary }) };
    if (!first) return { headSha, hasHammerCommits: false, ...laneHistory };
    if (historyOnly) return { headSha, hasHammerCommits: true, ...laneHistory };
    if (first && (!first.parents?.length || first.parents.length > 2
      || !SHA.test(first.parents[0].sha))) return unknown('missing or unsupported first hammer parents');
    if (first && first.parents.length === 2) {
      const baseParent = await metadata(`repos/${repo}/compare/${first.parents[1].sha}...${pr.base.sha}`);
      if (!['ahead', 'identical'].includes(baseParent.status)) return unknown('hammer merge second parent is not in base ancestry');
    }
    // The actual first hammer parent includes every author commit, including
    // rebased author commits. A hammer-authored trailer cannot narrow it.
    const primaryHead = first.parents[0].sha;
    const primary = await readFiles(`repos/${repo}/compare/${pr.base.sha}...${primaryHead}`);
    if (!Array.isArray(primary.files)) return unknown('missing primary file list');
    let final = history;
    const mergeBase = primary.merge_base_commit?.sha;
    const comparisonMergeBase = history.merge_base_commit?.sha;
    if (!SHA.test(mergeBase || '') || !SHA.test(comparisonMergeBase || '')) {
      return unknown('primary or final merge base is missing');
    }
    let finalPatchesScoped = false;
    if (get.commitHistory && (!get.compareFiles || comparisonMergeBase === mergeBase)) {
      const full = await read(historyPath);
      if (full.total_commits !== history.total_commits
        || full.merge_base_commit?.sha !== comparisonMergeBase
        || !isDeepStrictEqual(full.commits, history.commits)) {
        return unknown('commit history changed during file collection');
      }
      final = full;
    }
    if (comparisonMergeBase !== mergeBase) {
      // Integrating main advances the PR comparison base, but cannot move the
      // protected author boundary. Prove both ancestry edges before reading
      // the final tree in the author's original merge-base coordinates.
      const baseAncestry = await metadata(`repos/${repo}/compare/${mergeBase}...${comparisonMergeBase}`);
      const authorAncestry = await metadata(`repos/${repo}/compare/${primaryHead}...${headSha}`);
      if (!['ahead', 'identical'].includes(baseAncestry.status)
        || baseAncestry.merge_base_commit?.sha !== mergeBase
        || !['ahead', 'identical'].includes(authorAncestry.status)
        || authorAncestry.merge_base_commit?.sha !== primaryHead) {
        return unknown('base integration is outside protected author ancestry');
      }
      const projected = `repos/${repo}/compare/${mergeBase}...${headSha}`;
      // A cited edited move can consume the destination patch outside the
      // author paths. Retain full patches whenever such authority is claimed.
      finalPatchesScoped = !!get.compareFiles && !history.commits.some(commit =>
        parseCommitTrailerValues(commit.commit.message)['reversal-authorized-by']?.length);
      final = get.compareFiles
        ? await get.compareFiles(projected, finalPatchesScoped ? projectedPatchScope(primary.files) : undefined)
        : await read(projected);
      if (final.merge_base_commit?.sha !== mergeBase) return unknown('projected final merge base differs');
    }
    const renameProofs = [];
    const primaryPathChanges = [];
    let renameProofReadFailed = false;
    // Missing paths need commit-level removal/rename evidence. A base-to-head
    // content match alone cannot attribute a rename to the hammer.
    for (const file of primary.files || []) {
      if (isTestPath(file.filename) || !primaryPathAbsent(file, final.files || [])) continue;
      const destinations = renameDestinations(file, final.files || []);
      const attribution = { path: file.filename, start: null, end: null, commits: [] };
      let candidateReadFailed = false;
      // Refusal details reuse commit-file metadata, without snapshot or
      // comment-history scans. Attribution never grants authority.
      const fullRange = history.commits.slice(history.commits.indexOf(first));
      // No destination can prove preservation: bound reads used only for
      // removal diagnostics, while keeping the full range for rename proof.
      const range = destinations.length ? fullRange : fullRange.slice(0, 20);
      if (range.length < fullRange.length) attribution.error = `diagnostic commit range truncated after 20 of ${fullRange.length} commits`;
      for (const candidate of range) {
        try {
          const commitPath = `repos/${repo}/commits/${candidate.sha}`;
          let commit = await read(commitPath);
          if (commit.sha !== candidate.sha || commit.commit?.message !== candidate.commit.message) continue;
          if (Array.isArray(commit.files) && (commit.files.length < 300 || commit.filesComplete === true)
            && commit.files.some(entry => entry.filename === file.filename && entry.status === 'removed'
              || entry.previous_filename === file.filename && entry.status === 'renamed')) {
            attribution.commits.push({ sha: commit.sha, author: commit.author?.login || commit.commit?.author?.name || null,
              pipelineRepair: null, repairKind: null });
          }
          if (!destinations.length) continue;
          commit = await readCommit(commitPath);
          if (!isHammerCommit(commit, true) || !hamCommitIdentityMatches(commit)
            || ![1, 2].includes(commit.parents?.length) || !SHA.test(commit.parents[0].sha || '')) continue;
          const destination = destinations.find(entry => commitRenamesBlob(commit, file.filename, entry.filename, file.sha));
          if (!destination) continue;
          const ancestry = commit.parents[0].sha === primaryHead ? { status: 'identical' }
            : await metadata(`repos/${repo}/compare/${primaryHead}...${commit.parents[0].sha}`);
          if (!['ahead', 'identical'].includes(ancestry.status)) continue;
          let baseParentProof;
          if (commit.parents.length === 2) {
            const parentSha = commit.parents[1].sha;
            if (!SHA.test(parentSha || '')) continue;
            const baseParent = await metadata(`repos/${repo}/compare/${parentSha}...${pr.base.sha}`);
            if (!['ahead', 'identical'].includes(baseParent.status)) continue;
            baseParentProof = { parentSha, baseSha: pr.base.sha, status: baseParent.status };
          }
          renameProofs.push({ source: file.filename, destination: destination.filename, commit,
            ...(baseParentProof ? { baseParentProof } : {}) });
          candidateReadFailed = false;
          break;
        } catch (error) {
          // Unavailable optional proof retains today's refusal; it must not
          // turn an existing decision into a new fail-closed condition.
          if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;
          if (destinations.length) candidateReadFailed = true;
        }
      }
      // Successful proof resolves earlier candidate failures for this path
      // only. Another path's unresolved proof must still prevent caching.
      renameProofReadFailed ||= candidateReadFailed;
      if (attribution.commits.length || attribution.error) primaryPathChanges.push(attribution);
    }
    const reversalAuthorizations = [];
    const rejectedReversalAuthorizations = [];
    const authorizedPairs = new Set();
    const closure = history.commits.slice(history.commits.findIndex((commit) => commit.sha === primaryHead) + 1);
    const candidates = closure.filter((candidate) => (isHammer(candidate) || isLaneClosure(candidate))
      && parseCommitTrailers(candidate.commit.message)['reversal-authorized-by']);
    const reviewList = candidates.length ? await read(`repos/${repo}/pulls/${prNumber}/reviews?per_page=100`) : [];
    // An incomplete list cannot prove a citation is current. Refuse its waiver,
    // while retaining the independently readable primary-change evidence.
    const reviews = Array.isArray(reviewList) && reviewList.length < 100 ? reviewList : [];
    // If primaryHead is not listed (compare excludes its base), verify each
    // candidate's parent is descended from the protected author head.
    for (const candidate of candidates) {
      const trailers = parseCommitTrailers(candidate.commit.message);
      for (const cite of reversalCitations(candidate.commit.message)) {
        const reject = (reason, detail) => {
          if (rejectedReversalAuthorizations.length < 10) rejectedReversalAuthorizations.push({
            commit: candidate.sha, review: cite[1], finding: Number(cite[2]), kind: cite[3] || 'blocking', reason,
            ...(detail ? { detail } : {}) });
        };
        try {
          const commit = await readCommit(`repos/${repo}/commits/${candidate.sha}`);
          const lane = !isHammer(candidate);
          const laneOwner = lane ? laneReversalOwner(commit, laneOwners) : null;
          const laneIdentity = lane && laneOwner ? await readLaneIdentity({
            repo, prNumber, currentHeadSha: commit.sha, rootDir,
          }) : null;
          const laneProof = lane ? { laneOwner, laneIdentity } : {};
          if (lane && !laneReversalIdentityMatches({ commit, ...laneProof })) {
            reject('lane-commit-provenance', laneReversalIdentityFailureDetail(laneIdentity)); continue;
          }
          // Stored/recommitted HAM waivers retain their existing proof path.
          // Lane commits must freshly prove their own exact-SHA attestation.
          const stored = !lane && persistAuthorizations
            ? await verifiedReversalRecord({ rootDir, repo, prNumber }, verifiedReversalIdentity(commit, cite[1])) : null;
          const review = stored?.authorization?.review
            || reviews.find((entry) => cite && [entry.node_id, entry.html_url].filter(Boolean).includes(cite[1]));
          if (!review) { reject(reviews === reviewList ? 'review-not-on-this-pull-request' : 'review-list-unreadable'); continue; }
          if (review.commit_id !== trailers['reviewed-head']) { reject('reviewed-head-mismatch'); continue; }
          const pair = `${candidate.sha}:${review.node_id || review.html_url}`;
          if (authorizedPairs.has(pair)) continue;
          authorizedPairs.add(pair);
          const recommitted = !lane && isRecommittedHammer(commit);
          if (commit.sha !== candidate.sha || commit.commit?.message !== candidate.commit.message
            || (!lane && !hamCommitIdentityMatches(commit) && !recommitted)
            || commit.parents?.length !== 1 || !SHA.test(commit.parents[0].sha)) { reject('commit-provenance'); continue; }
          const parentSha = commit.parents[0].sha;
          if (stored?.regions?.length) {
            const original = stored.authorization;
            if (verifiedReversalIdentity(original.commit, cite[1]) !== verifiedReversalIdentity(commit, cite[1])) {
              reject('verified-reversal-patch-differs'); continue;
            }
            const ancestry = await metadata(`repos/${repo}/compare/${primaryHead}...${parentSha}`);
            const parent = await readFiles(`repos/${repo}/compare/${mergeBase}...${parentSha}`);
            if (!['ahead', 'identical'].includes(ancestry.status)
              || parent.merge_base_commit?.sha !== mergeBase) { reject('review-outside-closure'); continue; }
            if (!commit.author?.login) {
              if (!await attestedReversal(commit, repo, read, prNumber)) { reject('commit-provenance'); continue; }
              commit.reversalAppAttested = true;
            }
            reversalAuthorizations.push({ commit, review, mergeBase, parentFiles: parent.files, reviewedFiles: original.reviewedFiles,
              rebased: true, originalAuthorization: original, verifiedRegions: stored.regions,
              completeFileLists: commit.filesComplete === true && parent.filesComplete === true
                && original.completeFileLists === true });
            continue;
          }
          let rebased = false;
          let superseding;
          if (!await isCurrentAuthoritativeFamilyReview(review, reviews, parentSha,
            (from, to) => metadata(`repos/${repo}/compare/${from}...${to}`))) {
            // REVERSALREBASE-01: a rebase rewrites the HAM commit, so its parent
            // no longer descends from the cited review head. Only that diverged
            // shape may use the rebase path. A superseded citation additionally
            // needs its original reversal pinned by a GitHub review snapshot.
            const ancestry = await metadata(`repos/${repo}/compare/${review.commit_id}...${parentSha}`);
            if (ancestry.status !== 'diverged') { reject('review-not-current'); continue; }
            superseding = firstSupersedingReview(review, reviews);
            rebased = true;
          }
          if (recommitted) {
            if (!rebased) { reject('rebased-commit-unproven', 'review head did not diverge from the HAM parent'); continue; }
            if (await attestedReversal(commit, repo, read, prNumber)) commit.reversalAppAttested = true;
            else if (!superseding) { reject('rebased-commit-unproven', 'missing App attestation or immutable original reversal'); continue; }
          }
          if (!lane && rebased && !commit.author?.login) {
            if (!await attestedReversal(commit, repo, read, prNumber)) { reject('commit-provenance'); continue; }
            commit.reversalAppAttested = true;
          }
          // The HAM parent stays inside the protected closure either way.
          const chain = [await metadata(`repos/${repo}/compare/${primaryHead}...${parentSha}`)];
          if (!rebased) chain.push(await metadata(`repos/${repo}/compare/${primaryHead}...${review.commit_id}`),
            await metadata(`repos/${repo}/compare/${review.commit_id}...${parentSha}`));
          if (!chain.every((entry) => ['ahead', 'identical'].includes(entry.status))) {
            reject('review-outside-closure');
            continue;
          }
          // The rebased review head keeps its own (older) merge base with the current base.
          const reviewPath = `repos/${repo}/compare/${rebased ? pr.base.sha : mergeBase}...${review.commit_id}`;
          let reviewed;
          if (rebased) {
            const oldBase = (await metadata(reviewPath)).merge_base_commit?.sha;
            if (!SHA.test(oldBase || '')) { reject('merge-base-mismatch'); continue; }
            reviewed = await readFiles(`repos/${repo}/compare/${oldBase}...${review.commit_id}`);
            if (reviewed.merge_base_commit?.sha !== oldBase) { reject('merge-base-mismatch'); continue; }
          } else reviewed = await readFiles(reviewPath);
          const parent = await readFiles(`repos/${repo}/compare/${mergeBase}...${parentSha}`);
          if ((!rebased && reviewed.merge_base_commit?.sha !== mergeBase)
            || parent.merge_base_commit?.sha !== mergeBase) { reject('merge-base-mismatch'); continue; }
          if (!Array.isArray(reviewed.files)
            || !Array.isArray(parent.files)) { reject('capped-file-list'); continue; }
          let originalAuthorization;
          if (superseding) {
            const proof = await recordedReversalAuthorization({ repo, review, reviews, superseding, commit, reviewed, mergeBase, read, readFiles, readCommitHistory, readCommit, metadata, prNumber,
              matchTrailers: recommitted, laneOwners, readLaneIdentityImpl: readLaneIdentity, rootDir });
            originalAuthorization = proof.authorization;
            if (!originalAuthorization) { reject(recommitted && !commit.reversalAppAttested
              ? 'rebased-commit-unproven' : 'original-reversal-not-proven-before-supersession', proof.detail); continue; }
            if (originalAuthorization.rebased && reversalPatchIdentity(reviewed.files) !== reversalPatchIdentity(parent.files)) {
              reject('parent-is-not-reviewed-head-rebase'); continue;
            }
          }
          let sourceRemediationPaths;
          if (rebased && !superseding && !lane && !recommitted && get.exactFileChanges && get.forcePushTimelinePage
            && parentSha === primaryHead && mergeBase === comparisonMergeBase
            && (reviewed.filesComplete === true || reviewed.files.length < 300)
            && (parent.filesComplete === true || parent.files.length < 300)
            && reversalPatchIdentity(reviewed.files) !== reversalPatchIdentity(parent.files)) {
            const reviewedHistory = await readCommitHistory(`repos/${repo}/compare/${reviewed.merge_base_commit.sha}...${review.commit_id}`);
            if (reviewedHistory.merge_base_commit?.sha === reviewed.merge_base_commit.sha
              && reviewedHistory.total_commits === reviewed.total_commits
              && Array.isArray(reviewedHistory.commits) && reviewedHistory.total_commits === reviewedHistory.commits.length) {
              sourceRemediationPaths = await proveSourceRemediationParent({
                repo, prNumber, rootDir: primaryChangeRoot({ rootDir }), review,
                oldBase: reviewed.merge_base_commit.sha, mergeBase, reviewedCommits: reviewedHistory.commits,
                history: history.commits, commit, primaryHead, parentFiles: parent.files, reviewedFiles: reviewed.files,
                exactFileChanges: get.exactFileChanges,
                compareBase: (from, to) => metadata(`repos/${repo}/compare/${from}...${to}`),
                loadTimelinePage: cursor => get.forcePushTimelinePage(repo, prNumber, cursor), env: historyEnv,
              });
            }
          }
          const authorization = { commit, review, mergeBase, reviewedFiles: reviewed.files, parentFiles: parent.files,
            ...laneProof,
            completeFileLists: reviewed.filesComplete === true && parent.filesComplete === true && commit.filesComplete === true,
            ...(originalAuthorization ? { originalAuthorization } : {}),
            ...(sourceRemediationPaths ? { sourceRemediationPaths } : {}),
            ...(rebased ? { rebased: true } : {}) };
          reversalAuthorizations.push(authorization);
          if (!lane && !sourceRemediationPaths && persistAuthorizations) {
            const regions = verifiedReversalRegions(primary.files, authorization);
            if (regions.length) await verifiedReversalRecord({ rootDir, repo, prNumber },
              verifiedReversalIdentity(commit, cite[1]), { authorization, regions });
          }
        } catch (error) {
          if (error?.primaryChangeReadFailed === true || error?.code === 'HISTORY_READ_INVALID' || error?.authOutage === true
            || isGitHubRateLimitError(error)
            || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || isTransientGhError(error)) throw error;
          reject(error?.code === 'COMMIT_VERIFICATION_SHA_MISMATCH' ? 'commit-provenance' : 'unverifiable');
          // A stale/deleted citation refuses only this waiver, never the whole
          // protected author diff. Later candidates can still be evaluated.
        }
      }
    }
    let testChanges = null;
    try {
      const primaryChanges = changes(primary.files);
      const aliases = new Map([...primaryChanges].map(([path, change]) => [change.filename, path]));
      const finalChanges = changes(final.files, evidencePaths(primaryChanges, final.files), aliases);
      testChanges = testRegionsChanged(primaryChanges, finalChanges);
    } catch { /* Retain raw evidence; the evaluator fails closed on unsupported patches. */ }
    return { headSha, hasHammerCommits: true, primaryHead, mergeBase, ...laneHistory,
      ...(comparisonMergeBase !== mergeBase ? { comparisonMergeBase } : {}),
      ...(finalPatchesScoped ? { finalPatchesScoped } : {}),
      ...(pr.base.ref ? { baseSha: pr.base.sha, baseRef: pr.base.ref } : {}),
      ...(builderBoundary ? { builderBoundary } : {}),
      // Retain the trusted range for rename proof and refusal attribution.
      diagnosticCommitRange: history.commits.slice(history.commits.indexOf(first)).map(commit => ({ sha: commit.sha })),
      testRegionsChanged: testChanges,
      ...(renameProofs.length ? { renameProofs } : {}),
      ...(primaryPathChanges.length ? { primaryPathChanges } : {}),
      ...(renameProofReadFailed ? { renameProofReadFailed: true } : {}),
      ...(reversalAuthorizations.length ? { reversalAuthorizations } : {}),
      ...(rejectedReversalAuthorizations.length ? { rejectedReversalAuthorizations } : {}),
      completeFileLists: primary.filesComplete === true && final.filesComplete === true,
      primaryFiles: primary.files, finalFiles: final.files };
  } catch (error) {
    return unknown(historyReadFailureReason(error),
      { readFailed: true, historyReadFailed: true, ...historyReadTimeoutEvidence(error) });
  }
}

// HAMPREDICATE-01: attribute a refusal after evaluation, so an unavailable
// diagnostic never becomes a new merge gate. Compare snapshots in merge-base
// coordinates: a later commit which leaves the region alone gets no attribution.
async function describeRevertedRegions(args, evidence, refusal, { locateRemoval = false } = {}) {
  const { repo, prNumber, get, signal } = args;
  const regions = refusal.missingEvidence.regions || [];
  const diagnostics = regions.map(region => ({ path: refusal.path, ...region, commits: [] }));
  if (!diagnostics.length) diagnostics.push({ path: refusal.path, start: null, end: null, commits: [] });
  const cache = new Map();
  const bounded = operation => {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); })
        .then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  };
  const read = path => {
    signal.throwIfAborted();
    if (!cache.has(path)) cache.set(path, bounded(() => get(path)).then(result => {
      signal.throwIfAborted();
      if (Array.isArray(result?.files) && result.files.length >= 300 && result.filesComplete !== true) {
        throw new Error('diagnostic snapshot capped');
      }
      return result;
    }));
    return cache.get(path);
  };
  const signature = (files, region) => {
    if (region.start === null) return JSON.stringify(files.filter(file =>
      (file.previous_filename || file.filename) === region.path));
    return JSON.stringify(patchSegments(files, region.path, new Map()).segments
      .filter(segment => region.start === region.end
        ? segment.old <= region.start && segment.oldEnd >= region.start
        : segment.old < region.end && segment.oldEnd > region.start)
      .map(segment => [segment.old, segment.oldEnd, segment.lines]));
  };
  let previous = evidence.primaryFiles;
  try {
    const protectedChange = locateRemoval ? preservationChanges(evidence.primaryFiles, new Set([refusal.path])).get(refusal.path) : null;
    const aliases = protectedChange ? new Map([[protectedChange.filename, refusal.path]]) : null;
    let range = evidence.diagnosticCommitRange;
    if (!Array.isArray(range)) {
      // Older stored evidence remains valid. Fill only its missing diagnostics.
      const history = await read(`repos/${repo}/compare/${evidence.mergeBase}...${evidence.headSha}`);
      if (!Array.isArray(history.commits) || history.commits.length !== history.total_commits
        || history.merge_base_commit?.sha !== evidence.mergeBase) throw new Error('diagnostic commit range incomplete');
      const first = history.commits.findIndex(commit => commit.parents?.[0]?.sha === evidence.primaryHead);
      if (first < 0) throw new Error('diagnostic primary boundary unavailable');
      range = history.commits.slice(first);
    }
    if (!range.length) throw new Error('commit range unavailable');
    let comments, rounds;
    // Diagnostics are best effort. Bound intermediate snapshot/commit reads
    // without changing the independently computed preservation verdict.
    const maxDiagnosticCommits = 20;
    for (const entry of range.slice(0, maxDiagnosticCommits)) {
      signal.throwIfAborted();
      const snapshot = entry.sha === evidence.headSha ? { files: evidence.finalFiles, merge_base_commit: { sha: evidence.mergeBase } }
        : await read(`repos/${repo}/compare/${evidence.mergeBase}...${entry.sha}`);
      if (snapshot.merge_base_commit?.sha !== evidence.mergeBase) throw new Error('diagnostic merge base differs');
      if (locateRemoval) {
        const candidate = preservationChanges(snapshot.files, new Set([refusal.path]), aliases,
          { ignoreBlankRemovals: false }).get(refusal.path);
        const lost = refusedRegions(protectedChange, candidate, () => false);
        for (const region of diagnostics) {
          const missing = lost.some(unit => unit.start === region.start && unit.end === region.end);
          if (!missing) delete region.removalCommit;
          else region.removalCommit ||= entry.sha;
        }
        previous = snapshot.files;
        continue;
      }
      changes(snapshot.files);
      const touched = diagnostics.filter(region => signature(previous, region) !== signature(snapshot.files, region));
      if (touched.length) {
        const commit = await read(`repos/${repo}/commits/${entry.sha}`);
        if (commit.sha !== entry.sha) throw new Error('diagnostic commit differs');
        let pipelineRepair = null, repairKind = null;
        try {
          rounds ??= await bounded(() => readCompletedRemediationRounds(primaryChangeRoot(args), repo, prNumber));
          if (rounds.some(round => round.resultingHeadSha === entry.sha)) {
            pipelineRepair = true; repairKind = 'completed remediation round';
          } else {
            comments ??= await read(`repos/${repo}/issues/${prNumber}/comments?per_page=100`);
            if (!Array.isArray(comments) || comments.length >= 100) throw new Error('diagnostic comments incomplete');
            pipelineRepair = comments.some(comment => exactHammerValidation(comment, entry.sha));
            if (pipelineRepair) repairKind = 'hammer audit';
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error?.primaryChangeReadFailed === true || error?.authOutage === true
            || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || isTransientGhError(error)) throw error;
          // Unknown classification remains diagnostic only.
        }
        const attribution = { sha: entry.sha, author: commit.author?.login || commit.commit?.author?.name || null,
          pipelineRepair, repairKind };
        for (const region of touched) region.commits.push(attribution);
      }
      previous = snapshot.files;
    }
    if (range.length > maxDiagnosticCommits) throw new Error(`diagnostic commit range truncated after ${maxDiagnosticCommits} of ${range.length} commits`);
  } catch (error) {
    if (error?.primaryChangeReadFailed === true || error?.authOutage === true
      || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || isTransientGhError(error)) throw error;
    for (const region of diagnostics) region.error = String(error.message || error);
  }
  return diagnostics;
}

// Branch maintenance needs only complete-history classification, without merge proofs.
export async function fetchPrimaryChangeHistoryClassification(args) {
  return fetchPrimaryChangeHistory({ ...args, historyOnly: true });
}

// Every production primary-change read also proves the independent cost gate.
// Keep history failures distinct and retain the existing terminal-state handling.
export async function fetchPrimaryChange(args, options = {}) {
  try {
    const timeoutMs = options.contextTimeoutMs ?? loadAwareTimeoutMs(HISTORY_CONTEXT_TIMEOUT_MS);
    return await withHistoryReadBudget(async signal => {
      let source = args.get.withSignal ? args.get.withSignal(signal) : args.get;
      if (source.withProgress && primaryChangeStoreOwned(primaryChangeRoot(args))) {
        source = source.withProgress({ rootDir: primaryChangeRoot(args),
          repo: args.repo, prNumber: args.prNumber, headSha: args.headSha });
      }
      const read = method => (...values) => withHistoryReadBudget(() => method(...values), { signal, timeoutMs });
      const get = Object.assign(read(source), { persistPrimaryChange: source.persistPrimaryChange });
      for (const method of ['metadata', 'commitVerification', 'commitHistory', 'compareFiles', 'regularDataFile',
        'exactFileChanges', 'forcePushTimelinePage']) {
        if (source[method]) get[method] = read(source[method].bind(source));
      }
      return collectPrimaryChange({ ...args, get, signal, historyEnv: source.env ?? args.env }, options);
    }, { signal: args.signal, timeoutMs });
  } catch (error) {
    return { headSha: args.headSha, hasHammerCommits: null, readFailed: true, historyReadFailed: true,
      ...historyReadTimeoutEvidence(error),
      reason: historyReadFailureReason(error) };
  }
}

async function collectPrimaryChange(args, {
  fetchCiCostImpl = fetchCiCost, proveDerivedArtifactsImpl = proveDerivedArtifacts,
  proveGeneratedBlocksImpl = proveGeneratedBlocks,
  proveLegacyGeneratedPreservationImpl = proveLegacyGeneratedPreservation,
  proveMigrationRenumbersImpl = proveMigrationRenumbers,
  fetchDeadCodeSourcesImpl = fetchDeadCodeSources,
} = {}) {
  let history;
  if (args.get.persistPrimaryChange && primaryChangeStoreOwned(primaryChangeRoot(args))) {
    try {
      const pr = await args.get(`repos/${args.repo}/pulls/${args.prNumber}`);
      if (pr.head?.sha !== args.headSha || !SHA.test(pr.base?.sha || '')) {
        return { headSha: args.headSha, hasHammerCommits: null, headMismatch: true };
      }
      const comparison = await args.get.metadata(`repos/${args.repo}/compare/${pr.base.sha}...${args.headSha}`);
      if (!SHA.test(comparison.merge_base_commit?.sha || '')) throw new Error('missing merge base');
      // Reviews and dispatcher provenance can change without a head move.
      // Include them so unverified finding waivers cannot survive supersession.
      const reviewsPath = `repos/${args.repo}/pulls/${args.prNumber}/reviews?per_page=100`;
      const reviews = await args.get(reviewsPath);
      const reviewKey = createHash('sha256').update(JSON.stringify(reviews)).digest('hex');
      const launchHead = readPrimaryChangeLaunchHead(primaryChangeRoot(args), args.repo, args.prNumber);
      history = await storedPrimaryChange({ ...args, rootDir: primaryChangeRoot(args),
        baseSha: pr.base.sha, mergeBase: comparison.merge_base_commit.sha, reviewKey, launchHead },
      () => fetchPrimaryChangeHistory({ ...args, rootDir: primaryChangeRoot(args), persistAuthorizations: true, get: Object.assign(
        path => path === `repos/${args.repo}/pulls/${args.prNumber}` ? Promise.resolve(pr) : path === reviewsPath ? Promise.resolve(reviews) : args.get(path),
        { metadata: args.get.metadata, commitVerification: args.get.commitVerification,
          commitHistory: args.get.commitHistory, compareFiles: args.get.compareFiles,
          exactFileChanges: args.get.exactFileChanges, forcePushTimelinePage: args.get.forcePushTimelinePage }) }));
    } catch (error) {
      return { headSha: args.headSha, hasHammerCommits: null, readFailed: true, historyReadFailed: true,
        ...historyReadTimeoutEvidence(error), reason: historyReadFailureReason(error) };
    }
  } else history = await fetchPrimaryChangeHistory(args);
  args.signal.throwIfAborted();
  if (![true, false].includes(history.hasHammerCommits) || history.headMismatch) return history;
  const ciCost = await fetchCiCostImpl({ ...args, get: path =>
    args.get.metadata && path.includes('/compare/') ? args.get.metadata(path) : args.get(path) });
  args.signal.throwIfAborted();
  const guardEvidence = await fetchGuardReversals(args, history);
  args.signal.throwIfAborted();
  const derivedArtifacts = await proveDerivedArtifactsImpl({ ...args, rootDir: primaryChangeRoot(args) }, history);
  args.signal.throwIfAborted();
  const evidence = { ...history, ciCost, ...guardEvidence, ...(derivedArtifacts.length ? { derivedArtifacts } : {}) };
  const result = { ...evidence, ...await fetchGuardReviewSnapshots(args, evidence) };
  args.signal.throwIfAborted();
  // Base integration reads protected paths first. A syntactic move may need
  // a destination patch outside that projection, only after a region fails.
  if (result.finalPatchesScoped && args.get.compareFiles
    && checkPrimaryChange(result, args.headSha).reason === 'primary-change-reverted'
    && [...preservationChanges(result.primaryFiles).values()].some(change =>
      !change.renamed && !change.opaque && !isTestPath(change.filename) && change.regions.some(isMoveInsertion))) {
    try {
      const destinationPatches = await args.get.compareFiles(`repos/${args.repo}/compare/${result.mergeBase}...${args.headSha}`);
      if (destinationPatches.merge_base_commit?.sha === result.mergeBase && destinationPatches.filesComplete === true) {
        result.finalFiles = destinationPatches.files;
        result.finalPatchesScoped = false;
      }
    } catch { args.signal.throwIfAborted(); } // The protected projection still supplies the original refusal.
  }
  // Failed optional attempts record structured diagnostics on this transient
  // result as well; retain them through the predicate and refusal audits.
  const migrationRenumberProofs = await proveMigrationRenumbersImpl(args, result);
  args.signal.throwIfAborted();
  if (migrationRenumberProofs.length) result.migrationRenumberProofs = migrationRenumberProofs;
  // Outside the history cache: a missing sandbox/checkout is retryable optional
  // evidence, and an old cached refusal must benefit without manual invalidation.
  for (let attempt = 0; attempt < (result.primaryFiles?.length || 0); attempt++) {
    const refusal = checkPrimaryChange(result, args.headSha, { strictNonBlockingRemediation: true });
    if (refusal.reason !== 'primary-change-reverted') break;
    const proofArgs = { ...args, rootDir: primaryChangeRoot(args) };
    const projection = await proveCatalogProjection(proofArgs, result, refusal);
    args.signal.throwIfAborted();
    if (projection?.headMismatch) return { ...result, headMismatch: true };
    if (projection?.proof) {
      result.repository = args.repo;
      result.catalogProjectionProof = projection.proof;
      continue;
    }
    let catalogProof;
    if (args.repo === CATALOG_REPO && refusal.path === CATALOG_PATH
      && refusal.missingEvidence?.evidence === 'reversal-authorization') {
      const { file, segments } = patchSegments(result.primaryFiles, CATALOG_PATH, new Map());
      const final = result.finalFiles.find(entry => entry.filename === CATALOG_PATH);
      if (file?.status === 'modified' && !file.previous_filename && final?.status === 'modified'
        && !final.previous_filename && typeof final.patch === 'string') {
        const candidates = segments.filter(segment => segment.old === segment.oldEnd && segment.lines.length === 1
          && refusal.missingEvidence.regions.some(unit => unit.start === segment.old && unit.end === segment.old));
        if (candidates.length === 1) catalogProof = await proveCatalogFieldMove(proofArgs, result, candidates[0]);
      }
    }
    const proofs = catalogProof ? [catalogProof] : await proveGeneratedBlocksImpl(proofArgs, result, refusal);
    args.signal.throwIfAborted();
    const previous = result.generatedBlockProofs || [];
    const added = proofs.filter(proof => !previous.some(entry => JSON.stringify(entry) === JSON.stringify(proof)));
    if (added.length) {
      result.generatedBlockProofs = [...previous, ...added];
      continue;
    }
    const legacyProof = await proveLegacyGeneratedPreservationImpl(proofArgs, result, refusal);
    args.signal.throwIfAborted();
    if (!legacyProof) break;
    result.repository = args.repo;
    result.legacyGeneratedProofs = [...(result.legacyGeneratedProofs || []), legacyProof];
  }
  // PRIMARYDEADCODE-01: content for the derived dead-code proof, read only
  // for a path the coverage check still refuses. No new read ends the loop.
  for (let attempt = 0; attempt < (result.primaryFiles?.length || 0); attempt++) {
    const refusal = checkPrimaryChange(result, args.headSha, { strictNonBlockingRemediation: true });
    if (refusal.reason !== 'primary-change-reverted' || refusal.missingEvidence?.evidence !== 'reversal-authorization') break;
    const sources = await fetchDeadCodeSourcesImpl(args, result, refusal.path, refusal.missingEvidence.regions || []);
    args.signal.throwIfAborted();
    if (!sources.length) break;
    result.deadCodeSources = [...(result.deadCodeSources || []), ...sources];
  }
  if (result.hasHammerCommits && checkPrimaryChange(result, args.headSha, { strictNonBlockingRemediation: false }).reason === 'primary-change-reverted') {
    const receipt = readPrimaryReversalReview(primaryChangeRoot(args), args);
    if (receipt?.state === 'posted') {
      const reviews = await args.get(`repos/${args.repo}/pulls/${args.prNumber}/reviews?per_page=100`);
      const review = verifyPrimaryReversalReview(receipt, reviews);
      if (review) result.primaryReversalReview = review;
    }
  }
  return result;
}

// Explicit operator context only. Merge-authority callers use fetchPrimaryChange
// and never pay for diagnostic snapshots, even when a refused head is reused.
export async function fetchPrimaryChangeContext(args, {
  strictNonBlockingRemediation = false, diagnosticTimeoutMs = loadAwareTimeoutMs(15000),
  createDiagnosticReaderImpl = createHistoryReader, ...options
} = {}) {
  const evidence = await fetchPrimaryChange(args, options);
  const refusal = checkPrimaryChange(evidence, args.headSha, { strictNonBlockingRemediation });
  if (refusal.reason !== 'primary-change-reverted') return evidence;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException('diagnostic time budget exhausted', 'TimeoutError')), diagnosticTimeoutMs);
  const signal = args.signal ? AbortSignal.any([args.signal, deadline.signal]) : deadline.signal;
  try {
    evidence.revertedRegionDiagnostics = await describeRevertedRegions({ ...args, signal,
      get: createDiagnosticReaderImpl({ signal }) }, evidence, refusal);
    args.signal?.throwIfAborted();
    return evidence;
  } finally { clearTimeout(timer); }
}
