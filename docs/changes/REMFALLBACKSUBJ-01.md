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
  fallback returns `fellBack: true` with `from`/`to`. When a fallback is
  temporarily unavailable, the resolver returns a timed hold with
  `no-available-fallback` or `remediation-lane-unrunnable-in-mode`. It uses the
  earliest fallback quota reset within the hold window and holds for one
  window if no reset is known. If every candidate is ruled out, the primary
  refusal stops the job. `skipped` lists the candidate reasons in both cases.
- A refused primary skips token-pool selection, automatic Codex account
  selection and Claude primary account-lane selection. Each of these could
  re-pick an account from the refused family.

The refused fallback is not promoted to primary. Promotion would bypass the
next-round reviewer rule. With the live order
`[remediator-codex-corp, remediator-claude, codex]`, a promoted Claude
remediator would remediate a PR that Claude reviews.

`resolveClaimedRemediatorRouting` logs lane mode refusals and preserves the
resolver's hold decision. Its post-resolution subject guard checks candidates
selected to run.

## Interface changes

- Subject-refused holds may now carry `skipped: [{ workerClass, reason }]`.
  Holds with no refused fallbacks keep the previous shape.
- A subject-refused primary that falls back reports the subject refusal in
  `capSource`, even if a prior retry recorded infrastructure failure.
- A timed hold identifies the fallback for quota revalidation. A refused
  primary's quota reset is excluded from fallback metadata and hold timing.

## Verification

- `npm test -- test/remfallbacksubj-01-subject-refused-primary.test.mjs` covers
  a capped fallback, mode refusal, permanent reviewer exclusion, earliest
  fallback reset, audit attribution and daemon requeue without a round charge.
- `npm test --` with all 20 test files that import
  `src/remediation-worker-class-fallback.mjs`: 490/490 pass.
- `npm run lint`: 0 errors. `npm run typecheck:contracts`: clean.
