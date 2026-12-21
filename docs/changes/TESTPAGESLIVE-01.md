# Isolate alert delivery in tests

## Summary

Alert enqueue and drain reject default delivery under the Node test runner.
Tests can inject an alert transport or explicitly supply a fixture script.
The clean-merge bootstrap fixtures record alert calls and expect one notice
for each unverified proof and zero for the verified proof.

## Interface changes

An alert call under the test runner without a fixture transport rejects with
`alert-test-transport-required` before reading routing or writing the outbox.

## Verification

Before the fix, the seven bootstrap cases wrote six notices to a scratch
outbox. The isolated check then drained that outbox to a loopback gateway on
a free port and failed its zero-request assertion with six matching requests.

The regression tests assert zero loopback requests and check that an inherited
test runner marker does not disable enqueue in a standalone Node process.
`npm run typecheck:contracts` passed and
`bash demo/research-finding-walkthrough.sh` produced three byte-stable deliveries.
