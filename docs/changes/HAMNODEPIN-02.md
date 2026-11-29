# Explicit Node runtime for hammer validation

## Summary

The hammer validator can use an installed target interpreter when the service
Node version differs from the target's declaration.

## Interface changes

Set `HAM_VALIDATION_NODE_BIN` at launch to the absolute path of the target `node`
executable. The bootstrap persists it for resumed shells. The validator checks
it first and falls through to the existing candidates if the path or version
fails verification. The controller and validator run on the service runtime.

## Verification

Offline fixtures cover priority, version mismatch fallback, the Node version
used by the canonical mirror, and restoration of the value in a resumed shell.
All 103 tests passed in the targeted run under netguard.

```bash
npm test -- test/hammer-node-pin.test.mjs test/hambootnocustody-01.test.mjs test/github-api.test.mjs
```
