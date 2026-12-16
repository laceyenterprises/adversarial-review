# Protective predecessor search credentials

## Summary

The watcher uses the PR repository's credential when searching for merged
protective dependents. Lookup failures still emit the existing warning event
and return an empty result.

## Interface changes

The internal GitHub CLI helpers accept an optional credential target for
commands whose arguments do not identify a repository to the router.

## Verification

- `npm test -- test/adversarial-gate-status.test.mjs` passed all 129 tests,
  including secondary-owner routing, default-owner routing, and failure logging.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh` passed.
