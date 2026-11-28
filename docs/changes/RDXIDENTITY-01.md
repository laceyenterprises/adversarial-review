# RDXIDENTITY-01

## Summary

Public-hygiene remediation uses the configured class's bot identity for the
workspace and worker process. Managed Git publication verifies author and
committer for every outgoing commit and refuses `public-identity-refused`
before push. The hammer uses a local, identity-checked Git path for these
repositories because GitHub selects commit attribution for API writes. Public
squash messages retain only configured bot `Co-authored-by` trailers. This
removes human coauthor trailers even if they were previously public. Managed
public rebases stamp the replaying class's bot as author and committer on
each rewritten commit, including replays of already-published human or other
bot commits. The outgoing identity policy applies to the newly written Git
objects and squash message. Previously published objects retain their
original attribution.

## Interface changes

Guarded remediation publication requires the repository slug with or without
an explicit branch. Public OSS-readiness publication reads the destination
branch from the push endpoint, verifies ancestry, and leases that exact head.
Public queue squash keeps the explicit sanitized body and uses ordinary live
queue reconciliation for moved heads and ambiguous write responses.

Public hammer conflict-only replay proves both bot identities, the reviewed
message and the ordered text patch. A failed local replay aborts its own
in-progress rebase and verifies the original checkout. An advertised base
move before mutation allows one recapture within the existing retry cap.
Public attribution refusals retain their detail, and custody publication
charges the existing bounded attempt budget for this deterministic refusal.

The OSS-readiness module owns destination resolution and guarded publication
alongside remediation apply and rollback. The follow-up orchestrator retains
job sequencing and recovery.

## Verification

`npm run lint` completed with zero errors. `npm run typecheck:contracts`,
`node scripts/validate-data-model-catalog.mjs`, and
`bash demo/research-finding-walkthrough.sh` passed. The SMV graph and
source-drift checks passed.
The remediation fixtures exercise the required repository slug, conflict proof
metadata, and registered hammer stop origin.
