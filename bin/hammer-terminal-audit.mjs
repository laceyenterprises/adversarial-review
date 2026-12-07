#!/usr/bin/env node
import { REPAIRABLE_CONFLICT, RepairableConflictError, RepairHandoffRefused, CloserCorrectionRequired, recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';

// --final marks the run's last command: no retry, remediation or phase follows.
const args = process.argv.slice(2);
const final = args[0] === '--final';
const [reason, headSha, companionJson] = final ? args.slice(1) : args;
if (!/^[a-z][a-z0-9:-]*$/.test(reason || '')) {
  process.stderr.write('usage: hammer-terminal-audit [--final] <reason-code> [head-sha [companion-wait-json]]\n');
  process.exitCode = 64;
} else {
  let companionWait;
  if (companionJson !== undefined) {
    try {
      companionWait = JSON.parse(companionJson);
    } catch {
      process.stderr.write('HAM: invalid companion wait JSON. Recording the stop without companion metadata.\n');
    }
  }
  try {
    const audit = recordHammerEarlyFailure(reason, { headSha, final, companionWait });
    if (!audit && !(reason === REPAIRABLE_CONFLICT && !final)) throw new Error('missing audit identity');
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
