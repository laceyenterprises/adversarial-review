# Defer advisories after exact-head review

## Summary

`code-pr` and `research-finding` can merge an exact-head Comment-only or
Approved review with zero blocking findings and green required CI. The daemon
queues advisory findings in the existing FINDINGS backlog before merge. The
follow-up queue releases advisory-only jobs before starting a remediation
round. `code-pr-security` continues to remediate advisories.

## Interface changes

The two domain policies set `strictNonBlockingRemediation` to `false`. The
strict-mode approval and terminal-evidence rules still apply. The `code-pr`
clone references resolve relative to the service user's home.

## Verification

The watcher daemon fixture checks the backlog at the merge command. The
follow-up claim fixtures verify zero rounds for the deferring domains and
admission for the security domain.
