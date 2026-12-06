#!/usr/bin/env node
import { execGhWithRetry } from '../src/gh-cli.mjs';
import { publishPushedHammerAttestation } from '../src/ama/hammer-pushed-attestation.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { readHammerPublicationDisclosure } from '../src/ama/hammer-scope-evidence.mjs';

const [repo, prNumber, baseHead, pushedHead, admissionArg, mode] = process.argv.slice(2);
const admissions = admissionArg ?? process.env.HAM_ATTESTATION_SCOPE_ADMISSIONS;
const disclosure = readHammerPublicationDisclosure(process.env.HAM_RUN_DIR, pushedHead);
const exclusions = mode === '--scope-only' && process.env.HAM_EXCLUDED_PROTECTED_PATHS;
if (!process.env.HAMMER_LACEY_GH_TOKEN && !process.env.MERGE_AGENT_GH_TOKEN
  && !process.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND && !process.env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND
  && !process.env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND) throw new Error('no entitled hammer token for pushed provenance');
const result = await publishPushedHammerAttestation({ repo, prNumber, baseHead, pushedHead,
  scopeAdmissions: admissions ? JSON.parse(admissions) : disclosure.admissions,
  excludedProtectedPaths: exclusions ? JSON.parse(exclusions) : disclosure.excludedProtectedPaths,
  scopeOnly: mode === '--scope-only',
  api: async (path, input) => JSON.parse((await execGhWithRetry({ hammerToken: true,
    args: ['api', path, ...Object.entries(input || {}).flatMap(([key, value]) => ['-f', `${key}=${value}`])],
    env: process.env, timeoutMs: loadAwareTimeoutMs(15000),
  })).stdout),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
