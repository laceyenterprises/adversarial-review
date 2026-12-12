# Reviewer snapshots avoid per-file chmod

## Summary

Git archive supplies the final read-only file modes, preserving executable bits
and the effective archive mask. Tar seals nested directories after extraction.
Snapshot cleanup restores owner permissions on directories so it can unlink the
read-only files. Retries discard partial trees before extracting again.

## Interface changes

The existing `ADVERSARIAL_REVIEW_WORKSPACE_STATE_DIR` supports a separate
filesystem. Outbound review text recognizes the configured snapshot path and
the canonical root supplied by the reviewer.

## Verification

`npm test -- test/reviewer-workspace.test.mjs` passed all 55 synthetic tests.
The fixtures cover permission parity, directory-only eviction after lease
release, snapshot and citation handling under a separate temporary root,
transient extraction retry and rejection of escaping PR-authored links.
