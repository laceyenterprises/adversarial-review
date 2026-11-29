# RDXIDENTITY-01

## Summary

Public-hygiene remediation uses the configured class's bot identity for the
workspace and worker process. Managed Git publication verifies author and
committer for every outgoing commit and refuses `public-identity-refused`
before push. The hammer uses a local, identity-checked Git path for these
repositories because GitHub selects commit attribution for API writes. Public
squash messages retain only configured bot `Co-authored-by` trailers. This
removes human coauthor trailers even if they were previously public. Closed
fenced examples retain their contents, but disallowed `Co-authored-by` lines
use an em dash in place of the colon so they cannot remain literal trailers
in a plain-text squash message. Allowlisted bot lines remain intact.
Managed public rebases stamp the replaying class's bot as author and committer on
each rewritten commit, including replays of already-published human or other
bot commits. The outgoing identity policy applies to the newly written Git
objects and squash message. Previously published objects retain their
original attribution.

Conflict repair resolves its public identity helper under the configured
Hammer root. The remediation workspace setup forwards its supplied
environment through identity resolution and workspace configuration.
The workspace setup uses the supplied public config reader to resolve the
bot identity and passes the caller's environment to every Git config command.

## Interface changes

Guarded remediation publication requires the repository slug with or without
an explicit branch. Public OSS-readiness publication reads the destination
branch from the push endpoint, verifies ancestry, and leases that exact head.
An unreadable destination or Git transport failure retains its own diagnostic.
Auth recovery fetches the exact live PR base before checking outgoing identities.
Public queue squash keeps the explicit sanitized body and verifies the decided
head when an already-merged response or malformed receipt needs readback.

Public hammer conflict-only replay proves both bot identities, the reviewed
message and the ordered text patch. A failed local replay aborts its own
in-progress rebase and verifies the original checkout. An advertised base
move before mutation allows one recapture within the existing retry cap.
Public conflict repair keeps empty picks so its author-reset command always
amends the intended commit. Unavailable configuration is inconclusive. Public
attribution refusals are counted and retain their detail. Unavailable Git
identity reads stop publication and preserve the retry budget. On a failed
local rebase push, a readback of the proved candidate settles ownership. A
readback of the original tip restores the checkout for a bounded retry.

## Deployment order

Deploy the Agent OS merge-agent adapter from companion PR `agent-os#11823`
before enabling public-hygiene hammer publication. It exports the configured
bot author and committer before the hammer creates ordinary commits. Ensure
the runtime has the public bot identity configured for the launching class.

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
