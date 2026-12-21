# SEV3 report — stale CI mirror manifest pin after a closer rebase

## Summary

On 2026-12-21, rundix #586 changed `scripts/ci-mirror/checks.json` on
main at 06:06 UTC. Two closer checkouts retained their provisioning pins after
rebasing onto the updated base.

| PR | Closer launch | Provisioned SHA-256 prefix | Rebased SHA-256 prefix |
| --- | --- | --- | --- |
| rundix #572 | `lrq_2a139cfc` | `e68dfa7f` | `b4900d13` |
| rundix #588 | `lrq_f6b881a8` | `912105e7` | `b4900d13` |

Both reflogs show the rebase. Both transcripts report `foreign CI mirror
runner/manifest binding changed; reinstall reviewed release`. Canonical
validation deferred with `canonical-mirror-environment-unavailable`, and the
closers published heads without a local test verdict. The pre-push hook
already refreshed the declaration before resolving the binding.

The closer for rundix #543 (`lrq_f6109808`) reported the same symptom. Its
evidence was not inspected. Rundix #585 lacked #586, ran with an older Go
toolchain, and stopped at `validation-failed` for a separate reason.

## Interface changes

Canonical hammer validation uses the completed local rebase receipt for the
exact candidate head. When that head and the captured PR base carry identical
manifest bytes, validation calls `refresh-declared-manifest` before strict
resolution. The helper verifies the working declaration against the committed
file and validates every other pin before writing the binding. A PR-side
manifest edit or a checkout without a matching rebase receipt takes the
existing strict resolution path. The mirror validates the repaired head under
its new declaration.

## Verification

Before the fix, a disposable Git fixture provisioned a binding at commit A,
advanced the base manifest, and rebased a candidate onto it. The installed
Agent OS binding helper, with local Git substituted for its owner-side Git
adapter, reproduced the exact refusal. The existing `refresh-declared-manifest`
action restored strict resolution.

`npm test -- test/hamforeignmirror-01.test.mjs` passed all 22 offline tests.
Coverage includes a passing base-only refresh, a PR-side manifest edit, a
changed runner, and a head without a closer rebase receipt.
