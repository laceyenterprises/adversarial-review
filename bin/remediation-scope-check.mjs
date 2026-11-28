#!/usr/bin/env node
// Local companion for native PR-update publication. The managed publisher
// supplies the Git identities and, when needed, the host's review observation.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { amaReviewerFamilyForLogin } from '../src/ama/reviewer-authority.mjs';
import { findingNamedPaths, REMEDIATION_SCOPE_EXCEEDED, validateRemediationScope } from '../src/remediation-scope.mjs';

const [base, originalHead, candidate] = process.argv.slice(2);
const git = promisify(execFile);
try {
  if (![base, originalHead, candidate].every(sha => /^[a-f0-9]{40}$/u.test(sha))) {
    throw new Error('Invalid remediation commit identity');
  }
  await validateRemediationScope({
    base, originalHead, candidate,
    git: async args => (await git('git', ['--no-replace-objects', ...args],
      { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })).stdout,
    readFindingPaths: () => {
      const reviews = JSON.parse(readFileSync(0, 'utf8'));
      if (!Array.isArray(reviews)) throw new Error('Invalid remediation review evidence');
      const latestByFamily = new Map();
      for (const review of reviews) {
        const family = amaReviewerFamilyForLogin(review?.author?.login);
        if (family && review.commit?.oid === originalHead
          && ['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
          latestByFamily.set(family, review.body);
        }
      }
      return [...latestByFamily.values()].flatMap(findingNamedPaths);
    },
  });
} catch (error) {
  if (error.code === REMEDIATION_SCOPE_EXCEEDED) {
    process.stdout.write(`${JSON.stringify({ code: error.code, followUps: error.followUps })}\n`);
    process.exitCode = 3;
  } else {
    process.stderr.write('remediation-scope-unproven: unable to verify remediation scope inputs\n');
    process.exitCode = 1;
  }
}
