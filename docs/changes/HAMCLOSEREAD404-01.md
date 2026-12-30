# Hammer live-head REST 404 recovery

## Summary

The close controller's REST reader can select a hammer entitlement while a
plain `gh api` call uses the worker credential. After a 404 on the initial PR
GET, closure tries the same endpoint with the worker credential.

## Interface changes

`close-result.json` and the helper failure log identify the read route without
exposing credentials. A double 404 keeps `starting-pr-state-unavailable`.

## Verification

`npm test -- test/hamcontrollerscript-01.test.mjs test/hammer-pr-read.test.mjs`
passed all 133 tests serially with offline transport fixtures. Lint reported
zero errors. Contract typechecking, ShellCheck for the close controller, and
the offline research-finding walkthrough passed.
