# Resolve the HQ root for authenticated dispatch reads

## Summary

The closure sweep runs without `HQ_ROOT`. The dispatch read client now uses the
shared HQ root resolver so the SDK can locate the review app's bootstrap bearer.
This addresses `bootstrap-credential-missing` when a sweep checks who owns a
pending repair epoch.

## Interface changes

The client passes `APP_CONTRACT_HQ_ROOT` or the shared resolver's result to the
SDK. An explicit `connectOptions.hq_root` takes precedence. The SDK still
checks explicit credentials before the root, and unknown ownership still holds
the repair.

An explicit `hqRoot` follows `connectOptions.hq_root`. Next come the caller's
`APP_CONTRACT_HQ_ROOT`, `HQ_ROOT`, and `AGENT_OS_HQ_ROOT`. With no caller root,
the client checks the SDK's process-level app and HQ roots before using the
home-directory default. Host identity uses the same root for session selection
and caching on the app transport.

## Verification

`node --test test/dispatch-read-context.test.mjs test/hq-root.test.mjs` passed.
The SDK version-skew suite, `node --test test/dispatch-read-client.test.mjs`,
also covers the new resolver import.
The offline regressions cover root precedence and confirm the SDK reaches
registration with a synthetic bearer when `HQ_ROOT` is absent.
