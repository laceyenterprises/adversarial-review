# Scope follow-up credential handoff to the selected job

## Summary

Six follow-up ticks from 19:24 to 19:38 UTC skipped consume on December 2.
The first four skips named Claude and Codex. The last two named Codex alone.
The affected Gemini findings belonged to home-owner repositories. Those jobs
use the service identity for daemon reads, with worker authority supplied by
HQ for HQ dispatch. A local worker uses the service credential or the
repository-scoped push route. An alternate-owner read uses the finding's
recorded reviewer role. Outcome comment delivery resolves its own bot.

The incident log recorded a required lifetime of 1,320,000 ms and a Codex
shortfall of 21,842 ms. Follow-up passed this fixed floor as both the nominal
and load-adjusted value. The deployed
reviewer refresh used ordinary cache-eligible requests. Its `force` argument
only bypassed the local schedule and did not reach the adapter. The tick log
contains no proof of a forced broker response. The synthetic fixture covers a
forced request that still returns the cached short token. The deployed adapter
envelope carries verified App and installation IDs but omits the cache flag.

## Interface changes

Consume keeps looking for eligible PRs when a reviewer role is short. A job
whose required route cannot prove sufficient lifetime retains pending custody
and its round budget. The 22-minute default and its existing override apply to
broker-backed handoffs. A short role renews on its bounded cadence and reports
expiry and cache evidence without credential material.

Final comment-only remediation aligns service refresh with both inherited
GitHub token variables and the current handoff floor, including a clock seeded
without a floor. Unknown expiry uses the 60-second retry interval. The local
runtime refuses unsafe handoffs before model credential preparation and
rechecks after preparation. Consume still owns workspace preparation. The
alternate-owner publication resolver already bypasses the adapter cache.
For a local handoff, a valid push token at or below the floor triggers one
forced broker renewal. If the renewed token still falls short, the job returns
to pending without charging a round. The offline publication fixture checks
both outcomes and verifies the broker receives exactly one forced request.

## Verification

- `npm test -- test/follow-up-daemon-maintenance-state.test.mjs test/follow-up-remediation.local-mode.test.mjs test/remediation-owner-auth.test.mjs test/reviewer-broker-refresh.test.mjs`
  covers mixed ready and short jobs, role and owner
  selection, the exact-floor refusal, cached force responses, and the retry
  boundary.
- `npm run lint`, `npm run typecheck:contracts`, and
  `bash demo/research-finding-walkthrough.sh` passed. The demo produced three
  byte-stable transcript deliveries.
- Regression coverage adds divergent service variables, raised floors,
  unknown-expiry retry boundaries, runtime holds with budget-neutral pending
  settlement, and expiry during model auth. Repository searches check the
  removed daemon helper names and broker-refresh fixture exports; the watcher
  claim-loop suite exercises the remaining broker stub.
- The four focused suites above passed all 140 tests after final remediation.
  Cold broker failures retain bounded retry without establishing handoff proof.
  Lint passed with zero errors; the follow-up state projection is unchanged.
