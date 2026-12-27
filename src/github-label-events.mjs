import { readPostedReviewResource } from './posted-review-read-cache.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import { readAdapterLatestLabelEvent } from './github-adapter-client.mjs';

function normalizeGithubLabelName(value) {
  return String(value ?? '').trim().toLowerCase();
}

function normalizeGithubLabelEvent(event, labelName) {
  const label = event?.label?.name || event?.label || event?.name || null;
  if (normalizeGithubLabelName(label) !== normalizeGithubLabelName(labelName)) {
    return null;
  }
  const actor = event?.actor?.login || event?.actor?.name || event?.user?.login || null;
  return {
    id: event?.id == null ? null : String(event.id),
    nodeId: event?.node_id || event?.nodeId || null,
    label: String(label),
    actor: actor ? String(actor) : null,
    createdAt: event?.created_at || event?.createdAt || null,
    headSha: event?.headSha || event?.head_sha || null,
    codeScopedAt: event?.codeScopedAt || event?.code_scoped_at || null,
  };
}

function latestMatchingLabelEvent(events, labelName) {
  if (!Array.isArray(events)) return null;
  return events
    .filter((event) => String(event?.event || 'labeled').trim().toLowerCase() === 'labeled')
    .map((event) => normalizeGithubLabelEvent(event, labelName))
    .filter(Boolean)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .at(-1) || null;
}

function normalizeTimelineActor(actor) {
  return actor?.login || actor?.name || null;
}

function normalizeTimelineLabelEvent(node, labelName) {
  if (node?.__typename !== 'LabeledEvent') return null;
  const label = node?.label?.name || null;
  if (normalizeGithubLabelName(label) !== normalizeGithubLabelName(labelName)) {
    return null;
  }
  const actor = normalizeTimelineActor(node.actor);
  return {
    id: node.id || null,
    nodeId: node.id || null,
    label: String(label),
    actor: actor ? String(actor) : null,
    ...(node.actor?.__typename ? { actorType: node.actor.__typename } : {}),
    createdAt: node.createdAt || null,
  };
}

function normalizeTimelineCodeAnchor(node, currentHeadSha) {
  const expectedHead = String(currentHeadSha || '');
  if (!expectedHead) return null;
  if (node?.__typename === 'PullRequestCommit') {
    const commit = node.commit || {};
    if (String(commit.oid || '') !== expectedHead) return null;
    return {
      id: node.id || null,
      kind: 'pull-request-commit',
      headSha: commit.oid,
      codeScopedAt: commit.committedDate || null,
    };
  }
  if (node?.__typename === 'HeadRefForcePushedEvent') {
    const commit = node.afterCommit || {};
    if (String(commit.oid || '') !== expectedHead) return null;
    return {
      id: node.id || null,
      kind: 'head-ref-force-pushed',
      headSha: commit.oid,
      codeScopedAt: node.createdAt || commit.committedDate || null,
    };
  }
  return null;
}

function latestMatchingScopedTimelineLabelEvent(nodes, labelName, currentHeadSha) {
  if (!Array.isArray(nodes)) return null;
  let currentHeadAnchor = null;
  let latestScopedLabel = null;

  for (const node of nodes) {
    const anchor = normalizeTimelineCodeAnchor(node, currentHeadSha);
    if (anchor) {
      currentHeadAnchor = anchor;
      latestScopedLabel = null;
      continue;
    }

    if (node?.__typename === 'UnlabeledEvent' && normalizeGithubLabelName(node.label?.name) === normalizeGithubLabelName(labelName)) {
      latestScopedLabel = null;
    }
    const labelEvent = normalizeTimelineLabelEvent(node, labelName);
    if (labelEvent && currentHeadAnchor) {
      latestScopedLabel = {
        ...labelEvent,
        headSha: currentHeadAnchor.headSha,
        codeScopedAt: currentHeadAnchor.codeScopedAt,
        codeScopeEventId: currentHeadAnchor.id,
        codeScopeEventKind: currentHeadAnchor.kind,
      };
    }
  }

  return latestScopedLabel;
}

async function fetchLatestLabelEvent(repo, prNumber, labelName, options = {}) {
  if (options.requireLiveTimeline) return fetchLatestLabelEventUncached(repo, prNumber, labelName, options);
  return readPostedReviewResource(`label:${normalizeGithubLabelName(labelName)}`, repo, prNumber, options,
    () => fetchLatestLabelEventUncached(repo, prNumber, labelName, options));
}

async function fetchLatestLabelEventUncached(repo, prNumber, labelName, {
  execFileImpl,
  currentHeadSha = null,
  requireLiveTimeline = false,
  env = process.env,
} = {}) {
  if (typeof execFileImpl !== 'function') {
    throw new Error('fetchLatestLabelEvent requires execFileImpl');
  }
  try {
    const adapterEvent = !requireLiveTimeline && await readAdapterLatestLabelEvent(repo, prNumber, labelName, {
      execFileImpl,
      currentHeadSha,
      env,
    });
    if (adapterEvent) {
      const normalized = normalizeGithubLabelEvent(adapterEvent, labelName);
      return normalized
        ? {
          ...normalized,
          ...(adapterEvent.codeScopeEventId ? { codeScopeEventId: adapterEvent.codeScopeEventId } : {}),
          ...(adapterEvent.codeScopeEventKind ? { codeScopeEventKind: adapterEvent.codeScopeEventKind } : {}),
        }
        : null;
    }
  } catch {
    // Optional adapter is allowed to be absent or malformed during migration.
  }
  const [owner, name] = String(repo || '').split('/');
  if (!owner || !name) {
    throw new Error(`Invalid repo slug: ${repo}`);
  }

  const query = `
    query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          headRefOid
          ${requireLiveTimeline ? 'state' : ''}
          timelineItems(
            last: 100
            itemTypes: [PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT, LABELED_EVENT${requireLiveTimeline ? ', UNLABELED_EVENT' : ''}]
          ) {
            nodes {
              __typename
              ... on PullRequestCommit {
                id
                commit {
                  oid
                  committedDate
                }
              }
              ... on HeadRefForcePushedEvent {
                id
                createdAt
                afterCommit {
                  oid
                  committedDate
                }
              }
              ${requireLiveTimeline ? '... on UnlabeledEvent { label { name } }' : ''}
              ... on LabeledEvent {
                id
                createdAt
                actor {
                  login
                  ${requireLiveTimeline ? '__typename' : ''}
                }
                label {
                  name
                }
              }
            }
          }
        }
      }
    }
  `;

  const readTimeline = async () => {
    const { stdout } = await meteredExecFile(execFileImpl, 'gh', [
      'api',
      'graphql',
      '-f',
      `query=${query}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
      '-F',
      `number=${Number(prNumber)}`,
    ], { maxBuffer: 5 * 1024 * 1024, env, credentialTarget: repo, ...(requireLiveTimeline ? { timeout: 15_000 } : {}) });
    const parsed = JSON.parse(String(stdout || '{}'));
    if (parsed.errors?.length) {
      const detail = parsed.errors.map(error => error?.message).filter(Boolean).join('; ');
      throw new Error(`Label timeline query failed: ${detail || 'unknown GraphQL error'}`);
    }
    return parsed?.data?.repository?.pullRequest || null;
  };
  const pullRequest = requireLiveTimeline ? await readTimeline() : await readPostedReviewResource(
    'label-timeline', repo, prNumber, { execFileImpl, env, currentHeadSha }, readTimeline,
  );
  if (requireLiveTimeline && (pullRequest?.state !== 'OPEN' || pullRequest.headRefOid !== currentHeadSha)) return null;
  return latestMatchingScopedTimelineLabelEvent(
    pullRequest?.timelineItems?.nodes || [],
    labelName,
    currentHeadSha || pullRequest?.headRefOid || null
  );
}

export {
  fetchLatestLabelEvent,
  latestMatchingLabelEvent,
  latestMatchingScopedTimelineLabelEvent,
  normalizeGithubLabelName,
};
