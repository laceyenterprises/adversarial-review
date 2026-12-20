## Summary

HQ rejected the colon in cap-rehead keys before creating a launch. Dot-separated keys allow recovery on the next eligible tick.

The migration relies on Agent OS HQ's `cwp_dispatch.dispatch_idempotency._validate_idempotency_key` at revision `78f7497e08b69238076452b0ffde06bc6e73ff1e`. The validator rejects `cap-rehead:` before launch admission. Its colon exception applies to decision replies only. This evidence covers that validator revision. An older deployment that accepted colon keys could have an existing launch, so recovery still checks PR ownership before submitting.

## Interface changes

CAPREHEADOWN-03's ceiling of three same-head replays still applies. This change supersedes its exhaustion handling for unresolved, unversioned rows. On their next eligible submission, those rows start one bounded series under the corrected key without another head reservation. Inconclusive submissions back off for one, two and four minutes before the three replays. Exhaustion retains ordinary escalation.

Refusals report the process exit code and redacted stderr. `detail: no-acknowledgement` with `exitCode: 0` means HQ exited successfully and its receipt lacked a launch ID. `detail: transport-failure` with `exitCode: 0` means HQ exited successfully with empty output or output that could not be parsed as a dispatch receipt.

## Verification

The deployed HQ validator under the watcher plist environment rejected both archived keys and accepted their corrected forms. Offline cap-rehead fixtures cover redaction, backoff, migration, exhaustion and terminal refusal.
