## Summary

Remediation can update an existing regular file in a `generated/` directory
when it also changes an in-scope regular file in that directory. Both files
must be regular at the candidate head, and the companion must be regular at
the base. Executable outputs qualify.

The directory name is a trust assumption: repositories may keep hand-written
or executable files there, and this rule requires no generator manifest or
generated-content marker. Admission therefore deliberately extends to every
existing regular output in that exact directory when the evidence qualifies.
Both sibling and state-machine declaration evidence must change in the net
diff from the previous head to the candidate; editing and then restoring an
input does not qualify. Historical edits still undergo scope validation.

An admitted generated sibling may support an ancestor module's declaration,
which may then support the generated state index. Root declarations retain
their requirement for direct PR or finding evidence.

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
- Final-round regression coverage includes edit-then-restore sibling and
  declaration inputs, deleted outputs, candidate symlinks, a base symlink,
  root-level `generated/` outputs, and the sibling → ancestor declaration →
  state index admission chain.
- `npm test -- test/workflow-push-drift-recovery.test.mjs` passed all 65
  tests offline after installing the checkout's dependencies from cache.
  Lint (zero errors), contract typecheck, and the byte-equivalence demo
  also passed again in the final remediation round.
