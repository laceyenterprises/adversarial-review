# SCOPECOMPANION-01 — Admit paired state-machine declarations

## Summary

Remediation can update an existing `state-machines.json` when it changes an
in-scope path under the declaration's directory. A root declaration covers the
whole repository. The declaration must be a regular file at the base and
candidate, and it can support the existing generated state-machine index.
Root declarations require a changed original-PR or reviewer-named path;
self-admitted change fragments and generated indexes cannot supply that
evidence. Module declarations retain support from paired fragments within
their directory. Regular companions accept Git file modes `100644` and
`100755`, using the same check for declarations, fragments and generated indexes.
Unrelated changes still produce `remediation-scope-exceeded`.

[Incident report](../postmortems/SEV2-remediation-scope-refused-state-machine-declarations-2026-12-01.md)

## Interface changes

Successful scope validation writes a `remediation-scope-companions` diagnostic
to stderr that lists each admitted companion and its evidence path.

## Verification

- `npm test -- test/workflow-push-drift-recovery.test.mjs` passed 45 tests,
  including all 11 new synthetic Git cases.
- `npm test -- test/remlabel-publication.test.mjs test/hammer-api-publish-cli.test.mjs`
  passed both publication suites.
- `npm run lint` passed with zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
- Final comment remediation: the three targeted suites above passed together
  (160 tests), including root fragment/index refusals, executable companions,
  reviewer-named evidence and previous-head generated evidence. Lint passed
  with zero errors; contract typechecking, the offline demo and
  `git diff --check` passed. The targeted run completed within a 600-second
  bound after an initial 180-second run timed out.
