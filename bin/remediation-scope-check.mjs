#!/usr/bin/env node
// Local companion for native PR-update publication. The managed publisher
// supplies the Git identities and, when needed, the host's review observation.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { latestReviewerFindingPaths, remediationScopeEnforced, REMEDIATION_SCOPE_EXCEEDED, validateRemediationScope } from '../src/remediation-scope.mjs';
import { latestAuthoritativeReviewInAncestry } from '../src/ama/reviewer-authority.mjs';

const [base, originalHead, candidate] = process.argv.slice(2);
const git = promisify(execFile);
const localGit = async args => (await git('git', ['--no-replace-objects', ...args],
  { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
async function checkCandidate() {
  if (![base, originalHead, candidate].every(sha => /^[a-f0-9]{40}$/u.test(sha))) {
    throw Object.assign(new Error(), { code: 'invalid-commit-identity' });
  }
  const observation = await validateRemediationScope({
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
  if (observation) process.stdout.write(`${JSON.stringify(observation)}\n`);
}

try {
  if (base === '--mode' && process.argv.length === 3) {
    process.stdout.write(`${JSON.stringify({ remediationScopeEnforced: remediationScopeEnforced() })}\n`);
  } else {
    await checkCandidate();
  }
} catch (error) {
  if (error.code === REMEDIATION_SCOPE_EXCEEDED) {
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
