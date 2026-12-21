import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createGitHubPRCommentsAdapter } from './adapters/comms/github-pr-comments/index.mjs';
import { createReviewerRuntimeAdapterByName } from './adapters/reviewer-runtime/index.mjs';
import { codexReviewerAccountForGrounding, readCorporateCodexQuotaCooldown } from './codex-account-routing.mjs';
import { fetchLatestLabelEvent } from './github-label-events.mjs';
import { buildDeliveryKey } from './identity-shapes.mjs';
import { parseSubjectExternalId } from './adapters/subject/github-pr/index.mjs';
import { createRepoPermissionResolver, hasRepositoryWritePermission, resolveTrustedIdentityAllowlist } from './untrusted-pr-gate.mjs';
import { EXTERNAL_ADVISORY_HEADER, EXTERNAL_CONTRIBUTION_LABEL, EXTERNAL_REVIEW_REQUEST_LABEL, externalAuthorBlockReason, externalContributionsEnabled } from './watcher-title-guardrails.mjs';

const WELCOME = 'Thanks for contributing! A maintainer reviews outside contributions. Automation will not close or merge this pull request.\n\n<!-- external-contribution-welcome -->';
const ADVISORY_PROBE_INTERVAL_MS = 15 * 60_000;
const MAX_ADVISORY_PROBES = 2_048;
const MAX_ROUTE_RECEIPTS = 2_048;
const hasLabel = (labels, name) => labels.some(label => (label?.name ?? label)?.toLowerCase() === name);

export function createExternalContributionHandler({
  db, rootDir, octokit, execFileImpl, spawnReviewer,
  fetchLabelEvent = fetchLatestLabelEvent, resolveFleetIdentities = resolveTrustedIdentityAllowlist,
  logger = console, now = Date.now,
}) {
  const comments = createGitHubPRCommentsAdapter({ octokit, rootDir,
    async findExistingOperatorNotice({ key, body }) {
      // Reconcile a remote success even if the watcher died before persisting
      // delivery. A contributor's own copy of the welcome is not a receipt.
      const { repo, prNumber } = parseSubjectExternalId(key.subjectExternalId);
      const [owner, repoName] = repo.split('/');
      const per_page = 100;
      for (let page = 1; ; page++) {
        const { data } = await octokit.rest.issues.listComments({ owner, repo: repoName, issue_number: prNumber, per_page, page });
        const fleetIdentities = resolveFleetIdentities();
        const existing = data.find(comment => comment.body === body && externalAuthorBlockReason(comment, fleetIdentities) === null);
        if (existing?.id) return { deliveryExternalId: String(existing.id) };
        if (data.length < per_page) return null;
      }
    },
  });
  // Never authorize from an association, identity allowlist or cached permission.
  const permissionOf = createRepoPermissionResolver({ ttlMs: 0, cache: new Map(),
    fetchPermissionImpl: async (repository, username) => {
      const [owner, repo] = repository.split('/');
      const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username });
      return data?.permission;
    },
  });
  db.exec(`CREATE TABLE IF NOT EXISTS external_contribution_routes (
    repo TEXT NOT NULL COLLATE NOCASE,
    pr_number INTEGER NOT NULL,
    head_sha TEXT NOT NULL,
    event_id TEXT NOT NULL,
    routing TEXT NOT NULL CHECK (routing IN ('external', 'advisory')),
    merge_eligible INTEGER NOT NULL DEFAULT 0 CHECK (merge_eligible = 0),
    PRIMARY KEY (repo, pr_number, head_sha, event_id)
  )`);
  const record = db.prepare(`INSERT OR IGNORE INTO external_contribution_routes
    (repo, pr_number, head_sha, event_id, routing) VALUES (?, ?, ?, '', 'external')`);
  const hasHeadReceipt = db.prepare(`SELECT 1 FROM external_contribution_routes
    WHERE repo = ? AND pr_number = ? AND head_sha = ? AND event_id = ''`);
  const hasPrReceipt = db.prepare(`SELECT 1 FROM external_contribution_routes
    WHERE repo = ? AND pr_number = ? AND routing = 'external' LIMIT 1`);
  const recordRoute = db.transaction((repo, prNumber, headSha) => {
    const firstIntake = !hasPrReceipt.get(repo, prNumber);
    return Boolean(record.run(repo, prNumber, headSha).changes) && firstIntake;
  });
  const count = db.prepare(`SELECT COUNT(*) AS used FROM external_contribution_routes
    WHERE repo = ? AND pr_number = ? AND head_sha = ? AND routing = 'advisory'`);
  const reserve = db.prepare(`INSERT OR IGNORE INTO external_contribution_routes
    (repo, pr_number, head_sha, event_id, routing)
    SELECT @repo, @prNumber, @headSha, @eventId, 'advisory'
    WHERE (SELECT COUNT(*) FROM external_contribution_routes
      WHERE repo = @repo AND pr_number = @prNumber AND head_sha = @headSha AND routing = 'advisory') < 2`);
  const seenEvent = db.prepare(`SELECT 1 FROM external_contribution_routes
    WHERE repo = ? AND pr_number = ? AND head_sha = ? AND event_id = ?`);
  let reviewerInFlight = false;
  const lastProbe = new Map();
  const recordedHeads = new Set();
  const classifyAuthor = (pr, identities = resolveFleetIdentities()) => externalAuthorBlockReason(pr, identities);

  function allowProbe(repo, prNumber, headSha, updatedAt, canReview) {
    const key = `${repo.toLowerCase()}#${prNumber}@${headSha}`;
    const observedAt = now();
    const previous = lastProbe.get(key);
    if (previous && previous.updatedAt === updatedAt && observedAt - previous.observedAt < ADVISORY_PROBE_INTERVAL_MS) return false;
    if (!canReview()) return false;
    lastProbe.delete(key);
    lastProbe.set(key, { observedAt, updatedAt });
    if (lastProbe.size > MAX_ADVISORY_PROBES) lastProbe.delete(lastProbe.keys().next().value);
    return true;
  }

  async function observe({ repo, prNumber, headSha, labels, isDraft, updatedAt }, { fleetIdentities, canReview, reviewAccount }) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) return;
    const [owner, repoName] = repo.split('/');
    const issue = { owner, repo: repoName, issue_number: prNumber };
    const receiptHead = headSha || '';
    const receiptKey = `${repo.toLowerCase()}#${prNumber}@${receiptHead}`;
    let firstIntake = false;
    try {
      if (!recordedHeads.has(receiptKey)) {
        if (!hasHeadReceipt.get(repo, prNumber, receiptHead)) {
          firstIntake = recordRoute.immediate(repo, prNumber, receiptHead);
        }
        recordedHeads.add(receiptKey);
        if (recordedHeads.size > MAX_ROUTE_RECEIPTS) recordedHeads.delete(recordedHeads.values().next().value);
      }
      if (firstIntake && !hasLabel(labels, EXTERNAL_CONTRIBUTION_LABEL)) {
        const issues = octokit.rest.issues;
        try {
          await issues.getLabel({ owner, repo: repoName, name: EXTERNAL_CONTRIBUTION_LABEL });
        } catch (error) {
          if (error.status !== 404) throw error;
          try {
            await issues.createLabel({ owner, repo: repoName, name: EXTERNAL_CONTRIBUTION_LABEL, color: 'bfdadc' });
          } catch (creationError) {
            if (creationError.status !== 422) throw creationError;
            await issues.getLabel({ owner, repo: repoName, name: EXTERNAL_CONTRIBUTION_LABEL });
          }
        }
        await issues.addLabels({ ...issue, labels: [EXTERNAL_CONTRIBUTION_LABEL] });
      }
      const key = buildDeliveryKey({ repo, prNumber, revisionRef: 'external-contribution', round: 0,
        kind: 'operator-notice', noticeRef: 'external-welcome' });
      await comments.postOperatorNotice(null, WELCOME, key);
    } catch (error) {
      logger.warn?.(`[watcher] External contribution intake deferred for ${repo}#${prNumber}: ${error.message}`);
      return;
    }

    if (!headSha || isDraft || reviewerInFlight || !hasLabel(labels, EXTERNAL_REVIEW_REQUEST_LABEL)
      || count.get(repo, prNumber, headSha).used >= 2 || !allowProbe(repo, prNumber, headSha, updatedAt, canReview)) return;
    try {
      const { data: live } = await octokit.rest.pulls.get({ owner, repo: repoName, pull_number: prNumber });
      if (live?.state !== 'open' || live.draft || live.head?.sha !== headSha || classifyAuthor(live, fleetIdentities) !== 'external-contribution'
        || !hasLabel(live.labels ?? [], EXTERNAL_REVIEW_REQUEST_LABEL)) return;
      const event = await fetchLabelEvent(repo, prNumber, EXTERNAL_REVIEW_REQUEST_LABEL, { execFileImpl, currentHeadSha: headSha, requireLiveTimeline: true });
      const eventId = event?.nodeId || event?.id;
      if (!eventId || !event.actor || event.actorType !== 'User' || event.headSha !== headSha
        || seenEvent.get(repo, prNumber, headSha, eventId)) return;
      const permission = await permissionOf(repo, event.actor);
      if (!hasRepositoryWritePermission(permission)) return;
      const account = await reviewAccount();
      if (!account || reviewerInFlight || !canReview() || !reserve.run({ repo, prNumber, headSha, eventId }).changes) return;
      reviewerInFlight = true;
      // Reserve before launching. A crash with an uncertain launch must never
      // replay the same label event or exceed the head's two-request budget.
      const review = { repo, prNumber, headSha, sessionUuid: randomUUID(), eventId, codexBrokerProvider: account };
      void Promise.resolve().then(() => spawnReviewer(review)).catch(async error => {
        logger.warn?.(`[watcher] External advisory review failed for ${repo}#${prNumber}, event ${eventId}: ${error.message}`);
        try {
          const { data: current } = await octokit.rest.pulls.get({ owner, repo: repoName, pull_number: prNumber });
          if (current?.state !== 'open' || current.draft || current.head?.sha !== headSha
            || !hasLabel(current.labels ?? [], EXTERNAL_REVIEW_REQUEST_LABEL)) return;
          const key = buildDeliveryKey({ repo, prNumber, revisionRef: headSha, round: 0,
            kind: 'operator-notice', noticeRef: `external-advisory-${eventId}` });
          await comments.postOperatorNotice(null, `${EXTERNAL_ADVISORY_HEADER}\n\nThe advisory review could not complete. This request counts toward the two-request limit for this head.`, key);
        } catch (noticeError) {
          logger.warn?.(`[watcher] External advisory failure notice could not be delivered for ${repo}#${prNumber}, event ${eventId}: ${noticeError.message}`);
        }
      }).finally(() => { reviewerInFlight = false; });
    } catch (error) {
      logger.warn?.(`[watcher] External review request deferred for ${repo}#${prNumber}: ${error.message}`);
    }
  }
  return { classifyAuthor, observe };
}

export function createExternalContributionDiscovery({
  db, rootDir, config, primaryDomainId, execFileImpl, readWatcherDrainState, detachedReviewerDispatchTracker,
}) {
  let handler;
  return function beginPoll(octokit, quotaPoll, poolConfig) {
    let fleetIdentities;
    const canReview = () => !readWatcherDrainState().active
      && (detachedReviewerDispatchTracker.activeCounts().get('__total__') || 0) < poolConfig.maxConcurrent;
    async function reviewAccount() {
      const grounding = await quotaPoll.getGrounding();
      const corporateExhausted = Boolean(readCorporateCodexQuotaCooldown(rootDir));
      const account = codexReviewerAccountForGrounding(grounding, { corporateExhausted });
      if (account.hold || account.pooled || (corporateExhausted && account.provider === 'codex-corp')) return null;
      return account.provider;
    }
    return (repoPath, domainId) => {
      if (!externalContributionsEnabled(config, repoPath)) return null;
      fleetIdentities ??= resolveTrustedIdentityAllowlist();
      if (!handler) {
        const runtime = createReviewerRuntimeAdapterByName('cli-direct', {
          rootDir, reviewerProcessPath: join(rootDir, 'src', 'external-advisory-reviewer.mjs'),
        });
        handler = createExternalContributionHandler({
          db, rootDir, octokit, execFileImpl,
          async spawnReviewer({ repo, prNumber, headSha, sessionUuid, eventId, codexBrokerProvider }) {
            const pending = runtime.spawnReviewer({ model: 'codex', sessionUuid, subjectContext: {
              repo, prNumber, reviewerModel: 'codex', reviewerHeadSha: headSha,
              botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN', externalAdvisoryEventId: eventId, codexBrokerProvider,
            } });
            detachedReviewerDispatchTracker.track({ candidate: { repoPath: repo, prNumber, reviewerModel: 'codex' }, promise: pending });
            const result = await pending;
            if (!result.ok) throw new Error(`reviewer exited with status ${result.exitCode}`);
          },
        });
      }
      return {
        classifyAuthor: pr => handler.classifyAuthor(pr, fleetIdentities),
        // Multiple domains may discover the same PR, but the primary owns intake.
        observe: domainId === primaryDomainId
          ? snapshot => handler.observe(snapshot, { fleetIdentities, canReview, reviewAccount })
          : () => {},
      };
    };
  };
}
