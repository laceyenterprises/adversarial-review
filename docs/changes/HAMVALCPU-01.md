# Per-slot CPU budget for closer validation

## Summary

Closer mirror checks inherit `GOMAXPROCS=max(2, host CPUs / slots)` using
integer division and the slot count already resolved by admission. Existing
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
