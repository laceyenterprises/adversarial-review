# HAMNODEABI-01 — Bound native addon compatibility to the selected tests

Range pins can match a runtime with the wrong ABI for an installed binding.
Hammer starts with the first installed version that matches. During targeted
Adversarial Review Node validation, each test loads the bindings it actually
uses. The validator retries the same suite on another in-range runtime when the
completed suite reports explicit ABI mismatches for every failure. All attempts
share the original validation deadline and the controller confirms cleanup
after each attempt on the same channel.

Loader errors without explicit ABI evidence and other test failures keep
their blocking verdict. If a completed search exhausts strict range-pin
candidates on ABI evidence, the existing
`node-pin-unavailable` stop can defer as UNKNOWN on a clean exact committed head
with declared required checks and confirmed cleanup. Only exact-head CI can
supply the required merge evidence. Exact pins and runners without per-test
loader evidence use their ordinary results. Base mirror comparison selects its
runtime from the base declaration and still requires the candidate runtime.
An expired retry budget follows the existing `absolute-timeout` path.

## Verification

`npm test -- test/hammer-node-pin.test.mjs` passed all 23 tests. The suite
covers unused addons, separately imported bindings in one directory,
controller cleanup, a broken addon on a clean committed head, an expired retry
budget, an unrelated repository's out-of-range service Node, mixed failures
and exact pins.
