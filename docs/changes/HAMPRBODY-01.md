# Hammer PR metadata refusals

## Summary

Report PR title and description writes separately so the hammer can publish
verified file fixes and hand off the metadata finding.

## Interface changes

The metered GitHub helper returns exit 77 with `pr-metadata-write-refused`
for PR metadata writes. The stop origin is `world`.

## Verification

All 85 tests passed with one worker using `AR_TEST_CONCURRENCY=1 npm test --
test/metered-gh-cli.test.mjs test/hamgittoken-01.test.mjs test/hamselferrors-01.test.mjs`.
