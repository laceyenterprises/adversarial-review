# Guarded managed remediation publication

## Summary

Native PR-update launches submit the existing `origin HEAD:<branch-ref>`
command and exact launch lease to `git-safe`. The managed scope companion
checks the resolved candidate against the guarded publisher's inspected SHA
before the wrapper can hand off a pinned write to Git. Exact branch readback
is still required. Ref movement and stable authorization refusals produce
separate diagnostics and retain the candidate.

HQ's public-hygiene provisioner intentionally omits the managed `commit-msg`
trailer hook and preserves any foreign hook. The remediation prompt now
reflects that policy. The launch and produced attestation supply host-side
provenance. Existing source-preservation predicates still govern primary-line
reversals that require trailers.

## Interface changes

The guarded publisher checks `--publication-pin-contract` against the managed
companion's deployed entry point before submitting a native update. Both
pieces ship together. The Agent OS deployment must carry the matching
adversarial-review submodule revision and the managed PR-update adapter that
turns the validated candidate into an immutable Git refspec. Later CI repair
requiring a new lease needs a fresh owner-bound launch.
The [owner recovery procedure](../follow-up-runbook.md#alternate-owner-follow-up-git)
uses the recorded candidate, reviewed head and lease, and verifies branch and
PR head independently.

The final fix-all prompt gives the owner the published SHA, any retained
candidate and failed checks. The publisher accepts symlinked paths to the same
registered worktree and names invalid binding files in its coded refusal.
The manifest and launch must name the same nonempty repository. A transport
retry refusal now reads the exact branch ref. It distinguishes a stale lease
from an unproven publication, including when the remote already has the candidate.
The runbook gives the publication owner the reply format and recovery steps
for a CI repair that requires a fresh launch.
The publisher accepts positive PR numbers in numeric or decimal string form
when the request, manifest and launch agree. The v2 pin is scoped to the
worktree and launch lease and applies before the wrapper runs connected hooks.
The publisher clears any inherited `HQ_PUSH_PINNED_HEAD` before invoking
`git-safe`. The publisher and scope companion resolve the Git worktree root
when invoked from a subdirectory. An alternate-owner preflight authentication
refusal can refresh the installation credential and retry once.

## Verification

`npm test -- test/remlabel-publication.test.mjs` covers the raw-SHA command
refusal, permission refusal, local and remote ref movement, a stale Git lease,
failed readback and an older companion. The fixture uses a disposable bare
receiver, the real scope companion and a connected pre-push hook.
The matrix also covers the wrapper's local-head and invalid-plan refusals,
a preflight refusal with the lease still live, multiple push URLs, and
transport retry refusals with the candidate, a competing head, or the lease
on the receiver, plus a deleted destination with a matching ref suffix.
The disposable receiver also covers string PR numbers, mismatched or invalid
PR numbers, and a nested standalone scope check inside a connected hook.
It covers local head movement with an inherited pin marker and from a worktree
subdirectory, along with a routed preflight 401 retry and a permission refusal.
A separate offline run against the deployed `pin_pr_update` reproduced the
raw-SHA refusal, refused a changed local candidate and published the exact
leased candidate to a local receiver. Lint reported zero errors, and contract
typecheck and the byte-equivalence walkthrough passed.
