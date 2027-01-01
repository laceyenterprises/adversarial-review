# Collect launched findings batches that can no longer settle

## Summary

The collector releases open findings when a marked result PR closes unmerged
or a succeeded launch chain leaves no outcomes artifact. It checks terminal
custody under the publication fence and uses the existing retry and exhaustion
accounting. Unreadable result PR state defers collection.

## Interface changes

None.

## Verification

The offline `test/findings-batch.test.mjs` suite passed all 300 tests, including
closed PR retries, the publication lock, and third-attempt exhaustion.
