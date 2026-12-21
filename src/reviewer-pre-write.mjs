import { githubTokenForTarget, githubOwnerTokens, invalidateGithubOwnerTokenOnAuthFailure } from './github-owner-token.mjs';
import { requireFactoryCustody } from './factory-custody.mjs';

// GitHub's GraphQL `addPullRequestReview` mutation refuses to create a second
// pending review per (user, PR) tuple. If a previous reviewer subprocess was
// SIGTERM'd between `gh pr review --comment` initiating the review and the
// body submission completing, GitHub may have already accepted the review
// CREATION but not the body submission — leaving a PENDING review draft
// scoped to the bot, invisible to other accounts via the standard reviews
// list. Every subsequent reviewer attempt then dies with:
//
//   GraphQL: User can only have one pending review per pull request (addPullRequestReview)
//
// The watcher's failure classifier returns `failure-class=unknown` (no pattern
// match), so it schedules another retry, which fails the same way. Indefinite
// loop, never recovers without operator manual DELETE.
//
// Bot-self-housekeeping: before each post, list the bot's own reviews on the
// PR via the REST API (which DOES surface our own pending drafts), and DELETE
// any with state=PENDING. The bot is the only writer of its own reviews, so
// this is race-free against itself. Best-effort: if the list/delete calls
// fail, log and continue — the post may still succeed, and a failure here is
// strictly less bad than the leak it's trying to prevent.
const GITHUB_API_ROOT = 'https://api.github.com';
const REVIEWER_USER_AGENT = 'adversarial-review-reviewer';

function buildHeaders(token) {
  return {
    Authorization: `token ${token}`,
    'User-Agent': REVIEWER_USER_AGENT,
  };
}

function splitRepo(repo) {
  const [owner, repoName] = String(repo || '').split('/');
  return {
    owner: owner || null,
    repoName: repoName || null,
  };
}

// Resolve the login whose pending reviews we own. Reviewer + merge-agent bot
// tokens are GitHub APP tokens — `GET /user` returns 403 ("Resource not
// accessible by integration") for those, so when the caller knows its identity
// (it always does for app tokens) we use it directly and skip the probe. The
// `/user` path remains the fallback for plain PATs.
async function probeSelfLogin({
  token,
  selfLogin = null,
  fetchImpl = globalThis.fetch,
  log = console,
} = {}) {
  const known = String(selfLogin || '').trim();
  if (known) return known;
  if (!token) return null;
  try {
    const userRes = await fetchImpl(`${GITHUB_API_ROOT}/user`, {
      headers: buildHeaders(token),
    });
    if (userRes.status === 401) githubOwnerTokens.invalidate(token);
    if (!userRes.ok) {
      log.warn?.(
        `[reviewer-pre-write] self-login probe returned HTTP ${userRes.status}` +
          ' (expected for a bot/app token — pass selfLogin to skip the /user probe)',
      );
      return null;
    }
    const userJson = await userRes.json();
    return String(userJson?.login || '').trim() || null;
  } catch (err) {
    invalidateGithubOwnerTokenOnAuthFailure(err, token);
    log.warn?.(`[reviewer-pre-write] self-login probe failed: ${err?.message || err}`);
    return null;
  }
}

// App-token review authors carry a `[bot]` suffix (e.g. `codex-reviewer-lacey[bot]`)
// while the configured identity usually doesn't. Match either form so pending-review
// ownership works whether the token is a PAT or an app token.
function loginMatchesSelf(login, selfLogin) {
  const a = String(login || '').trim().toLowerCase();
  const b = String(selfLogin || '').trim().toLowerCase();
  if (!a || !b) return false;
  const stripBot = (s) => s.replace(/\[bot\]$/, '');
  return stripBot(a) === stripBot(b);
}

async function listPullRequestReviews({
  repo,
  prNumber,
  token,
  fetchImpl = globalThis.fetch,
  log = console,
} = {}) {
  const { owner, repoName } = splitRepo(repo);
  if (!token || !owner || !repoName) return [];
  try {
    const listRes = await fetchImpl(
      `${GITHUB_API_ROOT}/repos/${owner}/${repoName}/pulls/${prNumber}/reviews`,
      { headers: buildHeaders(token) }
    );
    if (listRes.status === 401) githubOwnerTokens.invalidate(token);
    if (!listRes.ok) {
      log.warn?.(`[reviewer-pre-write] review list returned HTTP ${listRes.status}`);
      return [];
    }
    const payload = await listRes.json();
    return Array.isArray(payload) ? payload : [];
  } catch (err) {
    invalidateGithubOwnerTokenOnAuthFailure(err, token);
    log.warn?.(`[reviewer-pre-write] review list failed: ${err?.message || err}`);
    return [];
  }
}

async function deletePendingReview({
  repo,
  prNumber,
  reviewId,
  token,
  fetchImpl = globalThis.fetch,
  log = console,
} = {}) {
  const { owner, repoName } = splitRepo(repo);
  if (!token || !owner || !repoName || !reviewId) return false;
  await requireFactoryCustody(repo, 'pending-review-delete');
  try {
    const delRes = await fetchImpl(
      `${GITHUB_API_ROOT}/repos/${owner}/${repoName}/pulls/${prNumber}/reviews/${reviewId}`,
      {
        method: 'DELETE',
        headers: buildHeaders(token),
      }
    );
    if (delRes.status === 401) githubOwnerTokens.invalidate(token);
    if (!delRes.ok) {
      log.warn?.(`[reviewer-pre-write] failed to clear pending review ${reviewId}: HTTP ${delRes.status}`);
      return false;
    }
    log.log?.(`[reviewer-pre-write] cleared pending review ${reviewId} on ${repo}#${prNumber}`);
    return true;
  } catch (err) {
    invalidateGithubOwnerTokenOnAuthFailure(err, token);
    log.warn?.(`[reviewer-pre-write] failed to clear pending review ${reviewId}: ${err?.message || err}`);
    return false;
  }
}

function pendingReviewsOwnedBy(reviews, selfLogin) {
  return (Array.isArray(reviews) ? reviews : []).filter((review) => (
    review?.state === 'PENDING' &&
    loginMatchesSelf(review?.user?.login, selfLogin)
  ));
}

async function clearPendingReviewsForSelf({
  repo,
  prNumber,
  token,
  tokenEnv,
  env = process.env,
  selfLogin: knownSelfLogin = null,
  fetchImpl = globalThis.fetch,
  log = console,
} = {}) {
  token = await githubTokenForTarget({ token, tokenEnv, env, target: repo });
  if (!token) return { cleared: 0, listed: 0 };
  const { owner, repoName } = splitRepo(repo);
  if (!owner || !repoName) return { cleared: 0, listed: 0 };

  const selfLogin = await probeSelfLogin({ token, selfLogin: knownSelfLogin, fetchImpl, log });
  if (!selfLogin) return { cleared: 0, listed: 0 };

  const reviews = await listPullRequestReviews({ repo, prNumber, token, fetchImpl, log });
  const listed = reviews.length;
  let cleared = 0;
  for (const pending of pendingReviewsOwnedBy(reviews, selfLogin)) {
    if (await deletePendingReview({
      repo,
      prNumber,
      reviewId: pending?.id,
      token,
      fetchImpl,
      log,
    })) {
      cleared += 1;
    }
  }
  return { cleared, listed, selfLogin };
}

async function reconcilePendingReviewsForSelf({
  repo,
  prNumber,
  token,
  tokenEnv,
  env = process.env,
  currentHeadSha,
  respawnAgeSeconds,
  selfLogin: knownSelfLogin = null,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  log = console,
} = {}) {
  token = await githubTokenForTarget({ token, tokenEnv, env, target: repo });
  if (!token) {
    return {
      listed: 0,
      pendingMine: 0,
      cleared: 0,
      retained: 0,
      retainedReason: null,
      respawnDeadlineUtc: null,
      shouldSpawn: true,
      selfLogin: null,
      skippedReason: 'missing-token',
    };
  }
  const { owner, repoName } = splitRepo(repo);
  if (!owner || !repoName) {
    return {
      listed: 0,
      pendingMine: 0,
      cleared: 0,
      retained: 0,
      retainedReason: null,
      respawnDeadlineUtc: null,
      shouldSpawn: true,
      selfLogin: null,
      skippedReason: 'invalid-repo',
    };
  }

  const selfLogin = await probeSelfLogin({ token, selfLogin: knownSelfLogin, fetchImpl, log });
  if (!selfLogin) {
    return {
      listed: 0,
      pendingMine: 0,
      cleared: 0,
      retained: 0,
      retainedReason: null,
      respawnDeadlineUtc: null,
      shouldSpawn: true,
      selfLogin: null,
      skippedReason: 'identity-probe-failed',
    };
  }

  const reviews = await listPullRequestReviews({ repo, prNumber, token, fetchImpl, log });
  const pendingMine = pendingReviewsOwnedBy(reviews, selfLogin);
  const nowMs = now instanceof Date
    ? now.getTime()
    : typeof now === 'number'
      ? now
      : Date.parse(now);
  const currentHead = String(currentHeadSha || '').trim() || null;
  const maxFreshDeadlineMs = { value: null };
  let cleared = 0;
  let retained = 0;

  for (const pending of pendingMine) {
    const pendingHeadSha = String(pending?.commit_id || pending?.commitId || '').trim() || null;
    const createdAtMs = Date.parse(pending?.created_at || pending?.createdAt || '');
    const deadlineMs = Number.isFinite(createdAtMs) && Number.isFinite(respawnAgeSeconds)
      ? createdAtMs + (respawnAgeSeconds * 1000)
      : NaN;
    const currentHeadFresh = (
      currentHead &&
      pendingHeadSha === currentHead &&
      Number.isFinite(deadlineMs) &&
      Number.isFinite(nowMs) &&
      deadlineMs > nowMs
    );

    if (currentHeadFresh) {
      retained += 1;
      if (maxFreshDeadlineMs.value === null || deadlineMs > maxFreshDeadlineMs.value) {
        maxFreshDeadlineMs.value = deadlineMs;
      }
      continue;
    }

    if (await deletePendingReview({
      repo,
      prNumber,
      reviewId: pending?.id,
      token,
      fetchImpl,
      log,
    })) {
      cleared += 1;
    }
  }

  return {
    listed: reviews.length,
    pendingMine: pendingMine.length,
    cleared,
    retained,
    retainedReason: retained > 0 ? 'current-head-fresh-draft' : null,
    respawnDeadlineUtc: Number.isFinite(maxFreshDeadlineMs.value)
      ? new Date(maxFreshDeadlineMs.value).toISOString()
      : null,
    shouldSpawn: retained === 0,
    selfLogin,
    skippedReason: null,
  };
}

export {
  clearPendingReviewsForSelf,
  reconcilePendingReviewsForSelf,
};
