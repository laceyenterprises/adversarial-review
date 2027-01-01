#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchHammerPr, writeHammerFullReviews } from '../src/hammer-pr-read.mjs';
import { LIVE_HEAD_CREDENTIAL_STOPS } from '../src/ama/hammer-stop-origin.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { meteredExecFile, parseGhApiHttpEnvelope } from '../src/metered-gh.mjs';
const [repo, prNumber, ...args] = process.argv.slice(2);
const jsonIndex = args.indexOf('--json');
const fields = jsonIndex >= 0 ? args[jsonIndex + 1] : '';
const jqIndex = args.indexOf('--jq');
let liveHeadReadRoute;

function httpStatus(error) {
  return parseGhApiHttpEnvelope(error.stdout).status
    ?? Number(/^gh: .*\(HTTP (\d{3})\)\s*$/m.exec(String(error.stderr || ''))?.[1]);
}

async function closeLiveHead() {
  liveHeadReadRoute = 'github-rest-hammer-reader';
  try {
    return await fetchHammerPr(repo, prNumber, { withChecks: false });
  } catch (error) {
    if (httpStatus(error) !== 404) throw error;
  }
  liveHeadReadRoute = 'github-rest-worker-credential';
  return fetchHammerPr(repo, prNumber, { withChecks: false, read: async path => {
    // Keep metering, but use the exact credential environment of plain gh api.
    // This read is unconditional and cannot populate the hammer's ETag cache.
    const { stdout } = await meteredExecFile(promisify(execFile), 'gh', ['api', path, '-i'], {
      credentialEnv: {}, repoCredentialResolved: true,
      timeout: loadAwareTimeoutMs(30_000), killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(parseGhApiHttpEnvelope(stdout).bodyText);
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
    const credential = liveHeadReadRoute === 'github-rest-worker-credential' ? 'worker' : 'hammer';
    const status = httpStatus(err);
    const { headers, bodyText } = parseGhApiHttpEnvelope(err.stdout);
    const rateLimited = err.budgetDeferred === true || err.rateLimited === true
      || /rate limit/i.test(String(err.stderr || ''))
      || (status === 403 && (headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined
        || /rate limit/i.test(bodyText)));
    const reason = `live-head-${credential}-credential-${status}`;
    process.stdout.write(`${JSON.stringify({ liveHeadReadRoute,
      ...(!rateLimited && LIVE_HEAD_CREDENTIAL_STOPS.has(reason) && { reason }),
    })}\n`);
  }
  const message = err.budgetDeferred === true ? 'GitHub rate limit budget deferred' : err.stderr || err.message;
  process.stderr.write(`${message}\n`);
  process.exitCode = err.signal === 'SIGALRM' ? 142 : Number.isInteger(err.status) ? err.status : Number.isInteger(err.code) ? err.code : 1;
}
