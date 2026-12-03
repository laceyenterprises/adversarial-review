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
title matches only a non-blocking finding. Comment-only final fix-all accepts
the same disposition for a matching advisory and still requires verified
native publication. Task-constraint pushback must omit `evidence`, which is
reserved for factual disputes. Contradictory advisory dispositions are rejected
across accountability lanes, even with no blocking findings. Repeated fixed
dispositions remain readable, including legacy `addressed[]` plus `nonBlocking[]`
duplicates. Final fix-all coverage verifies an exact constraint quotation against
the delivered excerpt in the retained worker prompt. It fails closed without
that artifact or a matching excerpt. A pushback-only final fix-all still needs a
verified published change; without one its result is `no-proven-push`.

The remediation daemon requests the recorded, redacted brief through the
authorized PR-opener observation. The lookup uses the opener even after the PR
head moves and uses one attempt with the full two-second budget. Missing usable
briefs emit one normal warning per process and opt-in debug diagnostics for each
read, identifying the repo and PR. The read overlaps workspace preparation, and
its timeout preserves the shared SDK session; authentication failures still evict
that session.
The supported producer payload contains `text` and `truncated` together.
A legacy string is also accepted. An older producer
that omits the field, a missing record, or an unavailable read leaves the
prompt without a brief section. The prompt builder applies public-text
redaction before embedding the excerpt.

## Verification

- `npm test -- test/remediation-rebase-prompt.test.mjs test/kernel-parsers.test.mjs test/kernel-contracts.test.mjs test/follow-up-remediation.local-mode.test.mjs`
  passed all 76 tests.
- `npm test -- test/daemon-worker-identity-ledger-target.test.mjs test/remediation-builder-authorship.test.mjs`
  passed all 67 tests.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable
  transcript deliveries.
- Final advisory remediation: the six targeted test files above plus
  `test/watcher-claim-loop.test.mjs` passed all 367 tests after rebasing.
  Regression coverage includes a 1,200 ms brief read within its two-second
  budget, repeated per-PR diagnostics, evidence omission in all six prompts,
  and duplicate advisory dispositions with and without blocking findings.
  Lint, contract typechecking and the offline walkthrough also passed.
- Final Comment-only follow-up: `npm test -- test/follow-up-remediation.local-mode.test.mjs test/remediation-rebase-prompt.test.mjs test/kernel-parsers.test.mjs test/kernel-contracts.test.mjs test/smv.test.mjs`
  passed all 99 tests after restoring drain fixture/seam wiring during the
  rebase. Coverage includes stored repeated fixes, packaged SDK selector/row
  preservation, timeout session reuse versus authentication eviction, and
  delivered constraint quotations. The earlier watcher claim-loop, identity
  and authorship suites passed. Lint passed with zero errors; contract
  typechecking and the offline walkthrough passed with three byte-stable
  deliveries. The pinned state graph, source projections and rendered owner
  diagrams match.
