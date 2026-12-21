# External contributions in the review watcher

## Summary

Opted-in repositories identify outside pull requests by author before fleet
review admission. The watcher labels and welcomes those contributions.
Maintainers can request a comment-only review by applying `agent-review`.
Closure paths refuse external PRs even when earlier fleet records exist.

## Interface changes

`config.json` accepts an optional `externalContributions` map. See the
[configuration guide](../configuration.md#external-contributions-in-the-review-watcher)
for the labels and opt-in. External and advisory decisions are stored as
[routing receipts](../data-model/external-contribution-routes.md).

## Verification

Offline fixtures exercise discovery, title edits, restart deduplication,
maintainer permission, exact-head event binding, advisory request caps and
shared merge eligibility refusal. The remediation fixtures also exercise
unverified author recovery without intake effects, the fast-merge pending
disposition, reviewer refill holds, advisory probe pacing and quota deferral.
The CI repair keeps advisory discovery setup in the external-contributions module
and updates the offline watcher, hammer and registry fixtures for the new entry
points.

The review repair avoids repeated receipt inserts, leaves an intake label
removed by a maintainer off, and gives closure a named configuration deferral.
External advisory comments cannot select fleet governing documents. Failed
launches retain their reservation and use the same delivery key for a
best-effort failure notice.
