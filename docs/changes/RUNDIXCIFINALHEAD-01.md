# Start missing required CI at merge time

## Summary

The daemon, hammer and queue executor can dispatch a missing configured check
when they hold authority for an otherwise eligible merge head. They find the
unique workflow that accepts manual dispatch and declares the job's literal
reported name. A shared durable reservation limits starts per PR head and
context, including after a lease handoff or restart. The regular check poll
still requires a green result on the live head before merge. Once every
missing context on that head has a reservation, later daemon and queue polls
skip workflow-start preflight and continue ordinary CI observation. Hammer
retries temporary pre-dispatch holds within the existing CI wait deadline.

The daemon carries the live base SHA from its GitHub rollup into dispatch
preflight. A base advance leaves the start available for the next eligible
pass.

The existing zero-CI recovery leaves a head with a reported check such as
`leak-scan` open. A repository can switch a required workflow to merge-time
execution separately. This change adds no CI schedule.

## Interface changes

Configured required contexts can identify a dispatchable workflow by its
literal job name. The shared CI recovery store records the start or refusal.

## Verification

Offline fixtures cover the daemon, hammer and queue merge paths, workflow
matching, lease loss, restart and the separate zero-CI recovery.
`npm run lint`, `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed locally.
