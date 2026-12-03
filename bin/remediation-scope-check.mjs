#!/usr/bin/env node
// Compatibility companion for native PR updates. The managed publisher
// supplies the commit identities and can pass captured reviews on stdin.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { latestReviewerFindingPaths, REMEDIATION_PROTECTED_PATHS, observeRemediationScope } from '../src/remediation-scope.mjs';
import { latestAuthoritativeReviewInAncestry } from '../src/ama/reviewer-authority.mjs';
import { assertManagedPublicationCandidate, MANAGED_PUBLICATION_PIN_CONTRACT, PUBLICATION_HEAD_MOVED } from '../src/remediation-managed-publication.mjs';

const [base, originalHead, candidate] = process.argv.slice(2);
const git = promisify(execFile);
let workspaceDir = process.cwd();
const localGit = async args => (await git('git', ['--no-replace-objects', ...args],
  { cwd: workspaceDir, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
async function checkCandidate() {
  if (process.argv.length === 3 && base === '--publication-pin-contract') {
    process.stdout.write(`${MANAGED_PUBLICATION_PIN_CONTRACT}\n`);
    return;
  }
  if (![base, originalHead, candidate].every(sha => /^[a-f0-9]{40}$/u.test(sha))) {
    throw Object.assign(new Error(), { code: 'invalid-commit-identity' });
  }
  workspaceDir = (await localGit(['rev-parse', '--show-toplevel'])).replace(/\n$/, '');
  assertManagedPublicationCandidate({ candidate, originalHead, workspaceDir, env: process.env });
  const scope = await observeRemediationScope({
    base, originalHead, candidate,
    git: localGit,
    readFindingPaths: async () => {
      let reviews;
      try {
        reviews = JSON.parse(readFileSync(0, 'utf8'));
      } catch (error) {
        if (error instanceof SyntaxError) error.code = 'invalid-review-json';
        throw error;
      }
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
  if (scope.outsideDiff.length) process.stdout.write(`${JSON.stringify(scope)}\n`);
}

try {
  await checkCandidate();
} catch (error) {
  if (error.code === REMEDIATION_PROTECTED_PATHS) {
    const { code, protectedPaths } = error;
    process.stdout.write(`${JSON.stringify({ code, protectedPaths, followUps: protectedPaths })}\n`);
    process.exitCode = 3;
  } else if (error.code === PUBLICATION_HEAD_MOVED) {
    process.stderr.write(`${PUBLICATION_HEAD_MOVED}: ${error.message}\n`);
    process.exitCode = 1;
  } else {
    // Git diagnostics can include untrusted command arguments or review text.
    const cause = error.killed && error.signal ? `git interrupted (${error.signal})`
      : Number.isInteger(error.code) ? `git exit ${error.code}` : error.code ?? 'unknown-error';
    process.stderr.write(`remediation-scope-unproven: unable to read path inventory (${cause})\n`);
    process.exitCode = 1;
  }
}
