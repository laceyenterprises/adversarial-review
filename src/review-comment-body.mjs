// Posted-review comment body assembly.
import { mapUnfencedReviewLines, maskReviewFences } from './kernel/review-markdown.mjs';
import { parseDiffEntries } from './reviewer-util.mjs';
//
// ARC-10: extracted from `reviewer.mjs`. This module owns the shape of what
// lands on GitHub — the canonical `## Adversarial Review` marker heading, the
// advisory-only variant, and the audit blocks that sit between the heading and
// the model's own text. `reviewer.mjs` re-exports every symbol here through its
// `__test__` handle, so its public surface is unchanged.
//
// The marker heading is load-bearing in both directions: downstream code
// locates an adversarial review by matching it, and the verdict and
// blocking-finding parsers key on the `## Verdict` / `## Blocking issues`
// headings that follow. Anything inserted between them must therefore be a
// blockquote, never a heading — heading-level drift in review bodies has
// already broken those parsers once (adversarial-review#521).

const VERDICT_MODE_ENFORCE = 'enforce';
const VERDICT_MODE_ADVISORY_ONLY = 'advisory-only';
const ENFORCE_REVIEW_HEADER_RE = /^## Adversarial Review — .+ \(.+\)$/;
const ADVISORY_ONLY_REVIEW_HEADER_RE = /^## Adversarial Review \(advisory-only\) — .+ \(.+\)$/;
const ANY_ADVERSARIAL_REVIEW_HEADER_RE = /^##\s+Adversarial Review\b.*$/;

function normalizeVerdictMode(mode) {
  return String(mode || '').trim() === VERDICT_MODE_ADVISORY_ONLY
    ? VERDICT_MODE_ADVISORY_ONLY
    : VERDICT_MODE_ENFORCE;
}

function buildReviewCommentHeader({ reviewerMetadata, verdictMode }) {
  const mode = normalizeVerdictMode(verdictMode);
  if (mode === VERDICT_MODE_ADVISORY_ONLY) {
    // Keep the canonical `## Adversarial Review` marker heading and displayName in
    // advisory mode so the same heuristic used to locate enforce reviews still finds
    // advisory-only reviews; append the advisory disclaimer beneath it.
    return `## Adversarial Review (advisory-only) — ${reviewerMetadata.displayName} (${reviewerMetadata.reviewerIdentity})\n\n` +
      `**Advisory-only review** — findings below are informational; no automated remediation will run.\n\n`;
  }
  return `## Adversarial Review — ${reviewerMetadata.displayName} (${reviewerMetadata.reviewerIdentity})\n\n`;
}

function classifyReviewCommentHeader(reviewBody) {
  const [firstLine = ''] = String(reviewBody || '').split(/\r?\n/, 1);
  if (ADVISORY_ONLY_REVIEW_HEADER_RE.test(firstLine)) {
    return {
      isAdversarialReview: true,
      verdictMode: VERDICT_MODE_ADVISORY_ONLY,
      advisoryOnly: true,
    };
  }
  if (ENFORCE_REVIEW_HEADER_RE.test(firstLine)) {
    return {
      isAdversarialReview: true,
      verdictMode: VERDICT_MODE_ENFORCE,
      advisoryOnly: false,
    };
  }
  return {
    isAdversarialReview: false,
    verdictMode: null,
    advisoryOnly: false,
  };
}

function startsWithReviewCommentHeader(reviewBody) {
  const [firstLine = ''] = String(reviewBody || '').trimStart().split(/\r?\n/, 1);
  return ANY_ADVERSARIAL_REVIEW_HEADER_RE.test(firstLine.trim());
}

function insertAfterExistingReviewHeader(reviewBody, insertText) {
  const text = String(reviewBody || '').trimStart();
  const block = String(insertText || '');
  if (!block) return text;

  const lineBreakMatch = text.match(/\r?\n/);
  if (!lineBreakMatch) {
    return `${text}\n\n${block}`;
  }

  const headerLine = text.slice(0, lineBreakMatch.index);
  const rest = text
    .slice(lineBreakMatch.index + lineBreakMatch[0].length)
    .replace(/^(?:[ \t]*\r?\n)+/, '');
  return `${headerLine}\n\n${block}${rest}`;
}

function buildReviewCommentBody({
  reviewerMetadata,
  verdictMode,
  execution = null,
  waiverAuditBlock = '',
  reviewModeAuditBlock = '',
  workspaceDiffOnly = false,
  reviewText,
  publicHygiene = false,
}) {
  let text = String(reviewText || '');
  const workspace = workspaceDiffOnly ? '> Review workspace: diff-only (no local snapshot of the reviewed commit).\n\n' : '';
  if (publicHygiene) {
    if (startsWithReviewCommentHeader(text)) {
      text = text.trimStart().replace(/^[^\r\n]*(?:\r?\n|$)\s*/, '');
    }
    return buildReviewCommentHeader({
      reviewerMetadata: { displayName: 'Code reviewer', reviewerIdentity: 'automated' },
      verdictMode,
    }) + workspace + text;
  }
  // Blockquote lines only, never headings: the verdict and blocking-finding
  // parsers key on `## Verdict` / `## Blocking issues`, and a heading inserted
  // above them has broken parsing before (adversarial-review#521).
  // Labelled fields (REVIEWPROV-01): harness is the execution runtime, and a
  // runtime that was sent no effort/thinking level prints `n/a`, never `none`.
  const stamp = execution
    ? `> Reviewer: harness ${execution.harness || 'unknown'} · model ${execution.model || 'unknown'} · effort ${execution.effort || 'n/a'}\n\n`
    : '';
  const auditBlocks = `${stamp}${workspace}${String(waiverAuditBlock || '')}${String(reviewModeAuditBlock || '')}`;
  if (startsWithReviewCommentHeader(text)) {
    return insertAfterExistingReviewHeader(text, auditBlocks);
  }

  const header = buildReviewCommentHeader({ reviewerMetadata, verdictMode });
  return header + auditBlocks + text;
}

const FINDING_PROSE_LINE_RE = /^[ \t]*(?:-[ \t]+)?\*\*(?:Problem|Why it matters|Recommended fix)(?::\*\*|\*\*:)/i;
const QUOTED_SPAN_RE = /`([^`]+)`|"([^"\r\n]+)"|\u201c([^\u201d\r\n]+)\u201d/g;

// Simplify citation-only markup on finding prose fields. Keep titles, paths,
// line anchors, fenced excerpts and inline code evidence as rendered.
function renderReviewWithoutPrivateReferences(body, hitLine) {
  let findingSection = false;
  const candidate = mapUnfencedReviewLines(body, (line) => {
    if (/^##[ \t]+/.test(line)) {
      findingSection = /^##[ \t]+(?:Blocking|Non[- ]blocking)[ \t]+Issues?[ \t]*\r?$/i.test(line);
    }
    if (!findingSection || !FINDING_PROSE_LINE_RE.test(line)) {
      return line;
    }
    // Leave a line with ambiguous inline code delimiters intact.
    if (/(?:``|\\`)/.test(line) || (line.match(/`/g)?.length ?? 0) % 2 !== 0) return line;
    return line.split(/(`[^`]+`)/).map((prose, index) => index % 2 ? prose : prose
      .replace(/(?<!!)\[((?:ticket|issue|tracker) reference)\]\(<?https?:\/\/[^\s()<>\r\n]+>?\)/gi, '$1')
      .replace(/[ \t]+\((?:see (?:ticket|issue)|(?:ticket|issue) reference) [A-Z][A-Z0-9]+-\d+\)/g, '')).join('');
  });
  // Only spend a second scan when the renderer could change the reported line.
  return candidate.split('\n')[hitLine - 1] !== body.split('\n')[hitLine - 1] ? candidate : body;
}

// The scanner reports a line, not the span. Keep the original offsets so
// publication can replace just the confirmed quote on that line.
function findReviewPublicQuoteSpans(body, hitLine) {
  const lines = maskReviewFences(body).split('\n');
  const line = lines[hitLine - 1];
  if (!line || !FINDING_PROSE_LINE_RE.test(line)) return [];
  const section = lines.slice(0, hitLine - 1).findLast(value => /^##[ \t]+/.test(value));
  if (!/^##[ \t]+(?:Blocking|Non[- ]blocking)[ \t]+Issues?[ \t]*\r?$/i.test(section ?? '')) return [];
  if (/(?:``|\\[`"])/.test(line) || (line.match(/`/g)?.length ?? 0) % 2 !== 0) return [];
  return [...line.matchAll(QUOTED_SPAN_RE)].map(match => {
    const [quote, code, ascii, curly] = match;
    return { quote, text: code ?? ascii ?? curly, offset: match.index };
  });
}

// Host-specific tokens the reviewer may write itself: absolute paths with two
// or more segments, home-directory forms and drive-letter paths.
const HOST_PATH_RE = new RegExp([
  String.raw`(?<![\w])[A-Za-z]:[\\/][^\s\`'"<>()]*[^\s\`'"<>().,;:!?]`,
  String.raw`(?:%[A-Za-z]+%|\$\{?HOME\}?|~[\w.-]*)(?=[\\/]|$|[\s\`'"<>().,;:!?])(?:[\\/][\w.@+=%$~-]+)*`,
  String.raw`(?<![\w.~:/\\-])(?:\/[\w.@+=%$~-]+){2,}\/?`,
].join('|'), 'g');
const TEMP_PATH_RE = /^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)(?:\/|$)|[\\/]Temp(?:[\\/]|$)/i;
const HOME_PATH_RE = /^(?:~|\$\{?HOME\}?|%[A-Za-z]+%|\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])/i;

function describeHostPath(path) {
  if (TEMP_PATH_RE.test(path)) return 'the OS temporary-directory path';
  if (HOME_PATH_RE.test(path)) return 'a user home-directory path';
  return 'an absolute host path';
}

function plainHostPathSpans(prose, offset) {
  const spans = [];
  for (const match of prose.matchAll(HOST_PATH_RE)) {
    const token = match[0];
    const before = prose[match.index - 1];
    const after = prose.slice(match.index + token.length);
    if (before && !/[ \t]/.test(before)) continue;
    if (!/^[.,;:!?]*(?:[ \t\r]|$)/.test(after)) continue;
    const text = token.replace(/[.,;:!?]+$/, '');
    spans.push({ text, path: text, offset: offset + match.index });
  }
  return spans;
}

// Collect complete path tokens on an eligible line for a scanner probe.
// Delimited evidence qualifies only when its entire contents are one path.
function findReviewHostPathSpans(body, hitLine) {
  const lines = maskReviewFences(body).split('\n');
  const line = lines[hitLine - 1];
  if (!line) return [];
  const section = lines.slice(0, hitLine - 1).findLast(value => /^##[ \t]+/.test(value)) ?? '';
  const findingProse = FINDING_PROSE_LINE_RE.test(line)
    && /^##[ \t]+(?:Blocking|Non[- ]blocking)[ \t]+Issues?[ \t]*\r?$/i.test(section);
  const summaryProse = /^##[ \t]+Summary[ \t]*\r?$/i.test(section)
    && line.trim() !== '' && !/^(?:#|[ \t]*(?:```|~~~))/.test(line);
  if (!findingProse && !summaryProse) return [];
  if (/(?:``|\\[`"])/.test(line)) return [];

  const spans = [];
  let offset = 0;
  for (const match of line.matchAll(QUOTED_SPAN_RE)) {
    const prose = line.slice(offset, match.index);
    if (/[`"“”]/.test(prose)) return [];
    spans.push(...plainHostPathSpans(prose, offset));
    const [text, code, ascii, curly] = match;
    const path = code ?? ascii ?? curly;
    const token = [...path.matchAll(HOST_PATH_RE)][0];
    if (token?.[0] === path) spans.push({ text, path, offset: match.index });
    offset = match.index + text.length;
  }
  const tail = line.slice(offset);
  if (/[`"“”]/.test(tail)) return [];
  spans.push(...plainHostPathSpans(tail, offset));
  return spans;
}

function renderReviewWithoutHostPath(body, hitLine, span) {
  return replaceReviewSpan(body, hitLine, span.offset, span.text, describeHostPath(span.path));
}

function* changedDiffLines(diff) {
  for (const { parsed, oldPath, newPath, patch } of parseDiffEntries(diff)) {
    if (!parsed) continue;
    let oldLine = 0;
    let newLine = 0;
    for (const line of patch.split('\n')) {
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
      } else if (line[0] === '+' && newLine > 0) {
        yield diffLineSource(line, newPath, newLine, 'added');
        newLine += 1;
      } else if (line[0] === '-' && oldLine > 0) {
        yield diffLineSource(line, oldPath, oldLine, 'removed');
        oldLine += 1;
      } else if (line[0] === ' ' && oldLine > 0 && newLine > 0) {
        oldLine += 1;
        newLine += 1;
      }
    }
  }
}

function diffLineSource(line, path, lineNumber, side) {
  const anchor = `${path}:${lineNumber}`;
  const label = /^[\w./-]+$/.test(path) ? anchor : `\`${anchor}\``;
  return {
    text: line.slice(1),
    location: /[`\p{Cc}]/u.test(path) ? null : `${label} on the ${side} side of the reviewed diff`,
  };
}

// A unique source occurrence makes this quote independently identifiable,
// including when another value appears on the same diff line.
function publicQuoteReference(text, { diff, title, body }) {
  if (!text.trim()) return null;
  const sources = changedDiffLines(diff);
  const alternatives = [
    String(title ?? '').split('\n').map((value, index) => ({ text: value, location: `PR title line ${index + 1}` })),
    String(body ?? '').split('\n').map((value, index) => ({ text: value, location: `PR description line ${index + 1}` })),
  ];
  for (const lines of [sources, ...alternatives]) {
    let reference;
    for (const source of lines) {
      const start = source.text.indexOf(text);
      if (start < 0) continue;
      if (!source.location || reference || start !== source.text.lastIndexOf(text)) return null;
      const column = [...source.text.slice(0, start)].length + 1;
      const end = column + [...text].length - 1;
      reference = `the text at ${source.location}, ${end === column ? `column ${column}` : `columns ${column}–${end}`}`;
    }
    if (reference) return reference;
  }
  return undefined;
}

function renderReviewWithoutQuotedPublicText(body, hitLine, span, publicContent) {
  const reference = publicQuoteReference(span.text, publicContent);
  // Ambiguous public evidence cannot be replaced by a generic description.
  if (reference === null) return null;
  if (!reference) return body;
  return replaceReviewSpan(body, hitLine, span.offset, span.quote, reference);
}

function replaceReviewSpan(body, hitLine, offset, text, replacement) {
  const lines = body.split('\n');
  const line = lines[hitLine - 1];
  lines[hitLine - 1] = line.slice(0, offset) + replacement + line.slice(offset + text.length);
  return lines.join('\n');
}

export {
  ADVISORY_ONLY_REVIEW_HEADER_RE,
  ANY_ADVERSARIAL_REVIEW_HEADER_RE,
  ENFORCE_REVIEW_HEADER_RE,
  VERDICT_MODE_ADVISORY_ONLY,
  VERDICT_MODE_ENFORCE,
  buildReviewCommentBody,
  buildReviewCommentHeader,
  classifyReviewCommentHeader,
  findReviewPublicQuoteSpans,
  insertAfterExistingReviewHeader,
  normalizeVerdictMode,
  findReviewHostPathSpans,
  renderReviewWithoutHostPath,
  renderReviewWithoutPrivateReferences,
  renderReviewWithoutQuotedPublicText,
  startsWithReviewCommentHeader,
};
