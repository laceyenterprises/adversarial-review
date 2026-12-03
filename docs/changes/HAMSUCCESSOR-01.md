# Hammer no-merge recovery

## Summary

Hammer parks a PR when its failing mirror checks reproduce on the exact target
branch commit. Closure retries after a fresh branch-ref read proves movement.
Parked probes are spaced five minutes apart. The 25-hour escalation clock
survives repeat stops on the same head. Closure reuses the release receipt
and credits up to two matching target-branch wait charges per head.
Custody redrive parks the live head with its retained source intact.
PR-specific validation and conflict failures can return to ordinary
worker admission, with cap escalation when repair custody is absent. Repair
reservations admit one fresh worker per head after two counted epochs, up to
two cap successors across the PR. Publishing preserves the PR-wide spend.
A failure without publication is reported on the terminal reconciliation pass.

## Interface changes

The hammer audit records `waiting-on-main` and `baselineFailureBase`. Repair
reservations can record `capSuccessor` and `ownerFailure`. Agent OS sweep
admission for native rescue decisions is tracked in HAMSUCCESSOR-02.
Agent OS callers should stop reading `notificationQueued` and
`notificationWarning` from repair CLI JSON. The watcher owns repair-cap
delivery through the alert outbox.

## Verification

Offline fixtures exercise base replay, watcher release and closer single-flight,
repair cap reservation across published heads, and failure-specific paging.
