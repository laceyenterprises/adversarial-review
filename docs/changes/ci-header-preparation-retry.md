# CI header preparation retry

## Summary

Node 22 CI downloaded its header archive successfully, then hit a connection
timeout fetching `SHASUMS256.txt`. The install wrapper now waits one second and
repeats the same verbose, exact-version `node-gyp install --ensure` command once
when node-gyp reports a transient network error. This applies to initial
preparation and to header preparation during the existing `fs-ext` build retry.
Node-gyp verifies downloaded headers against `SHASUMS256.txt` before caching them.
A checksum mismatch stops immediately, and a failed retry returns its exit status
before another `npm ci` can start.

## Interface changes

None.

## Verification

- The 14 offline fixture cases passed on Node 26 via
  `npm test -- test/ci-install.test.mjs` and on Node 22 via
  `node --test test/ci-install.test.mjs`.
- `node --check` and ESLint passed for the wrapper and fixture.
- `npm run lint` reported zero errors. Contract typecheck and the offline
  research-finding walkthrough also passed.
