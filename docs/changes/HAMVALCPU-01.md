# Per-slot CPU budget for closer validation

## Summary

Closer mirror checks divide the available CPU count by the slot count resolved
by admission, using integer division with a minimum of two when at least two
CPUs are available. The count uses the process affinity mask when available
and falls back to the host CPU count. Existing
environment values and shell command overrides take precedence. The launcher
uses `nice -n 10` on macOS and Linux when available.

## Interface changes

Local check receipts record the launch defaults and priority wrapper in
`checks[].cpuBudgets`. When admission supplies no usable slot count, the
launcher uses one slot for the calculation.

## Verification

`node --test --test-concurrency=1 test/hammer-ci-mirror-validation.test.mjs test/hammer-validation-slot.test.mjs`
passed all 37 serial tests, including launch defaults, environment and command
overrides, priority wrapper selection and fallback, and slot descriptor inheritance.
