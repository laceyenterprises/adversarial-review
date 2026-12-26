# Draft PRs and the reviews-stalled page

## Summary

Exclude draft PRs from the freshness pager's first-pass count and oldest wait.
The watcher records draft evidence from discovery and live rechecks. A PR can
rejoin the first-pass population on the tick that observes it is ready.

## Interface changes

None. The existing alert threshold, wording, and payload fields still apply to
PRs awaiting review.

## Verification

On the main baseline, the draft-only fixture in
`test/review-freshness-wiring.test.mjs` emitted a stall page with a count of one.
The regression fixtures cover the legacy draft marker, a persisted draft flag,
a ready PR paging on the next tick, and a live draft recheck during discovery.

`npm run lint` reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
