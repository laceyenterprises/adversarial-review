# Independent review of hammer changes

## Summary

Every new hammer head goes to independent exact-head review. The review uses
an ordinary Git comparison to identify removed or rewritten lines from the
prior reviewed PR and considers those lines alongside the existing findings.
It reports an unintended loss of behavior as a blocking finding. A clean
result resumes closure with required CI and the merge lease on that head.

## Interface changes

The machine primary-change predicate, reversal authorization, preservation
proofs, history and refusal writers, and primary-change repair dispatch are
retired. Legacy refusal records enter the existing bounded closer retry path.
The CI-cost predicate reads live cost evidence independently of source review.
The hammer edit planner continues to validate authoritative review identity and
plan shape. Existing GitHub permissions and source publication fences apply.

An unavailable public identity lookup defers conflict repair. Explicit
attribution refusals still stop it. Once a rebase publishes a new head, the
review handoff owns the continuation. A transient handoff failure can retry
without creating a terminal no-merge audit for the published SHA.

Only active hammer review handoffs affect watcher admission. Historical
receipts retain idempotency. A failed same-head review must still respect the
attempt ceiling. The daemon passes the verified review SHA through its live
merge eligibility gate, including when the gate snapshot supplied the SHA.

Hammer edit publication discloses scope admissions without carrying the prior
verdict to the new head. The eligibility trace reports the reviewed and live
SHAs. Legacy preservation stops with executed CI failures use bounded
redrive, while active input-change holds retain their refusal evidence.

## Verification

The focused offline fixtures cover the reviewed-head comparison across edits
and rebases, the review prompt, the exact-head merge predicate and legacy
refusal recovery. No live PR was edited to exercise the change.
