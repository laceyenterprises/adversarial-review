#!/usr/bin/env node
/**
 * AMA-04 audit CLI shim.
 *
 * The closer prompt (AMA-03 template) invokes this to write the §4.4
 * audit JSON without re-implementing the state-machine in bash.
 *
 *   ama-audit init   --hq-root <path> --repo <r> --pr <n> --head <sha> \
 *                    --outcome <enum> [--attempt-json <path>] [--now <iso>]
 *   ama-audit append --hq-root <path> --repo <r> --pr <n> --head <sha> \
 *                    --outcome <enum> [--attempt-json <path>] [--now <iso>]
 *                    [--closure-authority <name>] [--reviewer <name>]
 *                    [--risk-class <name>] [--flag-state <name>]
 *   ama-audit trailers --worker-class <c> --reviewer <r> --risk-class <rc> \
 *                      --reason <text> --audit-ref <ref>
 *
 * `--attempt-json <path>` is optional context the writer merges into
 * the attempt entry (e.g. `mergeCliExitCode`, `postCliGithubState`,
 * `preMergeReasons`). When absent, only `outcome` (+ caller-provided
 * `--now`) is recorded, plus launch identity from the environment when set.
 * The first non-empty HQ_LAUNCH_REQUEST_ID, AGENT_OS_WORKER_LRQ_ID, or
 * LAUNCH_REQUEST_ID overrides `--attempt-json` launchRequestId.
 *
 * Exit codes:
 *   0   write succeeded; absolute file path on stdout
 *   65  explicit refused write (sticky-succeeded demotion guard)
 *   70  write/data/runtime failure
 *   1   usage error
 */

import { releaseRetryableAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { hammerPhaseAttempt } from '../src/ama/hammer-phase-outcome.mjs';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
  AmaAuditRefusedWriteError,
  PUBLISHED_AWAITING_EXACT_HEAD_REVIEW,
  appendAmaAuditAttempt,
  composeAmaTrailers,
  writeAmaAuditEntry,
} from '../src/ama/audit.mjs';

const USAGE = `\
Usage:
  ama-audit init   --hq-root <path> --repo <owner/name> --pr <n> --head <sha>
                   --outcome <enum> [--attempt-json <path>] [--now <iso>]
  ama-audit append --hq-root <path> --repo <owner/name> --pr <n> --head <sha>
                   --outcome <enum> [--attempt-json <path>] [--now <iso>]
                   [--closure-authority <name>] [--reviewer <name>]
                   [--risk-class <name>] [--flag-state <name>]
  ama-audit trailers --worker-class <c> --reviewer <r> --risk-class <rc>
                     --reason <text> --audit-ref <ref>

Common args:
  --hq-root      \$HQ_ROOT (audit file is written under
                  <hq-root>/dispatch/audit/adversarial-merge-authority/)
  --root-dir     optional review-service root; settles this launch’s retryable closer lease
  --lease-head   original dispatch head for an unrekeyed closer lease
  --repo         <owner>/<name>
  --pr           PR number
  --head         authorized head SHA
  --outcome      in_progress|deferred|superseded|succeeded|failed-without-merge
                 |${PUBLISHED_AWAITING_EXACT_HEAD_REVIEW}
  --attempt-json optional JSON file merged into the attempt entry
  --now          ISO 8601 UTC timestamp (caller-provided for
                 deterministic tests)

Launch identity:
  The first non-empty HQ_LAUNCH_REQUEST_ID, AGENT_OS_WORKER_LRQ_ID,
  LAUNCH_REQUEST_ID wins, even when the values disagree, and overrides
  --attempt-json launchRequestId. Without these environment values, the JSON
  identity is retained for audit only; it cannot authorize lease release.
  Clear inherited launch variables when auditing on behalf of another launch.

Trailers args:
  --worker-class    e.g. codex or claude-code
  --reviewer        reviewer bot login (e.g. claude-reviewer-lacey)
  --risk-class      resolved risk class
  --reason          short human summary
  --audit-ref       logical audit ref for Eligibility-Trace
`;

function loadAttemptJson(path) {
  if (!path) return {};
  return JSON.parse(readFileSync(path, 'utf8'));
}

function parseWriteArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'hq-root': { type: 'string' },
      'root-dir': { type: 'string' },
      'lease-head': { type: 'string' },
      repo: { type: 'string' },
      pr: { type: 'string' },
      head: { type: 'string' },
      outcome: { type: 'string' },
      'attempt-json': { type: 'string' },
      'closure-authority': { type: 'string' },
      reviewer: { type: 'string' },
      'risk-class': { type: 'string' },
      'flag-state': { type: 'string' },
      now: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  return { values, positionals };
}

function parseTrailersArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'worker-class': { type: 'string' },
      reviewer: { type: 'string' },
      'risk-class': { type: 'string' },
      reason: { type: 'string' },
      'audit-ref': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  return { values, positionals };
}

function runInitOrAppend(subcommand, argv) {
  const { values } = parseWriteArgs(argv);
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  for (const required of ['hq-root', 'repo', 'pr', 'head', 'outcome']) {
    if (!values[required]) {
      process.stderr.write(`error: --${required} is required\n${USAGE}`);
      return 1;
    }
  }
  const attemptBase = loadAttemptJson(values['attempt-json']);
  const launchRequestIds = [
    process.env.HQ_LAUNCH_REQUEST_ID,
    process.env.AGENT_OS_WORKER_LRQ_ID,
    process.env.LAUNCH_REQUEST_ID,
  ].filter(Boolean);
  const launchRequestId = launchRequestIds[0] || null;
  const leaseLaunchRequestId = new Set(launchRequestIds).size === 1 ? launchRequestId : null;
  const rawAttempt = { ...attemptBase, outcome: values.outcome,
    ...(launchRequestId ? { launchRequestId } : {}) };
  const attempt = values['closure-authority'] === 'ham-terminal-remediation'
    ? hammerPhaseAttempt(rawAttempt, { headSha: values.head, now: values.now }) : rawAttempt;
  const metadata = Object.fromEntries([
    ['closureAuthority', values['closure-authority']],
    ['reviewer', values.reviewer],
    ['riskClass', values['risk-class']],
    ['flagState', values['flag-state']],
  ].filter(([, value]) => value !== undefined));
  const args = {
    hqRoot: values['hq-root'],
    repo: values.repo,
    prNumber: Number(values.pr),
    headSha: values.head,
    attempt,
    metadata,
    now: values.now,
  };
  try {
    const { filePath, created } =
      subcommand === 'init'
        ? writeAmaAuditEntry(args)
        : appendAmaAuditAttempt(args);
    if (values['root-dir']) releaseRetryableAmaCloserLease({
      rootDir: values['root-dir'], repo: args.repo, prNumber: args.prNumber,
      headSha: args.headSha, launchRequestId: leaseLaunchRequestId,
      sourceHeadSha: values['lease-head'], attempt, now: args.now,
    });
    process.stdout.write(`${filePath}\n`);
    if (created) process.stderr.write(`ama-audit: created missing record for ${values.repo} pr#${values.pr} head=${values.head}\n`);
    return 0;
  } catch (err) {
    if (err instanceof AmaAuditRefusedWriteError || err?.code === 'AMA_AUDIT_REFUSED_WRITE') {
      process.stderr.write(`ama-audit-refused: sticky-succeeded: ${err.message}\n`);
      return 65;
    }
    process.stderr.write(`ama-audit-error: ${err.message}\n`);
    return 70;
  }
}

function runTrailers(argv) {
  const { values } = parseTrailersArgs(argv);
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  for (const required of [
    'worker-class',
    'reviewer',
    'risk-class',
    'reason',
    'audit-ref',
  ]) {
    if (!values[required]) {
      process.stderr.write(`error: --${required} is required\n${USAGE}`);
      return 1;
    }
  }
  try {
    const block = composeAmaTrailers({
      workerClass: values['worker-class'],
      reviewerFamily: values.reviewer,
      riskClass: values['risk-class'],
      eligibilityReason: values.reason,
      auditRef: values['audit-ref'],
    });
    process.stdout.write(`${block}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n`);
    return 70;
  }
}

function main(argv = process.argv.slice(2)) {
  const sub = argv[0];
  if (!sub || sub === '--help' || sub === '-h') {
    process.stdout.write(USAGE);
    return 0;
  }
  switch (sub) {
    case 'init':
    case 'append':
      return runInitOrAppend(sub, argv.slice(1));
    case 'trailers':
      return runTrailers(argv.slice(1));
    default:
      process.stderr.write(`error: unknown subcommand '${sub}'\n${USAGE}`);
      return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
