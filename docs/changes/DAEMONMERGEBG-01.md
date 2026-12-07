# Background daemon clean merges

## Summary

Posted review yields to the shared PR@head queue for daemon clean merges. Queued
and running jobs wait without charging automated recovery. Discovery can recover
an overdue head after the daemon job settles, including when the route changed.
Background rejections reach posted-review error and no-progress accounting. A
load-scaled 120-second execution deadline signals cancellation and surfaces the
existing closure timeout while the concrete attempt retains the execution slot.
The queue retains confirmed merges that finish during cancellation. Non-queue
callers use the existing soft operation deadline. A pass that chooses another
route discards the daemon receipt. A pass that still selects the daemon after
lease contention submits the retry immediately to refresh the FIFO reservation.

## Interface changes

Queue `submit`, `get`, and `takeSettled` accept `kind`, defaulting to `hammer`.
Each kind retains its own result for the same head. Submission reports an active
kind mismatch without receiving that entry. `submit` supports a deadline error
factory for attempts that need cancellation. `hasBackgroundDaemonMerge` reports
queued, running, or timed-out daemon work that has yet to settle for discovery.

## Verification

The focused posted-review and discovery suites cover slow and duplicate passes,
moved heads, independent receipts, rejected work, deadline cancellation and
late merge success, route changes, inline caller deadlines, FIFO waiter refresh,
and discovery deferral until execution settles.
