## Summary

Hammer refuses plans that defer required canonical documentation work.
Recovery observes repair custody against the current head and skips Hammer
preflight while the repair owns the PR. Antigravity model substitution uses
the allowlisted pin for child validation and the offered display name for
vendor execution.

## Interface changes

Reviewer substitution evidence records `allowedModel` alongside the model
offered by the vendor. The configured model allowlist, merge predicates and
recovery budgets are unchanged.

## Verification

The Phase 0 fixtures exercised all four paths against main. A single plan
submission deferred required docs. One moved-head poll and one unknown-head
poll each reconciled on the discovery head. The watchdog entered preflight
on the first eligible wake despite the pending epoch, and the existing
refund fixture exercised repeated refusals across five wakes. One substitute
retry reached the child but failed the registry allowlist before invoking
Antigravity. These are fixture counts. Production frequency was not measured.

Offline regressions cover the correction, moved and unknown current heads,
the existing repair observation interval, and registry validation before
selecting a vendor alias. PR #2366 changes reviewer admission and GitHub
mutation custody. This repair changes the earlier overdue recovery path.

The seven scoped test files passed all 131 cases. Lint reported zero errors,
`npm run typecheck:contracts` passed, and
`bash demo/research-finding-walkthrough.sh` produced three byte-stable
deliveries.
