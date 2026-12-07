# Validate data-model catalog changes in PR CI

## Summary

The existing Node 22 pull-request test step runs the data-model validator
when the PR changes `docs/data-model/catalog.json` or a direct JSON fragment
under `docs/data-model/catalog.d/`. It uses the same merge-parent diff as
affected-test selection. Catalog-only changes still select zero general tests.

## Interface changes

`node scripts/validate-data-model-catalog.mjs` checks the generated inventory
and reads the fragment files. It accepts partial entry patches and legacy
domain records, so a PR can update fragments while main owns regeneration.
Malformed fragments fail with their filename in the diagnostic.

## Verification

- The validator passed against the checkout's generated catalog and 67 fragments.
- Offline fixture tests cover valid catalog-only changes, malformed fragments,
  fragment deletion, invalid generated references, and unrelated changes.
