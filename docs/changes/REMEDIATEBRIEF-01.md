# Remediation honors explicit task constraints

## Summary

An automated remediation round rewrote wording that the task brief required
verbatim. The review found a style issue and remediation received the review
without the original brief. All code PR remediation stages now direct workers
to preserve explicitly constrained content and explain the conflict using the
existing disagreement outcome.

## Interface changes

The remediation prompt builder accepts a read-only task brief excerpt of up to
8,000 UTF-16 code units and marks truncation. A missing brief adds no section.
The reply validator accepts a task-constraint `pushback[]` entry for a
non-blocking finding without counting it toward blocking coverage when its
title matches only a non-blocking finding.

The remediation daemon requests the recorded, redacted brief through the
authorized PR-opener observation. The lookup uses the opener even after the PR
head moves. An older producer, a missing record, or an unavailable read leaves
the prompt without a brief section.

## Verification

- `npm test -- test/remediation-rebase-prompt.test.mjs test/kernel-parsers.test.mjs test/kernel-contracts.test.mjs test/follow-up-remediation.local-mode.test.mjs`
  passed all 76 tests.
- `npm test -- test/daemon-worker-identity-ledger-target.test.mjs test/remediation-builder-authorship.test.mjs`
  passed all 67 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable
  transcript deliveries.
