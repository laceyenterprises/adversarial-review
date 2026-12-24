## Summary

The daemon checks tenure before publishing a docs waiver. On a tenure refusal,
the watcher sets the exact-head gate pending and continues to review admission
in the same poll.

## Interface changes

None.

## Verification

`npm run lint` passed with zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
