# REVIEWSNAPSHOT-01: reviews see the code for registered repositories

## Summary

`resolveRepoCheckoutDir` gains one candidate source: the clone Agent OS's
repository registration records for the target. On a standard install
`ADVERSARIAL_REVIEWER_CLONE_ROOT` is unset and registered clones are flat
(`<HQ_ROOT>/repos/<name>`), so every repository other than the service checkout
and its superproject was reviewed diff-only. Order is now: service checkout,
superproject, registered clone, clone root.

The resolver reads `<HQ_ROOT>/repos/*/.hq/registration.json`, the inventory
`hq repo list` reads, and selects entries whose recorded `url` names the target.
The identity rule is unchanged: configured and effective origin must both
resolve to the target. The bounded head fetch, archive and diff-only fallback
with its degradation alert are unchanged.

## Interface changes

None. No new config knob, environment variable, gate or label; it reuses the
`HQ_ROOT` the reviewer already runs with. `ADVERSARIAL_REVIEWER_CLONE_ROOT`
behaves as before. Documented in
[RUNBOOK-reviewer-workspace.md](../RUNBOOK-reviewer-workspace.md).

## Verification

`node --test test/reviewer-workspace.test.mjs`: synthetic fixtures cover a
matching registered clone (used, and preferred over the clone root), a
mismatched origin (rejected, `origin-unverified`, falls through), and no or
malformed registration (diff-only, `no-checkout`).
