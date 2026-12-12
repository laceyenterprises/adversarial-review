# Findings-batch continuation lookup

## Summary

The findings collector looks up token-ceiling continuations by their dispatch
key and checks each row against the batch ticket and repository. Publication
still requires the succeeded continuation's own preparation to confirm the
batch branch. Proven absence preserves the existing preparation failure and
release accounting. Unreadable lookups retain custody.

## Interface changes

None. The collector uses the existing scoped dispatch reader.

## Verification

- `npm test -- test/findings-batch.test.mjs` passed all 288 tests. Synthetic
  public launch rows cover same-branch publication, running and blocked holds,
  foreign and duplicate rows, unreadable probes, and proven absence.
- `npm run lint` passed with zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.

After deployment, observe the next batch whose source hits its token ceiling.
It should publish from the continuation's branch with `release_reason` still
`NULL`.
