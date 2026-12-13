# CLOSERSPECREBIND-02: guard helper reports pack liveness for spec edits

## Summary

The closer's Appendix B rule rebinds a spec pin only for "a pack the guard
reports as not live", but `bin/guard-forbidden-paths.mjs` never computed
liveness, so a closer always fell back to the live-pack prohibition. The helper
now emits `packLiveness`: one entry per pack whose `SPEC.md` or `SPEC.meta.json`
the PR changes, and appends matching words to `instructions`.

## Interface changes

- `bin/guard-forbidden-paths.mjs` JSON output adds `packLiveness`:
  `[{ slug, live, reason, planPaths }]`. `live` is `true` (a non-terminal DAG
  run exists for any plan in the pack directory whose `specRef` names the
  slug), `false` (none does) or `null` (a plan, listing or ledger read failed).
  The field is `null` when the PR file list itself cannot be read.
- `instructions` states that only `live: false` is reported as not live. `true`
  and `null` keep the live-pack prohibition. The prompt wording is unchanged.
- `src/live-pack-cross-edit.mjs` exports `resolveSpecEditPackLiveness`.
  `resolvePackLiveness` accepts an optional `planPath`, and
  `listBasePlanPaths` an optional `pathRe`. The liveness definition and the
  reviewer-side behaviour are unchanged. No new ledger or GitHub probe kind;
  the helper makes one extra PR-files read and one base-tree listing.

## Verification

- `node --test test/guard-forbidden-paths.test.mjs test/ama-hammer-merge-protocol-prompt.test.mjs`: 62 pass.
- `test/live-pack-cross-edit.test.mjs` and `test/reviewguard-close.test.mjs`: the
  owner-token cases fail identically on clean base
  (`github-owner-token-unavailable` in the worker sandbox); the rest pass.
