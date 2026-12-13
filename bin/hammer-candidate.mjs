#!/usr/bin/env node
// REDRIVECANDIDATE-01: `apply` (bootstrap) starts a re-driven hammer from the
// previous run's saved candidate; `discard` (publish) drops it. Never fails the caller.
import { hammerLocalGit } from '../src/ama/hammer-api-network.mjs';
import { applyHammerCandidate, discardHammerCandidates, hammerCandidateDiagnostic } from '../src/ama/hammer-candidate-handoff.mjs';

const { HAM_REPO: repo, HAM_PR_NUMBER: prNumber, HAM_BASE_HEAD: headSha, HAM_ROOT_DIR: rootDir } = process.env;
const verb = process.argv[2];
try {
  if (verb === 'apply') {
    const git = args => hammerLocalGit(['--no-replace-objects', ...args]).toString();
    const result = applyHammerCandidate({ git, repo, prNumber, headSha, rootDir });
    if (result.applied) console.log(`HAM candidate: applied ${result.candidate} from the previous run on this head`);
    else if (result.reason) console.log(`HAM candidate: not applied (${result.reason}); starting from the live PR head`);
  } else if (verb === 'discard') discardHammerCandidates({ repo, prNumber, rootDir });
  else process.stderr.write('usage: hammer-candidate.mjs apply | discard\n');
} catch (error) {
  const diagnostic = hammerCandidateDiagnostic(error);
  if (verb === 'discard') console.error(`HAM candidate: discard failed (${diagnostic})`);
  else console.log(`HAM candidate: not applied (${diagnostic}); starting from the live PR head`);
}
