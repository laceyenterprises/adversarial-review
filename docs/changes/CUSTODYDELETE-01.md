# CUSTODYDELETE-01 — Publish or stop after local validation

The closer validates committed remediation and conflict repairs before pushing.
A battery that times out or otherwise cannot conclude can hand validation to
GitHub when it observed no local failure. Publication uses the existing PR-head
lease. The closer waits on the resulting exact head and hands it to independent
review. Merge still requires green exact-head checks and the existing merge lease.

A failed battery records `validation-failed` against the live PR head. The
existing audit carries redacted failing test names and an output tail into the
next ordinary closer's prompt. That closer starts from the live head under the
existing retry pacing and remediation round budget.

Watcher startup releases old source holds with a `discard-remediation`
disposition and logs one audit event per release. Subsequent closure routing
uses the normal audit and dispatch records. The previous bundles remain archived
where they were written.

The watcher delegates the startup migration to its owner module. A confirmed
socket-path harness fault retains its classified status in the validation receipt.
