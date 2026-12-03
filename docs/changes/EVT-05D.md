# Route review-service GitHub clients through the adapter

## Summary

Head-only PR state reads use the shared adapter's `pr-state` command where a
trusted binary and scoped credential are available. The service validates the
repository, PR number, head and terminal state before using the result. The
adapter owns HTTP accounting for these reads and the existing review evidence
reads. The raw GitHub CLI paths share retry and header observation code.

## Interface changes

A refused or inconclusive adapter read leaves the PR unresolved. An absent
adapter or a typed capability refusal permits the standalone native read. A
closed-unmerged observation still needs the native timestamp. Full rollups,
mergeability and label-complete reads use their existing native queries because
the adapter cannot supply their evidence. The GraphQL kill switch still selects
the native REST path for head/state. The change requires no startup, credential,
or data migration.

Production observation belongs to the existing operator rollout. Record the
loaded review-service and adapter revisions, compare open and merged head-only
readback and redacted call attribution for the selected cohort, and check watcher
health and unresolved reads. To roll back, restore the previous review-service
revision through ordinary deployment and repeat the same checks.

## Verification

The GitHub API, adapter read and closure latency fixtures cover complete and
inconclusive current-head evidence, repository scope, capability fallback,
authorization, and exact-head review filtering. The budget credential fixtures
pin rate-limit classification and the requesting credential's observations. The
native rollup, mergeability, label pagination and REST failover fixtures cover
the removed speculative rollup paths. The adapter can leave explicit-token GraphQL responses without repository and
PR attribution. Live broker access, matched attribution and production request
volume are measured during the operator rollout.

The reviewer owner-token fixture verifies that a 401 on a routed native context
read triggers one repository-scoped mint and retry, and that later side calls
and posting use the target owner's token while the home credential stays pinned.
It also verifies the same one-retry limit for explicit-token adapter head reads,
fail-closed permission denials, and reuse of the preflight credential context
for adapter review bodies and review context.
