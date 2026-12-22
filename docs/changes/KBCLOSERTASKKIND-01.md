# Admit knowledge-base hammer dispatches

## Summary

The AMA hammer now dispatches knowledge-base closers as `iq` with task kind
`coding`. The deployed `iq` class supports `coding`, `analysis`, and `other`.
The former `merge` task kind caused HQ to refuse these launches before admission.

## Interface changes

KB dispatch retains the source agent, PR target, decision-only completion
shape, and terminal-audit requirement. Code repository hammers use `merge`.

## Verification

The KB argv test failed on the original `merge` argument. After the fix,
`npm test -- test/kb-closer-dispatch.test.mjs test/kb-closure.test.mjs` passed
all 17 tests, including the code route and attribution refusal reporting.
