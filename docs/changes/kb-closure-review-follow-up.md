# KB closure follow-up to PR #2248

## Summary

Cap re-head identifies a permanent source-attribution hold as requiring operator
action and reports its detail. The closure guard requires the candidate's check
snapshot to identify its own head before invoking the empty-CI proof. The fixture
confirms that a fallback revision alone does not invoke the helper. Cap re-head, closer,
and safety-stop repair pass their cancellation signal to the GitHub attribution
read.

The offline regressions cover the hold and transient paths, cancellation before
reservation, and proof admission when the candidate head is missing. Committer
audit tests assert the immutable comparison and GitHub CLI projection and reject
a mismatched PR head, duplicate commits, and a whitespace-only author. The
owner-token test mock is scoped to its fixture.

## Interface changes

Cap re-head reports `needsOperator` and `detail` for an unresolved KB route. The
shared KB attribution reader accepts an optional `signal`.

## Verification

The offline `npm test` run across `kb-closure`, `kb-closure-integration`,
`kb-closer-dispatch`, `cap-rehead`, `closure-recovery-exec`, and
`safety-stop-repair` passed all 171 tests.
