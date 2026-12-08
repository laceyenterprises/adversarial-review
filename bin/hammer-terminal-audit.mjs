#!/usr/bin/env node
import { BUILDER_OWNED_STOP_CODES, COMPANION_PR_MISSING } from '../src/ama/hammer-stop-origin.mjs';
import { builderHandoffEvidence } from '../src/ama/builder-owned-stop.mjs';
import { REPAIRABLE_CONFLICT, RepairableConflictError, RepairHandoffRefused, CloserCorrectionRequired, recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';

// --final marks the run's last command: no retry, remediation or phase follows.
const args = process.argv.slice(2);
const final = args[0] === '--final';
const [reason, headSha, detailsJson] = final ? args.slice(1) : args;
if (!/^[a-z][a-z0-9:-]*$/.test(reason || '')) {
  process.stderr.write('usage: hammer-terminal-audit [--final] <reason-code> [head-sha [details-json]]\n');
  process.exitCode = 64;
} else {
  const stopCode = reason.split(':')[0];
  // The details are the companion wait for a missing-companion stop, and the
  // closer's paraphrased failing checks, protected paths and summary for a
  // builder-owned stop (CLOSERPROTECTED-01). Other codes ignore them.
  let details;
  if (detailsJson !== undefined) {
    try {
      details = JSON.parse(detailsJson);
    } catch {
      const detailKind = stopCode === COMPANION_PR_MISSING ? 'companion wait' : 'stop details';
      process.stderr.write(`HAM: invalid ${detailKind} JSON. Recording the stop without stop details.\n`);
    }
  }
  try {
    const audit = recordHammerEarlyFailure(reason, { headSha, final, companionWait: details, builderHandoff: details });
    if (!audit && !(reason === REPAIRABLE_CONFLICT && !final)) throw new Error('missing audit identity');
    // The builder's brief is only as specific as this account of the stop.
    if (BUILDER_OWNED_STOP_CODES.includes(stopCode) && !builderHandoffEvidence(details)) {
      process.stderr.write('HAM: the builder is told only the stop reason. Repeat this command with '
        + 'a details JSON argument {"failedChecks":["<check name>"],"protectedPaths":["<repo path>"],'
        + '"summary":"<your own one-sentence paraphrase, no raw output>"} to name them.\n');
    }
  } catch (error) {
    if (error instanceof RepairHandoffRefused) {
      process.stdout.write(`${error.reason}\n`);
      process.exitCode = 23;
    } else if (error instanceof CloserCorrectionRequired) {
      process.stderr.write(`HAM: ${error.message}\n`);
      process.exitCode = 21;
    } else if (error instanceof RepairableConflictError) {
      // CLOSERGATES-01: only the conflict head was recorded; the run is not over.
      process.stderr.write(`HAM: ${error.message}. Do not end the run. Run Appendix D: release the lease, rebase and resolve, publish the commit, revalidate, then re-enter verify-head. If a resolution is unsafe, stop with conflict-semantic-unsafe.\n`);
      process.exitCode = 65;
    } else {
      process.stderr.write('HAM terminal failure audit unavailable\n');
      process.exitCode = 70;
    }
  }
}
