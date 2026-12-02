# SCOPEFENCEOBSERVE-01 — Observe out-of-diff remediation paths

## Summary

The scope fence defaults to observe. The guarded worker and Hammer publishers
record paths outside the original PR diff with the published head, so the
next reviewer can judge whether each path belongs in the remediation.
Remediation instructions ask workers to record the reason for each additional
path in `followUps[]`. Worker instructions reserve workflow and CI gate edits
for operators. This is a prompt restriction: observe mode does not independently
refuse out-of-diff workflow changes in the publisher. Adding that refusal is
an operator-owned follow-up.

## Interface changes

`roles.adversarial.remediation_scope_enforced` defaults to `false`. Enabling
it retains the existing `remediation-scope-exceeded` refusal and `followUps`.
The native scope companion prints `remediation-scope-observed` JSON and exits
0 in observe mode. An enforced scope refusal still exits 3 with the refusal
JSON. The successful worker and Hammer publication receipts include
`scopeObservation` when there are out-of-diff paths.

Touched documentation now cites public PRs or describes the prior behavior
directly. Existing section links still resolve through compatibility anchors,
and the regression fixtures use synthetic repository and launch data.

## Verification

- `npm test --` with the nine affected test files passed all 526 tests.
  Fixtures covered observe and enforce publication, companion admissions,
  CLI status and JSON, re-review at the published head, and the updated prompt
  and configuration. Diff selection classifies the shared config change as
  full-suite work, so validation used explicit file selection.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` completed with three byte-stable
  transcript deliveries.

## Final comment-only remediation

Reviewer notices now follow the governing guidance, omit admitted companions,
render at most 32 paths of at most 240 conservative ASCII characters, and hash
other names. Reviewer context accepts an explicit environment, removing the
observation fixture's global environment mutation. Remaining publication CLI
fixtures use their isolated configuration and state environment.

Hammer clears its prior observation at each publication intent. Native recovery
recomputes scope before resumed verification, preserving the exact-head sidecar
without extending the durable proof shape. Hammer instructions default to the
enforced scope unless supplied context explicitly confirms enforcement is off.
The common remediation prompt again explicitly authorizes reviewer-requested
governance documentation corrections, preserving the live-pack prohibition.
This repairs the custom-template assertion seen in prior-head Node 22 CI.

Offline probes against the deployed Python CFG and shell strict loaders on
2026-12-01 accepted `roles.adversarial.remediation_scope_enforced` both in a
module layer and its local overlay. The strict Python loader also accepted this
PR's complete module config. The shell probe invoked
`modules/worker-pool/lib/agent-os-config-loader.sh --strict` with isolated
`AGENT_OS_CONFIG_PATH` and `AGENT_OS_CFG_MODULES`; both cases exited 0.
This verifies acceptance by the installed readers, not universal compatibility
with older deployments. Moving the key into upstream CFG and removing the
Node-only schema exception remains a superproject follow-up.

The publisher still computes each round's original path set from its supplied
previous reviewed head. Carrying provenance across subsequent rounds and rebases
requires a separate PR-wide baseline contract and is deferred. Historical
validation filenames, including `docs/validation/lac-2093.md`, are intentionally
retained to preserve existing links; the identifier cleanup covers prose.

Prior-head CI run 46764962944 also failed the two retained scope-refusal cases
in `test/remediateexec-01.test.mjs`. Those fixtures need an isolated config with
enforcement enabled. That path is outside this remediation's permitted file
scope, so it remains unchanged and is recorded for operator follow-up.

Final local verification:

- `CI=true npm test -- test/remlabel-publication.test.mjs test/hammer-api-publish-cli.test.mjs test/workflow-push-drift-recovery.test.mjs test/prompt-stage.test.mjs test/config-cfg-parity.test.mjs`
  passed 280 tests.
- `CI=true npm test -- test/follow-up-remediation-reply-path.test.mjs` passed
  12 tests, including the common prompt authorization assertion.
- Lint passed with zero errors; contract typechecking, the offline demo,
  data-model catalog validation (106 entries), and `git diff --check` passed.
- Initial broader targeted runs exceeded their 120/240-second bounds; the
  final six-file validation above completed within its explicit deadlines.
  No full local suite was run.
