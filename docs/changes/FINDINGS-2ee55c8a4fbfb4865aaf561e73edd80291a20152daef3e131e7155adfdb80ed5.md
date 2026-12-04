# Ignore unchanged copies when proving a context-aligned insertion

## Summary

An unrelated hunk can expose an existing copy of a protected insertion as
unchanged context. That copy no longer makes preservation ambiguous. An exact
copy containing added content still makes the proof ambiguous.

## Interface changes

None.

## Verification

`npm test -- test/primary-change-context-alignment.test.mjs` reproduced
`primary-change-reverted` for the unchanged copy on the original implementation.
All four tests passed after the fix, including refusal for a duplicate with an
unchanged prefix and an added line.
