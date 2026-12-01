# Refresh state-machine declarations for producers changed by the PR

## Summary

Remediation can refresh an existing `state-machines.json` when the base
declaration names an in-scope producer that remains changed in the PR diff.
This admission covers the whole declaration, including lifecycle fields and
source fingerprints. It can also cover the existing paired index
`docs/architecture/STATE-MACHINES.md`. An owner document named by
`documentationPath` needs independent scope. Invalid candidate JSON prevents
companion admission. Invalid base JSON supplies no producer evidence. A Git
blob read failure leaves scope unproven. The remediation and Hammer prompts
name the paired index and explain when the publisher allows this refresh.
Hammer includes the guidance in its existing scope paragraph to stay within
the rendered operating core's 150-line limit.

## Interface changes

The existing `remediation-scope-companions` diagnostic reports the matched
producer as `evidencePath` for the `state-machine-declaration` admission.

## Verification

- `npm test -- test/workflow-push-drift-recovery.test.mjs test/prompt-stage.test.mjs`
  covers producer matching, refusals, the paired index, and both prompts.
- `npm test -- test/ama-hammer-merge-protocol-prompt.test.mjs` checks the
  rendered operating core and appendix routing.
- `npm run lint` passed with zero errors, `npm run typecheck:contracts` passed,
  and `bash demo/research-finding-walkthrough.sh` produced three byte-stable
  deliveries.
