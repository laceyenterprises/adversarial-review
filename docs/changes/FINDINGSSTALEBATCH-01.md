# Collect launched findings batches that can no longer settle

## Summary

The collector releases open findings when a marked result PR remains closed and unmerged across reads spaced
at least 60 seconds apart
or a succeeded launch chain leaves no outcomes artifact. It checks terminal
custody under the publication fence and uses the existing retry and exhaustion
accounting. Pending or unconfirmed missing-CI recovery and unreadable numbered
PR state retain custody. Overdue unresolved custody and permanent numbered PR
read failures report operator holds. Only `ENOENT` establishes artifact absence.

## Interface changes

None.

## Verification

Offline `test/findings-batch.test.mjs` fixtures cover temporary closes,
interrupted recovery, failed reopens, overdue operator holds, artifact stat
errors, the publication lock, and third-attempt exhaustion.
