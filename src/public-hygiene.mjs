import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig } from './config-loader.mjs';
import { deliverAlert } from './alert-delivery.mjs';
import {
  findReviewHostPathSpans, findReviewPublicQuoteSpans, renderReviewWithoutHostPath, renderReviewWithoutPrivateReferences,
  renderReviewWithoutQuotedPublicText,
} from './review-comment-body.mjs';

const SCANNER_RULE_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export const PUBLIC_SAFE_REVIEW_ADDENDUM = `

Public-safe review requirements:
Refer to code and behaviour only. Never refer to the environment, operator,
host, accounts, internal trackers, internal links or operational identifiers.
Do not reproduce sensitive context from the diff or instructions. Describe
affected code by repository-relative path and line, without quoting secrets.
`;

export function isPublicHygieneRepo(repo, getConfigImpl = getConfig) {
  const repos = getConfigImpl('worker_pool.public_hygiene.repos', []);
  if (!Array.isArray(repos) || repos.some(value => typeof value !== 'string')) {
    throw new Error('Invalid public-hygiene repository configuration');
  }
  return repos.some(value => value.trim().toLowerCase() === String(repo).trim().toLowerCase());
}

// Accept only numeric locations and known classes; never persist CLI output or
// exceptions, even when a broken scanner returns an unsafe diagnostic.
function scanLocation(record) {
  return {
    class: ['text', 'configuration', 'scan-error', 'bound', 'encoding', 'denylist']
      .includes(record?.kind) ? record.kind : 'scanner-unavailable',
    line: Number.isSafeInteger(record?.line) && record.line >= 0 ? record.line : 0,
    rule: Number.isSafeInteger(record?.rule) && record.rule >= 0 ? record.rule : 0,
  };
}

async function scanReview({ repo, reviewBody, execFileImpl, log }) {
  let directory;
  try {
    directory = await mkdtemp(join(tmpdir(), 'review-hygiene-'));
    const textFile = join(directory, 'review.txt');
    await writeFile(textFile, reviewBody, { mode: 0o600 });
    let output;
    let exitCode = 0;
    try {
      output = await execFileImpl('hq', [
        'hygiene', 'scan', '--repo', repo, '--text-file', textFile, '--json',
      ], { timeout: 130_000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
    } catch (error) {
      exitCode = error.code;
      output = { stdout: error.stdout };
    }
    const record = JSON.parse(output.stdout);
    if (exitCode === 0 && record.status === 'clean') return null;
    const location = scanLocation(record);
    // Named rules are used only to match the probe. Hold records use scanLocation.
    const ruleKey = location.rule || (typeof record.rule === 'string' && SCANNER_RULE_IDENTIFIER.test(record.rule)
      ? record.rule : null);
    return { ...location, ruleKey, textHit: exitCode === 1 && record.status === 'hit' && record.kind === 'text' };
  } catch {
    return scanLocation(null);
  } finally {
    if (directory) {
      try {
        await rm(directory, { recursive: true, force: true });
      } catch {
        log.error('Public-hygiene temporary text cleanup failed');
      }
    }
  }
}

async function locateHitSpan(spans, refused, scan) {
  if (!spans.length || !refused.ruleKey) return null;
  const probe = await scan(spans.join('\n'));
  return probe?.textHit && probe.ruleKey === refused.ruleKey ? probe.line - 1 : null;
}

export async function assertPublicSafeReview({
  repo, prNumber, reviewBody, headSha = null, publicContent = null, loadPublicContent = null,
  getConfigImpl = getConfig,
  execFileImpl = promisify(execFile),
  deliverAlertImpl = deliverAlert,
  onHold = () => null,
  log = console,
}) {
  let refused;
  // The body and scan the host-token pass starts from: the quote-reword
  // candidate when it still hits, otherwise the held body.
  let proseBody;
  let proseRefused;
  let ambiguousQuote = false;
  let content;
  const readContent = async () => {
    if (content === undefined) content = publicContent ?? await loadPublicContent?.() ?? null;
    return content;
  };
  const scan = body => scanReview({ repo, reviewBody: body, execFileImpl, log });
  try {
    if (!isPublicHygieneRepo(repo, getConfigImpl)) return reviewBody;
    refused = await scan(reviewBody);
    if (!refused) return reviewBody;
    if (refused.textHit) {
      const candidate = renderReviewWithoutPrivateReferences(reviewBody, refused.line);
      if (candidate !== reviewBody) {
        reviewBody = candidate;
        refused = await scan(reviewBody);
        if (!refused) {
          log.log?.(JSON.stringify({ event: 'reviewer.public_hygiene_rerendered', repo, prNumber, headSha }));
          return reviewBody;
        }
      }
    }
    if (refused.textHit && (publicContent || loadPublicContent)) {
      const spans = findReviewPublicQuoteSpans(reviewBody, refused.line);
      let span;
      if (spans.length && await readContent()) {
        // Even a single quote can be unrelated to the hit on the full line.
        const index = await locateHitSpan(spans.map(value => value.quote), refused, scan);
        span = spans[index];
      }
      if (span) {
        const candidate = renderReviewWithoutQuotedPublicText(reviewBody, refused.line, span, content);
        ambiguousQuote = candidate === null;
        if (candidate && candidate !== reviewBody) {
          const rescan = await scan(candidate);
          if (!rescan) {
            log.log?.(JSON.stringify({
              event: 'reviewer.public_hygiene_reworded', repo, prNumber, headSha,
              line: refused.line, spans: 1,
            }));
            return candidate;
          }
          if (rescan.textHit) {
            proseBody = candidate;
            proseRefused = rescan;
          } else {
            reviewBody = candidate;
            refused = rescan;
          }
        }
      }
    }
    if (refused.textHit && !ambiguousQuote) {
      const body = proseBody ?? reviewBody;
      const hit = proseRefused ?? refused;
      const spans = findReviewHostPathSpans(body, hit.line);
      const index = await locateHitSpan(spans.map(value => value.text), hit, scan);
      const span = spans[index];
      if (span) {
        // The full rescan can flag a new quote. Check that operand against
        // the reviewed content before replacing it with a generic description.
        let candidate = body;
        if (span.text !== span.path && await readContent()) {
          candidate = renderReviewWithoutQuotedPublicText(body, hit.line,
            { quote: span.text, text: span.path, offset: span.offset }, content);
        }
        if (candidate === body) candidate = renderReviewWithoutHostPath(body, hit.line, span);
        if (candidate !== null) {
          const rescan = await scan(candidate);
          if (!rescan) {
            log.log?.(JSON.stringify({
              event: 'reviewer.public_hygiene_reworded', repo, prNumber, headSha,
              kind: 'reviewer-prose', line: hit.line, spans: 1,
            }));
            return candidate;
          }
          // Like the quote pass, an inconclusive rescan is reported as such.
          if (!rescan.textHit) {
            reviewBody = candidate;
            refused = rescan;
          }
        }
      }
    }
  } catch (error) {
    if (error?.failureClass === 'stale-review-head') throw error;
    refused = { ...scanLocation(null), class: 'configuration' };
  }
  const { class: scanClass, line, rule } = refused;
  const recoveryReason = refused.textHit ? 'safe-rendering-unproven' : 'clean-scan-unconfirmed';
  const hold = {
    event: 'reviewer.public_hygiene_hold', repo, prNumber, headSha,
    class: scanClass, line, rule, recoveryReason,
    record: onHold({ scanClass, line, rule, reviewBody, recoveryReason }),
  };
  log.error(JSON.stringify(hold));
  try {
    const nextAction = refused.textHit
      ? 'Inspect the private exact-head review and scanner location for a rendering that preserves every finding and the verdict.'
      : 'Inspect the private exact-head review and restore a conclusive scan.';
    await deliverAlertImpl(`Completed review publication is held. ${nextAction}`, {
      event: hold.event, payload: hold,
    });
  } catch {
    log.error('Public-hygiene hold alert delivery failed');
  }
  throw Object.assign(new Error('Review posting held by public-hygiene scan'), {
    code: 'PUBLIC_HYGIENE_HOLD', hold,
  });
}
