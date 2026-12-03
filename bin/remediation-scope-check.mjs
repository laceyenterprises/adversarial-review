#!/usr/bin/env node
// Local companion for native PR-update publication. The managed publisher
// supplies the Git identities and, when needed, the host's review observation.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { latestReviewerFindingPaths, remediationScopeEnforced, REMEDIATION_SCOPE_EXCEEDED, validateRemediationScope } from '../src/remediation-scope.mjs';
import { latestAuthoritativeReviewInAncestry } from '../src/ama/reviewer-authority.mjs';
import { assertManagedPublicationCandidate, MANAGED_PUBLICATION_PIN_CONTRACT, PUBLICATION_HEAD_MOVED } from '../src/remediation-managed-publication.mjs';

const [base, originalHead, candidate] = process.argv.slice(2);
const git = promisify(execFile);
let workspaceDir = process.cwd();
const localGit = async args => (await git('git', ['--no-replace-objects', ...args],
  { cwd: workspaceDir, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
async function checkCandidate() {
  if (![base, originalHead, candidate].every(sha => /^[a-f0-9]{40}$/u.test(sha))) {
    throw Object.assign(new Error(), { code: 'invalid-commit-identity' });
  }
  workspaceDir = (await localGit(['rev-parse', '--show-toplevel'])).replace(/\n$/, '');
  assertManagedPublicationCandidate({ candidate, originalHead, workspaceDir, env: process.env });
  const scope = await validateRemediationScope({
    base, originalHead, candidate,
    git: localGit,
    enforce: remediationScopeEnforced(),
    readFindingPaths: async () => {
      const reviews = JSON.parse(readFileSync(0, 'utf8'));
      if (!Array.isArray(reviews)) throw Object.assign(new Error(), { code: 'invalid-review-evidence' });
      const normalized = reviews.map(review => ({ ...review,
        user: review?.user ?? review?.author, commit_id: review?.commit_id ?? review?.commit?.oid }));
      const applicable = await latestAuthoritativeReviewInAncestry(normalized, originalHead, async (from, to) => {
        try {
          await localGit(['merge-base', '--is-ancestor', from, to]);
          return { status: 'ahead' };
        } catch (error) {
          if (error.code === 1 && !error.signal && !error.killed) return { status: 'diverged' };
          throw error;
        }
      });
      return applicable ? latestReviewerFindingPaths(normalized, applicable.commit_id) : [];
    },
  });
  if (Array.isArray(scope)) {
    if (scope.length) process.stdout.write(`${JSON.stringify({ scopeAdmissions: scope })}\n`);
  } else if (scope?.outsideDiff.length) {
    process.stdout.write(`${JSON.stringify(scope)}\n`);
  }
}

try {
  if (process.argv.length === 3 && base === '--publication-pin-contract') {
    process.stdout.write(`${MANAGED_PUBLICATION_PIN_CONTRACT}\n`);
  } else await checkCandidate();
} catch (error) {
  if (error.code === PUBLICATION_HEAD_MOVED) {
    process.stderr.write(`${PUBLICATION_HEAD_MOVED}: ${error.message}\n`);
    process.exitCode = 1;
  } else if (error.code === REMEDIATION_SCOPE_EXCEEDED) {
    process.stdout.write(`${JSON.stringify({ code: error.code, followUps: error.followUps })}\n`);
    process.exitCode = 3;
  } else {
    // Error messages may include command arguments or review text. Emit only
    // the error category, child exit status or signal.
    const cause = error.killed && error.signal ? `git interrupted (${error.signal})`
      : Number.isInteger(error.code) ? `git exit ${error.code}`
        : error.code ?? (error instanceof SyntaxError ? 'invalid-review-json' : 'unknown-error');
    process.stderr.write(`remediation-scope-unproven: unable to verify remediation scope inputs (${cause})\n`);
    process.exitCode = 1;
  }
}
