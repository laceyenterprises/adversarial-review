import { parseReviewerBudgetDeferral, REVIEWER_GITHUB_BUDGET_DEFERRED_EXIT_CODE, REVIEWER_GITHUB_BUDGET_DEFERRED } from '../../../reviewer-github-budget.mjs';
import { CLI_RESOLUTION_TRANSIENT_FAILURE_CLASS, isReviewCliResolutionFailure } from '../../../review-cli-resolver.mjs';
import { PROGRESS_TIMEOUT_REASON_PREFIX } from '../../../reviewer-timeout-reason.mjs';
import { REVIEWER_PROMPT_TOO_LARGE_EXIT_CODE, REVIEWER_CHUNK_BUDGET_EXCEEDED_EXIT_CODE, REPOSITORY_STATE_BUSY_EXIT_CODE } from '../../../reviewer-outcomes.mjs';
import { hasProviderCapacitySignal, isProviderCapacityDiagnostic, readTerminalProviderDiagnostic } from '../../../provider-capacity-signal.mjs';
import {
  QUOTA_EXHAUSTED_FAILURE_CLASS,
  detectQuotaExhaustion,
} from '../../../quota-exhaustion.mjs';
import {
  INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS,
  hasMissingRuntimeLibrarySignal,
} from '../../../runtime-missing-library.mjs';

const BUG_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM']);
const CASCADE_ERROR_CODES = new Set(['ETIMEDOUT']);
const DIFF_TOO_LARGE_FAILURE_CLASS = 'diff-too-large';
const PROVIDER_OVERLOADED_FAILURE_CLASS = 'provider-overloaded';
const REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS = 'reviewer-empty-output';
const ATTESTATION_SIGN_FAILED_FAILURE_CLASS = 'attestation-sign-failed';
const HCP_UNAVAILABLE_FAILURE_CLASS = 'hcp-unavailable';
const TOKEN_REFRESH_PENDING_FAILURE_CLASS = 'token-refresh-pending';
const REVIEWER_TIMEOUT_MESSAGE_RE = /command timed out after \d+ms/;
const REVIEWER_PROGRESS_TIMEOUT_MESSAGE_RE = new RegExp(
  `command ${escapeRegExp(PROGRESS_TIMEOUT_REASON_PREFIX)} \\d+ms`
);
const REVIEWER_EMPTY_OUTPUT_RE = /\b(?:returned|produced)\s+empty output\b/;
const REVIEWER_REPLY_REJECTED_RE = /\[reviewer-output\] reviewer reply rejected:/;
const LAUNCHCTL_BOOTSTRAP_ERROR_RE =
  /bootstrap failed|could not find domain|could not switch to audit session|input\/output error|not privileged to set domain/;
const GEMINI_CREDENTIAL_POOL_BUSY_RE =
  /gemini credential checkout (?:busy|unavailable:\s*broker returned http 409)|shared credential lease still busy|checkout conflict/;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isReviewerSubprocessTimeout(error, { killSignal = 'SIGTERM' } = {}) {
  const actualSignal = String(error?.signal || '').toUpperCase();
  const expectedSignal = String(killSignal || 'SIGTERM').toUpperCase();
  return (
    error?.timedOut === true ||
    error?.progressTimedOut === true ||
    (
      error?.killed === true &&
      (actualSignal === expectedSignal || actualSignal === 'SIGKILL') &&
      String(error?.code || '').toUpperCase() !== 'ABORT_ERR'
    )
  );
}

function hasProviderOverloadedSignal(value) {
  return hasProviderCapacitySignal(value);
}

function classifyReviewerStall(stdout, stderr) {
  const framedTail = /^(stdout|stderr) tail \| (.*)$/;
  const legacyTail = /^(stdout|stderr) tail:$/;
  // The child prefixes every captured line so text in stdout cannot open a stderr section.
  const lines = String(stderr ?? '').split(/\r?\n/);
  const report = lines.findIndex((line, index) => {
    const nextLine = lines[index + 1] ?? '';
    return line.includes('[reviewer-stalled] Command ') && (framedTail.test(nextLine) || legacyTail.test(nextLine));
  });
  const tails = { stdout: [], stderr: [] };
  if (report >= 0) {
    for (const line of lines.slice(report + 1)) {
      const frame = framedTail.exec(line);
      if (!frame) break;
      tails[frame[1]].push(frame[2]);
    }
    // Older reports have unescaped section headers. A stderr marker after the
    // first stdout marker can be literal stdout, so it cannot establish provenance.
    const legacy = legacyTail.exec(lines[report + 1]);
    if (legacy) {
      const captured = lines.slice(report + 2);
      const stdoutStart = legacy[1] === 'stderr' ? captured.indexOf('stdout tail:') : -1;
      if (stdoutStart >= 0) {
        tails.stderr = captured.slice(0, stdoutStart);
        tails.stdout = captured.slice(stdoutStart + 1);
      } else {
        tails[legacy[1]] = captured;
      }
    }
  }
  const streams = [{ name: 'stdout', text: stdout }];
  if (tails.stdout.length || tails.stderr.length) {
    streams.push({ name: 'stdout', text: tails.stdout.join('\n') },
      { name: 'stderr', text: tails.stderr.join('\n') });
  } else {
    streams.push({ name: 'stderr', text: stderr });
  }
  const diagnostics = streams.flatMap(({ name, text }) => {
    const diagnostic = readTerminalProviderDiagnostic(text);
    return diagnostic ? [{ ...diagnostic, providerDiagnostic: name === 'stderr' || diagnostic.structured }] : [];
  });
  if (diagnostics.some(({ text, providerDiagnostic }) => detectQuotaExhaustion(text, { providerDiagnostic }).isQuotaExhausted)) {
    return QUOTA_EXHAUSTED_FAILURE_CLASS;
  }
  return diagnostics.some(isProviderCapacityDiagnostic)
    ? PROVIDER_OVERLOADED_FAILURE_CLASS
    : 'reviewer-stalled';
}

// Vendor refusal is deterministic for the configured model, not a PR failure.
function parseReviewerModelUnavailable(value) {
  const text = String(value || '');
  if (!/invalid model selection|is not recognized as a known model/i.test(text)) return null;
  const modelArg = text.match(/--model[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'()]+))/i);
  const refusedModel = modelArg?.slice(1).find(Boolean)
    || text.match(/model (.+?) is not recognized as a known model/i)?.[1]
    || 'unknown';
  const offered = text.match(/Available models:\s*\r?\n((?:[ \t]+[^\r\n]+(?:\r?\n|$))+)/i)?.[1] || '';
  return { refusedModel, availableModels: offered.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) };
}

function classifyReviewerFailure(stderr, exitCode, errorCode = null, details = {}) {
  // Exit 75 is also EX_TEMPFAIL. Only the anchored refusal marker below
  // identifies stale-head churn; an ordinary temporary failure keeps its class.
  const text = String(stderr || '');
  const lower = text.toLowerCase();
  if (exitCode === REVIEWER_GITHUB_BUDGET_DEFERRED_EXIT_CODE && parseReviewerBudgetDeferral(text)) return REVIEWER_GITHUB_BUDGET_DEFERRED;
  // A failed first resolver attempt may be followed by a successful retry.
  // Only the latest resolution observation can describe the eventual failure.
  const resolutionTag = '[review-cli-resolution] ';
  const resolutionLines = text.split(/\r?\n/)
    .filter(line => line.includes(resolutionTag))
    .map(line => line.slice(line.indexOf(resolutionTag) + resolutionTag.length));
  let resolutionUnknown = false;
  let resolutionConfiguration = false;
  try {
    const latest = JSON.parse(resolutionLines.at(-1));
    resolutionUnknown = latest?.status === 'unknown';
    resolutionConfiguration = resolutionUnknown && latest.failureClass === 'reviewer-configuration-error';
  } catch { /* no complete resolution observation */ }
  if (resolutionConfiguration
    || details?.failureClass === 'reviewer-configuration-error'
    || details?.cause?.failureClass === 'reviewer-configuration-error'
    || lower.includes('[reviewer-configuration-error]')) return 'reviewer-configuration-error';
  if (isReviewCliResolutionFailure(details)
    || /review CLI resolution unavailable for |\[cli-resolution-transient\]/i.test(text)
    || resolutionUnknown) return CLI_RESOLUTION_TRANSIENT_FAILURE_CLASS;
  if (details?.reviewerStalled === true || text.includes('[reviewer-stalled]')) {
    return classifyReviewerStall(details?.stdout, details?.stderr ?? text);
  }
  if (exitCode === REPOSITORY_STATE_BUSY_EXIT_CODE && /(?:^|\n)\[repository-state-busy\]/.test(lower)) {
    return 'repository-state-busy';
  }
  if (lower.includes('[reviewer-model-unresolved]')) return 'reviewer-model-unresolved';
  // Exit 77 is also sysexits EX_NOPERM, and this classifier also reads exit codes
  // from other CLIs; only the reviewer's own marker identifies the budget refusal.
  if (exitCode === REVIEWER_CHUNK_BUDGET_EXCEEDED_EXIT_CODE && text.includes('[reviewer-chunk-budget-exceeded]')) {
    return 'reviewer-chunk-budget-exceeded';
  }
  if (exitCode === REVIEWER_PROMPT_TOO_LARGE_EXIT_CODE) return 'reviewer-prompt-too-large';
  if (parseReviewerModelUnavailable(text)) return 'reviewer-model-unavailable';
  // REVIEWVALID-01: the reviewer ran and its reply broke the posting contract
  // (kernel/review-reply.mjs). Retry it on the bounded reviewer-output path.
  if (REVIEWER_REPLY_REJECTED_RE.test(text)) return 'reviewer-output';
  const normalizedErrorCode = String(errorCode || '').toUpperCase();
  const timeoutKilled = details?.timeoutKilled === true || isReviewerSubprocessTimeout(details);
  const mentionsReviewerTimeout =
    REVIEWER_TIMEOUT_MESSAGE_RE.test(lower) ||
    REVIEWER_PROGRESS_TIMEOUT_MESSAGE_RE.test(lower);
  const launchctlBootstrap = lower.split(/\r?\n/).some((line) => (
    /launchctlsessionerror|claude launchctl session bootstrap failed/.test(line) ||
    /could not switch to audit session/.test(line) ||
    (/launchctl/.test(line) && LAUNCHCTL_BOOTSTRAP_ERROR_RE.test(line))
  ));
  const mentionsReal429 =
    /\b429\b|too many requests|http\s*429/.test(lower);
  const mentionsProviderOverloaded = hasProviderOverloadedSignal(lower);
  const mentionsStreamDisconnect = /stream disconnected|reconnecting\.\.\.\s*\d+\/\d+/.test(lower);
  const mentionsGeminiCredentialPoolBusy = GEMINI_CREDENTIAL_POOL_BUSY_RE.test(lower);
  const mentionsReviewerEmptyOutput = REVIEWER_EMPTY_OUTPUT_RE.test(lower);
  const mentionsTokenRefreshPending =
    /\[token-refresh-pending\]/.test(lower) ||
    /broker claude reviewer token expires too soon for subprocess handoff/.test(lower);
  const mentionsAttestationSign =
    /\bhq attest sign\b/.test(lower) ||
    /\battestation sign failed\b/.test(lower) ||
    /\breviewed attestation\b/.test(lower) && /\bsign|signature|record\b/.test(lower);
  const mentionsHcpUnavailable =
    mentionsAttestationSign &&
    (
      /127\.0\.0\.1:8002|localhost:8002|\[::1\]:8002/.test(lower) ||
      /\bhcp\b/.test(lower) && /unavailable|connection refused|timed? out|timeout|no answer|refused|unreachable/.test(lower) ||
      /\beconnrefused\b|\betimedout\b|\behostunreach\b|\benetunreach\b/.test(lower)
    );
  // Routing-tier unavailability: the LiteLLM proxy on 127.0.0.1:4000 is the
  // single bottleneck every Claude/Codex CLI reviewer goes through. When the
  // proxy bounces (os-restart, main-catchup classification, post-reboot
  // RunAtLoad, --force-recreate cycle) the CLI emits localized markers that
  // do not contain the word "litellm" or any HTTP status — so the legacy
  // cascade regex misclassifies them as unknown failures and burns the
  // attempt budget. 2026-06-04 data: 18 reviewer failures with
  // "API Error: Unable to connect to API (ConnectionRefused)" against
  // 6 successful reviews in the same 500-log-line window, all attributable
  // to the proxy restart cycle (LaunchDaemon runs=8, last terminating
  // signal=SIGTERM clean) — every one of those 18 burned a real attempt
  // and several PRs ran out of budget mid-restart, posting permanent
  // "FINAL — lenient threshold" verdicts despite the absence of any actual
  // review work. Keep the patterns scoped to the known proxy/API surface so
  // unrelated reviewer-side network/config failures do not get folded into
  // the routing-tier cascade bucket.
  const mentionsApiConnectFailure = /unable to connect to api\b/.test(lower);
  const mentionsProxyAddress = /127\.0\.0\.1:4000|localhost:4000|\[::1\]:4000/.test(lower);
  const mentionsLocalRoutingContext =
    mentionsProxyAddress ||
    /\blitellm\b|\blocal proxy\b|\brouting[- ]tier\b|\breadiness probe\b/.test(lower);
  const mentionsProxyConnectionRefused =
    /\beconnrefused\b/.test(lower) && mentionsLocalRoutingContext
    || /\bconnection refused\b/.test(lower) && mentionsLocalRoutingContext
    || /unable to connect to api\s*\(connectionrefused\)/.test(lower) && mentionsLocalRoutingContext;
  const mentionsApiSocketHangup =
    /\bsocket hang up\b/.test(lower) &&
    mentionsLocalRoutingContext;
  const mentionsRoutingTier5xx =
    /\bapi error\b.*\b50[234]\b/.test(lower) ||
    /(http|status|response)[\s/=:]+50[234]\b.*\b(api|gateway|upstream|litellm)\b/.test(lower) ||
    /\b(api|gateway|upstream|litellm)\b.*(http|status|response)[\s/=:]+50[234]\b/.test(lower);
  const mentionsGithubDiffFetch =
    /failed to fetch diff/.test(lower) ||
    /gh pr diff/.test(lower) ||
    /api\.github\.com\/graphql/.test(lower) ||
    /\bgithub graphql\b/.test(lower);
  const mentionsGithubDiffTransient =
    mentionsGithubDiffFetch &&
    (
      /tls handshake/.test(lower) ||
      /\bnet\/http\b.*\btimeout\b/.test(lower) ||
      /\betimedout\b|\beconnreset\b|\beconnrefused\b|\beai_again\b|\benotfound\b/.test(lower) ||
      /connection (?:reset|refused|timed out|aborted)/.test(lower) ||
      /temporary failure|temporarily unavailable|network is unreachable/.test(lower) ||
      /\bhttp\s*5\d\d\b/.test(lower)
    );
  // These are bucketed into the existing 'cascade' class so they ride the
  // existing backoff path that does NOT consume the per-attempt budget
  // (`row.review_attempts` stays put — see watcher-cascade-resilience.test.mjs
  // "cascade retries must not burn the normal attempt counter").
  const mentionsRoutingTierUnavailable =
    (mentionsApiConnectFailure && mentionsLocalRoutingContext) ||
    mentionsProxyConnectionRefused ||
    mentionsApiSocketHangup ||
    mentionsRoutingTier5xx;
  const mentionsCascade =
    /all upstream attempts failed|upstream[._ -]?failed|cascade/.test(lower) ||
    (/litellm/.test(lower) && /retry|exhaust|timeout|attempts failed|5\d\d\b/.test(lower)) ||
    /timeout.*retries|retries.*timeout/.test(lower) ||
    /(http|status|response)[\s/=:]+5\d\d\b/.test(lower) && /\blitellm\b/.test(lower) ||
    mentionsRoutingTierUnavailable ||
    mentionsGithubDiffTransient;
  const mentionsOauthBroken = lower.split(/\r?\n/).some((line) => (
    /\bnot logged in\b|\blogin required\b/.test(line) ||
    /\boauth token (?:expired|invalid|missing)\b/.test(line) ||
    /\boauth\b.*\b(?:expired|invalid|failed|missing|unauthorized)\b/.test(line) ||
    /\b(?:expired|invalid|failed|missing|unauthorized)\b.*\boauth\b/.test(line) ||
    /\b(?:bearer|refresh|access|auth) token\b.*\b(?:expired|invalid|failed|missing|unauthorized)\b/.test(line) ||
    /\b(?:expired|invalid|failed|missing|unauthorized)\b.*\b(?:bearer|refresh|access|auth) token\b/.test(line) ||
    /\b(?:anthropic|claude|codex|openai)\b.*\bauth(?:entication|orization)?\s+(?:expired|invalid|failed|required)\b/.test(line) ||
    /\bcredentials unavailable\b/.test(line) && /\b(?:oauth|token|anthropic|claude|codex|openai)\b/.test(line)
  ));

  // First: a process that died in the dynamic loader never ran, so no other
  // signal in its output can describe it. A Homebrew upgrade that moves the
  // host node's dylibs produces exactly this on every spawn (NODEPIN-01).
  if (hasMissingRuntimeLibrarySignal(text)) {
    return INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS;
  }

  if (launchctlBootstrap) {
    return 'launchctl-bootstrap';
  }

  if (mentionsTokenRefreshPending) {
    return TOKEN_REFRESH_PENDING_FAILURE_CLASS;
  }

  // CCX-08: the reviewer child could not stage an added agy identity's
  // workspace after bounded retries of a transient sudo/helper failure. No
  // reviewer ran, so this rides the same no-attempt-charge path as a lease
  // that never became free.
  if (/\[agy-identity-unavailable\]/.test(lower)) {
    return 'agy-identity-unavailable';
  }

  if (mentionsHcpUnavailable) {
    return HCP_UNAVAILABLE_FAILURE_CLASS;
  }

  if (mentionsAttestationSign) {
    return ATTESTATION_SIGN_FAILED_FAILURE_CLASS;
  }

  if (/(?:^|\n)(?:\[reviewer\] github post failed [^\n]+: )?\[stale-review-head\]/.test(lower)) {
    return 'stale-review-head';
  }

  if (/forbidden fallback|env-strip violation|oauth strip.*violation|api[-_ ]?key fallback/.test(lower)) {
    return 'forbidden-fallback';
  }

  // Provider usage CAP (hard quota) wins over oauth-broken and cascade: a
  // "you've hit your usage limit / try again at <time>" is neither an auth
  // problem (no token to rotate) nor a transient upstream cascade — it is HRR's
  // domain (suspend until the cap clears, then resume), and the operator action
  // is "wait or buy credits", not "rotate the token". Detected for both
  // harnesses (codex / claude). Transient HTTP-429 throttles are intentionally
  // NOT matched here — they keep riding the cascade short-backoff path.
  if (detectQuotaExhaustion(text).isQuotaExhausted) {
    return QUOTA_EXHAUSTED_FAILURE_CLASS;
  }

  // Order matters: OAuth wins over cascade when BOTH match. Cascade is often
  // the symptom of an OAuth failure (LiteLLM retries on 401, declares the
  // pool exhausted) — bucketing as 'cascade' would silence the more
  // actionable oauth-broken alert that prompts an operator to rotate the
  // token. The OAuth regex was tightened in this same PR to require
  // OAuth-adjacent context, so false-positive 'oauth-broken' from benign
  // "Unauthorized" lines is no longer the concern.
  if (mentionsOauthBroken) {
    return 'oauth-broken';
  }

  if (mentionsGeminiCredentialPoolBusy || mentionsProviderOverloaded || mentionsStreamDisconnect) {
    return PROVIDER_OVERLOADED_FAILURE_CLASS;
  }

  // A reviewer process that returns no review body posted no verdict. Treat it
  // as runtime/provider degradation so the watcher backs off without consuming
  // the normal review-attempt budget. Persistent empty-output loops still stop
  // at the infra auto-recovery cap and leave terminal operator evidence.
  if (mentionsReviewerEmptyOutput) {
    return REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS;
  }

  // Cascade wins over both wall-timeout and progress-timeout markers. Once the
  // run has clear upstream-cascade evidence, operators should treat the timeout
  // text as a symptom of the exhausted upstream path rather than the primary
  // failure bucket.
  if (CASCADE_ERROR_CODES.has(normalizedErrorCode) || mentionsReal429 || mentionsCascade) {
    return 'cascade';
  }

  if (timeoutKilled || mentionsReviewerTimeout) {
    return 'reviewer-timeout';
  }

  const nativeCodexExecFailure =
    /(?:^|[ \t])native codex exec failed:/m.test(lower);
  // Native subprocess diagnostics can contain these words without a bug in
  // the Node reviewer caller. Explicit caller exit/error codes still win.
  if (exitCode === 127 || BUG_ERROR_CODES.has(normalizedErrorCode)
    || (!nativeCodexExecFailure && /typeerror|syntaxerror|cannot find/.test(lower))) {
    return 'bug';
  }

  // GitHub's GraphQL mutation refuses to create a second pending review per
  // (user, PR) tuple. A leak from a SIGTERM'd post step earlier makes every
  // subsequent attempt fail with this message. Surface as a distinct class
  // so the watcher's retry path can target the cleanup helper instead of
  // blind-retrying the same broken state. The reviewer.mjs pre-post helper
  // (clearPendingReviewsForSelf) prevents new leaks; this class catches
  // existing-leak recovery on the next attempt.
  if (
    /user can only have one pending review per pull request/.test(lower)
    || /addpullrequestreview.*pending review/.test(lower)
  ) {
    return 'pending-review-leak';
  }

  // GitHub's diff API refuses any PR whose diff exceeds 20,000 lines:
  //   HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)
  //   PullRequest.diff too_large
  // No retry can ever succeed -- the diff size is a property of the PR, not a
  // transient condition -- so leaving this in `unknown` spends the entire
  // review budget on an operation that cannot complete, and leaves an operator
  // reading "[unknown] Command failed with code 1" with nothing to act on.
  //
  // Observed 2026-08-23 on agent-os#5707 (+57 -33224 across 145 files, ~33k
  // lines): four first-pass attempts, gemini x3 and claude x1, every one
  // failing at 0 minutes with this exact text and recorded as `unknown`. No
  // verdict was ever produced and the PR had to be closed by operator review.
  // Same shape as the LiteLLM routing-tier case documented above -- an
  // unclassified failure silently burning attempts.
  //
  // pipeline-health already reports this class; this makes the reviewer path
  // that consumes the budget agree with it.
  if (
    /pullrequest\.diff too_large/.test(lower)
    || (/http\s*406/.test(lower) && /diff exceeded|maximum number of lines|too_large/.test(lower))
  ) {
    return DIFF_TOO_LARGE_FAILURE_CLASS;
  }

  return nativeCodexExecFailure ? 'reviewer-command-failed' : 'unknown';
}

export {
  parseReviewerModelUnavailable,
  DIFF_TOO_LARGE_FAILURE_CLASS,
  INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS,
  ATTESTATION_SIGN_FAILED_FAILURE_CLASS,
  HCP_UNAVAILABLE_FAILURE_CLASS,
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  TOKEN_REFRESH_PENDING_FAILURE_CLASS,
  classifyReviewerFailure,
  classifyReviewerStall,
  hasProviderOverloadedSignal,
  isReviewerSubprocessTimeout,
};
