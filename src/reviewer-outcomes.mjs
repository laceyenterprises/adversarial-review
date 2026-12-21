// A correct refusal to post an obsolete review asks the watcher to review the
// current head. It is distinct from command/auth failures and costs no attempt.
export const STALE_REVIEW_HEAD_EXIT_CODE = 75;

// Reserved for our size preflight, never inferred from untrusted model output.
export const REVIEWER_PROMPT_TOO_LARGE_EXIT_CODE = 76;
export const REVIEWER_CHUNK_BUDGET_EXCEEDED_EXIT_CODE = 77;
export const REPOSITORY_STATE_BUSY_EXIT_CODE = 78;
export const REVIEWER_GITHUB_BUDGET_DEFERRED_EXIT_CODE = 79;
// The wrapper owns this status. Provider text and terminal results cannot set it.
export const REVIEWER_STALLED_EXIT_CODE = 80;
export const PUBLIC_HYGIENE_HOLD_EXIT_CODE = 81;
export const FACTORY_CUSTODY_HOLD_EXIT_CODE = 82;
export const FACTORY_CUSTODY_HOLD_FAILURE_CLASS = 'factory-custody-held';
export const PUBLIC_HYGIENE_HOLD_FAILURE_CLASS = 'public-hygiene-hold';
export const PUBLIC_HYGIENE_HOLD_MESSAGE = `[${PUBLIC_HYGIENE_HOLD_FAILURE_CLASS}] Review publication held. `
  + 'Inspect the exact-head generated review record and scanner location before requesting recovery.';

export class ReviewerChunkBudgetExceededError extends Error {
  constructor(plan) {
    super(`[reviewer-chunk-budget-exceeded] chunks=${plan.chunkCount} perChunkTimeoutMs=${plan.perChunkTimeoutMs} requiredMs=${plan.requiredMs} capMs=${plan.capMs} promptBytes=${plan.promptBytes ?? 'unknown'} requestedPerChunkTimeoutMs=${plan.requestedPerChunkTimeoutMs ?? 'unknown'} minimumCapMs=${plan.minimumCapMs ?? 'unknown'}`);
    this.name = 'ReviewerChunkBudgetExceededError';
    this.plan = plan;
  }
}

export class ReviewerPromptTooLargeError extends Error {
  constructor(message) {
    super(`[reviewer-prompt-too-large] ${message}`);
    this.name = 'ReviewerPromptTooLargeError';
  }
}

// The reviewer tried summarisation and bounded chunking. This distinct outcome
// preserves the operator handoff without making initial size failures terminal.
export class ReviewerSizeRecoveryExhaustedError extends Error {
  constructor(cause) {
    super(`[reviewer-chunk-budget-exceeded] size recovery exhausted: ${cause.message}`, { cause });
    this.name = 'ReviewerSizeRecoveryExhaustedError';
  }
}

export function reviewerExecutionFailureExitCode(error) {
  if (error?.reviewerStalled === true) return REVIEWER_STALLED_EXIT_CODE;
  if (error instanceof ReviewerChunkBudgetExceededError || error instanceof ReviewerSizeRecoveryExhaustedError) return REVIEWER_CHUNK_BUDGET_EXCEEDED_EXIT_CODE;
  return error instanceof ReviewerPromptTooLargeError ? REVIEWER_PROMPT_TOO_LARGE_EXIT_CODE : 1;
}

export function reviewerPostFailureExitCode(error) {
  if (error?.code === 'FACTORY_CUSTODY_HELD') return FACTORY_CUSTODY_HOLD_EXIT_CODE;
  if (error?.code === 'PUBLIC_HYGIENE_HOLD') return PUBLIC_HYGIENE_HOLD_EXIT_CODE;
  return error?.failureClass === 'stale-review-head' ? STALE_REVIEW_HEAD_EXIT_CODE : 1;
}

export function reportReviewerPostFailure(error, { repo, prNumber, log = console }) {
  if (error?.code === 'FACTORY_CUSTODY_HELD') {
    log.warn?.(`[reviewer] factory-custody-held for ${repo}#${prNumber}; review delivery deferred`);
  } else {
    log.error?.(`[reviewer] GITHUB POST FAILED for ${repo}#${prNumber}:`, error?.message || error);
  }
  return reviewerPostFailureExitCode(error);
}

export function assertReviewHeadCurrent({ repo, prNumber, normalizedHeadSha, normalizedCurrentHeadSha }) {
  if (normalizedHeadSha && normalizedCurrentHeadSha && normalizedHeadSha !== normalizedCurrentHeadSha) {
    const err = new Error(
      `[stale-review-head] reviewer output for ${repo}#${prNumber} targeted stale head ` +
      `${normalizedHeadSha.slice(0, 12)}; current head is ${normalizedCurrentHeadSha.slice(0, 12)}; ` +
      'refusing GitHub review post'
    );
    err.failureClass = 'stale-review-head';
    throw err;
  }
}
