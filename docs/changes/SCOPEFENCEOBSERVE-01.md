# SCOPEFENCEOBSERVE-01 — Observe out-of-diff remediation paths

## Summary

The scope fence defaults to observe for ordinary paths. The guarded worker,
Hammer and auth-recovery publishers refuse out-of-diff protected CI and hook edits before
publication, including before selection of a workflow-capable push route. In
both modes, worker instructions reserve workflow and CI gate changes for
operators. Prompts ask workers to record ordinary additional edits and their
reasons in `followUps[]`.

## Interface changes

The review service reads `remediation-scope.json` from its state directory.
`{"enforced":true}` activates `remediation-scope-exceeded` refusals for ordinary
out-of-scope edits. Hammer lists necessary additional repair paths and the
reason for each under **Follow-ups**. Publication applies the configured
policy. On refusal, Hammer keeps the local commit and lists every refused
path and proposed fix under **Follow-ups**.
The native scope companion prints `remediation-scope-observed` JSON and exits
0 when observe mode permits the change. Scope refusals exit 3 with the refusal
JSON in either mode. The successful worker and Hammer publication receipts include
`scopeObservation` when there are out-of-diff paths.

Touched documentation now cites public PRs or describes the prior behavior
directly. Existing section links still resolve through compatibility anchors,
and the regression fixtures use synthetic repository and launch data.

## Initial implementation verification

- `npm test --` with the nine affected test files passed all 526 tests.
  Fixtures covered observe and enforce publication, companion admissions,
  CLI status and JSON, re-review at the published head, and the updated prompt
  and configuration. Diff selection classifies the shared config change as
  full-suite work, so validation used explicit file selection.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` completed with three byte-stable
  transcript deliveries.

## Review follow-up

Reviewer notices follow the governing guidance, omit admitted companions and
bound filename output. The context builder accepts a fixture environment.
Hammer clears its earlier observation at publication intent. Native recovery
saves the scope result alongside its update proof and reuses it when verifying
the published head. PR-scoped history carries unadmitted observations through
later rounds and rebases and keeps them outside the allowed baseline. The
scope check retains main’s generated-sibling and declaration admissions.

The Agent OS CFG parity gate’s Python check rejected the proposed shared YAML
key with `unknown key (strict schema)`. The service-only policy file keeps the
key out of the shared module and local layers. The gate’s Python and shell
checks passed with the repaired module and again with an isolated valid local
override. The Node schema again matches CFG without an exception. Historical
validation filenames are intentionally retained to preserve existing links.
Public-facing descriptions cite the PR.

The two retained-round refusal cases flagged by prior CI still need to enable
enforcement in per-test state directories. The deployed strict publication
preflight refused `test/remediateexec-01.test.mjs` as a path outside this
repair's scope.


The closeout keeps native verification available for legacy proofs of an
already attempted push. A fresh push still requires scope authorization.
An observed-only diff can remain nonempty, and corrupt history yields a
named scope-read refusal while valid current observations remain visible to
reviewers. Successful scope checks emit an observation only when paths
outside the original diff exist.
