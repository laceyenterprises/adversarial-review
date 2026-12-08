# CAPREHEADOWN-02

## Summary

Cap-rehead never dispatched for agent-os#12262 because the shared ownership probe
(`probeOrphanOwnership`) treated a failed branch-scoped workspace read as uncertain custody.

## Cause

Run against the live producer, `readWorkerObservation({observation: 'workspaces', repo, branch})`
returns 100 rows per page with `complete:false` and takes 2–12 s per page. Under the probe's
default 5 s budget it hits the **timeout** branch (`timedOut:true`, detail
`transient dispatch lookup failure`), which `dispatch-read-client` folds into
`dispatch-read-unavailable`. Given a longer budget a later page fails outright
(`dispatch lookup failed`). The scope-unproven and aborted branches were not the cause.

## Behaviour

- The session ledger (dispatch records, closer lease, launch requests with retry chains) is the
  ownership authority. The workspace read only adds launch IDs from retained workspaces to that
  check; a failed, timed-out or partial read now adds no owner and no uncertainty.
- A live LRQ, fresh closer heartbeat or pending lease still holds custody before that read.
- `ama.cap_rehead.skipped` for uncertain custody gains `readDetail`, the fixed `detail` from the
  failed ledger read (no producer text).

## Verification

`npm test -- test/cap-rehead.test.mjs test/workspace-observation-pagination.test.mjs`
