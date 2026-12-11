# CONFLICTSUBMODULE-01

## Summary

After a conflict replay, each populated submodule whose gitlink the replay
changed is checked out at that gitlink before validation and publication. A
conflicting PR whose base moved a submodule pointer now converges instead of
failing every retry as `source-publication-refused`.

## Defect

Hammer workspaces set `submodule.<name>.update = none`. With no update mode on
the command line, `git submodule update --recursive` honors that setting: it
prints "Skipping submodule", changes nothing and exits 0. The `submodule-sync`
step after a replay therefore reported success while a populated submodule stayed
at the old commit. The replayed commit recorded the new gitlink, so
`git status --porcelain` read ` M <submodule>`, local validation ran against the
old checkout, and `inspectHammerSource` refused ("local publication head is
unavailable, changed or dirty"). Every retry replayed across the same moved
gitlink and failed the same way.

## Change

- `ham_sync_replayed_submodules` (`bin/hammer-shell-helpers.sh`, with a rendered
  copy in `bin/hammer-verify-head.sh`, pinned equal by test) lists the gitlinks
  changed between the head the checkout last matched and the new head, keeps the
  populated ones, and runs `git submodule update --checkout --recursive -- <paths>`
  through the site's existing bounded `submodule-sync` step. `--checkout`
  overrides `update = none` for exactly those paths.
- Conflict repair keeps the pre-checkout head across `--continue`, so
  gitlinks moved by an accepted PR fast-forward are synced along with those
  moved by replay. The fetched PR head still supplies the publication lease.
- Every post-replay sync site uses it: `ham_close_sync_repaired_submodules`
  (`bin/hammer-close-controller.sh`), the sync step of
  `bin/hammer-conflict-repair.sh`, and the rebased-head sync in
  `bin/hammer-verify-head.sh`. Step names, deadlines and retry budgets are
  unchanged.
- Unpopulated submodules and unchanged gitlinks are untouched; no submodule
  command runs when no populated gitlink changed.
- A commit missing locally is fetched only by that bounded step. If the checkout
  still fails, the stop is the existing `conflict-submodule-sync-failed`. Heads
  that cannot be read fail the same way rather than guessing which gitlinks moved.
- `inspectHammerSource` is unchanged: no `--ignore-submodules`, no exceptions.

## Tests

`test/conflictsubmodule-01.test.mjs` builds a synthetic superproject with a
populated `update = none` submodule and runs the shipped conflict repair and the
real publication check. It also pins the old behaviour (plain update skips, status
` M`, publication refuses) and the cases above. `test/hamcontrollerscript-01.test.mjs`
covers the closer's order (checkout, then validation, then publication).

`npm test -- test/conflictsubmodule-01.test.mjs` reproduced the stale
submodule on both a clean replay and `--continue` before the fix. Both cases
then passed and confirmed that publication still requires the fetched PR head.
