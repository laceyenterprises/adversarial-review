# Review lane diagnosis and recovery

## Summary

Stuck-review diagnosis includes overdue `pending-upstream` rows. Affected
credential routes stay visible as `recovering` pending a verified post through
the ordinary review path.

## Interface changes

`diagnose-stuck-rereview --json` adds `reviewerRouteRecoveries` and shows
`pending-upstream` candidates in `rows`. The text report shows the same route
and row states. The existing `--apply` watchdog re-arms eligible queued
rereviews and leaves upstream holds for the normal retry path.

## Verification

The focused diagnostic, cascade, and quota-settlement fixtures passed all
151 cases. They exercise retry windows, exact-head post evidence, and
isolation between credential routes.

```sh
npm test -- test/diagnose-stuck-rereview.test.mjs test/watcher-cascade-resilience.test.mjs test/reviewer-spawn-settle-quota.test.mjs
```
