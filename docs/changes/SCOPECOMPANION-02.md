# Refresh state-machine declarations for producers changed by the PR

## Summary

Remediation can refresh an existing `state-machines.json` when the candidate
declaration names a producer in the PR diff that already has scope. The paired
state-machine index can follow the declaration. Unreadable or invalid JSON
provides no companion evidence. The remediation and Hammer prompts explain
when the publisher allows this refresh.

## Interface changes

The existing `remediation-scope-companions` diagnostic reports the matched
producer as `evidencePath` for the `state-machine-declaration` admission.

## Verification

- `npm test -- test/workflow-push-drift-recovery.test.mjs test/prompt-stage.test.mjs`
  covers producer matching, refusals, the paired index, and both prompts.
- `npm run lint` passed with zero errors, `npm run typecheck:contracts` passed,
  and `bash demo/research-finding-walkthrough.sh` produced three byte-stable
  deliveries.
