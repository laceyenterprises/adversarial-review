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
as infrastructure when the GitHub budget lock times out. A confirmed source
move takes precedence. Generic `source-publication-refused` retains its
closer classification.

## Verification

`node --test test/hammer-api-publish.test.mjs test/mrq-02-unregistered-stop-code.test.mjs`
passed all 22 cases. The rendered procedure fixture also exercises propagation
of the typed timeout through the shell publication stop. `npm run lint`
reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
