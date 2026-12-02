# Hammer scope-mode contract coverage

## Summary

The hammer prompt contract test supplies a synthetic scope policy so the
documented `remediation-scope-check.mjs --mode` invocation can read and report
that policy offline through the real helper.

The stop-origin registry classifies `scope-mode-failed` as a closer fault and
`scope-mode-timeout` as an infrastructure deferral, matching other read steps.
The pinned origin fixture records both classifications.

## Interface changes

None.

## Verification

On Node 22, `npm test -- test/hamselferrors-01.test.mjs
test/hammer-prompt-contract.test.mjs` passed all 22 tests. The check covers the
pinned classifications and exercises the prompt's concrete helper calls offline.
