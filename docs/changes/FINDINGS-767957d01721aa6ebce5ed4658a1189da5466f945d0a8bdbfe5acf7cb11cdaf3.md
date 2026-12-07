# Hammer validation and close findings

## Summary

The close launcher can reuse an eligible inconclusive validation after the
controller confirms a normal shell exit, drain and lease disposition. Standalone
validation of dirty edits leaves diagnostics without writing an exact-head
verdict. A successful runner exit takes precedence over failure-like TAP output.
The CI mirror keeps named failures for failed or interrupted checks and avoids
rewriting the receipt on each subsequent output chunk.

## Interface changes

The launcher uses the first post-drain validation verdict and reports the
actual status of an unexpected preflight exit. Conflict repair with unavailable
public identity configuration reports `public-identity-unavailable` at exit 75.

## Verification

- `npm run lint` reported zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable deliveries.
- `npm test -- --base origin/main` exercises the affected suites, including
  offline validator, CI mirror, controller, and conflict-repair regressions.
