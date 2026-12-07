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
  earliest applicable reset within the hold window and holds for one window
  if no reset is known. Permanent reviewer exclusions apply before mode,
  registry or account availability checks. If every candidate is ruled out,
  the primary refusal stops the job. `skipped` lists the candidate reasons in
  both cases.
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
- A confirmed direct fallback cap or an existing reset-window hold identifies
  the fallback for early quota revalidation. Missing quota evidence, mode,
  registry, account and alternate-reviewer dependencies use
  `remediator-fallback-deferred` and retry at the deadline. Claude account holds
  and Gemini alternate-reviewer holds use the earliest applicable account reset.
  A refused primary's reset is excluded from fallback timing.
- Follow-up lifecycle edges `.08` and `.10` describe terminal subject refusal
  and budget-neutral fallback retry respectively. The existing `refusals`
  smoke verifies both edges and the fallback reclaim.

- The claim sweep restores ordinary unfinished claims after the stale
  threshold. A fallback hold whose rename keeps failing remains available
  for sweep recovery with its original deadline and retry action. A busy queue
  lock gets bounded retries, then the prepared payload is stored separately
  for sweep recovery against the same claim file. Retryable prepared-record writes
  use the same bounded retry policy. Follow-up creation assigns a generation ID
  and reserves filenames across active and terminal records. A live or archived
  terminal receipt for the same generation takes precedence over recovery or
  finalization, including when the archive runs before the claim sweep.

## Verification

- State projection review confirmed that the existing `in_progress` to
  `pending` budget-neutral fallback edge still owns the resumed hold. Claim
  and cancellation keep their existing edges and require a matching pending
  snapshot before moving or rewriting the job. Terminal states and smoke
  commands stay the same.

- The fallback suite also covers cancellation or replacement during early
  quota revalidation, retaining an explicit advisory retrigger through a
  fallback hold, and resuming an interrupted hold while continuing the sweep.
  It also covers recovery after a terminal receipt commits and the consumer’s
  budget-neutral deferral when another process holds the queue lock.

- The fallback test suite verifies that a cancellation at the pending rename
  sees the complete hold and leaves no claimable job. It also verifies that a
  failed Gemini alternate-reviewer lookup refunds the round and recovers at the
  retry deadline.
- `npm test -- test/remfallbacksubj-01-subject-refused-primary.test.mjs` covers
  a capped fallback, mode refusal, permanent reviewer exclusion, earliest
  fallback reset, audit attribution, budget-neutral requeue, and claim
  admission before and at a retry deadline.
- `npm test -- test/smv.test.mjs` exercises the registered `refusals` smoke.
- The prior remediation recorded 490 passing tests across the 20 importer
  test files, zero lint errors, and a clean contract typecheck.
