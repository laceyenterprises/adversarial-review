## Summary

Adversarial Review closes with the worker's npm hydration Node. Canonical
validation classifies explicit ABI mismatches and missing bare dependencies
before any test cases run as UNKNOWN. A cached environment-only failure can
rerun after confirmed cleanup or controller drain. Missing first-party
imports and corrupt addons still block validation.

## Interface changes

None. The existing exact-head CI handoff applies to inconclusive results.

## Verification

`test/hammer-node-pin.test.mjs` covers shared runtime selection, fresh and
cached environment failures, and reuse of a genuine test failure.
The focused Node pin, parallel runner and validation deferral suites passed.
