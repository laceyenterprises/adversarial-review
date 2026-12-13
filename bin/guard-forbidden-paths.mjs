#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { execGhWithRetry } from '../src/gh-cli.mjs';
import { resolveSpecEditPackLiveness } from '../src/live-pack-cross-edit.mjs';
import { loadGuardForbiddenPaths, packLivenessInstructions, resolveGuardForbiddenNonBlocking } from '../src/guard-forbidden-paths.mjs';

const [repo, prNumber, reviewFile, strict = 'true'] = process.argv.slice(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !/^[1-9]\d*$/.test(prNumber || '') || !reviewFile || !['true', 'false'].includes(strict)) {
  process.stderr.write('usage: guard-forbidden-paths OWNER/REPO PR REVIEW_FILE [true|false]\n');
  process.exit(64);
}
try {
  const { stdout } = await execGhWithRetry({ args: ['api', `repos/${repo}/pulls/${prNumber}`, '--jq', '.base.sha'], timeoutMs: 15_000 });
  const baseRef = stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(baseRef)) throw new Error('PR base SHA is missing or malformed');
  const reviewText = readFileSync(reviewFile, 'utf8');
  const guards = await loadGuardForbiddenPaths({ repo, baseRef });
  const policy = resolveGuardForbiddenNonBlocking(reviewText, guards, { strictNonBlockingRemediation: strict === 'true' });
  // An unreadable pack read is null, never an empty list: the live-pack prohibition then applies.
  const packLiveness = await resolveSpecEditPackLiveness({ repo, prNumber, baseRef }).catch(() => null);
  const instructions = [policy.instructions, packLivenessInstructions(packLiveness)].filter(Boolean).join('\n');
  process.stdout.write(`${JSON.stringify({ baseRef, guards, ...policy, instructions, packLiveness }, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`guard policy read failed; findings remain unresolved: ${error?.message || error}\n`);
  process.exitCode = 1;
}
