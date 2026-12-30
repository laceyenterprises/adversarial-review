# Admit re-reviews when the repository has no CI

## Summary

An empty rollup can admit a re-review after a fresh proof confirms no required checks on the base, no checks on the exact head, and no CI configuration in the base and head trees. Unreadable evidence continues to defer admission. Declared KB repositories retain their existing proof and reason.

## Interface changes

The watcher logs `no-ci-configured` when the new path admits a re-review. Existing lifecycle states and smoke commands are unchanged.

## Verification

The reviewer CI admission, no-CI verifier, and KB closure tests passed serially. `npm run lint` reported zero errors. `npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh` passed.
