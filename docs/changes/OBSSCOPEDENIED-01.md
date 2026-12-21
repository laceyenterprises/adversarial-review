# Provenance read scope refusals

## Summary

A worker provenance read refused by the app now reports
`worker-observation-scope-denied` even when the SDK returns only an error
message. The daemon logs the repository, PR and refusal reason. It also logs
`operator-action:grant-provenance-dispatch-read` once per repository per watcher
process, naming the `provenance_repositories` entry in `dispatch_reads`.

## Interface changes

The observation and launch readers share the same refusal codes. Observation
failures expose a fixed reason and omit the producer's message. Launch lookup
continues to expose `selectorRefused` and `scopeDenied` on a refused lookup.

The two reasons affect the following callers.

- `daemon-worker-identity.mjs` returns scoped refusal with the repository as
  unproven identity. The existing transient path still retries and returns
  `identity-read-transient` when exhausted. An authorized empty page retains
  its absence semantics.
- `ama/daemon-decline.mjs`, `ama/closure-next-action.mjs`, and closure
  orchestration retain the fail-closed closer handoff for eligible clean heads.
  A scope refusal cannot select the durable identity-absence park or a
  transient retry. The closer still acts under its own merge predicates.
- `ama/dispatch-closer.mjs` reports `merge-capture-read-scope-denied` for an
  observation refusal and retains `merge-capture-read-unavailable` for other
  read failures. Capture degradation is a reconciliation hint.
- `merge-agent-original-worker.mjs` maps both reasons to
  `worker-run-lookup-failed`, retaining the teardown hold.
- `session-ledger-read-adapter.mjs` maps the two DAG read outcomes to
  `scope-denied` and `unavailable`. Builder lookup passes the refusal reason to
  its existing title-based review fallback. `live-pack-cross-edit.mjs` stops
  retrying on denial and reports inconclusive liveness. Unavailable reads
  retain their bounded retry behavior.
- `duplicate-family-state.mjs` skips the failed provenance read and continues
  scanning on denial. Transient unavailability still disables provenance reads
  for the rest of the scan. `app-contract-retry.mjs` continues to recognize the
  unavailable code as transient.

## Verification

The offline SDK-shaped `Error` fixture reproduced `dispatch-read-unavailable`
before the fix. The focused worker observation, identity, launch lookup and
closer routing suites passed all 87 tests after the fix.
