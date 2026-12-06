# HAMNODEABI-01 — Bound native addon compatibility to the selected tests

Range pins can match a runtime with the wrong ABI for an installed binding.
Hammer starts with the first installed version that matches. During targeted
Adversarial Review Node validation, each test loads the bindings it actually
uses. The validator retries the same suite on another in-range runtime when the
completed suite reports only native loader failures. All attempts share the
original validation deadline. An unrelated test failure keeps its blocking
verdict.

The structured report distinguishes an ABI mismatch from other loader errors.
If strict range-pin candidates are exhausted on that evidence, the existing
`node-pin-unavailable` stop can defer as UNKNOWN on a clean exact committed head
with declared required checks and confirmed cleanup. Only exact-head CI can
supply the required merge evidence. Exact pins and runners without per-test
loader evidence use their ordinary results. Base mirror comparison selects its
runtime from the base declaration and still requires the candidate runtime.

Offline coverage in `test/hammer-node-pin.test.mjs` covers unused addons, two
separately imported bindings in one directory, loader-only errors, mixed failures
and exact pins. The retry uses the existing bounded command and cleanup path.
