# Preserve builder history during Hammer rebases

## Summary

Public Hammer rebases retain the original author and use the configured bot as
committer. If the primary-change reader needs a rewritten launch boundary,
it uses Hammer App publication evidence and verifies the exact replay before
selecting the protected builder diff.
Final Comment-only remediation documents the single-rebase recovery limit and
requires Hammer identity classification to survive replay in both directions.
It also documents immutable tree checkpoint reuse and the remaining live
comment and repeated tree-comparison cost.

## Interface changes

None.

## Verification

Offline fixtures cover the original launch, the first push, conflict
continuation, missing or mismatched publication evidence, altered builder
content, forged identities and original reversal authority.
The launch-rebase regression fixture rejects a Hammer-to-builder classification
change while a later untagged repair remains. A production-reader fixture
confirms fresh readers reuse immutable tree checkpoints and read comments live.
Final targeted validation passed across seven files: 174 tests passed, one
skipped, zero failed.

`npm run lint` completed with zero errors. `npm run typecheck:contracts`
passed. `bash demo/research-finding-walkthrough.sh` reproduced the byte-stable
offline transcript.
