import { meteredExecFile } from '../../../metered-gh.mjs';
/**
 * GitHub Pull Request implementation of the subject-channel adapter.
 *
 * @typedef {import('../../../kernel/contracts.d.ts').SubjectChannelAdapter} SubjectChannelAdapter
 * @typedef {import('../../../kernel/contracts.d.ts').SubjectRef} SubjectRef
 * @typedef {import('../../../kernel/contracts.d.ts').SubjectState} SubjectState
 * @typedef {import('../../../kernel/contracts.d.ts').SubjectContent} SubjectContent
 * @typedef {import('../../../kernel/contracts.d.ts').RemediationWorkspace} RemediationWorkspace
 * @typedef {import('../../../kernel/contracts.d.ts').RemediationCommitMetadata} RemediationCommitMetadata
 */

import { execFile } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { apiStatusFromError } from '../../../api-telemetry.mjs';
import {
  githubAdapterReadCredential,
  readAdapterOpenPullRequests,
  readAdapterPullRequest,
  readAdapterPullRequestDiff,
  resolveGitHubAdapterBin,
} from '../../../github-adapter-client.mjs';
import { awaitThrottleIfNeeded, extractRateLimitObservation, githubCredential, recordResponseRateLimit } from '../../../rate-limit-throttle.mjs';
import { auditUntrustedSkip, createPrTrustGate, createRepoPermissionResolver, prTrustEvidence } from '../../../untrusted-pr-gate.mjs';
import { builderClassFromTitle } from './title-tagging.mjs';

const execFileAsync = promisify(execFile);
const DOMAIN_ID = 'code-pr';

function makeSubjectExternalId(repo, prNumber) {
  const normalizedRepo = String(repo || '').trim();
  const normalizedPrNumber = Number(prNumber);
  if (!normalizedRepo || !Number.isInteger(normalizedPrNumber) || normalizedPrNumber <= 0) {
    throw new TypeError(`Invalid GitHub PR subject identity: ${repo}#${prNumber}`);
  }
  return `${normalizedRepo}#${normalizedPrNumber}`;
}

function parseSubjectExternalId(subjectExternalId) {
  const raw = String(subjectExternalId || '').trim();
  const match = /^([^#/]+\/[^#/]+)#(\d+)$/.exec(raw);
  if (!match) {
    throw new TypeError(`Invalid GitHub PR subjectExternalId: ${subjectExternalId}`);
  }
  splitRepo(match[1]);
  return {
    repo: match[1],
    prNumber: Number(match[2]),
  };
}

function splitRepo(repoPath) {
  const [owner, repo] = String(repoPath || '').split('/');
  if (!owner || !repo) {
    throw new TypeError(`Invalid GitHub repo slug: ${repoPath}`);
  }
  return { owner, repo };
}

function headShaFromPR(pr) {
  return pr?.head?.sha || pr?.headRefOid || pr?.headSha
    ? String(pr?.head?.sha || pr?.headRefOid || pr?.headSha)
    : null;
}

function revisionRefFromPR(pr) {
  return headShaFromPR(pr);
}

function refFromPR(repoPath, pr) {
  return {
    domainId: DOMAIN_ID,
    subjectExternalId: makeSubjectExternalId(repoPath, pr?.number),
    revisionRef: revisionRefFromPR(pr),
  };
}

function normalizePRSnapshot(repoPath, pr, externalAuthorBlock = null) {
  const ref = refFromPR(repoPath, pr);
  const builderClass = externalAuthorBlock ? null : builderClassFromTitle(pr?.title);
  const reviewRequests = pr?.reviewRequests;
  return {
    ...ref,
    repo: repoPath,
    prNumber: Number(pr.number),
    title: String(pr?.title || ''),
    body: String(pr?.body || ''),
    state: String(pr?.state || '').trim().toLowerCase(),
    isDraft: pr?.draft ?? pr?.isDraft,
    headSha: headShaFromPR(pr) || undefined,
    changedFiles: pr?.changed_files ?? pr?.changedFiles,
    headRefName: pr?.head?.ref || pr?.headRefName || undefined,
    baseRefName: pr?.base?.ref || pr?.baseRefName || undefined,
    defaultBranch: pr?.defaultBranch || pr?.base?.repo?.default_branch || pr?.repository?.defaultBranchRef?.name || undefined,
    baseSha: pr?.base?.sha || pr?.baseRefOid || undefined,
    requested_reviewers: pr?.requested_reviewers ?? (Array.isArray(reviewRequests)
      ? reviewRequests.filter(request => request?.__typename !== 'Team') : reviewRequests),
    requested_teams: pr?.requested_teams ?? (Array.isArray(reviewRequests)
      ? reviewRequests.filter(request => request?.__typename === 'Team') : reviewRequests),
    labelsKnown: Array.isArray(pr?.labels),
    labels: Array.isArray(pr?.labels)
      ? pr.labels
        .map((label) => (typeof label === 'string' ? label : label?.name))
        .filter((label) => typeof label === 'string' && label.trim())
        .map((label) => label.trim())
      : [],
    createdAt: pr?.created_at || pr?.createdAt ? String(pr.created_at || pr.createdAt) : undefined,
    updatedAt: pr?.updated_at || pr?.updatedAt ? String(pr.updated_at || pr.updatedAt) : undefined,
    authorRef: pr?.user?.login || pr?.author?.login ? String(pr?.user?.login || pr?.author?.login) : undefined,
    builderClass,
    ...(externalAuthorBlock && { externalAuthorBlock }),
  };
}

function stateFromSnapshot(snapshot, {
  currentRound = 0,
  completedRemediationRounds = 0,
  maxRemediationRounds = 0,
  observedAt = new Date().toISOString(),
} = {}) {
  const terminal = Boolean(snapshot.state) && snapshot.state !== 'open';
  return {
    ref: {
      domainId: snapshot.domainId,
      subjectExternalId: snapshot.subjectExternalId,
      revisionRef: snapshot.revisionRef,
    },
    lifecycle: terminal ? 'terminal' : 'pending-review',
    title: snapshot.title,
    body: snapshot.body,
    authorRef: snapshot.authorRef,
    builderClass: snapshot.builderClass || undefined,
    labels: snapshot.labels,
    labelsKnown: snapshot.labelsKnown,
    requested_reviewers: snapshot.requested_reviewers,
    requested_teams: snapshot.requested_teams,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    headSha: snapshot.headSha,
    changedFiles: snapshot.changedFiles,
    headRefName: snapshot.headRefName,
    baseRefName: snapshot.baseRefName,
    defaultBranch: snapshot.defaultBranch,
    baseSha: snapshot.baseSha,
    state: snapshot.state,
    isDraft: snapshot.isDraft,
    currentRound,
    completedRemediationRounds,
    maxRemediationRounds,
    terminal,
    observedAt,
  };
}

/**
 * @param {{
 *   octokit?: any,
 *   repos?: readonly string[],
 *   rootDir?: string,
 *   execFileImpl?: typeof execFileAsync,
 *   prepareWorkspaceForJobImpl?: Function,
 *   now?: () => Date,
 *   monotonicNowMs?: () => number,
 *   env?: NodeJS.ProcessEnv,
 * }} options
 * @returns {SubjectChannelAdapter}
 */
// Per-snapshot cache TTL. Within a single watcher tick, multiple call
// sites (fetchState, fetchContent, freshness re-checks) may hit the
// same PR; the cache coalesces them and avoids a duplicate `pulls.get`.
// But ticks are NOT short — when one PR's reviewer takes 5+ min to
// spawn, later PRs in the serial loop were being evaluated against the
// snapshot warmed at tick-start, with labels and head_sha that were
// already minutes stale. The retrigger-review label-check and the
// auto-refresh-stale guard both compared cached values, so labels
// applied mid-tick and pushes that landed mid-tick were invisible
// until the NEXT tick. With long ticks chaining back-to-back, an
// operator's retrigger-review label could sit unconsumed for an hour
// or more — the symptom reported on 2026-05-18.
//
// 30s is well above the same-iteration coalescing window (typically
// <1s between adapter calls for a single PR) and well below typical
// reviewer-spawn delays. Override via SUBJECT_ADAPTER_CACHE_TTL_MS.
const DEFAULT_SUBJECT_CACHE_TTL_MS = 30_000;

function resolveSubjectCacheTtlMs(env = process.env) {
  const raw = env?.SUBJECT_ADAPTER_CACHE_TTL_MS;
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_SUBJECT_CACHE_TTL_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_SUBJECT_CACHE_TTL_MS;
  }
  return parsed;
}

function telemetryStatusFromResult(result) {
  if (Number.isFinite(Number(result?.status))) return Math.trunc(Number(result.status));
  return 200;
}

function createGitHubPRSubjectAdapter({
  octokit,
  repos = [],
  rootDir,
  execFileImpl = execFileAsync,
  prepareWorkspaceForJobImpl = null,
  now = () => new Date(),
  monotonicNowMs = () => performance.now(),
  cacheTtlMs = resolveSubjectCacheTtlMs(),
  recordApiCall = null,
  env = process.env,
  prTrustGate = null,
  externalContributions = null,
  observeRepository = null,
  log = console,
} = {}) {
  // UNTRUSTEDPR-01: discovery is the single intake for every watcher path
  // (census, Argus, label controls, review, remediation, hammer, merge), so a
  // fork or untrusted-author PR dropped here is never seen by any of them.
  const trustGate = prTrustGate || createPrTrustGate({
    env,
    execFileImpl,
    log,
    resolvePermission: createRepoPermissionResolver({
      execFileImpl,
      fetchPermissionImpl: octokit?.rest?.repos?.getCollaboratorPermissionLevel
        ? async (repoPath, username) => {
          const { owner, repo } = splitRepo(repoPath);
          const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username });
          return data?.permission;
        }
        : null,
    }),
  });
  // Per-adapter-instance scratch cache. Entries carry a monotonic
  // fetch timestamp and are rejected on read once older than
  // `cacheTtlMs` (default 30s, overridable via
  // SUBJECT_ADAPTER_CACHE_TTL_MS). The cache is per subject, not per
  // revisionRef: within TTL, the newest snapshot we have for that PR is
  // authoritative even when callers keep using an older SubjectRef.
  const snapshotBySubjectExternalId = new Map();

  function setCache(snapshot) {
    snapshot._fetchedAtMonotonicMs = monotonicNowMs();
    snapshotBySubjectExternalId.set(snapshot.subjectExternalId, snapshot);
  }

  function getFreshCache(subjectExternalId) {
    const cached = snapshotBySubjectExternalId.get(subjectExternalId);
    if (!cached) return null;
    // `>=` so cacheTtlMs=0 disables caching outright (always miss) —
    // useful as an operator escape hatch via SUBJECT_ADAPTER_CACHE_TTL_MS=0
    // if the TTL logic ever needs to be neutralized.
    const ageMs = monotonicNowMs() - (cached._fetchedAtMonotonicMs ?? 0);
    if (ageMs >= cacheTtlMs) return null;
    return cached;
  }

  function hasGitHubAdapter() {
    return Boolean(resolveGitHubAdapterBin({ env, rootDir }));
  }

  // Budget admission and header observations follow the requesting credential.
  // Octokit uses GITHUB_TOKEN, and adapter reads use their bound token or selector.
  async function withApiTelemetry(category, {
    repo = null,
    prNumber = null,
    extra = null,
    recordNullResult = true,
    credential = githubCredential({ token: env?.GITHUB_TOKEN || null }),
  } = {}, action) {
    const startedAt = monotonicNowMs();
    try {
      await awaitThrottleIfNeeded('core', credential);
      const result = await action();
      await recordResponseRateLimit({ ...extractRateLimitObservation(result?.headers), credential });
      if (recordNullResult || (result !== null && result !== undefined)) {
        recordApiCall?.({
          category,
          repo,
          prNumber,
          status: telemetryStatusFromResult(result),
          durationMs: monotonicNowMs() - startedAt,
          ...(extra ? { extra } : {}),
        });
      }
      return result;
    } catch (err) {
      await recordResponseRateLimit({ ...extractRateLimitObservation(err?.response?.headers), credential });
      recordApiCall?.({
        category,
        repo,
        prNumber,
        status: apiStatusFromError(err),
        durationMs: monotonicNowMs() - startedAt,
        ...(extra ? { extra } : {}),
      });
      throw err;
    }
  }

  async function withAdapterTelemetry(category, details, action) {
    if (!hasGitHubAdapter()) return null;
    return withApiTelemetry(category, {
      ...details,
      extra: { transport: 'github-adapter' },
      recordNullResult: false,
      credential: githubAdapterReadCredential(env, details.repo),
    }, action);
  }

  async function fetchPRSnapshot(ref, { fresh = false } = {}) {
    const { repo, prNumber } = parseSubjectExternalId(ref.subjectExternalId);
    const cached = fresh ? null : getFreshCache(ref.subjectExternalId);
    if (cached) return cached;
    const normalize = pr => normalizePRSnapshot(repo, pr, externalContributions?.classifyAuthor(pr));
    try {
      const adapterPr = await withAdapterTelemetry('pr_view', {
        repo,
        prNumber,
      }, () => readAdapterPullRequest(repo, prNumber, { execFileImpl, rootDir, env }));
      if (adapterPr) {
        if (adapterPr.base?.repo?.id) observeRepository?.(adapterPr.base.repo);
        const snapshot = normalize(adapterPr);
        if (externalContributions && !prTrustEvidence(repo, adapterPr).authorLogin) throw new Error('Missing PR author');
        // A terminal or moved PR already gives admission its answer. For an
        // open, matching head, older adapter reads may need REST for the count.
        if (!fresh) {
          setCache(snapshot);
          return snapshot;
        }
        const terminal = ['closed', 'merged'].includes(snapshot.state);
        const hasCount = Number.isInteger(snapshot.changedFiles) && snapshot.changedFiles >= 0;
        const moved = ref.revisionRef && snapshot.headSha !== ref.revisionRef;
        const openWithEvidence = snapshot.state === 'open' && snapshot.headSha
          && (moved || hasCount);
        if (snapshot.subjectExternalId === ref.subjectExternalId && (terminal || openWithEvidence)) return snapshot;
      }
    } catch (error) {
      if (['REPOSITORY_STATE_BUSY', 'REPOSITORY_IDENTITY_CONFLICT'].includes(error.code)) throw error;
      // The common adapter is optional during rollout; fall back to Octokit.
    }
    if (!octokit?.rest?.pulls?.get) {
      throw new Error(`No GitHub client available to fetch ${ref.subjectExternalId}`);
    }
    const { owner, repo: repoName } = splitRepo(repo);
    const { data } = await withApiTelemetry('pr_view', { repo, prNumber }, () => octokit.rest.pulls.get({
      owner,
      repo: repoName,
      pull_number: prNumber,
    }));
    if (data?.base?.repo?.id) observeRepository?.(data.base.repo);
    const snapshot = normalize(data);
    if (!fresh) setCache(snapshot);
    return snapshot;
  }

  async function listOpenPullRequestsWithGh(repoPath) {
    let stdout;
    try {
      ({ stdout } = await meteredExecFile(execFileImpl, 'gh', [
        'pr',
        'list',
        '--repo',
        repoPath,
        '--state',
        'open',
        '--limit',
        '100',
        '--json',
        'number,title,state,headRefOid,baseRefOid,baseRefName,labels,createdAt,updatedAt,author,isCrossRepository,reviewRequests',
      ], {
        maxBuffer: 10 * 1024 * 1024,
      }));
    } catch (err) {
      const detail = err?.stderr || err?.message || String(err);
      throw new Error(`gh pr list failed for ${repoPath}: ${detail}`);
    }
    let pulls;
    try {
      pulls = JSON.parse(stdout);
    } catch (err) {
      throw new Error(`gh pr list returned invalid JSON for ${repoPath}: ${err?.message || err}`);
    }
    if (!Array.isArray(pulls)) {
      throw new Error(`gh pr list returned a non-array payload for ${repoPath}`);
    }
    return pulls;
  }

  return {
    async discoverSubjects() {
      const refs = [];
      for (const repoPath of repos) {
        const { owner, repo } = splitRepo(repoPath);
        let adapterPulls = null;
        const seenSubjectExternalIds = new Set();
        const externalSnapshots = new Map();
        const observeExternal = async () => {
          for (const snapshot of externalSnapshots.values()) await externalContributions.observe(snapshot);
        };
        const appendSnapshot = async (pr, { authoritativeAuthor = false } = {}) => {
          if (pr.base?.repo?.id) observeRepository?.(pr.base.repo);
          if (externalContributions && !authoritativeAuthor && !prTrustEvidence(repoPath, pr).authorLogin) return;
          const authorBlock = externalContributions?.classifyAuthor(pr);
          const snapshot = normalizePRSnapshot(repoPath, pr, authorBlock);
          if (authorBlock) {
            setCache(snapshot);
            if (authorBlock === 'external-contribution') externalSnapshots.set(snapshot.subjectExternalId, snapshot);
            return;
          }
          if (seenSubjectExternalIds.has(snapshot.subjectExternalId)) {
            const previous = snapshotBySubjectExternalId.get(snapshot.subjectExternalId);
            // The existing REST supplement supplies immutable base identity and
            // review requests omitted by older adapters, without another read.
            if (previous?.headSha === snapshot.headSha && snapshot.baseSha) {
              setCache({ ...previous, baseSha: snapshot.baseSha, baseRefName: snapshot.baseRefName,
                requested_reviewers: snapshot.requested_reviewers, requested_teams: snapshot.requested_teams });
            }
            return;
          }
          // Untrusted is not marked seen: a later, richer source re-evaluates it.
          const trust = await trustGate.evaluatePr(repoPath, pr);
          if (!trust.trusted) {
            auditUntrustedSkip({
              repo: repoPath,
              prNumber: snapshot.prNumber,
              headSha: snapshot.headSha,
    changedFiles: snapshot.changedFiles,
              actor: trust.evidence?.authorLogin,
              reason: trust.reason,
              surface: 'discovery',
            }, { log });
            return;
          }
          seenSubjectExternalIds.add(snapshot.subjectExternalId);
          setCache(snapshot);
          refs.push({
            domainId: snapshot.domainId,
            subjectExternalId: snapshot.subjectExternalId,
            revisionRef: snapshot.revisionRef,
          });
        };
        try {
          adapterPulls = await withAdapterTelemetry('pr_view', {
            repo: repoPath,
          }, () => readAdapterOpenPullRequests(repoPath, { execFileImpl, rootDir, env }));
        } catch {
          adapterPulls = null;
        }
        if (Array.isArray(adapterPulls)) {
          for (const pr of adapterPulls) {
            await appendSnapshot(pr);
          }
          if (!octokit?.rest?.pulls?.list) {
            await observeExternal();
            continue;
          }
        }
        if (!octokit?.rest?.pulls?.list) {
          throw new Error('No GitHub client available to discover GitHub PR subjects');
        }
        let octokitListError = null;
        try {
          const { data } = await withApiTelemetry('pr_view', { repo: repoPath }, () => octokit.rest.pulls.list({
            owner,
            repo,
            state: 'open',
            per_page: 50,
            sort: 'created',
            direction: 'desc',
          }));
          for (const pr of data) {
            await appendSnapshot(pr, { authoritativeAuthor: true });
          }
        } catch (err) {
          if (['REPOSITORY_STATE_BUSY', 'REPOSITORY_IDENTITY_CONFLICT'].includes(err.code)) throw err;
          octokitListError = err;
          try {
            const data = await withApiTelemetry('pr_view', {
              repo: repoPath,
              extra: { transport: 'gh-cli-fallback' },
            }, async () => ({
              data: await listOpenPullRequestsWithGh(repoPath),
              status: 200,
            }));
            for (const pr of data.data) {
              await appendSnapshot(pr, { authoritativeAuthor: true });
            }
          } catch (ghErr) {
            if (Array.isArray(adapterPulls) && adapterPulls.length > 0) {
              throw new Error(
                `GitHub PR discovery incomplete for ${repoPath}: ` +
                  `adapter returned ${adapterPulls.length} PR(s), but Octokit supplement failed ` +
                  `(${octokitListError?.message || octokitListError}) and gh fallback failed ` +
                  `(${ghErr?.message || ghErr})`
              );
            }
            throw octokitListError;
          }
        }
        await observeExternal();
      }
      return refs;
    },

    async fetchState(ref, options) {
      const snapshot = await fetchPRSnapshot(ref, options);
      const state = stateFromSnapshot(snapshot, { observedAt: now().toISOString() });
      return externalContributions ? {
        ...state,
        externalContribution: snapshot.externalAuthorBlock === 'external-contribution',
        externalAuthorBlock: snapshot.externalAuthorBlock ?? null,
      } : state;
    },

    async fetchContent(ref) {
      const snapshot = await fetchPRSnapshot(ref);
      let stdout;
      let adapterDiff = null;
      try {
        adapterDiff = await withAdapterTelemetry('diff_fetch', {
          repo: snapshot.repo,
          prNumber: snapshot.prNumber,
        }, () => readAdapterPullRequestDiff(snapshot.repo, snapshot.prNumber, { execFileImpl, rootDir, env }));
      } catch {
        // The common adapter is optional during rollout; fall back to gh.
        adapterDiff = null;
      }
      if (adapterDiff !== null) {
        stdout = adapterDiff;
      } else {
        ({ stdout } = await withApiTelemetry('diff_fetch', {
          repo: snapshot.repo,
          prNumber: snapshot.prNumber,
        }, () => meteredExecFile(execFileImpl, 'gh', [
          'pr',
          'diff',
          String(snapshot.prNumber),
          '--repo',
          snapshot.repo,
        ], {
          maxBuffer: 10 * 1024 * 1024,
        })));
      }
      return {
        ref: {
          domainId: snapshot.domainId,
          subjectExternalId: snapshot.subjectExternalId,
          revisionRef: snapshot.revisionRef,
        },
        representation: String(stdout || ''),
        contextFiles: [],
        observedAt: now().toISOString(),
      };
    },

    async prepareRemediationWorkspace(ref, jobId) {
      const snapshot = await fetchPRSnapshot(ref);
      // ARC-19 boundary: the layer-4 subject adapter must not import the
      // layer-5 follow-up-remediation orchestration module. The composition
      // root (watcher.mjs) injects `prepareWorkspaceForJobImpl` behind this
      // port; fail closed if a caller wires the adapter without it.
      if (typeof prepareWorkspaceForJobImpl !== 'function') {
        throw new Error(
          'github-pr subject adapter: prepareWorkspaceForJobImpl must be injected by the composition root '
          + '(ARC-19 import boundary — the adapter may not reach up into follow-up-remediation.mjs).',
        );
      }
      const prepareWorkspace = prepareWorkspaceForJobImpl;
      const { workspaceDir } = await prepareWorkspace({
        rootDir,
        job: {
          jobId,
          repo: snapshot.repo,
          prNumber: snapshot.prNumber,
        },
        execFileImpl,
      });
      return {
        ref: {
          domainId: snapshot.domainId,
          subjectExternalId: snapshot.subjectExternalId,
          revisionRef: snapshot.revisionRef,
        },
        workspacePath: workspaceDir,
        instructions: [
          'Work on the PR branch checked out in this repository clone.',
          'Commit remediation changes and push the existing PR branch.',
        ],
        preparedAt: now().toISOString(),
      };
    },

    async recordRemediationCommit(ref, commit) {
      const snapshot = await fetchPRSnapshot(ref);
      return stateFromSnapshot({
        ...snapshot,
        revisionRef: commit?.revisionRef || snapshot.revisionRef,
      }, { observedAt: now().toISOString() });
    },

    async finalizeSubject(ref) {
      const snapshot = await fetchPRSnapshot(ref);
      return stateFromSnapshot({
        ...snapshot,
        state: snapshot.state || 'closed',
      }, { observedAt: now().toISOString() });
    },

    async isTerminal(ref) {
      const snapshot = await fetchPRSnapshot(ref);
      return Boolean(snapshot.state && snapshot.state !== 'open');
    },
  };
}

export {
  DOMAIN_ID,
  createGitHubPRSubjectAdapter,
  headShaFromPR,
  makeSubjectExternalId,
  normalizePRSnapshot,
  parseSubjectExternalId,
  refFromPR,
  revisionRefFromPR,
  stateFromSnapshot,
};
