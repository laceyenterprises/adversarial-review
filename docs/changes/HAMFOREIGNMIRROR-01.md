# HAMFOREIGNMIRROR-01: hammer validation runs a declared CI-mirror manifest

## Summary

`canonicalHammerValidation` returned no runner for a repository whose checks
live only in `scripts/ci-mirror/checks.json` and are run by the managed
runtime's CI mirror. `hammer-validate` turned that into exit 127 and
`canonical-mirror-environment-unavailable`. Without required status contexts the
deferral never became CI-authoritative, so every hammer that had to validate a
local remediation deferred and was relaunched indefinitely.

When the checkout declares `scripts/ci-mirror/checks.json`, has no
in-repository runner and matches neither the pnpm nor the own-tests path, the
function now returns the managed runtime's mirror runner for the changed files:

- the runtime root comes from the existing deploy-root resolution
  (`AGENT_OS_DEPLOY_CHECKOUT`, then the configured deploy root);
- the checkout's CI-mirror binding is resolved read-only with the same
  `ci_mirror_binding` helper the managed pre-push hook uses, and the runner is
  taken from the root the binding names;
- the runner is invoked as `<runner> -- <changed files>` from the checkout, like
  the in-repository runner, and is marked `mirror: true`.

A mirror run keeps every existing mirror semantic: the receipt, exit 42 for a
failed check, the 75 budget stop, baseline-red comparison and CI-dedup coverage.
The manifest is never parsed and no command is built by hand.

If the declaration exists but the managed runtime, binding helper, checkout
binding, interpreter or runner is missing, `canonicalHammerValidation` throws
`ManagedMirrorUnavailableError`. `hammer-validate` prints its message, which
names what is missing, and takes the same environmental deferral as before.

## Interface changes

- `canonicalHammerValidation(root, files, { node, env })` accepts `env`
  (default `process.env`) and may return `{ command, args, mirror: true }`.
- `ManagedMirrorUnavailableError` is exported from
  `src/ama/hammer-canonical-validation.mjs`.
- The baseline replay keeps a mirror runner's own script path instead of the
  in-repository one.

No configuration, gate, check, label or override is added. The in-repository
runner, pnpm and own-tests paths, merge gates, strict mode and budgets are
unchanged.

## Verification

- `node --test test/hamforeignmirror-01.test.mjs`: 12 pass. Synthetic
  repositories and a stub runtime cover selection, exit 0, exit 42, each
  missing-runtime case, the unchanged `null`, and in-repository runner priority.
- `node --test test/hammer-validation-deferral.test.mjs test/hamselferrors-01.test.mjs test/pnpmhydrate-01.test.mjs test/hammer-node-pin.test.mjs test/mrq-20-validation-unknown.test.mjs test/hamciauth-01.test.mjs`:
  72 pass.
