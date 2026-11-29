import { lstatSync } from 'node:fs';
import { getConfig } from './config-loader.mjs';
import { isPublicHygieneRepo } from './public-hygiene.mjs';

const noreply = /^(?:[0-9]+\+)?[A-Za-z0-9-]+\[bot\]@users\.noreply\.github\.com$/;
const identitiesKey = 'worker_pool.public_hygiene.identities';
const validIdentity = identity => typeof identity?.name === 'string' && !!identity.name
  && typeof identity.email === 'string' && noreply.test(identity.email);
const sameIdentity = (identity, name, email) => identity.name === name && identity.email === email;

export function publicIdentityRefused(reason) {
  return Object.assign(new Error(`public-identity-refused: ${reason}`), { code: 'public-identity-refused', phaseOutcome: 'public-identity-refused' });
}

export function publicIdentityUnavailable(reason, cause) {
  return Object.assign(new Error(`public-identity-unavailable: ${reason}`, { cause }), {
    code: 'public-identity-unavailable', phaseOutcome: 'publish-head-read-failed',
  });
}

export function publicGitIdentity(repo, workerClass, get = getConfig) {
  if (!repo || !isPublicHygieneRepo(repo, get)) return null;
  const identity = get(identitiesKey, {})[workerClass];
  if (!validIdentity(identity)) throw publicIdentityRefused('configure a public bot identity for the worker class');
  return identity;
}

export function publicGitEnvironment(identity, env = process.env) {
  return {
    ...env,
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

export const resetPublicRebaseAuthor = 'git commit --amend --no-edit --reset-author --allow-empty --no-gpg-sign --no-verify --cleanup=verbatim';

export async function assertPublicPushIdentity({ repo, head, previousHead, base, get = getConfig, git }) {
  if (typeof repo !== 'string' || !repo.trim()) throw publicIdentityUnavailable('publication repository unavailable');
  if (!isPublicHygieneRepo(repo, get)) return;
  const read = async (...args) => (await git(args)).toString();
  try {
    const shallow = (await read('rev-parse', '--is-shallow-repository')).trim();
    if (shallow !== 'true' && shallow !== 'false') throw publicIdentityUnavailable('shallow state is unreadable');
    if (shallow === 'true') throw publicIdentityRefused('outgoing history is shallow');
    const grafts = (await read('rev-parse', '--path-format=absolute', '--git-path', 'info/grafts')).trim();
    if (!grafts) throw publicIdentityUnavailable('graft path is unreadable');
    if (lstatSync(grafts, { throwIfNoEntry: false })) throw publicIdentityRefused('outgoing history is grafted');
    if (![head, previousHead, base].every(sha => /^[a-f0-9]{40}$/.test(sha || ''))) {
      throw publicIdentityUnavailable('outgoing revisions are unavailable');
    }
    const allowed = Object.values(get(identitiesKey, {})).filter(validIdentity);
    const output = await read('log', '--no-color', '--no-show-signature', '--max-count=10001',
      '--format=%H%x00%an%x00%ae%x00%cn%x00%ce', head, `^${previousHead}`, `^${base}`, '--');
    const commits = output.replace(/\n$/, '').split('\n').filter(Boolean);
    if (commits.length > 10000) throw publicIdentityRefused('outgoing history exceeds the commit limit');
    for (const row of commits) {
      const fields = row.split('\0');
      const [commit, author, authorEmail, committer, committerEmail] = fields;
      if (fields.length !== 5 || !/^[a-f0-9]{40}$/.test(commit)) {
        throw publicIdentityUnavailable('outgoing history is unreadable');
      }
      if (!allowed.some(identity => sameIdentity(identity, author, authorEmail))
        || !allowed.some(identity => sameIdentity(identity, committer, committerEmail))) {
        throw publicIdentityRefused(`outgoing commit ${commit} requires configured bot attribution`);
      }
    }
  } catch (error) {
    if (error.code === 'public-identity-refused' || error.code === 'public-identity-unavailable') throw error;
    throw publicIdentityUnavailable('outgoing history is unreadable', error);
  }
}

export function publicCoauthorIdentities(repo, get = getConfig) {
  return isPublicHygieneRepo(repo, get) ? Object.values(get(identitiesKey, {})).filter(validIdentity) : null;
}

export function filterPublicCoauthors(text, allowed) {
  if (!allowed) return text;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  let start = end;
  while (start > 0 && lines[start - 1].trim()) start--;

  // Only a trailer paragraph can give indented text continuation semantics.
  const coauthor = /^[ \t]*co-authored-by[ \t]*:([^\r\n]*)/i;
  const allowedCoauthor = match => {
    const identity = /^([^<>]+) <([^<>]+)>$/.exec(match[1].trim());
    return identity && allowed.some(item => sameIdentity(item, identity[1], identity[2]));
  };
  const trailer = /^[a-z0-9-]+[ \t]*:/i;
  const isTrailer = line => trailer.test(line) || coauthor.test(line);
  const fenceMarker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/;
  const hasTrailerFooter = start < end && isTrailer(lines[start])
    && lines.slice(start, end).every(line => !fenceMarker.test(line) && (isTrailer(line) || /^[ \t]/.test(line)));
  const closedFences = new Map();
  let fence;
  for (const [index, line] of lines.entries()) {
    const marker = fenceMarker.exec(line);
    if (!marker) continue;
    const [, run, info] = marker;
    if (!fence && (run[0] !== '`' || !info.includes('`'))) fence = { run, index };
    else if (fence && run[0] === fence.run[0] && run.length >= fence.run.length && !info.trim()) {
      closedFences.set(fence.index, index);
      fence = null;
    }
  }
  const result = [];
  for (let index = 0; index < lines.length;) {
    const close = closedFences.get(index);
    if (close !== undefined) {
      // Commit messages have no Markdown fence semantics. Preserve examples,
      // but prevent disallowed identities from remaining literal trailers.
      result.push(lines.slice(index, close + 1).map(line => {
        const match = coauthor.exec(line);
        return match && !allowedCoauthor(match) ? line.replace(':', ' —') : line;
      }).join(''));
      index = close + 1;
      continue;
    }
    const line = lines[index++];
    const match = coauthor.exec(line);
    if (!match) {
      result.push(line);
      continue;
    }
    const next = index;
    if (hasTrailerFooter && index > start) {
      while (index < end && /^[ \t]/.test(lines[index]) && !isTrailer(lines[index])) index++;
    }
    if (index === next && allowedCoauthor(match)) {
      result.push(line);
    }
  }
  return result.join('');
}
