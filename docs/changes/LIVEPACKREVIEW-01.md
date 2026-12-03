# LIVEPACKREVIEW-01

## Summary

The exact-head reviewer receives observed build pack and DAG ticket states. A
live pack edit is blocking under this rule only when it changes a running or
pending ticket's acceptance criteria, scope or dependencies. Changelog entries,
contract corrections supported by merged code, and edits to finished tickets use
normal review and merge eligibility.

## Interface changes

Removed the operator waiver label, synthetic cross-edit findings, gate-stamp
exemption, live-pack merge preflight and operator-edit proof. The generated-path
helper now leaves build pack findings in ordinary remediation. Stored compact
review findings and deferral evidence remain readable for historical accounting.

## Verification

The live-pack fixtures exercise the normal prompt assembly, ticket state
projection, unknown observations, and the merge eligibility and review events
for simulated clean and blocking reviewer output. They require no network or
Agent OS host.

`npm run lint` completed with zero errors. The PR's managed validation receipt
records the result for the committed head.
