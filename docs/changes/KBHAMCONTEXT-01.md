# Hammer context for repositories without CI

## Summary

The hammer context snapshot uses the configured no-CI repository list to skip
current-head check and branch protection reads. An empty check response already
returned immediately. A branch protection 404 contradicted by a successful branch
read could consume the context deadline in the closure-gate backoff loop.

## Interface changes

The snapshot reports `checksNotApplicable: true` and empty `checks` and
`requiredChecks` arrays for an explicitly configured no-CI repository. Below the
configured overload threshold, the helper reports `context-timeout` with the
step budget and retry count. Load is compared before rounding the alarm duration.
If context timeout sizing throws, the helper uses the nominal alarm.

## Verification

The offline context fixtures reproduced 120 seconds of virtual backoff on the
baseline and confirm zero backoff after the change. The green CI fixture retains
its required contexts and current-head rollup. Helper fixtures exercise timeout
reporting below the configured threshold and overload deferral above it.
