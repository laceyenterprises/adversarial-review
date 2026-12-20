# Closer stop classification

## Summary

Register the three terminal documentation-currency codes and the base-policy
and branch-protection codes as world stops. The [closer prompt](../../templates/hammer-prompt.md#L614)
requires in-scope documentation repair and hands outside-scope or unsafe
repairs back to the PR owner using `doc-currency-owed`. Appendix B2 treats
missing state and smoke updates as blocking contract drift. The
[merge mandate](../../templates/hammer-prompt.md#L1183) and
[eligibility predicate](../../src/ama/eligibility.mjs#L1058) require base
policy and branch protection to be satisfied before merge.

The five reported literal codes were absent from the fetched main tree,
including the prompt and registry. The audit CLI accepts a caller-supplied
reason and passes it through to `recordHammerEarlyFailure`. For unknown codes,
the audit records `originalReason` and the registry returns `infrastructure`.
HQ formats those fields as `<original> (unregistered) (infrastructure)`.

## Interface changes

Source publication reports `source-publication-rate-limit-lock-timeout`
as infrastructure when the GitHub budget lock reports a typed timeout. The
metering bridge preserves the timeout code across the subprocess boundary. A
confirmed source move takes precedence. A timeout recording the mutation
response retains the closer-classified `source-publication-refused` and
uncertain custody if readback cannot confirm a move. The commit may already
have landed. A verification lock timeout after GitHub returns the created
commit OID also reports `source-publication-refused` and retains the observed
OID with uncertain custody. The transport retries typed `admit` and `wait`
lock timeouts within its existing bounds. It skips retry for `record`
timeouts to avoid replaying a mutation. The publication failure classifier
preserves an explicit `source-publication-refused` outcome when the error also
carries a typed lock timeout.

## Verification

`node --test test/hammer-api-publish.test.mjs test/mrq-02-unregistered-stop-code.test.mjs`
passed all 22 cases. The rendered procedure fixture also exercises propagation
of the typed timeout through the shell publication stop. `npm run lint`
reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.

Remediation ran `npm test -- test/hamselferrors-01.test.mjs test/hammer-api-publish.test.mjs test/mrq-02-unregistered-stop-code.test.mjs`.
All 40 cases passed, including the six stop-origin pins and the real bridge
recording timeout after a successful mutation. The SMV graph and owner-document
contract checks, lint, contract typecheck and offline walkthrough also passed.

The Node 22 CI follow-up covered a replay test that assumed a silent battery
would always hit the absolute deadline. The test now accepts either the
absolute or no-progress timeout receipt and still checks cleanup, publication
of the replayed head, and exact-head review handoff.
