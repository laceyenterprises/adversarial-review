import { loadAwareTimeoutMs } from '../../../load-aware-timeout.mjs';
import { formatPrRoundLedgerSummary } from '../../../pr-round-ledger.mjs';
import { meteredExecFile } from '../../../metered-gh.mjs';
import { filterGitHubBody } from '../../../github-outbound-body.mjs';
import { classifyRemediationBlockers, operationalBlockerOwner } from '../../../remediation-blocker-ownership.mjs';
import { DISPUTED_COMPLETION } from '../../../remediation-dispute-handoff.mjs';
// PR comment poster for the remediation pipeline.
//
// Every terminal reconcile transition (completed / stopped / failed) emits a
// public PR comment so the conversation stays in GitHub instead of in
// `data/follow-up-jobs/*` JSON. Without this, an automated remediation cycle
// is invisible to anyone reading the PR — they see the original "Request
// changes" review and no evidence the system tried to address it.
//
// Identity: the comment posts under the worker's matching reviewer-bot PAT
// (claude-code worker → `GH_CLAUDE_REVIEWER_TOKEN`,
//  codex worker → `GH_CODEX_REVIEWER_TOKEN`,
//  gemini worker → `GH_GEMINI_REVIEWER_TOKEN`). The body header always names
// "Remediation Worker (<class>)" so the actual role is unambiguous even
// though the GitHub identity says "...-reviewer-lacey".
//
// Failure mode: posting is best-effort. If `gh pr comment` fails, we log
// and return — the reconcile state transition still completes. A missed
// comment is recoverable; blocking the transition on a network blip would
// leave the queue stuck.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { PUBLIC_REPLY_MAX_CHARS, detectPublicReplyNoiseSignal } from '../../../kernel/remediation-reply.mjs';
import { preflightGeminiReviewerToken } from '../../../gemini-reviewer-preflight.mjs';
import {
  adapterUnsupportedError,
  readAdapterIssueComments,
  writeAdapterIssueComment,
} from '../../../github-adapter-client.mjs';
import { githubOwnerTokens } from '../../../github-owner-token.mjs';
import { awaitThrottleIfNeeded, githubCredential } from '../../../rate-limit-throttle.mjs';
import { redactGithubAuthRecoveryDetail } from '../../../remediation-publication-diagnostics.mjs';
import { redactBulletList, redactPathlikeText, redactPublicSafeText, redactSensitiveText } from './redaction.mjs';

const execFileAsync = promisify(execFile);

// Length caps for worker-supplied fields in the public PR comment.
// Workers are untrusted output sources — these caps bound how much
// markdown a single round can dump on the PR even after redaction.
const SUMMARY_MAX_CHARS = 2000;
const REREVIEW_REASON_MAX_CHARS = 400;
const BULLET_LIST_PER_ITEM_MAX_CHARS = 400;
// Threshold for switching the failed-comment Reason rendering from an inline
// `\`<msg>\`` (single tight monospace line) to a blockquoted multi-line
// paragraph. 120 ≈ where GitHub's default PR-comment column starts
// horizontally scrolling, so anything shorter renders fine inline and
// anything longer benefits from prose wrapping.
const REASON_INLINE_MAX_CHARS = 120;
const BULLET_LIST_MAX_ITEMS = 25;

// Worker class → bot-token env var. Add an entry here when a new
// remediation worker class lands; the absence of an entry causes
// `postRemediationOutcomeComment` to skip posting (with a clear log
// message) rather than crash the reconcile path.
const WORKER_CLASS_TO_BOT_TOKEN_ENV = {
  codex: 'GH_CODEX_REVIEWER_TOKEN',
  'remediator-codex': 'GH_CODEX_REVIEWER_TOKEN',
  'remediator-codex-corp': 'GH_CODEX_REVIEWER_TOKEN',
  'remediator-claude': 'GH_CLAUDE_REVIEWER_TOKEN',
  'remediator-claude-corp': 'GH_CLAUDE_REVIEWER_TOKEN',
  'remediator-grok': 'GH_CODEX_REVIEWER_TOKEN',
  'claude-code': 'GH_CLAUDE_REVIEWER_TOKEN',
  gemini: 'GH_GEMINI_REVIEWER_TOKEN',
  pi: 'GH_CODEX_REVIEWER_TOKEN',
  opencode: 'GH_CODEX_REVIEWER_TOKEN',
  hermes: 'GH_CODEX_REVIEWER_TOKEN',
};

const COMMENT_BOT_LOGIN_BY_TOKEN_ENV = {
  GH_CLAUDE_REVIEWER_TOKEN: 'claude-reviewer-lacey',
  GH_CODEX_REVIEWER_TOKEN: 'codex-reviewer-lacey',
  GH_GEMINI_REVIEWER_TOKEN: 'gemini-reviewer-lacey',
};

const ADAPTER_SUBPROCESS_ENV_KEYS = [
  'USER',
  'LOGNAME',
  'TMPDIR',
  'GH_CONFIG_DIR',
  'GH_HOST',
  'GITHUB_HOST',
  'LANG',
  'LC_ALL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SSL_CERT_FILE_BUNDLE',
  'GHA_ADAPTER_BIN',
  'AGENT_OS_GITHUB_ADAPTER_BIN',
  'AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY',
];

const ADAPTER_BROKER_ENV_KEYS = [
  'OAUTH_BROKER_URL',
  'OAUTH_BROKER_URL_FALLBACK',
  'OAUTH_BROKER_STANDBY_URL',
  'OAUTH_BROKER_SHARED_SECRET_FILE',
  'AGENT_OS_CONFIG_PATH',
  'AGENT_OS_GITHUB_ADAPTER_BROKER_URL',
  'AGENT_OS_GITHUB_ADAPTER_BROKER_URL_FALLBACK',
  'AGENT_OS_GITHUB_ADAPTER_BROKER_SECRET_FILE',
  'AGENT_OS_GITHUB_ADAPTER_TOKEN_CACHE_DIR',
];

function commentFailureDiagnostic(err, token, body) {
  const safeTail = (value) => {
    let text = String(value ?? '');
    if (body) text = text.replaceAll(body, '[REDACTED_COMMENT_BODY]');
    if (token) text = text.replaceAll(token, '[REDACTED_CREDENTIAL]');
    return redactGithubAuthRecoveryDetail(redactSensitiveText(text)).trim().slice(-2000);
  };
  let adapterMessage;
  try {
    const envelope = JSON.parse(err?.stdout);
    if (envelope?.ok === false && typeof envelope.message === 'string') {
      adapterMessage = envelope.message;
    }
  } catch {
    // gh and adapter startup errors need not emit a JSON envelope.
  }
  // execFile includes argv (and thus the full comment) in command failures.
  const message = safeTail(adapterMessage ?? (err?.cmd ? '' : err?.message)) || 'Comment write failed';
  const exit = Number.isInteger(err?.code) ? ` (exit code ${err.code})` : '';
  return {
    error: `${message}${exit}`,
    stderr: safeTail(err?.stderr) || null,
  };
}

function resolveCommentBotTokenEnv(workerClass) {
  return WORKER_CLASS_TO_BOT_TOKEN_ENV[workerClass] || null;
}

function resolveCommentBotLogin(workerClass) {
  const tokenEnvName = resolveCommentBotTokenEnv(workerClass);
  return tokenEnvName ? COMMENT_BOT_LOGIN_BY_TOKEN_ENV[tokenEnvName] || null : null;
}

// Wrap untrusted text in a fenced code block so any markdown inside
// (mentions, autolinks, headings, task lists, raw HTML, issue
// references like "fixes #123") is rendered as inert plaintext on
// GitHub. The fence width auto-grows to be longer than any backtick
// run inside the content — otherwise a worker dumping ```` would
// terminate our fence early and re-enable rendering of subsequent
// content.
function buildSafeFenceWidth(content) {
  const text = String(content ?? '');
  let width = 3;
  // GitHub fences support up to ~10 backticks; any reasonable run is
  // bounded by the content's longest run + 1.
  const runs = text.match(/`+/g) || [];
  for (const run of runs) {
    if (run.length >= width) {
      width = run.length + 1;
    }
  }
  return width;
}

// Wrap a single sanitized string in a code fence. We use `text` as
// the language hint — that disables syntax highlighting AND ensures
// the renderer treats the inside as literal characters (no
// `@mentions`, no autolinks, no GFM extensions). Reserve this for
// content that is genuinely code-shaped (multi-line command output,
// stack traces) — for plain prose, use `defangUntrustedMarkdown`
// instead so the comment renders cleanly.
function fenceUntrustedText(text) {
  const fence = '`'.repeat(buildSafeFenceWidth(text));
  return `${fence}text\n${text}\n${fence}`;
}

// Backslash-escape every character GitHub Flavored Markdown treats as
// syntax so a worker-supplied prose string renders as literal text —
// no `@mentions`, no autolinks, no headings, no task lists, no images,
// no inline HTML — while still reading as prose (no fenced-code-block
// visual noise). Used for the Summary, Validation, and per-finding
// fields where the content is descriptive English, not code output.
//
// Neutralized (backslash-escape):
//   * _ ` ~      emphasis / inline code / strikethrough
//   # >          headings / blockquote at line start (also defensive
//                inside lines; GFM is lenient about whitespace around #)
//   [ ] ( )      links / images / footnote refs (! prefix handled too)
//   < >          raw HTML, angle-bracket autolinks
//   |            table cell separators
//   !            image / alert-style admonitions at line start
//   leading -/+   unordered lists and thematic breaks
//   ordered list  leading `1.` / `1)` list markers
//   indentation   four-space / tab-indented code blocks
//   \            literal backslash (escaped FIRST so we don't double-
//                escape the escapes we are about to introduce)
//
// Neutralized (special):
//   @user        a U+200B (zero-width space) is inserted between `@`
//                and the next char so GitHub's mention autolinker
//                stops matching. Backslash-escape does NOT suppress
//                GitHub mentions — the mention scanner runs
//                independently of the markdown parser.
//   #123         GitHub issue/PR autolinking runs independently of
//                markdown. ZWSP after `#` when followed by digits
//                breaks the autolinker.
//   URLs         ZWSP breaks `http://`, `https://`, and `www.` so GFM
//                does not auto-link worker-controlled destinations.
function defangUntrustedMarkdown(text) {
  const raw = String(text ?? '');
  if (!raw) return '';
  return raw.split('\n').map((line) => line
    .replace(/\\/g, '\\\\')
    .replace(/\b(https?):\/\//gi, '$1:​//')
    .replace(/\bwww\./gi, 'www.​')
    // Generic markdown-meta defang. Escape every backtick run, including
    // single- and double-backtick inline-code delimiters. If worker prose
    // leaves one unmatched, GitHub can otherwise consume later trusted
    // template text into an inline-code span.
    .replace(/[*_`~#>[\]()<>|!]/g, (m) => `\\${m}`)
    .replace(/@(?=[A-Za-z0-9_-])/g, '@​')
    .replace(/(\\#)(?=\d)/g, '$1​')
    .replace(/^([ \t]{4,})/, '​$1')
    .replace(/^(\s*)([-+])(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)(\d+)([.)])(?=\s)/, '$1$2\\$3')
    .replace(/^(\s*)([-=]{3,})(\s*)$/, '$1\\$2$3')).join('\n');
}

// Render a worker-supplied bullet list with redaction + caps + markdown
// neutralization. Each item is a single-line bullet whose untrusted
// content has been defanged (markdown-meta chars backslash-escaped,
// @mentions ZWSP-broken) — so worker-injected mentions, autolinks,
// and raw HTML stay inert while the list reads as normal prose.
// Empty (after filtering) → returns the placeholder text.
function formatRedactedBulletList(items, emptyText = '_(none reported)_') {
  const safe = redactBulletList(items, {
    perItemLimit: BULLET_LIST_PER_ITEM_MAX_CHARS,
    maxItems: BULLET_LIST_MAX_ITEMS,
  });
  if (!safe.length) return emptyText;
  return safe
    .map((s) => `- ${defangUntrustedMarkdown(s.replace(/\s*\n\s*/g, ' ').trim())}`)
    .join('\n');
}

// Caps on the per-entry rendered output. Files line is generous enough
// for a real fix touching ~10 files, but bounded so a runaway worker
// can't dump every file in the repo (the joined-line cap is what
// enforces the bound; the count is allowed to be high since each path
// is short and per-line truncation still kicks in). Per-entry text
// caps apply independently to finding/action/reasoning so one long
// action does not crowd out the others.
const ADDRESSED_FILES_MAX_CHARS = 600;
// Validator caps raw worker text at PUBLIC_REPLY_MAX_CHARS. Rendering
// gets a little headroom because redaction can expand short secrets or
// paths into placeholders before the final public-comment cap applies.
const PER_ENTRY_RENDER_MAX_CHARS = 1400;
const PER_ENTRY_TITLE_MAX_CHARS = 120;
const ANSI_ESCAPE_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const TITLE_CONTROL_CHARS_PATTERN = /[\u0000-\u001F\u007F\u2028\u2029]/g;
const TITLE_FORMAT_CHARS_PATTERN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

// Indent every line of `text` with `prefix`. Used to align fenced code
// blocks under markdown list items so GFM renders them as part of the
// numbered item rather than breaking the list.
function indentBlock(text, prefix) {
  return String(text ?? '')
    .split('\n')
    .map((line) => (line.length ? `${prefix}${line}` : prefix.replace(/\s+$/, '')))
    .join('\n');
}

// Wrap a path in inline backticks for inline-code rendering. Backticks
// inside the path are stripped defensively so a worker-supplied path
// can't break out of the wrapper. Empty or whitespace-only input
// returns null so the caller can omit the entry entirely.
function safeInlineCode(text) {
  const stripped = String(text ?? '').replace(/`/g, '').trim();
  if (!stripped) return null;
  return `\`${stripped}\``;
}

function normalizeEntryTitleText(text) {
  return String(text ?? '')
    .replace(ANSI_ESCAPE_PATTERN, '')
    .replace(TITLE_FORMAT_CHARS_PATTERN, '')
    .replace(TITLE_CONTROL_CHARS_PATTERN, ' ')
    .replace(/[\\`*_#[\]<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeEntryTitle(entry, fallback = 'Finding') {
  const title = normalizeEntryTitleText(entry?.title);
  if (!title) return fallback;
  return normalizeEntryTitleText(redactPublicSafeText(title, PER_ENTRY_TITLE_MAX_CHARS)) || fallback;
}

// Coarse title-key used for render-time dedupe across addressed[] and
// nonBlocking[]. Mirrors the validator's coverage-title normalization
// shape: trim + collapse whitespace + lowercase. Returns '' for nullish
// titles so untitled entries never collide on the empty key.
function normalizeRenderTitleKey(title) {
  if (typeof title !== 'string') return '';
  return title.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');
}

function sanitizePerFindingText(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  if (detectPublicReplyNoiseSignal(raw)) return '';
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return redactPublicSafeText(normalized, PER_ENTRY_RENDER_MAX_CHARS).trim();
}

// Render a fenced text block at `indentLevel` spaces of indent so the
// fenced content nests under a markdown list item. The fence width
// auto-grows to outrun any backtick run inside the content (same
// guarantee as fenceUntrustedText). Kept available for callers that
// genuinely need block-fenced rendering; the per-finding renderers
// now use `indentedDefangedText` for clean prose under list items.
function indentedFencedText(text, indentLevel = 3) {
  const prefix = ' '.repeat(indentLevel);
  return indentBlock(fenceUntrustedText(text), prefix);
}

// Render a paragraph of defanged prose at `indentLevel` spaces of
// indent so it nests cleanly under a markdown list item. Each line of
// the input is prefixed; blank lines stay blank (no trailing
// whitespace). Used for the per-finding finding/action/reasoning
// fields under the addressed/pushback/blockers numbered lists.
function indentedDefangedText(text, indentLevel = 3) {
  const prefix = ' '.repeat(indentLevel);
  return indentBlock(defangUntrustedMarkdown(text), prefix);
}

// Indent continuation lines of a defanged content paragraph so the
// paragraph stays attached to a nested bullet rather than escaping
// back to the section. Each finding card renders as:
//
//   - **Title**
//     - **Finding:** <content>
//     - **Action:** <content>
//
// The nested bullet's content starts at column 4 (after `  - `). When
// `<content>` is multi-line, continuation lines must align to that
// column to remain part of the bullet under GFM's list parsing rules.
// Single-line content is returned unchanged.
function indentNestedBulletContent(text) {
  const raw = String(text ?? '');
  if (!raw.includes('\n')) return raw;
  return raw
    .split('\n')
    .map((line, i) => (i === 0 ? line : line ? `    ${line}` : ''))
    .join('\n');
}

// Render the worker's per-finding accountability list. Each entry of
// `addressed[]` produces a nested-bullet card:
//
//   - **Title**
//     - **Finding:** <defanged summary of the review's blocking issue>
//     - **Action:** <defanged description of what the worker did>
//     - **Files:** `a.js`, `b.js`   ← only when entry.files is non-empty
//
// The bold-title top bullet + indented bold-label nested bullets give
// each finding its own compact card under the section's
// `## Addressed findings` H2, with `bullets for nesting` providing the
// visual hierarchy instead of large H3 + label-block paragraphs. The
// tight nested form is far more scannable when the worker addresses
// many findings in one pass. Untrusted finding/action text is defanged
// (markdown-meta chars escaped, autolinks/mentions zero-width-broken)
// so worker output stays inert; Files paths are inline-coded with
// backticks stripped so a worker-injected ` cannot break out of the
// inline-code wrapper.
function formatAddressedList(items, emptyText = '_(none reported)_', options = {}) {
  if (!Array.isArray(items) || items.length === 0) return emptyText;
  // `untitledFallback` lets callers pin a section-appropriate label for
  // entries without a title (nonBlocking[] uses "Non-blocking
  // improvement N" so two untitled entries don't both render as
  // "**Finding**"). Numbering is per-section and reflects the worker's
  // entry order.
  const untitledFallback = typeof options?.untitledFallback === 'string' && options.untitledFallback.trim()
    ? options.untitledFallback.trim()
    : null;
  let untitledCounter = 0;
  const entries = items
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      let title;
      if (untitledFallback && !normalizeEntryTitleText(entry?.title)) {
        untitledCounter += 1;
        title = `${untitledFallback} ${untitledCounter}`;
      } else {
        title = safeEntryTitle(entry);
      }
      const finding = sanitizePerFindingText(entry.finding);
      const action = sanitizePerFindingText(entry.action);
      if (!finding || !action) return null;
      const files = Array.isArray(entry.files)
        ? entry.files
            .filter((f) => typeof f === 'string' && f.trim())
            .map((f) => safeInlineCode(redactPublicSafeText(f.trim(), 200)))
            .filter(Boolean)
        : [];
      return {
        title,
        finding,
        action,
        files,
      };
    })
    .filter(Boolean)
    .slice(0, BULLET_LIST_MAX_ITEMS);

  if (!entries.length) return emptyText;

  return entries
    .map((entry) => {
      const lines = [
        `- **${entry.title}**`,
        `  - **Finding:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.finding))}`,
        `  - **Action:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.action))}`,
      ];
      if (entry.files.length) {
        let filesLine = `  - **Files:** ${entry.files.join(', ')}`;
        if (filesLine.length > ADDRESSED_FILES_MAX_CHARS) {
          filesLine = `${filesLine.slice(0, ADDRESSED_FILES_MAX_CHARS - 1)}…`;
        }
        lines.push(filesLine);
      }
      return lines.join('\n');
    })
    .join('\n');
}

// Render the worker's pushback list. `pushback[]` is for findings the
// worker read, deliberately decided NOT to change the code on, and
// wants to record the reasoning. Distinct from `blockers[]` (hard
// exit) and `addressed[]` (fix applied). Same nested-bullet card
// shape as addressed entries, with **Reasoning:** in place of **Action:**.
function formatPushbackList(items, emptyText = '_(none reported)_') {
  if (!Array.isArray(items) || items.length === 0) return emptyText;
  const entries = items
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const title = safeEntryTitle(entry);
      const finding = sanitizePerFindingText(entry.finding);
      const reasoning = sanitizePerFindingText(entry.reasoning);
      if (!finding || !reasoning) return null;
      return {
        title,
        finding,
        reasoning,
      };
    })
    .filter(Boolean)
    .slice(0, BULLET_LIST_MAX_ITEMS);

  if (!entries.length) return emptyText;

  return entries
    .map((entry) => {
      return [
        `- **${entry.title}**`,
        `  - **Finding:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.finding))}`,
        `  - **Reasoning:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.reasoning))}`,
      ].join('\n');
    })
    .join('\n');
}

// Render the worker's blockers list. `blockers[]` is the hard-exit
// slot — findings the worker could not resolve at all and that
// require human input to move forward. The structured form
// `{ finding, reasoning?, needsHumanInput? }` ties each blocker back
// to the originating review finding so the next human can see, for a
// multi-finding review, exactly which item is unresolved.
//
// A legacy reply that still emits string entries (predates the
// structured contract) renders as a numbered text block with the
// string treated as the finding. New replies always come through the
// validator which rejects strings, so this fallback only fires on
// imported / hand-edited terminal job records.
function formatBlockersList(items, emptyText = '_(none reported)_', { operational = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) return emptyText;
  const entries = items
    .map((entry) => {
      if (typeof entry === 'string') {
        const trimmed = sanitizePerFindingText(entry);
        if (!trimmed) return null;
        return {
          title: 'Finding',
          finding: trimmed,
          reasoning: '',
          needsHumanInput: '',
        };
      }
      if (!entry || typeof entry !== 'object') return null;
      const title = safeEntryTitle(entry);
      const finding = sanitizePerFindingText(entry.finding);
      if (!finding) return null;
      return {
        title,
        finding,
        reasoning: sanitizePerFindingText(entry.reasoning),
        needsHumanInput: sanitizePerFindingText(entry.needsHumanInput),
        owner: operational ? operationalBlockerOwner(entry) : null,
      };
    })
    .filter(Boolean)
    .slice(0, BULLET_LIST_MAX_ITEMS);

  if (!entries.length) return emptyText;

  return entries
    .map((entry) => {
      const lines = [
        `- **${entry.title}**`,
        `  - **Finding:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.finding))}`,
      ];
      if (entry.owner) lines.push(`  - **Owner:** ${entry.owner}`);
      if (entry.reasoning) {
        lines.push(`  - **Reasoning:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.reasoning))}`);
      }
      if (entry.needsHumanInput) {
        const label = entry.owner && entry.owner !== 'human' ? 'Pipeline follow-up' : 'Needs human input';
        lines.push(`  - **${label}:** ${indentNestedBulletContent(defangUntrustedMarkdown(entry.needsHumanInput))}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

// Sanitize a free-text field for use in a BLOCK context (the
// Summary section). Redacts sensitive substrings (tokens AND
// host-local filesystem paths — workers run inside a checked-out
// workspace and can echo `/Users/<operator>/...` from a log line into
// `summary`), caps length, then defangs markdown so any syntax the
// worker tried to inject (mentions, autolinks, headings, task lists,
// HTML) renders as literal characters. The output is normal-looking
// prose, not a fenced code block; see `defangUntrustedMarkdown` for
// the exact neutralization rules.
function sanitizeFreeText(text, limit) {
  const redacted = redactPublicSafeText(String(text ?? '').trim(), limit);
  if (!redacted) return '';
  return defangUntrustedMarkdown(redacted);
}

// Sanitize a free-text field for use INLINE (the rereview status
// line). Redacts tokens AND host-local paths, caps length, collapses
// whitespace to a single space (no embedded newlines that would break
// out of the inline context), wraps in single-backtick inline code,
// and escapes any backticks the content tries to use to break out.
// Backtick wrapping in GitHub's renderer is sufficient to disable
// `@mentions`, autolinks, and HTML inside it.
function sanitizeInlineText(text, limit) {
  const redacted = redactPublicSafeText(String(text ?? '').trim().replace(/\s+/g, ' '), limit);
  if (!redacted) return '';
  // GFM inline code: backticks inside need to be quoted with longer
  // backtick runs. Easiest robust path: replace any backtick with U+200B
  // (zero-width space) before wrapping, so the wrapper can stay 1-tick.
  const safe = redacted.replace(/`/g, '​`​');
  return `\`${safe}\``;
}

// Sanitize an INTERNAL failure message before publishing it in a
// PR comment. Different from worker-supplied text (which gets fenced
// code blocks because it could contain anything): failure messages
// are inline-safe text from our own code, but they routinely embed
// absolute filesystem paths from exception messages
// (`/Users/<user>/agent-os/.../foo.json`). Publishing those leaks
// host filesystem layout. Redact tokens (defense-in-depth) and mask
// paths to `<path-redacted>/<basename>`. Output is plain text, not
// fenced — the caller wraps it in inline code.
const FAILURE_MESSAGE_MAX_CHARS = 400;
function sanitizeFailureText(text) {
  const collapsed = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';
  const tokenSafe = redactSensitiveText(collapsed);
  const pathSafe = redactPathlikeText(tokenSafe);
  if (pathSafe.length <= FAILURE_MESSAGE_MAX_CHARS) return pathSafe;
  return `${pathSafe.slice(0, FAILURE_MESSAGE_MAX_CHARS - 1)}…`;
}

// Deterministic dedupe marker baked into every remediation outcome
// comment. It encodes (jobId, round, action) so the same logical
// comment always carries the same identifier across tick retries.
//
// Why we need it: `gh pr comment` can time out AFTER GitHub accepted
// the create. The local poster sees `gh-cli-timeout`, the delivery
// record stays `posted=false`, the next tick retries — and without
// this marker it would post a duplicate of the comment that already
// landed. The poster's pre-post dedup check looks for this marker
// in existing comments before re-issuing the create.
//
// Format: HTML comment so GitHub's renderer drops it. Stable string
// constants (no whitespace, no markdown) so a substring match against
// `body` survives any GitHub-side normalization (line ending changes,
// trailing newlines, etc.).
const REMEDIATION_COMMENT_MARKER_PREFIX = 'adversarial-review-remediation-marker';

function sanitizeMarkerComponent(value) {
  // The marker lives inside an HTML comment, so we need to keep
  // anything that could close the comment (`-->`) or carry whitespace
  // out of the literal. Worker-controlled values never reach this
  // function — the components are jobId / action / round which we
  // synthesize ourselves — but defense-in-depth is cheap.
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9_.:-]/g, '_');
}

function buildRemediationOutcomeCommentMarker({ jobId, round, action }) {
  const safeJob = sanitizeMarkerComponent(jobId);
  const safeRound = sanitizeMarkerComponent(round);
  const safeAction = sanitizeMarkerComponent(action);
  return `${REMEDIATION_COMMENT_MARKER_PREFIX}:${safeJob}:r${safeRound}:${safeAction}`;
}

function extractRemediationCommentMarker(body) {
  if (!body) return null;
  // Match the literal HTML comment we emit in the body. Anchored on
  // the prefix so an unrelated marker (e.g. an operator-pasted block)
  // can't accidentally match.
  const match = String(body).match(
    new RegExp(`<!--\\s*(${REMEDIATION_COMMENT_MARKER_PREFIX}:[^\\s]+)\\s*-->`)
  );
  return match ? match[1] : null;
}

function buildRemediationOutcomeCommentBody({
  workerClass,
  worker = null,
  action,
  job,
  reply = null,
  reReview = null,
  failure = null,
  scopeDisclosure = [],
}) {
  const round = Number(job?.remediationPlan?.currentRound || 0) || 1;
  const maxRounds = Number(job?.remediationPlan?.maxRounds || 0) || null;
  // REVIEWROUNDLEDGER-01: the claim stamps the PR-wide round number from the
  // per-PR round ledger. The job's own `currentRound` restarts for closure
  // hand-off jobs, so it is only the fallback for jobs claimed before the stamp.
  const prRound = job?.remediationPlan?.prRound;
  const stamped = prRound && Number(prRound.jobRound) === round && Number(prRound.number) > 0;
  const finalFixAll = job?.closureHandoff?.reason === 'final-fix-all';
  const roundLabel = finalFixAll
    ? `final fix-all round ${round} of ${maxRounds || 1}${stamped ? ` (PR round ${prRound.number})` : ''}`
    : `round ${stamped
      ? `${prRound.number} of ${prRound.budget ?? '?'}${prRound.chargedTo === 'operator' ? ' (operator-charged)' : ''}`
      : maxRounds ? `${round} of ${maxRounds}` : round}`;
  const headerClass = workerClass || 'unknown';
  const marker = buildRemediationOutcomeCommentMarker({
    jobId: job?.jobId,
    round,
    action,
  });
  const lines = [];
  const successor = (reReview || job?.reReview)?.nextAction;
  const ciObservation = job?.completion?.publishedCiObservation;
  const publishedCiHead = /^[a-f0-9]{40}$/i.test(ciObservation?.headSha)
    && ciObservation.headSha === job.completion.workerPushedHeadSha ? ciObservation.headSha : null;
  const showPublishedCi = publishedCiHead && action === 'completed';

  // Marker first so a substring search hits the smallest possible
  // span at the top of the body. HTML comments don't render in
  // GitHub markdown so this is invisible to PR readers.
  lines.push(`<!-- ${marker} -->`);
  lines.push(`## Remediation Worker (${headerClass}) — ${roundLabel}`);
  const execution = {
    workerClass: worker?.workerClass ?? job?.remediationWorker?.workerClass,
    resolvedModel: worker?.resolvedModel ?? job?.remediationWorker?.resolvedModel,
    model: worker?.model ?? job?.remediationWorker?.model,
    resolvedReasoningLevel: worker?.resolvedReasoningLevel ?? job?.remediationWorker?.resolvedReasoningLevel,
  };
  const harness = String(workerClass || execution.workerClass || 'unknown').replace(/^remediator-/, '');
  lines.push(`> Remediator: ${harness} · ${execution.resolvedModel || execution.model || 'unknown'} · ${execution.resolvedReasoningLevel || 'none'}`);
  if (stamped && prRound.summary) {
    lines.push(`> Round ledger: ${sanitizeInlineText(formatPrRoundLedgerSummary(prRound.summary, { postBudget: finalFixAll }), 400)}`);
  }
  lines.push('');

  if (action === 'refunded') {
    lines.push(`**Outcome:** ${sanitizeFailureText(failure?.message || 'not charged: infrastructure failure')}. Queued once more.`);
  } else if (showPublishedCi) {
    lines.push(`**Outcome:** source published at \`${publishedCiHead}\`.`);
    if (ciObservation.state === 'pending') lines.push('Required checks were still pending.');
    else if (ciObservation.state === 'unknown') lines.push('Required checks could not be verified.');
    else if (ciObservation.state === 'failed') lines.push('The exact-head CI observation reported a failed check.');
    if (ciObservation.recoveryOwner === 'operator') {
      lines.push('The operator owns permission or policy recovery. The watcher requires a fresh authorized read of this head.');
    } else if (successor?.action === 'wait-for-CI' && successor.actor === 'ci') {
      lines.push('The watcher owns exact-head CI observation and re-evaluates closure when checks settle.');
    }
  } else if (action === 'completed' && successor
    && !(successor.action === 'review' && reReview?.requested)
    && !(successor.action === 'wait-for-CI' && job?.completion?.pendingCiOnly === true)) {
    lines.push(`**Outcome:** round finished; ${sanitizeInlineText(successor.action, 80)} owned by ${sanitizeInlineText(successor.actor, 80)}.`);
  } else if (action === 'completed' && job?.completion?.pendingCiOnly !== true
    && (reReview || job?.reReview)?.suppressed === 'comment-only-final-round') {
    lines.push('**Outcome:** round finished; terminal hammer close queued.');
  } else if (action === 'completed' && job?.completion?.pendingCiOnly === true) {
    const pushedHead = typeof job.completion.workerPushedHeadSha === 'string'
      ? job.completion.workerPushedHeadSha.slice(0, 7) || 'unknown' : 'unknown';
    lines.push('**Outcome:** round finished; CI still running.');
    lines.push('');
    lines.push(`All findings from this review were addressed and pushed as ${pushedHead}. Required checks had not finished when the round ended.`);
    lines.push('');
    lines.push('Nothing is needed from a person. The pipeline continues when CI finishes.');
  } else if (action === 'completed' && (reReview || job?.reReview)?.reason === DISPUTED_COMPLETION) {
    lines.push('**Outcome:** round finished with disputes for independent adjudication.');
  } else if (action === 'completed') {
    // The completed action is gated on rereview acceptance in
    // reconcileFollowUpJob, so by the time we render here we know the
    // rereview either was accepted (status='pending', triggered=true)
    // or was already pending (status='already-pending'). Both mean a
    // fresh adversarial pass is queued; word the comment to match.
    const rrStatus = reReview?.status;
    const queuedNote = rrStatus === 'already-pending'
      ? 're-review already pending — no reset needed'
      : 're-review queued';
    lines.push(`**Outcome:** \`${reply?.outcome || 'completed'}\` — ${queuedNote}.`);
  } else if (action === 'stopped') {
    const stopCode = job?.remediationPlan?.stop?.code || 'no-progress';
    lines.push(`**Outcome:** stopped (\`${stopCode}\`).`);
    if (publishedCiHead) lines.push(`Source was published at \`${publishedCiHead}\`.`);
    if (stopCode === 'committed-unpublished') {
      lines.push(`Job \`${job.jobId}\` retained local commit \`${job.unpublishedWork?.commitSha || 'unknown'}\`; publication is pending.`);
    }
    if (['max-rounds-reached', 'round-budget-exhausted'].includes(stopCode)) {
      const published = job?.remediationPlan?.publishedRoundsForPR || 0;
      lines.push(`${published} ${published === 1 ? 'round' : 'rounds'} observed head movement (since tracking began).`);
    }
    if (stopCode === 'rereview-blocked') {
      const blockedReason = reReview?.outcomeReason || reReview?.status || 'unknown';
      lines.push('');
      lines.push(
        `> **Human intervention required.** The worker requested a re-review pass, but the watcher refused the reset (\`${blockedReason}\`). The PR's existing adversarial-review verdict will not be replaced. Inspect the review ledger and either re-open the PR / restore the review row / clear the malformed-title state, then re-arm with \`npm run retrigger-review\`.`
      );
    } else if (stopCode === 'max-rounds-reached' && !finalFixAll) {
      lines.push('');
      lines.push(
        '> **Terminal close queued.** The remediation loop exhausted its bounded round cap without converging. The hammer owns the final strict-mode remediation and close once structural gates are green.'
      );
    } else if (stopCode === 'round-budget-exhausted') {
      // Risk-tiered budget refusal from
      // pr-merge-orchestration spec §3.1: the daemon refused to
      // spawn another remediation worker because the PR's
      // riskClass-derived budget was already exhausted PR-wide.
      // Distinct from `max-rounds-reached` (which is per-job
      // legacy capacity); this branch fires when the riskClass
      // tier itself has been exhausted across all rounds for
      // this PR. The next step is the terminal hammer close, not a
      // risk-class bump or passive operator hold.
      const riskClass = job?.riskClass || 'medium';
      const roundBudget = Number(
        job?.remediationPlan?.maxRounds
          || job?.recommendedFollowUpAction?.maxRounds
          || 1
      );
      const currentRound = Number(job?.remediationPlan?.currentRound || 0);
      lines.push('');
      lines.push(
        `> **Terminal close queued.** This PR exhausted its \`${riskClass}\` risk-class remediation budget (${roundBudget} round${roundBudget === 1 ? '' : 's'}; completed: ${currentRound}). The hammer owns the final strict-mode remediation of all remaining findings and close once structural gates are green.`
      );
    } else if (stopCode === 'hq-conflicted-base-unsupported') {
      // REMCONFLICT-01: nothing was spawned. Worker provisioning rebases the
      // branch onto trunk and dies on the conflict unless hq dispatch can pass
      // --allow-conflicted-base.
      lines.push('');
      lines.push(
        '> **Remediation could not start.** This PR has merge conflicts, and the installed `hq dispatch` does not support `--allow-conflicted-base`, so worker provisioning would fail its rebase onto the base branch before the remediation worker starts. Upgrade agent-os hq, then apply the `retrigger-remediation` label. No remediation round was spent.'
      );
    } else if (reply && classifyRemediationBlockers(reply).humanRequired) {
      lines.push('');
      lines.push(
        '> **Human intervention required.** The worker reported blockers it could not resolve in this round. See the blockers list below.'
      );
    } else if (finalFixAll) {
      const reason = sanitizeInlineText(job?.completion?.finalRoundOutcome?.reason || 'missing-reply', 120);
      lines.push('', `Final fix-all stopped before closure handoff (${reason}). The watcher will re-evaluate the current head.`);
    } else if (stopCode === 'no-progress' || !reply?.operationalBlockers?.length) {
      lines.push('');
      lines.push(
        '> The worker did not request a re-review pass; this PR will retain its current adversarial-review verdict until a human re-arms or closes the job.'
      );
    }
  } else if (action === 'failed') {
    lines.push(`**Outcome:** failed.`);
    lines.push('');
    // failure.message and failure.code originate from internal
    // exceptions and stop codes (e.g. `Failed to read remediation
    // reply artifact at /Users/<user>/agent-os/.../foo.json`).
    // They cross a trust boundary into a public PR comment, so
    // we redact tokens AND mask host-local filesystem paths
    // before publishing. R3 review #3.
    //
    // Rendering choice: for short messages (≤ REASON_INLINE_MAX_CHARS
    // and no embedded punctuation that wraps badly), keep the original
    // `Reason: \`<msg>\`` inline-code shape — it reads as one tight
    // line on a PR. For longer messages we drop the wrapping inline
    // backticks and emit the message as a blockquoted defanged
    // paragraph that wraps cleanly inside GitHub's PR-comment width.
    // The prior unconditional inline-code rendering produced a single
    // ~400-char monospace line that overflowed the right edge of every
    // GitHub PR view; the polish keeps short reasons compact while
    // letting long reasons breathe.
    const reasonText = failure?.message
      ? sanitizeFailureText(failure.message)
      : failure?.code
        ? sanitizeFailureText(failure.code)
        : '';
    if (!reasonText) {
      lines.push('Reason: unknown — check the daemon logs.');
    } else if (reasonText.length <= REASON_INLINE_MAX_CHARS) {
      const inlineReason = safeInlineCode(reasonText);
      lines.push(inlineReason ? `Reason: ${inlineReason}` : 'Reason: unknown — check the daemon logs.');
    } else {
      lines.push('Reason:');
      lines.push('');
      // Failure messages are usually produced by our own code, but the
      // stored value can include arbitrary err.message text from parse or
      // runtime failures. Redact first, then defang before publishing so
      // mentions, issue refs, URLs, HTML, and delimiter backticks stay inert.
      reasonText
        .split('\n')
        .forEach((line) => {
          const safeLine = defangUntrustedMarkdown(line);
          lines.push(safeLine.length ? `> ${safeLine}` : '>');
        });
    }
    lines.push('');
    // Salvage path: when the failure code is invalid-remediation-reply
    // AND we recovered renderable fields from the malformed reply,
    // soften the human-intervention message so it acknowledges the
    // recovered worker response below instead of claiming the worker
    // produced nothing usable. The state machine still treated this
    // round as failed; the operator just gets the worker's
    // point-by-point response alongside the contract-violation reason.
    const hasSalvagedContent = Boolean(
      reply
        && (reply.summary
          || reply.validation?.length
          || reply.addressed?.length
          || reply.pushback?.length
          || reply.nonBlocking?.length
          || reply.hardening?.length
          || reply.followUps?.length
          || reply.blockers?.length
          || reply.operationalBlockers?.length)
    );
    if (hasSalvagedContent && failure?.code === 'invalid-remediation-reply') {
      lines.push(
        '> **Human intervention required.** The worker\'s reply failed strict schema validation (see Reason above), but its point-by-point response was recovered below. Inspect the recovered response, decide whether to accept the work or re-arm.'
      );
    } else {
      lines.push(
        '> **Human intervention required.** The worker did not produce a usable remediation reply. Inspect `data/follow-up-jobs/failed/` for the job record and the worker logs.'
      );
    }
  }

  if (action === 'completed' && !showPublishedCi) {
    for (const owner of classifyRemediationBlockers(reply).pipelineOwners) {
      if (finalFixAll && !(owner === 'CI' && successor?.actor === 'ci')) continue;
      lines.push('');
      lines.push(`> **Informational wait.** Owner: ${owner}. The pipeline owns the next step.`);
    }
  }

  if (action === 'completed' && successor) {
    lines.push('');
    lines.push(`**Next action:** ${sanitizeInlineText(successor.action, 80)} · **Owner:** ${sanitizeInlineText(successor.actor, 80)} · **Reason:** ${sanitizeInlineText(successor.reason, 120)}`);
    lines.push(`**Head:** ${sanitizeInlineText(successor.head || 'unknown', 80)} · **Deadline (UTC):** ${sanitizeInlineText(successor.deadline?.at || 'explicit hold', 80)}`);
  } else if (action === 'completed' && (reReview || job?.reReview)?.suppressed === 'comment-only-final-round') {
    const headDescription = typeof job?.completion?.workerPushedHeadSha === 'string'
      ? "this remediation round's recorded head" : 'the PR head';
    lines.push('');
    lines.push(`The hammer owns final validation and close of ${headDescription} once structural gates are green. No re-review is queued.`);
  }

  if (scopeDisclosure.length) lines.push('', '## Remediation scope admissions', '', ...scopeDisclosure);

  // Worker-supplied fields below are *untrusted*. They go through
  // redaction.mjs (token / Bearer / private-key / labelled-secret
  // patterns) and are length-capped before being written to the PR.
  // See review of PR #18 for the leakage path this guards against:
  // a worker echoing a token from a log line into reply.summary
  // would otherwise be republished verbatim to the public comment.
  if (reply?.summary) {
    lines.push('');
    lines.push('## Summary');
    lines.push('');
    lines.push(sanitizeFreeText(reply.summary, SUMMARY_MAX_CHARS));
  }

  if (reply?.validation?.length) {
    // Match the addressed/pushback/blockers pattern: pass empty default and
    // skip the section header entirely when nothing renders. Workers that
    // submit `validation: ['', '\t']` (e.g. a log harness that lost stdout)
    // would otherwise produce an empty "**Validation run**\n\n_(none reported)_"
    // header which reads as garbage in the PR.
    const validation = formatRedactedBulletList(reply.validation, '');
    if (validation) {
      lines.push('');
      lines.push('## Validation run');
      lines.push('');
      lines.push(validation);
    }
  }

  // Per-finding accountability surfaces from the new
  // addressed[] / pushback[] reply fields. Both are optional —
  // legacy worker replies (or replies that simply didn't hit any
  // of these cases) just omit the section entirely. The renderer
  // never emits an empty header to avoid a comment full of
  // "(none reported)" placeholders for non-applicable cases.
  if (reply?.addressed?.length) {
    const addressed = formatAddressedList(reply.addressed, '');
    if (addressed) {
      lines.push('');
      lines.push('## Addressed findings');
      lines.push('');
      lines.push(addressed);
    }
  }

  if (reply?.pushback?.length) {
    const pushback = formatPushbackList(reply.pushback, '');
    if (pushback) {
      lines.push('');
      lines.push("## Pushback (won't fix)");
      lines.push('');
      lines.push(pushback);
    }
  }

  if (reply?.blockers?.length) {
    const blockers = formatBlockersList(reply.blockers, '');
    if (blockers) {
      lines.push('');
      lines.push('## Blockers');
      lines.push('');
      lines.push(blockers);
    }
  }

  if (reply?.operationalBlockers?.length) {
    const blockers = formatBlockersList(reply.operationalBlockers, '', { operational: !showPublishedCi });
    if (blockers) {
      lines.push('');
      lines.push(showPublishedCi ? '## Worker CI observations' : '## Operational blockers');
      lines.push('');
      lines.push(blockers);
    }
  }

  // Non-blocking improvements the worker chose to ship in this round.
  // Rendered LAST among the per-finding sections so an operator skimming
  // the comment hits the operationally-urgent surfaces (Addressed →
  // Pushback → Blockers → Operational blockers) before optional polish.
  // Same nested-bullet card shape as addressed[]. Entries whose
  // normalized title already appears in addressed[] are dropped at
  // render time to defang the transition-window double-print race where
  // a confused worker hedges by listing the same finding in both arrays
  // — the validator's title-match tolerance path lets that pass, so the
  // renderer is the right place to enforce no-double-print.
  if (reply?.nonBlocking?.length) {
    const addressedTitleKeys = new Set(
      (Array.isArray(reply.addressed) ? reply.addressed : [])
        .map((entry) => normalizeRenderTitleKey(entry?.title))
        .filter(Boolean)
    );
    const dedupedNonBlocking = reply.nonBlocking.filter((entry) => {
      const key = normalizeRenderTitleKey(entry?.title);
      return !(key && addressedTitleKeys.has(key));
    });
    if (dedupedNonBlocking.length) {
      const nonBlocking = formatAddressedList(dedupedNonBlocking, '', {
        untitledFallback: 'Non-blocking improvement',
      });
      if (nonBlocking) {
        lines.push('');
        lines.push('## Non-blocking improvements');
        lines.push('');
        lines.push(nonBlocking);
      }
    }
  }

  // Related defects the worker found ITSELF while remediating, which the
  // reviewer never raised. Rendered as its own section rather than folded
  // into nonBlocking[] because provenance is the point: an operator
  // reading the comment should be able to tell work the review asked for
  // from work the review never saw. Before HRD-01 this was routed into
  // nonBlocking[] with a prose marker in `action`, which made it invisible
  // in practice -- 3 of 202 entries ever carried the marker.
  // Same dedup defence as nonBlocking[]: an entry whose normalized title
  // already appears in addressed[] or nonBlocking[] is dropped so a
  // hedging worker cannot double-print the same finding.
  if (reply?.hardening?.length) {
    const claimedTitleKeys = new Set(
      [
        ...(Array.isArray(reply.addressed) ? reply.addressed : []),
        ...(Array.isArray(reply.nonBlocking) ? reply.nonBlocking : []),
      ]
        .map((entry) => normalizeRenderTitleKey(entry?.title))
        .filter(Boolean)
    );
    const dedupedHardening = reply.hardening.filter((entry) => {
      const key = normalizeRenderTitleKey(entry?.title);
      return !(key && claimedTitleKeys.has(key));
    });
    if (dedupedHardening.length) {
      const hardening = formatAddressedList(dedupedHardening, '', {
        untitledFallback: 'Additional hardening',
      });
      if (hardening) {
        lines.push('');
        lines.push('## Additional hardening (found while remediating)');
        lines.push('');
        lines.push(hardening);
      }
    }
  }

  const followUpPaths = new Set([
    ...(Array.isArray(failure?.followUps) ? failure.followUps : []),
    ...(Array.isArray(reply?.followUps) ? reply.followUps : []),
  ]);
  const followUps = formatRedactedBulletList([...followUpPaths], '');
  if (followUps) lines.push('', '## Follow-ups', '', followUps);

  // Surface the actual rereview outcome (not just the worker's request bit)
  // so the comment never claims "queued" when the watcher refused the reset.
  // Possible reReview shapes (see buildRereviewResult in
  // follow-up-remediation.mjs):
  //   - requested=false                                    → no rereview
  //   - requested=true, triggered=true                     → accepted
  //   - requested=true, status='already-pending'           → benign no-op (review already coming)
  //   - requested=true, triggered=false, status='blocked'  → refused
  lines.push('');
  if (!reReview?.requested) {
    if (action === 'completed' || action === 'stopped') {
      lines.push('**Re-review requested:** no');
    }
  } else if (reReview.triggered) {
    const reasonText = reReview.reason ? sanitizeInlineText(reReview.reason, REREVIEW_REASON_MAX_CHARS) : '';
    lines.push(`**Re-review status:** queued${reasonText ? ` — ${reasonText}` : ''}`);
  } else if (reReview.status === 'already-pending') {
    const reasonText = reReview.reason ? sanitizeInlineText(reReview.reason, REREVIEW_REASON_MAX_CHARS) : '';
    lines.push(`**Re-review status:** already pending${reasonText ? ` — ${reasonText}` : ''}`);
  } else {
    const blockedReason = reReview.outcomeReason || reReview.status || 'unknown';
    const reasonText = reReview.reason ? sanitizeInlineText(reReview.reason, REREVIEW_REASON_MAX_CHARS) : '';
    lines.push(`**Re-review status:** **BLOCKED** (\`${blockedReason}\`)${reasonText ? ` — worker reason: ${reasonText}` : ''}`);
  }

  lines.push('');
  lines.push(
    `_Posted automatically by the adversarial-review remediation pipeline. Job: \`${job?.jobId || 'unknown'}\`._`
  );

  return lines.join('\n');
}

// Hard timeout on the gh subprocess. Without this, a hung GitHub API
// (network blip, auth flakiness, gh CLI getting stuck on an unexpected
// prompt) can wedge the entire reconcile tick — reconciliation is
// serialized, so one stuck post blocks every later in-progress job
// behind it. 30s is generous for a single comment post; in practice
// `gh pr comment` returns sub-second.
const GH_COMMENT_TIMEOUT_MS = 30_000;

// `gh pr comment` writes the URL of the just-created comment to
// stdout on success. Shape:
//   https://github.com/<owner>/<repo>/pull/<n>#issuecomment-<id>
// Used as a dedupe token in the posted-sidecar (R4 #2 dedupe gap):
// the retry path checks commentDelivery.commentUrl before re-posting,
// so a writeTerminalRecord-after-gh-success failure can't produce a
// duplicate public comment.
function parseCommentUrlFromStdout(stdout) {
  if (!stdout) return null;
  const match = String(stdout).match(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+#issuecomment-\d+/);
  return match ? match[0] : null;
}

// Hard cap on the dedup-lookup gh-api call. The lookup runs before
// every post (initial + retry) so it must stay fast; if the API
// hangs, we'd rather post a duplicate than block reconcile.
const GH_LOOKUP_TIMEOUT_MS = 15_000;

// Dedup-check failures we must NOT treat as authoritative "no
// duplicate exists". Each one means we couldn't read the existing
// comment list — fall back to posting (best-effort), since refusing
// would leave the PR silent forever.
const DEDUP_LOOKUP_FALLTHROUGH_REASONS = new Set(['lookup-timeout', 'lookup-failure']);

// List existing PR comments and return the body marker (if any) that
// matches our remediation marker prefix. Returns:
//   { found: true,  marker, commentId? } when an existing comment
//                                         already carries this round's
//                                         marker (post must be skipped)
//   { found: false }                      when no existing comment
//                                         carries it (proceed to post)
//   { found: false, lookupFailed: true,
//     reason }                            when the lookup itself
//                                         failed; caller should fall
//                                         through to posting
//
// `gh api` is used (not `gh pr view --json comments`) because the
// pagination story is simpler and the response shape is stable
// across gh versions. `--paginate` walks every page so a chatty PR
// with > 30 comments still returns the full body list.
async function findExistingRemediationComment({
  repo,
  prNumber,
  marker,
  reviewerLogin,
  execFileImpl,
  env,
  adapterEnv,
  rootDir,
  log,
  timeoutMs = loadAwareTimeoutMs(GH_LOOKUP_TIMEOUT_MS),
}) {
  if (!marker) return { found: false };
  const findMarker = entries => {
    const entry = entries.find(item => typeof item?.body === 'string' && item.body.includes(marker));
    return entry ? { found: true, marker, commentId: entry.id ?? null } : { found: false };
  };
  try {
    if (githubOwnerTokens.routedOwner(repo)) {
      try {
        const comments = await readAdapterIssueComments(repo, prNumber, { reviewerLogin, execFileImpl, env: adapterEnv, rootDir, timeoutMs });
        if (comments !== null) return findMarker(comments);
      } catch (error) {
        if (!adapterUnsupportedError(error)) throw error;
      }
    }
    // Budget admission follows the token this lookup sends.
    await awaitThrottleIfNeeded('core', githubCredential({ env }));
    const { stdout } = await meteredExecFile(execFileImpl,
      'gh',
      [
        'api',
        '--paginate',
        `repos/${repo}/issues/${encodeURIComponent(prNumber)}/comments`,
        '-q',
        '.[] | {id: .id, body: .body}',
      ],
      {
        env,
        maxBuffer: 25 * 1024 * 1024,
        timeout: timeoutMs,
        killSignal: 'SIGTERM',
      }
    );
    // jq's compact output emits one JSON object per line.
    const comments = String(stdout).split('\n').flatMap(line => {
      if (!line) return [];
      try { return [JSON.parse(line)]; }
      catch { return []; }
    });
    return findMarker(comments);
  } catch (err) {
    if (err && err.killed === true) {
      log.error?.(
        `[pr-comments] dedup lookup timed out on ${repo}#${prNumber} after ${timeoutMs}ms — falling through to post`
      );
      return { found: false, lookupFailed: true, reason: 'lookup-timeout' };
    }
    const diagnostic = commentFailureDiagnostic(err, env.GH_TOKEN, null);
    log.error?.(
      `[pr-comments] dedup lookup failed on ${repo}#${prNumber}: ${diagnostic.error} — falling through to post`
    );
    return { found: false, lookupFailed: true, reason: 'lookup-failure', error: diagnostic.error };
  }
}

async function postRemediationOutcomeComment({
  repo,
  prNumber,
  workerClass,
  body,
  execFileImpl = execFileAsync,
  env = process.env,
  rootDir = process.cwd(),
  log = console,
  timeoutMs = loadAwareTimeoutMs(GH_COMMENT_TIMEOUT_MS),
  // Test seam: skip the dedup lookup entirely. Production callers
  // never set this — the dedup check is the whole point of the
  // idempotency contract.
  findExistingImpl = findExistingRemediationComment,
}) {
  if (!repo || !prNumber) {
    log.error?.('[pr-comments] skipping comment: missing repo or prNumber');
    return { posted: false, reason: 'missing-pr-coordinates' };
  }

  body = filterGitHubBody(body, { repo, rootDir, env });
  const tokenEnvName = resolveCommentBotTokenEnv(workerClass);
  if (!tokenEnvName) {
    log.error?.(
      `[pr-comments] skipping comment: no bot-token env mapping for worker class "${workerClass}"`
    );
    return { posted: false, reason: 'no-token-mapping', workerClass };
  }
  const reviewerLogin = resolveCommentBotLogin(workerClass);
  if (!reviewerLogin) {
    log.error?.(
      `[pr-comments] skipping comment: no reviewer-login mapping for ${tokenEnvName} (worker class "${workerClass}")`
    );
    return { posted: false, reason: 'no-reviewer-login-mapping', tokenEnvName, workerClass };
  }

  try {
    preflightGeminiReviewerToken({ env, botTokenEnv: tokenEnvName });
  } catch (err) {
    const message = err?.message || String(err);
    log.error?.(
      `[pr-comments] skipping comment: Gemini reviewer token preflight failed for worker class "${workerClass}": ${message}`
    );
    return {
      posted: false,
      reason: 'gemini-token-preflight-failed',
      tokenEnvName,
      workerClass,
      error: message,
    };
  }

  const token = env[tokenEnvName];
  if (!token) {
    log.error?.(
      `[pr-comments] skipping comment: ${tokenEnvName} not set in env (worker class "${workerClass}")`
    );
    return { posted: false, reason: 'token-env-missing', tokenEnvName, workerClass };
  }

  // Allowlist the gh subprocess env. The daemon's parent env carries
  // unrelated high-value secrets (OP_SERVICE_ACCOUNT_TOKEN, the
  // operator's GITHUB_TOKEN, both reviewer PATs, OAuth bearers).
  // gh needs PATH/HOME plus the selected auth token; adapter-backed writes may
  // also need proxy, locale, and certificate trust-store knobs. Keep this as a
  // positive allowlist so unrelated high-value parent secrets stay out.
  const allowlistedEnv = {
    PATH: env.PATH ?? '/usr/bin:/bin',
    HOME: env.HOME ?? '',
    GH_TOKEN: token,
    [tokenEnvName]: token,
  };
  for (const key of ADAPTER_SUBPROCESS_ENV_KEYS) {
    if (env[key] !== undefined) allowlistedEnv[key] = env[key];
  }
  if (
    allowlistedEnv.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY === undefined &&
    process.env.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY !== undefined
  ) {
    allowlistedEnv.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY = process.env.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY;
  }
  for (const suffix of ['_SOURCE', '_BROKER_PROVIDER']) {
    const key = `${tokenEnvName}${suffix}`;
    if (env[key] !== undefined) allowlistedEnv[key] = env[key];
  }
  const adapterEnv = { ...allowlistedEnv };
  for (const key of ADAPTER_BROKER_ENV_KEYS) {
    if (env[key] !== undefined) adapterEnv[key] = env[key];
  }

  // Pre-post dedup: if `gh pr comment` previously timed out AFTER
  // GitHub accepted the create, the comment landed on the PR but our
  // delivery record stayed `posted=false`. The next retry would post
  // a duplicate identical comment (review #4 of PR #18). Look for
  // our deterministic marker in existing comments first; if present,
  // skip the create and return the existing comment id.
  const marker = extractRemediationCommentMarker(body);
  if (marker) {
    const existing = await findExistingImpl({
      repo,
      prNumber,
      marker,
      reviewerLogin,
      execFileImpl,
      env: allowlistedEnv,
      adapterEnv,
      rootDir,
      log,
    });
    if (existing.found) {
      return {
        posted: true,
        deduped: true,
        repo,
        prNumber,
        workerClass,
        tokenEnvName,
        marker: existing.marker,
        commentId: existing.commentId ?? null,
      };
    }
    if (existing.lookupFailed && !DEDUP_LOOKUP_FALLTHROUGH_REASONS.has(existing.reason)) {
      // Defensive: if findExistingImpl ever returns a lookupFailed
      // reason we don't know about, stay loud — we'd rather log + post
      // than silently swallow an unfamiliar failure mode.
      log.error?.(`[pr-comments] dedup lookup returned unknown failure reason: ${existing.reason}`);
    }
  }

  try {
    // The write spends the selected bot token's budget, not the anonymous or
    // the parent's operator bucket.
    await awaitThrottleIfNeeded('core', githubCredential({ token }));
    let ghResult = null;
    let adapterHandled = false;
    try {
      const adapterResult = await writeAdapterIssueComment(
        repo,
        prNumber,
        { body, reviewerLogin },
        { execFileImpl, env: adapterEnv, rootDir }
      );
      adapterHandled = adapterResult?.ran === true;
      ghResult = adapterResult?.payload ?? null;
    } catch (adapterErr) {
      if (!adapterUnsupportedError(adapterErr)) {
        throw adapterErr;
      }
    }
    if (!adapterHandled) {
      // The gh CLI fallback identity is token-driven via the allowlisted GH_TOKEN.
      ghResult = await meteredExecFile(execFileImpl,
        'gh',
        ['pr', 'comment', String(prNumber), '--repo', repo, '--body', body],
        {
          env: allowlistedEnv,
          maxBuffer: 5 * 1024 * 1024,
          timeout: timeoutMs,
          killSignal: 'SIGTERM',
        }
      );
    }
    // gh prints the comment URL to stdout on success. Capture it so
    // the retry path can dedupe: if a later retry sees the same record
    // with a commentUrl already populated, it knows a previous attempt
    // succeeded and must not re-post (which would create a duplicate
    // public comment).
    const commentUrl = ghResult?.commentUrl || ghResult?.url || parseCommentUrlFromStdout(ghResult?.stdout);
    return { posted: true, repo, prNumber, workerClass, tokenEnvName, reviewerLogin, commentUrl };
  } catch (err) {
    const diagnostic = commentFailureDiagnostic(err, token, body);
    // execFile with `timeout` SIGTERMs the child when the deadline
    // expires; the resulting error has .killed === true and
    // .signal === 'SIGTERM'. Distinguish it from a generic CLI
    // failure so the retry path can decide whether to attempt again.
    if (err && err.killed === true) {
      log.error?.(
        `[pr-comments] gh pr comment timed out after ${timeoutMs}ms on ${repo}#${prNumber} (worker class "${workerClass}")`
      );
      return { posted: false, reason: 'gh-cli-timeout', timeoutMs, repo, prNumber, ...diagnostic };
    }
    log.error?.(
      `[pr-comments] failed to post comment on ${repo}#${prNumber} (worker class "${workerClass}"): ${diagnostic.error}${diagnostic.stderr ? ` | stderr: ${diagnostic.stderr.replace(/[\r\n]+/g, ' ')}` : ''}`
    );
    return { posted: false, reason: 'gh-cli-failure', repo, prNumber, ...diagnostic };
  }
}

export {
  WORKER_CLASS_TO_BOT_TOKEN_ENV,
  COMMENT_BOT_LOGIN_BY_TOKEN_ENV,
  REMEDIATION_COMMENT_MARKER_PREFIX,
  buildRemediationOutcomeCommentBody,
  buildRemediationOutcomeCommentMarker,
  defangUntrustedMarkdown,
  extractRemediationCommentMarker,
  fenceUntrustedText,
  findExistingRemediationComment,
  parseCommentUrlFromStdout,
  postRemediationOutcomeComment,
  resolveCommentBotLogin,
  resolveCommentBotTokenEnv,
};
