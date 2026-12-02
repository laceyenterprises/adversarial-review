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
