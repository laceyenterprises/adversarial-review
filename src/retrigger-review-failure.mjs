import { observeClosureWait, RETRIGGER_REVIEW_FAILURE_ALERT } from './ama/closure-wait.mjs';
import { RETRIGGER_REVIEW_LABEL } from './follow-up-retrigger-review-label.mjs';
import { redactPublicSafeText } from './adapters/comms/github-pr-comments/redaction.mjs';

function alertFailureDetail(error) {
  const code = error?.code;
  return [error?.message, Number.isFinite(code) ? String(code) : code, error]
    .find(value => typeof value === 'string' && value.trim());
}

export async function reportRetriggerReviewFailure({
  rootDir, repo, prNumber, headSha, error, result, deliverAlert, logger = console,
}) {
  const detail = `${error?.stderr || ''}\n${error?.message || ''}`;
  let errorClass;
  if (error) {
    errorClass = /could not resolve to a repository|HTTP 404/i.test(detail) ? 'repository-inaccessible'
      : error.authOutage ? 'github-auth-outage' : 'label-processing-error';
  } else if (result.outcome.endsWith('-failed') || result.outcome === 'missing-revision-ref') {
    errorClass = result.outcome;
  } else if (result.labelRemoved === false && result.rereviewResult && result.outcome !== 'review-in-flight') {
    errorClass = 'label-removal-failed';
  } else if (result.ackComment?.posted === false) {
    errorClass = 'label-acknowledgement-failed';
  }
  if (!errorClass) return false;

  const message = `${RETRIGGER_REVIEW_LABEL} label processing failed for ${repo}#${prNumber}@${headSha} (${errorClass})`;
  let pageFailure = null;
  const observation = await observeClosureWait({
    rootDir, repo, prNumber, headSha, waitClass: RETRIGGER_REVIEW_FAILURE_ALERT,
    reason: errorClass, immediate: true,
    pageImpl: (_text, { dedupKey }) => deliverAlert(message, {
      source: 'adversarial-watcher', severity: 'SEV2', dedupKey,
    }),
    onAlertFailure: error => {
      let detail = alertFailureDetail(error);
      if (!detail && Array.isArray(error?.errors)) {
        for (const cause of error.errors) {
          detail = alertFailureDetail(cause);
          if (detail) break;
        }
      }
      pageFailure = redactPublicSafeText(detail?.trim() || '', 200).replace(/\s+/g, ' ') || 'unknown error';
    },
  });
  if (observation.firstObserved) {
    logger.error(`[watcher] ${message}${pageFailure ? ` (page handoff failed, will retry: ${pageFailure})` : ''}`);
  }
  return true;
}
