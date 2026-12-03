import {
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  ATTESTATION_SIGN_FAILED_FAILURE_CLASS,
  HCP_UNAVAILABLE_FAILURE_CLASS,
  TOKEN_REFRESH_PENDING_FAILURE_CLASS,
  classifyReviewerFailure,
} from './adapters/reviewer-runtime/cli-direct/classification.mjs';
import { QUOTA_EXHAUSTED_FAILURE_CLASS } from './quota-exhaustion.mjs';
import { INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS } from './runtime-missing-library.mjs';
import { PUBLIC_HYGIENE_HOLD_FAILURE_CLASS } from './reviewer-outcomes.mjs';

// The classifier's complete bounded-retry vocabulary. Consumers and invariant
// tests enumerate this list; SQL claims only fence the classified snapshot.
export const INFRA_RECOVERABLE_FAILURE_CLASSES = Object.freeze([
  'reviewer-prompt-too-large',
  'reviewer-model-unresolved',
  'reviewer-timeout',
  'launchctl-bootstrap',
  'cascade',
  QUOTA_EXHAUSTED_FAILURE_CLASS,
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  'reviewer-output',
  'oauth-broken',
  'cli-resolution-transient',
  TOKEN_REFRESH_PENDING_FAILURE_CLASS,
  ATTESTATION_SIGN_FAILED_FAILURE_CLASS,
  HCP_UNAVAILABLE_FAILURE_CLASS,
  INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS,
  'agy-identity-unavailable',
  'dispatch-failed',
  'adapter_spawn_timeout',
  'daemon-bounce',
  'github-review-create-transient',
  'reviewer-command-failed',
]);

function parseStoredRowMetadata(reviewRow) {
  const rawMetadata = reviewRow?.metadata_json;
  if (typeof rawMetadata !== 'string' || rawMetadata.trim() === '') return {};
  try {
    const parsed = JSON.parse(rawMetadata);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function storedRowFailureSignal(reviewRow) {
  const rawMessage = String(reviewRow?.failure_message || '').trim();
  if (rawMessage) return rawMessage;
  const metadata = parseStoredRowMetadata(reviewRow);
  // Older skips used the exhaustion tag even when preflight had only a
  // transport error. Both fields identify that specific unstarted case.
  if (reviewRow?.status === 'skipped' && metadata.quotaState === 'probe-error'
    && metadata.quotaReason === 'quota-unverifiable-credit-capable') return '[quota-probe-unavailable]';
  const taggedClass = [
    reviewRow?.failureClass,
    reviewRow?.failure_class,
    metadata.failureClass,
    metadata.failure_class,
    metadata.errorClass,
    metadata.error_class,
  ].find((value) => typeof value === 'string' && value.trim() !== '');
  if (taggedClass) return `[${taggedClass.trim()}]`;
  return '';
}

function reviewerFailureClassFromStoredRow(reviewRow) {
  const rawMessage = storedRowFailureSignal(reviewRow);
  const message = rawMessage.toLowerCase();
  if (message.startsWith(`[${PUBLIC_HYGIENE_HOLD_FAILURE_CLASS}]`)) return PUBLIC_HYGIENE_HOLD_FAILURE_CLASS;
  if (message.startsWith('[cancelled]')) return 'cancelled';
  if (message.includes('review cli resolution unavailable for ')) return 'cli-resolution-transient';
  if (message.includes('[reviewer-configuration-error]')) return 'reviewer-configuration-error';
  if (message.startsWith('[reviewer-command-failed]')) return 'reviewer-command-failed';
  if (message.startsWith('[quota-probe-unavailable]')) return 'quota-probe-unavailable';
  const tagMatch = message.match(
    /^\[(reviewer-prompt-too-large|reviewer-chunk-budget-exceeded|reviewer-configuration-error|reviewer-model-unresolved|reviewer-model-unavailable|reviewer-timeout|launchctl-bootstrap|cascade|quota-exhausted|provider-overloaded|reviewer-empty-output|reviewer-output|cli-resolution-transient|oauth-broken|token-refresh-pending|attestation-sign-failed|hcp-unavailable|infra-runtime-missing-library|agy-identity-unavailable|dispatch-failed|adapter_spawn_timeout|daemon-bounce|github-budget-deferred)\]/
  );
  if (tagMatch) return tagMatch[1];
  const legacyClass = classifyReviewerFailure(rawMessage, null);
  if (
    legacyClass === 'reviewer-stalled'
    || legacyClass === 'reviewer-model-unresolved'
    || legacyClass === 'reviewer-model-unavailable'
    || legacyClass === 'cascade'
    || legacyClass === 'reviewer-timeout'
    || legacyClass === 'launchctl-bootstrap'
    || legacyClass === 'oauth-broken'
    || legacyClass === 'cli-resolution-transient'
    || legacyClass === QUOTA_EXHAUSTED_FAILURE_CLASS
    || legacyClass === PROVIDER_OVERLOADED_FAILURE_CLASS
    || legacyClass === REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS
    || legacyClass === ATTESTATION_SIGN_FAILED_FAILURE_CLASS
    || legacyClass === HCP_UNAVAILABLE_FAILURE_CLASS
    || legacyClass === TOKEN_REFRESH_PENDING_FAILURE_CLASS
    || legacyClass === INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS
  ) {
    return legacyClass;
  }
  if (message.includes('[oauth-broken]')) return 'oauth-broken';
  // A rejected GitHub credential is oauth-broken even when nothing tagged it as
  // such. The reviewer's bot token is a broker-minted GitHub App INSTALLATION
  // token, which expires after one hour; a watcher process that outlives its
  // mint keeps using the stale value and every `gh` call returns 401. The
  // reviewer still runs and still generates a verdict -- it just cannot post it.
  //
  // Without this branch that failure carried no recognizable tag, fell through
  // to 'unknown', and was charged to the reviewer attempt budget instead of the
  // bounded oauth-broken auto-recovery path that exists precisely for it. So the
  // pipeline went dark and burned retries rather than re-minting or alerting.
  //
  // Observed 2026-09-03: gemini-reviewer posted normally at 15:07:34Z, then every
  // subsequent post failed `gh: Bad credentials (HTTP 401)`; 8 of 12 open PRs sat
  // unreviewed for ~1.5h while `adversarial-pipeline-liveness` still reported
  // "daemons and reviewer output healthy". Restarting the watcher re-minted all
  // four tokens and cleared it -- an auto-recovery the classifier should have
  // reached on its own. Same archetype as the #5250 dead-PAT incident, one layer
  // down: there the credential was wrong, here it is expired, and both times the
  // failure did not say "auth".
  if (
    /(?:^|\n)\s*(?:gh:\s*)?bad credentials\b/i.test(rawMessage)
    || /(?:^|\n)\s*(?:(?:gh:\s*)?(?:http|status)\s*)?401:?\s*unauthorized\b/i.test(rawMessage)
    || /(?:^|\n)\s*(?:gh:\s*)?requires authentication\b/i.test(rawMessage)
  ) {
    return 'oauth-broken';
  }
  if (
    message.includes('claude launchctl session bootstrap failed') ||
    message.includes('launchctlsessionerror') ||
    message.includes('could not switch to audit session')
  ) {
    return 'launchctl-bootstrap';
  }
  if (/litellm\/upstream cascade|watcher backoff engaged/.test(message)) return 'cascade';
  const reviewCreateClass = classifyGitHubReviewCreateFailure(rawMessage);
  if (reviewCreateClass?.recoverable) return reviewCreateClass.failureClass;
  return null;
}

function classifyGitHubReviewCreateFailure(text) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  const reviewCreateContext = (
    /repos\/[^/\s]+\/[^/\s]+\/pulls\/\d+\/reviews\b/i.test(raw) ||
    /\bpulls?\/\d+\/reviews\b/i.test(raw) ||
    /\bcreate-a-review-for-a-pull-request\b/i.test(raw) ||
    /\bcreate (?:a )?review\b/i.test(lower) ||
    /\breview-create\b/i.test(lower)
  );
  if (!reviewCreateContext) return null;

  const statusMatch = raw.match(/\b(?:HTTP|status)\s*:?\s*(\d{3})\b/i)
    || raw.match(/"status"\s*:\s*"?(\d{3})"?/i);
  if (!statusMatch) return null;
  const status = Number(statusMatch[1]);
  if (status === 422) {
    return {
      failureClass: 'github-review-create-terminal',
      status,
      recoverable: false,
    };
  }
  if (status === 403 || status === 429 || status >= 500) {
    return {
      failureClass: 'github-review-create-transient',
      status,
      recoverable: true,
    };
  }
  return null;
}

// Infrastructure-class failures that the watcher may BOUNDEDLY auto-recover
// after the normal dispatch path rediscovers the PR and atomically claims the
// row as 'reviewing'. Deterministic model refusals remain terminal. This
// additionally includes 'oauth-broken', because a reviewer that failed to
// *spawn* (command-failed before posting any verdict) is mislabeled
// oauth-broken — that is infrastructure, not a review outcome. NOTE:
// 'forbidden-fallback' is deliberately NOT recoverable (it is a security-class
// signal that must stay terminal). A real, persistent oauth-broken is bounded
// by the watcher's auto-recover cap, so its actionable operator alert is
// preserved once the cap is exhausted.
function infraRecoverableFailureClass(reviewRow) {
  const known = reviewerFailureClassFromStoredRow(reviewRow);
  // A refused model cannot recover without a configuration change. Keep its
  // diagnostic class, but exclude it from automatic same-head infra retries.
  if (known === 'reviewer-configuration-error' || known === 'reviewer-model-unavailable' || known === 'reviewer-chunk-budget-exceeded') return null;
  // Registry resolution, empty model output, dispatch failure and adapter spawn
  // timeout can all clear on a later same-head attempt. Keep them recoverable
  // within the existing cap; none represents a delivered review verdict.
  if (known) return INFRA_RECOVERABLE_FAILURE_CLASSES.includes(known) ? known : null;
  const message = String(reviewRow?.failure_message || '').toLowerCase();
  if (message.includes('[oauth-broken]')) {
    return 'oauth-broken';
  }
  const reviewCreateClass = classifyGitHubReviewCreateFailure(reviewRow?.failure_message);
  if (reviewCreateClass) return reviewCreateClass.recoverable ? reviewCreateClass.failureClass : null;
  // A reviewer that exited non-zero WITHOUT posting a verdict
  // (`[unknown] Command failed with code N`, with stdout showing it had already
  // begun the review) is an infrastructure crash, not a review outcome — the
  // reviewer process died mid-run for a non-categorized reason (transient host
  // flakiness, sandbox limits, an OOM, a runtime fault). Before this it returned
  // null, so the watcher hit the `failed && !infraRecoveryClass` branch and
  // STRANDED the PR permanently ("Skipping failed review: failure is not
  // infrastructure-recoverable; leaving evidence intact"), orphaning it from the
  // pipeline forever (~10 OPEN PRs orphaned this way on 2026-06-21). Classify it
  // as boundedly-recoverable so the watcher's INFRA_AUTO_RECOVER_CAP gives it a
  // few retries, then goes terminal for operator inspection once the cap is
  // exhausted (the actionable alert is preserved). This is SAFE: the caller only
  // consults this on `review_status === 'failed'` (no verdict was posted), so a
  // genuine Request-changes verdict is never reopened, and the security-class
  // `forbidden-fallback` failure is deliberately NOT matched here (it keeps its
  // own tag and stays terminal).
  if (/^\[unknown\]\s+command failed(?:\s+with code\s+\d+)?\b/.test(message)) {
    return 'reviewer-command-failed';
  }
  return null;
}

function unknownReviewerCommandFailureClass(reviewRow) {
  const rawMessage = String(reviewRow?.failure_message || '');
  const message = rawMessage.toLowerCase();
  const tagMatch = message.match(/^\[([^\]]+)\]/);
  if (tagMatch && tagMatch[1] !== 'unknown') return null;
  if (classifyGitHubReviewCreateFailure(rawMessage)) return null;
  if (reviewerFailureClassFromStoredRow(reviewRow)) return null;
  const legacyClass = classifyReviewerFailure(rawMessage, null);
  if (legacyClass !== 'unknown' && legacyClass !== 'reviewer-command-failed') return null;
  if (
    /\bcommand failed with code \d+\b/.test(message) ||
    /\bcommand exited with code \d+\b/.test(message) ||
    /\bnon-zero exit(?: code)? \d+\b/.test(message)
  ) {
    return 'unknown';
  }
  return null;
}

function reviewPopulationFailureClass(reviewRow) {
  const message = String(reviewRow?.failure_message || '').toLowerCase();
  if (!message) return null;
  if (message.startsWith('[reviewer-lease-recovery-cap]') || message.startsWith('[cancelled]')) return null;
  if (
    /reviewer session .+ is no longer alive/.test(message)
    && /no github review (?:was )?found/.test(message)
  ) {
    return 'session-dead-no-review';
  }
  if (/no github review (?:was )?found/.test(message)) {
    return 'no-github-review-found';
  }
  if (/generated[-\s]+but[-\s]+not[-\s]+posted/.test(message)) {
    return 'generated-but-not-posted';
  }
  return null;
}

export {
  classifyGitHubReviewCreateFailure,
  infraRecoverableFailureClass,
  reviewerFailureClassFromStoredRow,
  reviewPopulationFailureClass,
  unknownReviewerCommandFailureClass,
};
