## Summary

Both hammer source publishers recover a missing reviewed commit by its exact
SHA before measuring the original PR diff. This recovers publication when
targeted validation reaches the publisher, for example with an explicit file
list, and the base repository's origin serves the exact object. For a fork PR
after a force-push, origin must still serve the old fork object. The current
pull-request ref points at the replacement head.

## Interface changes

If origin cannot supply the reviewed commit, publication refuses with a
reason that includes the reviewed SHA.

## Reviewed SHA readers

| Reader | Behavior when the commit is absent locally |
| --- | --- |
| `src/ama/hammer-source-publication.mjs` | Before the fix, both publication routes failed at the scope merge-base when it needed the original diff. |
| `bin/hammer-close-controller.sh` | An empty validation path list can fall back to `git diff` against the reviewed SHA. A missing commit stops targeted validation before publication. Explicit paths and conflict repair's explicit diff base avoid that read. |
| `bin/hammer-validate.mjs` | Legacy managed canonical validation derives paths with `git diff <reviewed>...HEAD`. An absent object makes the runner unavailable. The controller's `--canonical` path passes paths directly. Other uses key evidence by SHA. |
| `src/ama/hammer-progress.mjs` | Legacy launches without a target SHA test ancestry against the reviewed SHA. An absent object earns no progress credit. Current launches prefer the dispatch target. |
| `bin/guard-forbidden-paths.mjs` | The SHA pins a comparison with the API's live head. A local Git object is unnecessary. |
| `bin/hammer-edit-plan.mjs` | The SHA binds review evidence and the edit plan. A local Git object is unnecessary. |
| `src/ama/closure-resume.mjs` | The SHA is validated and recorded with the resume evidence. A local Git object is unnecessary. |
| `src/ama/hammer-terminal-audit.mjs`, `src/finalization/hammer-queue-handoff.mjs` | The SHA keys audit evidence or binds handoff evidence. A local Git object is unnecessary. |
| `bin/hammer-review-handoff.mjs` | The author-line comparison uses the reviewed commit. If Git cannot compare the heads, the handoff queues review with comparison evidence marked unavailable. |
| `bin/ama-check.mjs` | Terminal-review and withdrawal currency proofs can use the pin in local ancestry and patch checks. Missing objects cannot prove ancestry or replay, so the local proof is unavailable. |
| `bin/hammer-head-context.mjs` | The audit-range helper already fetches missing commit objects when it needs local rebase coverage. A permanent fetch refusal leaves that proof unavailable. |

## Verification

Before the fix, `npm test -- test/hammer-reviewed-head-fetch.test.mjs`
reproduced `git merge-base` failing with `Not a valid commit name` in a
closer clone made after the feature branch was force-pushed. The same bare
origin served the reviewed SHA when fetched explicitly in the fixture.

After the fix, all four cases in that suite passed. `npm run lint` reported
zero errors, `npm run typecheck:contracts` passed, and
`bash demo/research-finding-walkthrough.sh` produced three byte-stable
transcript deliveries.
