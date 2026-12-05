// Posted-review comment body assembly.
import { mapUnfencedReviewLines, maskReviewFences } from './kernel/review-markdown.mjs';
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
const FINDING_FIELD_RE = /^[ \t]*(?:-[ \t]+)?\*\*(Category|File|Lines|Problem|Why it matters|Recommended fix)(?::\*\*|\*\*[ \t]*:)[ \t]*(.*?)[ \t]*\r?$/i;
const FINDING_CARD_START_RE = /^(?:#{3,6}[ \t]|[-*+][ \t]+\*\*)/;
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

// Nearest File/Lines value inside the same finding card as the line at `index`.
function findingCardField(lines, index, name) {
  for (const step of [-1, 1]) {
    for (let i = index + step; i >= 0 && i < lines.length; i += step) {
      if (/^##[ \t]/.test(lines[i])) break;
      const field = lines[i].match(FINDING_FIELD_RE);
      if (field) {
        if (field[1].toLowerCase() === name) return field[2];
        continue;
      }
      if (FINDING_CARD_START_RE.test(lines[i])) break;
    }
  }
  return '';
}

// Replace quoted spans on the scanner-reported finding-prose line when the span
// is verbatim text of the PR's own public content (diff +/- lines, title, body).
// Anything else, including titles, File/Lines bullets and fenced code, is kept.
function renderReviewWithoutQuotedPublicText(body, hitLine, publicContent) {
  const diffText = String(publicContent?.diff ?? '').split('\n')
    .filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line))
    .map((line) => line.slice(1).replace(/\r$/, '')).join('\n');
  const descriptionText = `${publicContent?.title ?? ''}\n${publicContent?.body ?? ''}`;
  const unfenced = maskReviewFences(body).split('\n');
  let findingSection = false;
  let lineNumber = 0;
  let replaced = 0;
  const rendered = mapUnfencedReviewLines(body, (line) => {
    lineNumber += 1;
    if (/^##[ \t]+/.test(line)) {
      findingSection = /^##[ \t]+(?:Blocking|Non[- ]blocking)[ \t]+Issues?[ \t]*\r?$/i.test(line);
    }
    if (lineNumber !== hitLine || !findingSection || !FINDING_PROSE_LINE_RE.test(line)) return line;
    if (/(?:``|\\`)/.test(line) || (line.match(/`/g)?.length ?? 0) % 2 !== 0) return line;
    const file = findingCardField(unfenced, lineNumber - 1, 'file');
    const lines = findingCardField(unfenced, lineNumber - 1, 'lines');
    return line.replace(QUOTED_SPAN_RE, (span, code, ascii, curly) => {
      const text = code ?? ascii ?? curly;
      let pointer;
      if (!text.trim()) return span;
      if (diffText.includes(text)) {
        pointer = file
          ? `the quoted text in ${file}${lines ? ` lines ${lines}` : ''}`
          : 'the quoted text in the reviewed diff';
      } else if (descriptionText.includes(text)) {
        pointer = 'the text quoted from the PR description';
      } else {
        return span;
      }
      replaced += 1;
      return pointer;
    });
  }, (line) => {
    lineNumber += 1;
    return line;
  });
  return replaced > 0 ? { body: rendered, replaced } : { body, replaced: 0 };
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
  insertAfterExistingReviewHeader,
  normalizeVerdictMode,
  renderReviewWithoutPrivateReferences,
  renderReviewWithoutQuotedPublicText,
  startsWithReviewCommentHeader,
};
