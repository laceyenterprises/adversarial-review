# CAPREHEADOWN-01

## Summary

Cap-rehead shares the closer’s ownership probe. The second scan held custody
on an unidentified retained workspace after the terminal retry chain released.

## Interface changes

Uncertain `ama.cap_rehead.skipped` events include the first probe reason in `detail`.

## Verification

`npm test -- test/cap-rehead.test.mjs` reproduced uncertain custody and verifies one dispatch with `--allow-conflicted-base`.
