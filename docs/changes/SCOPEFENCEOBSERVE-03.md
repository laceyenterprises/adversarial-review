# Offline fixture for the hammer scope mode check

## Summary

The hammer prompt contract test supplies a synthetic scope policy so the
documented `remediation-scope-check.mjs --mode` invocation can read and report
that policy offline through the real helper.

## Interface changes

None.

## Verification

`node --test test/hammer-prompt-contract.test.mjs` passed all six tests on the
main-based branch with Node 26 and Node 22.
