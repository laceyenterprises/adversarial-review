# Findings batch regression fixtures

## Summary

- Model the published head in the Hammer close fixture and verify that one
  validation precedes the independent review handoff. Keep lease yield and
  revalidation coverage for a head already on the PR.
- Check that a drained controller with malformed validation evidence stays
  deferred. Compare battery counts before and after a deferred check.
- Allow one second of wall-clock skew in the redrive timestamp assertion.
- Exercise the case-insensitive disabled repository lookup directly and accept
  whitespace when checking the publication prompt.
- Forward test options and helpers through the watcher test wrapper while
  retaining per-test CI-cost mode restoration.

## Interface changes

None.

## Verification

- `npm run lint` completed with zero errors and 148 existing warnings.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable
  transcript deliveries.

The five test files changed in PR #2242 were rerun with the offline test
runner on `origin/main` at `8203cc25b`.

```sh
npm test -- test/findings-batch.test.mjs test/hamciauth-01.test.mjs \
  test/hamcontrollerscript-01.test.mjs test/rdxcommentonly-02.test.mjs \
  test/watcher-daemon-clean-merge.test.mjs
```

All 493 tests passed, with zero failures or skips.
