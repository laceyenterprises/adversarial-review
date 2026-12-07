# DAEMONMERGEWAKE-02

## Summary

Discovery passes a fresh clean daemon decision back to posted review. A busy
finalization lane retries without spending retry credit. Posted review checks
aged contention through the ownership watchdog, which can emit one missing
transition page per head and transition. Discovery can page an overdue stored
daemon decision even when its review row has left `posted`.

## Interface changes

None.

## Verification

The daemon lane and closure recovery fixtures cover same-head retry, discovery
handoff with a recorded wake, real gate refusals, and deduplicated pages for
overdue daemon decisions. The state and smoke page records deployment acceptance.
