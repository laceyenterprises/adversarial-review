# HAMNODEABI-01 — Hammer validation runs on a Node that can load the target's native addons

## Summary

A range Node pin was satisfied by any in-range runtime, even when the target's
dependency tree held native addons built for a different ABI. The battery then
failed on import and surfaced as `validation-failed`. The resolver now also
checks that the runtime can load the tree.

## Interface changes

None to configuration. `resolveValidationNode` takes an optional fourth argument,
the checkout whose `node_modules` is probed (default: the declaration checkout);
the target-base comparison passes the candidate checkout, so base and candidate
resolve the same runtime.

For range pins (`engines.node`, non-exact `.nvmrc`) the resolver scans the tree's
`node_modules` for `.node` files and loads them under each in-range candidate with
a probe bounded by the load-aware two-second budget. Directories that hold several
ABI variants count as loadable when any variant loads. The first compatible
candidate wins, so the managed default is kept whenever it works. Trees without
addons, and exact pins, behave as before. With no compatible candidate the result
is the existing `node-pin-unavailable` with an ABI detail and the existing
environmental deferral applies.

## Verification

```bash
npm test -- test/hammer-node-pin.test.mjs
```

All 20 tests pass; the three new behavioural tests fail against the previous resolver.
