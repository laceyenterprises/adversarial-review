# REMFALLBACKSUBJ-01: a subject-refused primary remediator walks the fallback chain

## Summary

`resolveRemediationWorkerClassWithFallback` returned a hold as soon as
`remediationSubjectRefusal` refused the primary. For example, a recovered
`[codex]` build refuses the `codex` primary with `builder-cannot-remediate-own-pr`.
No fallback was evaluated, so rescue reported
`remediator-codex-corp: not-evaluated, gemini: not-evaluated` and the closure
sweep kept listing the PR as ownerless.

The resolver now computes the subject refusal once over the primary and every
declared fallback:

- If every candidate is refused, it returns the same hold as before:
  `{ workerClass: primary, hold: true, fellBack: false, reason: <primary refusal> }`.
  It also adds `skipped`, which names each refused fallback.
- Otherwise, the refused primary is treated as capped (`capSource` = its
  refusal). The legacy fallback walk then runs with its existing next-round
  reviewer, quota, corporate-twin availability and mode rules. A runnable
  fallback returns `fellBack: true` with `from`/`to`. If nothing can run, the
  resolver holds with `no-available-fallback`, and `skipped` lists every
  class's real refusal.
- A refused primary skips token-pool selection, automatic Codex account
  selection and Claude primary account-lane selection. Each of these could
  re-pick an account from the refused family.

The refused fallback is not promoted to primary. Promotion would bypass the
next-round reviewer rule. With the live order
`[remediator-codex-corp, remediator-claude, codex]`, a promoted Claude
remediator would remediate a PR that Claude reviews.

`remediationSubjectRefusal` semantics are unchanged. The post-resolution
subject guard in `resolveClaimedRemediatorRouting` remains the final check.

## Interface changes

- Subject-refused holds may now carry `skipped: [{ workerClass, reason }]`.
  Holds with no refused fallbacks keep the previous shape.
- A subject-refused primary that falls back reports `capSource` set to the
  subject refusal.

## Verification

- `npm test -- test/remfallbacksubj-01-subject-refused-primary.test.mjs`: 6/6
  pass. All 6 fail against the base resolver.
- `npm test --` with all 20 test files that import
  `src/remediation-worker-class-fallback.mjs`: 490/490 pass.
- `npm run lint`: 0 errors. `npm run typecheck:contracts`: clean.
