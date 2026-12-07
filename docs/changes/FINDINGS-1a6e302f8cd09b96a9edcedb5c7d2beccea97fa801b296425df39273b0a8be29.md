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

The preparation run for [PR #2242](https://github.com/laceyenterprises/adversarial-review/pull/2242)
recorded these results at head `7cbe875e0e798408b7174f03721d9efab9f69118`.

- `npm run lint` completed with zero errors and 148 warnings.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable
  transcript deliveries.

Run the five test files changed in PR #2242 with the offline runner.

```sh
npm test -- test/findings-batch.test.mjs test/hamciauth-01.test.mjs \
  test/hamcontrollerscript-01.test.mjs test/rdxcommentonly-02.test.mjs \
  test/watcher-daemon-clean-merge.test.mjs
```

The original run at `8203cc25b59c4143b94e38cc026cf9e432bcce48` reported 493
passing tests, with zero failures or skips. This result was documented in
[PR #2252](https://github.com/laceyenterprises/adversarial-review/pull/2252).
The original run's Node.js version, npm version, and platform are unknown.

The rerun on `origin/main` at `5c7ddc86598b2d9ff78290260b76f7af92a5140a`
used Node.js `v26.10.0` and npm `11.19.1` on macOS arm64. All 498 tests
passed, with zero failures or skips. The newer base includes five additional
test cases across the same five files from
[PR #2245](https://github.com/laceyenterprises/adversarial-review/pull/2245)
and [PR #2251](https://github.com/laceyenterprises/adversarial-review/pull/2251).
