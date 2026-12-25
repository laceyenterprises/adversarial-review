# Bound same-head hammer retries

## Summary

The hammer procedure names `live-pack-operator-edit` when a finding
requires an operator edit to a live build pack. The closer parks the
audited head for operator custody on the first refusal.

## Interface changes

The closer permits one retry for each original unregistered stop code on
a head. Two distinct launch IDs reporting the same code park that head as
`unregistered-stop-code-repeated`. The audit retains the original reasons
and the existing daily code alert covers the unknown code. Head movement
allows normal closer admission.

The admission guard returns before reserving a launch. The projection also
reflects the notice guard that uses the existing daily alert for unknown
codes. Dispatch states and transitions stay the same.

## Verification

`npm test -- test/inconclusiveretry-01b.test.mjs test/mrq-02-unregistered-stop-code.test.mjs test/hamselferrors-01.test.mjs`
passed 52 offline tests. The regression uses the two different live-pack
codes found in the incident audits, then repeats one code with different
diagnostics to exercise the retry bound.
