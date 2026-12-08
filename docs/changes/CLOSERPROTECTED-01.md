# CLOSERPROTECTED-01

## Summary

A PR's own diff changes a CI manifest; a test outside the diff under a protected
path (`scripts/`) pins the old commands, so a required check goes red. The closer
cannot repair it (`REMEDIATION_PROTECTED_PATHS` refuses a protected path outside
the PR diff, correctly) and ended with `required-checks-failed`. That code was
unregistered, so the terminal audit recorded an `unregistered-stop-code`
infrastructure deferral with a same-head `redrive` continuation, and the watcher
launched another closer on the same head, forever. The PR's builder, the one actor
allowed to change that file in its own change set, was never asked.

Both codes a protected-path-only repair can end on are now registered `world`
stops and route to the builder.

## Reproduction (before the change)

`test/closerprotected-01.test.mjs` drives a synthetic closer stop through
`recordHammerEarlyFailure`, the closer outcome classifiers and a real
`maybeDispatchAmaClosureFor` pass. On current main the audit row is
`reason=unregistered-stop-code`, `stopOrigin=infrastructure`, `outcome=deferred`,
`continuation.kind=redrive`; `readHammerStopForHead` returns no stop, and the
closure pass selects `R09-ci-red` / hammer and launches a closer on the same head.

## Interface changes

- `src/ama/hammer-stop-origin.mjs`: `required-checks-failed` and
  `remediation-protected-paths` are registered `world` (`BUILDER_OWNED_STOP_CODES`).
  `test/fixtures/hammer-stop-origins.json` pins them.
- `src/ama/hammer-stop-hold.mjs`: both codes join the deterministic refusals, so the
  hold lasts until an input (head, checks, review) changes. No same-head re-drive.
- `src/ama/builder-owned-stop.mjs` (new): bounds and sanitizes the closer's account
  and builds the notice. Long check names and paths retain ordinary separators.
  Credential patterns are redacted in text, and unsafe or credential-shaped
  protected paths are dropped. Red checks alone do not imply a protected-path repair.
- `src/ama/hammer-terminal-audit.mjs`, `bin/hammer-terminal-audit.mjs`: the attempt
  records `next` and optional `missingEvidence`; the third CLI argument is now
  "details JSON" (companion wait for the companion stop, builder details for these
  codes). Either builder-owned code can append details after an earlier
  builder-owned attempt without evidence from the same launch and head. Without
  details the helper prints a stderr hint.

## Route chosen: the existing builder-update route

The route is `automated-recovery` -> `safety-stop-repair` (`dispatchSafetyStopRepair`),
the scoped PR update the closure pass already uses for a deterministic refusal that
records a repair: `hq dispatch --pr <n>` with `--task-kind coding`,
`--required-outcome push`, one attempt, fast-forward only, no merge or label
authority. A refusal with `repairable: true` (a non-empty `next`) on `R05-structural`
reaches it, so it is reachable from the closer stop path and no second dispatcher or
operator-only fallback was needed. Its brief carries the failing check, the
protected path(s) and the closer's summary. Not used: `enqueueFinalFixAll` (no
callers since REVIEWCONVERGE-01) and the reviewer's CI-regression admission (it runs
only on a re-review pass, which a held same-head stop never schedules).

## Unchanged

`REMEDIATION_PROTECTED_PATHS`, the protected prefix list, scope admissions, strict
mode, every merge-path check, retry caps and `required-checks-pending`. No knob,
config key, check, gate, guard, label or workflow is added. Unrelated unregistered
codes still become the retried `unregistered-stop-code` infrastructure deferral.

## Verification

See the PR body for commands and observed results.
