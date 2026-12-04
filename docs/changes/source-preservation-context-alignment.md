# Source preservation for context-aligned insertions

## Summary

The source guard now recognizes a byte-identical insertion at its original
base anchor when Git aligns the insertion's tail with preceding base context.
The proof requires complete file evidence, contiguous bytes, a shared
following base line and unambiguous use of the added lines.

## Interface changes

None.

## Verification

An offline replay used the immutable original merge base, first Hammer parent
and published head. The guard previously reported one reverted insertion at
base anchor 752, corresponding to protected head lines 798–803. The exact
source snapshot preserves that insertion with additional custody and
seal-target checks. The full replay still refuses a separate custody check
removed from the original helper and rewritten in its caller.

The regressions in `test/primary-change-context-alignment.test.mjs` cover the retained
insertion, removed or changed bytes, moved and duplicate evidence, incomplete
history, invalid reversal authority and a separate restored deletion.
`npm run lint` completed with zero errors. `npm run typecheck:contracts`
and `bash demo/research-finding-walkthrough.sh` passed.
