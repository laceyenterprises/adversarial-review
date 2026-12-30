#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchHammerPr, writeHammerFullReviews } from '../src/hammer-pr-read.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { meteredExecFile, parseGhApiHttpEnvelope } from '../src/metered-gh.mjs';
const [repo, prNumber, ...args] = process.argv.slice(2);
const jsonIndex = args.indexOf('--json');
const fields = jsonIndex >= 0 ? args[jsonIndex + 1] : '';
const jqIndex = args.indexOf('--jq');
let liveHeadReadRoute;

async function closeLiveHead() {
  liveHeadReadRoute = 'github-rest-hammer-reader';
  try {
    return await fetchHammerPr(repo, prNumber, { withChecks: false });
  } catch (error) {
    const { status } = parseGhApiHttpEnvelope(error.stdout);
    if (status !== 404 && !(status === undefined
      && /^gh: Not Found \(HTTP 404\)\s*$/m.test(String(error.stderr || '').trim()))) throw error;
  }
  liveHeadReadRoute = 'github-rest-worker-credential';
  return fetchHammerPr(repo, prNumber, { withChecks: false, read: async path => {
    // Keep metering, but use the exact credential environment of plain gh api.
    // This read is unconditional and cannot populate the hammer's ETag cache.
    const { stdout } = await meteredExecFile(promisify(execFile), 'gh', ['api', path], {
      credentialEnv: {}, repoCredentialResolved: true,
      timeout: loadAwareTimeoutMs(30_000), killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } });
}

try {
  if (args.includes('--close-live-head')) {
    const snapshot = await closeLiveHead();
    process.stdout.write(`${JSON.stringify({ ...snapshot, liveHeadReadRoute })}\n`);
  } else if (args.includes('--full-review')) {
    process.stdout.write(await writeHammerFullReviews(repo, prNumber));
  } else {
    const snapshot = await fetchHammerPr(repo, prNumber, { withChecks: jsonIndex < 0 || String(fields).includes('statusCheckRollup'), withReviews: String(fields).split(',').includes('reviews') });
    const json = JSON.stringify(snapshot);
    process.stdout.write(jqIndex < 0 ? `${json}\n` : execFileSync('jq', ['-r', args[jqIndex + 1]], { input: json, encoding: 'utf8' }));
  }
} catch (err) {
  if (liveHeadReadRoute) {
    process.stdout.write(`${JSON.stringify({ liveHeadReadRoute })}\n`);
  }
  const message = err.budgetDeferred === true ? 'GitHub rate limit budget deferred' : err.stderr || err.message;
  process.stderr.write(`${message}\n`);
  process.exitCode = err.signal === 'SIGALRM' ? 142 : Number.isInteger(err.status) ? err.status : Number.isInteger(err.code) ? err.code : 1;
}
