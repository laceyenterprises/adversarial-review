## Summary

Remediation can update an existing regular file in a `generated/` directory
when it also changes an in-scope regular file in that directory. Both files
must be regular at the candidate head, and the companion must be regular at
the base. Executable outputs qualify.

## Interface changes

The `remediation-scope-companions` diagnostic records a `generated-sibling`
admission with the changed in-scope sibling as `evidencePath`.

## Verification

- `node --test --test-name-pattern 'generated sibling scope|remediation scope:' test/workflow-push-drift-recovery.test.mjs`
  passed the generated sibling and state-machine companion cases.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable deliveries.
- The branch rebased cleanly after the state-machine companion change in PR #2136 landed.
