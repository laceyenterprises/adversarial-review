# Publish closer repairs after inconclusive local validation

## Summary

A mirror child timeout can continue to publication once the controller confirms
that the check processes have exited. If the controller must stop the round,
the next round reuses its UNKNOWN receipt. An observed test failure still
blocks publication. The closer selects conflict-repair checks against the
captured rebase base, skips slow-tier and whole-tree OSS-readiness checks, and
leaves whole-workflow pnpm scripts to hosted CI. A head-move refusal without
published work reaches HQ's existing `no_work_done` classification.

A read-only 24-hour audit sample contained 224 launches with a terminal AMA
attempt. The latest attempt was `exact-head-review-required` for 52 (23%).
Of those, 34 final messages mentioned inconclusive validation or timeout, and
one explicitly described a conflict-only/rebase-only change. These counts are
from the already deployed publication path and describe the sampled text, so
they do not prove own-patch equivalence or measure this patch's deployment.
Review carry-forward based on an unchanged own-patch range-diff could remove
that review wait for equivalent rebases. Conflict resolutions that alter the
patch would still need independent review, and required CI would still judge
every published head.

## Interface changes

The close command and its arguments stay the same. Local canonical validation
requires a scoped runner and no longer executes pnpm scripts discovered in PR
workflows.

## Verification

`npm run lint` reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed. The controller fixtures
cover child-timeout publication, exact-head CI and review handoff, an observed
failure that leaves the remote unchanged, and omission of whole-tree checks.
