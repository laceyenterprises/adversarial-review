## Summary

The test runner puts an offline `op` fixture first on `PATH` and removes
inherited `OP_*` settings before launching the test coordinator. This prevents
ordinary test calls to `op` from starting a 1Password daemon in the sandbox.

## Interface changes

Tests that need 1Password behavior supply their own fake CLI. The default
fixture exits with status 78 and asks the caller to inject a fake.

## Verification

The runner integration tests pass synthetic `OP_*` settings into a nested
run. A child verifies that the settings are absent, `op` resolves to its
sandbox fixture, and the call leaves no `com.agilebits.op.*` entry in `TMPDIR`.

`npm test -- test/hq-root-runner.test.mjs test/hq-root-runner-probe.test.mjs
test/runner-sandbox.test.mjs test/alert-delivery.test.mjs test/secret-source.test.mjs
test/resolve-op-token-cli.test.mjs test/runtime-canary-start.test.mjs
test/launch-wrapper.test.mjs test/portable-installer.test.mjs` passed all 223 tests.
