# Hold repository writes when custody configuration is unavailable

## Summary

A cold process distinguishes an unknown custody list from a readable empty
list. An unavailable local list requires an exact-repository allow from the
Agent OS custody CLI before a guarded effect can proceed.

## Interface changes

The observed repository list or JSON `null` for unknown scope crosses the
close controller's validation-slot boundary. Review and merge admission defer
without using an attempt, and
remediation requeues without charging a round or rolling back its local work.
Publication policy rechecks double the delay from one minute to 30 minutes
and refresh the previous receipt using the existing retry fields. Rechecks
do not generate worker pass or round ledger entries.
A hammer transport error still goes through readback if custody blocks a retry
after a possible write. See the [closure runbook](../RUNBOOK-ama-closure.md#repository-custody)
for hold evidence and operator inspection.

## Verification

Offline fixtures exercise malformed cold-start config, missing explicit paths,
a config replacement or disappearance during slot admission, an implicit PR
create held before mutation, zero policy calls for empty scope, transport retry
after a potential mutation, controller holds before push or merge and
remediation round refunds. Publication and OSS-readiness fixtures verify
backoff and retained evidence, and the closer fixture verifies custody
admission before dispatch.
