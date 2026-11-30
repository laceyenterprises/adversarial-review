# Closer successor ownership

## Summary

A pending or previously refused closer successor now yields to the shared
exact-head decision when it selects review or remediation. That actor uses its
existing dispatch path. On a merge-disabled repository, closure returns
`merge-disabled-for-repository` and records operator custody without dispatch
or PR writes. Closure still surfaces the exact-head deferred-source decision
on open, non-draft PRs. The main closure pass also settles receipts enrolled
after the early repository-policy check.

The follow-up consumer and the shared decision use the same non-blocking round
cap. A stopped job at that cap routes exact-head findings through final hammer
policy even when the general remediation budget has a round left.

The final comment-only remediation adds sandbox smoke coverage for
`closer-successor.10` (decision-owned back to pending with hammer fallback) and
`.11` (decision-owned back to refusal with an alert). Both cases verify that
the prior decision owner metadata is removed.

## Interface changes

Closer successor receipts can record `decision-owned` with `owner`, `reason`
and `nextAction`. This status ends successor deadline paging while the decision
owns the head. A later decision can return the head to final-fix-all admission.

## Deferred observations from final review

- Merge-time exhaustion still omits the non-blocking cap. A tested candidate
  aligned the shared predicate, closure projection, terminal hammer admission
  and merge-time recomputation, including a risk-waiver regression test.
  Guarded publication refused `bin/ama-check.mjs` and
  `src/ama/dispatch-closer.mjs`: the captured scope does not recognize these
  paths from the finding's line references. The candidate remains at local ref
  `refs/remediation-candidates/pr-2127-scope-refused` (commit
  `7100a855a581827d361fd1cbe59779f6230cd89d`). Follow-up work needs both paths
  authorized together with `src/remediation-round-recovery.mjs`,
  `src/ama-closure-orchestration.mjs` and the existing regression fixtures.
- `decision-owned` still ends successor deadline paging. Follow-up work in
  `src/ama/closer-successor.mjs` and `state-machines.json` should define durable
  executor admission evidence and the deadline that applies before it arrives,
  preserving operator-hold custody and same-head page deduplication.
- The early merge-disabled return in `src/ama-closure-orchestration.mjs` still
  precedes infrastructure-stop recovery, drain-hint retirement and disabled-merge
  audit. Follow-up work should share that housekeeping with the main disabled
  path and derive its minimal policy snapshot without replacing pass evidence.
  This round retains the existing repository hold precedence and dispatch fence.

## Verification

- Targeted `npm test` passed all 304 tests across seven files. The run covered
  the non-blocking cap, remediator handoff, recovery of existing refusals,
  merge-disabled repositories, conflict routing, strict fallback and the
  sandbox lifecycle smoke.
- `npm run lint` reported zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
- The broader final-round candidate passed 485 targeted tests across seven
  files before the scope refusal. Lint (zero errors), contract typechecking,
  the offline demo and the data-model catalog validator (106 entries) passed.
- After rebuilding the in-scope patch,
  `npm test -- test/closerrereviewrace-01.test.mjs test/smv.test.mjs` passed
  all 41 tests, including the sandbox smoke. Lint, contract typechecking,
  the offline demo, catalog validation and `git diff --check` passed again.
