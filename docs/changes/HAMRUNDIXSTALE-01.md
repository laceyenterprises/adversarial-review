# Public Hammer terminal remediation

## Summary

Rundix PR #577 had a verified Hammer terminal audit on `39ad37b3`, with
`d6cf4c09` as its reviewed parent. The eligibility trace accepted the
terminal evidence and cleared the verdict reasons. `stale-review-head`
remained because the closer and its live merge gate both required the
dispatch review SHA to equal the live SHA.

The legacy closer can now finish an already-published public-hygiene head
when durable review records prove the budget is spent. It verifies private
PR-open ticket attribution, configured public Hammer Git attribution, the
authenticated audit and its reviewed-to-live range. The live merge gate
checks the same head pair and refreshes review and CI evidence. An exact-head
blocker, red check, foreign author, or mismatched range keeps the PR ineligible.

The #577 audit author was already recognized. The finding map stopped after
two addressed non-blocking entries. An unaddressed entry or a missing title
can stop that check, and the reported finding totals also differed.
The doc-currency trace established that the claimed and verified changed
files matched and the claimed docs appeared in the commit. It could still
fail if the audit prose omitted changed paths or failed to identify the docs
on its dedicated line. For `updated` claims in every repository, the verifier
now compares the claimed files with the exact commit diff and requires the
audit to list each updated doc. The prose no longer has to mirror the source
file list. The verifier reports the individual checks.

## Interface changes

The eligibility trace includes `headMatch.terminalAuthority` when the public
terminal audit authorizes the reviewed SHA and validated head pair. The
private ticket stays in private attribution records.

## Verification

Offline fixtures replay the #577 predicate, test the public publication
reader and cover the final live gate, including a head move and fresh review
proof.

`npm run lint`, `npm run typecheck:contracts` and the research finding
walkthrough passed. The 70 directly scoped files reported 2,809 passing cases
and three skips. `npm test -- --base origin/main` selected all 971 files because
the state and smoke declarations changed, and reached its local deadline.
