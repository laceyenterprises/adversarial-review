# Watcher startup reattachment credentials

The watcher now awaits its service-token refresh before reconciling in-flight
reviews on startup. Previously the null-PGID recovery path called
`octokit.rest.pulls.get` before the first Node refresh could register the
watcher's `merge-agent` role. The owner selector could derive the PR repository
but could not infer a role from the shell seed, so it returned
`github-owner-token-unavailable` before calling the broker or GitHub.

The deployed log shows the head-probe failure during startup, followed by a
successful `merge-agent` service refresh and a successful listing of the
second organization. The startup failure was a local role-provenance refusal.
Repository-scoped mints continue through the same GitHub adapter validation.
The existing recovery rules still park a claim with its lease when the
repository-scoped route is refused.

## Summary

Final remediation checks startup role provenance after refresh failure or an
unexpected exception. Cross-owner claims without provenance stay `reviewing`
without spending attempts or clearing leases; same-owner reconciliation proceeds.
Periodic reattachment uses the same provenance requirement while the existing
refresh retry cadence owns recovery. A claim already confirmed merged stays
eligible for periodic cleanup.

## Interface changes

`reconcileOrphanedReviewing` accepts optional database, root, environment, logger,
refresh and reconciliation dependencies for offline behavioral coverage. Its
production caller continues to pass only Octokit. No stored fields, lifecycle
values, merge gates or smoke commands change.

## Verification

Offline startup fixtures exercise the real refresh helper with its default
repository and force settings, shell-seed registration before GitHub probes,
broker failure and scheduled skip, subsequent successful recovery, unexpected
exceptions, same-owner progress and broker-disabled behavior.

- `npm test -- test/watcher-reattach.test.mjs test/reviewer-orphan-dead-reviewer-fast-path.test.mjs test/reviewer-broker-refresh.test.mjs`: 168 passed.
- `npm test -- test/watcher-claim-loop.test.mjs`: 214 passed with a 900-second bound after the initial 180-second attempt timed out.
- `npm run lint`: passed, zero errors (existing warnings remain).
- `npm run typecheck:contracts`: passed.
- `bash demo/research-finding-walkthrough.sh`: passed, byte-equivalent transcript.
- `git diff --check`: passed.
