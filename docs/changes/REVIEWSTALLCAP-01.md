# Reviewer capacity refusals during stalls

## Summary

A synthetic Codex JSONL tail ending with a reconnect-at-capacity error
reproduced `reviewer-stalled` in `classifyReviewerFailure` in
`src/adapters/reviewer-runtime/cli-direct/classification.mjs` and
`reviewerSignalAwareFailureClass` in
`src/adapters/reviewer-runtime/cli-direct/index.mjs`. The existing
`hasTerminalProviderCapacitySignal` in `src/provider-capacity-signal.mjs`
already recognizes that event.
This builds on the watchdog introduced in
[REVIEWSTALL-01](../../src/adapters/reviewer-runtime/changes/REVIEWSTALL-01.md).

REVIEWSTALLCAP-02 implements the reclassification at both CLI-direct
classification sites. Both read the terminal diagnostic in each captured
stream, skipping trailing Node stack frames. A subprocess report that embeds
both tails prefixes each captured line with its stream before classification.
In an older report that starts with an unescaped stdout section, a later
`stderr tail:` line cannot prove stderr provenance. Only typed JSON events
establish JSONL mode for a stream. If stderr is absent, the
classifiers use the available classification text. Quota markers specific to
provider diagnostics require stderr or a structured stdout error. Terminal hard quota
evidence uses the existing `quota-exhausted` hold, including when the
provider reports HTTP 429. Other terminal capacity evidence is classified
`provider-overloaded`. Stalls without either signal remain `reviewer-stalled`.
The existing overload settlement switches reviewer families after one capacity
refusal on the same head:

- `settleReviewerAttempt` in `src/reviewer-spawn-settle.mjs` records the failure
  with `recordCascadeFailure` and calls `markPendingUpstream`. The corresponding
  SQL in `src/review-state-db.mjs` increments `infra_auto_recover_attempts` and
  leaves `review_attempts` untouched.
- `shouldBackoffReviewerSpawn` in `src/reviewer-cascade.mjs` honors the recorded
  retry window for the PR, including when the watcher selects an alternate.
- `reviewerExecFailureSignal` in `src/reviewer-route-selection.mjs` considers
  both the recorded overload count and a row-derived count of
  `infra_auto_recover_attempts + 1`. After one overload those counts are one
  and two, respectively. The higher count meets the default threshold of two
  on the same head and reviewer family.

## Interface changes

None.

## Verification

- `test/reviewer-stall.test.mjs` checks terminal diagnostics through both
  classifiers, including captured streams carried across the child boundary.
- `test/watcher-claim-loop.test.mjs` checks that the execution-failure threshold
  keeps an overdue Gemini re-review away from an overloaded Codex target under
  both max-wait and depth pressure. The original synthetic settlement probe
  also observed zero normal attempts, active backoff and a failure count of two
  after one overload. Any change to this threshold behavior needs to account
  for the increment from `markPendingUpstream` and the selector's additional
  `+ 1` on the same head and reviewer family.

## REVIEWSTALLCAP-03

Always-on Gemini keeps an overdue review when the replaced reviewer is
excluded or its same-head execution failures meet the existing fallback
threshold. Previously, max-wait could send the review back to Codex after a
capacity refusal. A healthy, eligible replacement still receives the spill.
The poll admission tests cover all three cases with synthetic data.

Wait, depth and burst now check the same execution-failure threshold before
reserving spill capacity. Gemini saturation and engaged depth can no longer
send the review back to the overloaded Codex target. The check allows an
eligible alternate Codex account when the recorded failure was quota exhaustion.
The wait decision identifies excluded and failure-threshold spill targets.
