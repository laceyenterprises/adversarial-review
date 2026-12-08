# Closer rebinds a non-live pack's spec pin in the same commit

## Summary

`templates/hammer-prompt.md` Appendix B forbids editing a live build pack's
`plan.json`, `SPEC.md`, `SPEC.meta.json` and `prompts/**`. It said nothing about a
pack the guard reports as not live. Editing such a pack's spec changes its
spec-lock identity, so the target repository's truth gate needs the plan's
`specRef` and every prompt pin of the old identity to move in the same commit.
Closers kept the edit local, called the rebind operator-owned and posted a
no-merge audit.

Appendix B now has one bullet beside the live-pack rule: when a remediation
edits the spec or spec metadata of a non-live pack, set the plan's `specRef`
and each prompt pin of the old identity to the identity the truth gate (or the
repository's documented lock-identity command) reports, change nothing else in
those files, and re-run canonical validation. A truth-gate failure from the
closer's own spec edit is the closer's to fix. The live-pack prohibition is
unchanged.

## Interface changes

None. Prompt text only; no helper, gate, guard, label or knob, and the guard's
live/non-live classification is untouched.

## Verification

- `node --test test/ama-hammer-merge-protocol-prompt.test.mjs` asserts the new
  rule is present, the live-pack prohibition is present verbatim, and the rule
  appears once in the template.
- Rendered prompt size stays under the 60 KiB budget
  (`node --test test/hammertrim-contract.test.mjs`).
