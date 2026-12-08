# A clean repair whose check timed out under the close controller publishes after a confirmed drain

## Summary

A closer that resolved a rebase cleanly and then hit a mirror check's per-check
deadline under the close controller ended as `canonical-validation-deferred`
and published nothing, so exact-head CI never ran and the next closer repeated
the work. The validator now asks the controller to confirm the drain of that
timed-out check and keeps running, so it can record the result and apply the
existing shared policy.

## Cause

On `child-check-timeout` the bounded runner treated the stop like the whole
battery's budget: it asked the controller to end the round. The controller
sends `SIGTERM` to its whole process group, and the validator is a member of
that group (`Terminated: 15`, close result 143). The validator was ended before
it could record a drain, so its deferral kept `cleanup: controller-owned`,
which `publishable` refuses. The only re-evaluation left was the later
`--check-deferred` pass in `hammer-close.sh`, which needs a quiescent controller
record with completed lease cleanup. The offline fixtures stub that cleanup, so
they passed while a round stopped this way could stay deferred. Confirming the
drain in flight removes the dependency on that later pass for this stop.

## Interface changes

None for operators. No new knob, check, gate, guard or label.

- `src/ama/bounded-command.mjs`: `confirmDrainOnTimeout` also accepts a list
  of timeout outcomes. `true` keeps confirming all three, as the baseline replay
  does.
- `bin/hammer-validate.mjs`: a canonical battery passes
  `['child-check-timeout']`. Only that outcome is confirmed in flight; the
  absolute and no-progress budgets, and any external signal, still ask the
  controller to end the round.

A confirmed drain (the controller's census shows only the shell and the
validator after excess members of the check group are killed) lets the
validator record `cleanup: finished`. `unknownDefersToCi` with
`forPublication: true` then decides, unchanged. An unconfirmed drain, a local
failure, a dirty checkout or an external `SIGTERM` still leave the deferral
unpublishable.

## Verification

- `hammer-controller.test.mjs`: confirmed drain on a clean head (validator
  survives, `cleanup: finished`, `publishable: true`, no group cleanup
  requested); unconfirmed drain stays deferred; a prior local failure stays
  blocked; an external `SIGTERM` to the validator still ends the round with no
  publishable deferral. The mirror-deadline case of the canonical-stop test now
  expects the validator's own exit 1.
- `hamcontrollerscript-01.test.mjs`: the real child-check timeout now publishes
  and waits for exact-head CI in one controller round.
