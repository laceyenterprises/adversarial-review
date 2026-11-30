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

## Interface changes

Closer successor receipts can record `decision-owned` with `owner`, `reason`
and `nextAction`. This status ends successor deadline paging while the decision
owns the head. A later decision can return the head to final-fix-all admission.

## Verification

- Targeted `npm test` passed all 304 tests across seven files. The run covered
  the non-blocking cap, remediator handoff, recovery of existing refusals,
  merge-disabled repositories, conflict routing, strict fallback and the
  sandbox lifecycle smoke.
- `npm run lint` reported zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
