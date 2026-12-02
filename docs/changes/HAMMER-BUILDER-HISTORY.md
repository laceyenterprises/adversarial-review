# Preserve builder history during Hammer rebases

## Summary

Public Hammer rebases retain the original author and use the configured bot as
committer. If the primary-change reader needs a rewritten launch boundary,
it uses Hammer App publication evidence and verifies the exact replay before
selecting the protected builder diff.

## Interface changes

None.

## Verification

Offline fixtures cover the original launch, the first push, conflict
continuation, missing or mismatched publication evidence, altered builder
content, forged identities and original reversal authority.

`npm run lint` completed with zero errors. `npm run typecheck:contracts`
passed. `bash demo/research-finding-walkthrough.sh` reproduced the byte-stable
offline transcript.
