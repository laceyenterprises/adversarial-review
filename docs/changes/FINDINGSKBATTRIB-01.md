# Reviewed-head attribution after a force-push

## Summary

When a reviewed head is missing from the source PR commit list, the finding
batch collector reads its paginated ancestry against the PR base. It requires
complete results ending at the reviewed head and checks the same trailer rules
across listed and recovered commits. Failed or malformed ancestry reads keep
the batch held for recheck.

## Interface changes

None.

## Verification

- `npm test -- test/findings-batch.test.mjs` passed with synthetic fixtures for
  listed and force-pushed heads, failed and incomplete comparisons, and missing
  and conflicting trailers.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh`
  passed.
