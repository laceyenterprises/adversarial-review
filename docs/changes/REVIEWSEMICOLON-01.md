# REVIEWSEMICOLON-01 — SEV2 review findings demoted over punctuation

## Summary

The blocking-evidence parser required `;` immediately before `Wrong outcome:`.
Period-separated findings with a concrete trigger and outcome were moved to
Non-blocking as `missing-behaviour`. When the last blocker moved, a standalone
`Request changes` became `Comment only`, which could let the reviewed head
merge with evidence of an unresolved defect.

When the verdict said `One blocking issue remains`, grounding preserved the
prose. `verdictConsistency` marked the empty blocking section inconsistent
and the blocker count unknown. Merge eligibility refused with
`verdict-not-settled-success` and `blocking-findings-unknown`. Under non-strict
policy the closer could defer the demoted card to the findings batch. With no
edit to publish, the close controller retried the same reviewed head and the
same refusal. The fixture reproduces that refusal for a genuine demotion, so
the stuck state could survive the punctuation fix alone.

## Impact

The December 21, 2026 probe covered 166 PRs updated since
2026-12-19T10:00Z across agent-os, rundix, adversarial-review and agentpaddock.
It reported 186 `missing-behaviour` demotions. Of those, 183 contained both
labels without the required semicolon, two lacked a label and one was reported
as using the semicolon form. The 183 cards appeared on 74 PRs, of which 62
merged. Sixteen merged at the exact head reviewed with those cards, accounting
for 40 demotions. The probe reported the same pattern in captured reviewer
passes on almost every day since at least November 7, including 119 of 125 on
November 8.

### Findings on the affected merge heads

Posted reviews confirmed 34 of the 40 cards. The configured GitHub reader
could not resolve the three Rundix PRs, which account for the other six cards.

- 3 in [adversarial-review #2357](https://github.com/laceyenterprises/adversarial-review/pull/2357)
- 3 in [adversarial-review #2358](https://github.com/laceyenterprises/adversarial-review/pull/2358)
- 4 in [adversarial-review #2359](https://github.com/laceyenterprises/adversarial-review/pull/2359)
- 8 in [agent-os #12768](https://github.com/laceyenterprises/agent-os/pull/12768)
- 4 in [agent-os #12775](https://github.com/laceyenterprises/agent-os/pull/12775)
- 1 in [agent-os #12776](https://github.com/laceyenterprises/agent-os/pull/12776)
- 1 in [agent-os #12783](https://github.com/laceyenterprises/agent-os/pull/12783)
- 2 in [agent-os #12794](https://github.com/laceyenterprises/agent-os/pull/12794)
- 1 in [agent-os #12795](https://github.com/laceyenterprises/agent-os/pull/12795)
- 1 in [agent-os #12798](https://github.com/laceyenterprises/agent-os/pull/12798)
- 3 in [agent-os #12799](https://github.com/laceyenterprises/agent-os/pull/12799)
- 1 in [agent-os #12801](https://github.com/laceyenterprises/agent-os/pull/12801)
- 2 in [agent-os #12829](https://github.com/laceyenterprises/agent-os/pull/12829)
- Six across [Rundix #563](https://github.com/laceyenterprises/rundix/pull/563),
  [#576](https://github.com/laceyenterprises/rundix/pull/576) and
  [#598](https://github.com/laceyenterprises/rundix/pull/598) combined.

## Interface changes

A trigger label must precede an outcome label, and each value must contain
a letter or digit. Earlier label mentions do not invalidate a later pair. The shared evidence
prompt uses a period and permits punctuation and line breaks between the
labels. Blocking citations still have to resolve at the reviewed head.

`blockingEvidenceReason` is the sole production caller of
`hasFailingBehaviour`. It checks the Markdown Problem field in
`groundBlockingFindingsAtHead`, used by `reviewer.mjs` and
`reviewer-spawn-settle.mjs` before review delivery. Its other caller,
`groundArgusReviewEvidence`, checks the JSON `detail` field before Argus composes
its verdict. Both consumers use the same labels and benefit from accepting
both values across separator styles.

The hammer prompt requires the closer to repair or disprove every finding
marked `demoted from blocking`. The edit-plan helper permits cited repairs and
rejects deferral under non-strict policy. Disproofs are recorded with exact-head
evidence. An inconsistent verdict with no repair to publish stops for operator
follow-up on a fresh exact-head review.

## Verification

- `npm test -- test/review-evidence.test.mjs` before the fix reproduced
  `missing-behaviour` on a Problem excerpt from the review at `a75ba16ccc91`.
  The same run confirmed the genuine-demotion eligibility refusal.
  [agent-os #12825 review](https://github.com/laceyenterprises/agent-os/pull/12825#pullrequestreview-6438494368)
- After the fix, all 27 tests in `npm test -- test/review-evidence.test.mjs`
  passed. `npm run lint` reported zero errors, `npm run typecheck:contracts`
  passed, and `bash demo/research-finding-walkthrough.sh` produced three
  byte-stable deliveries.
- `npm test -- --base origin/main` expanded to 972 files because the reviewer
  prompt is shared. I stopped the serial fallback because it exceeded the
  local validation budget based on recorded suite runtimes. Eight targeted
  suites passed, including `test/watcher-claim-loop.test.mjs`. The ninth,
  `test/hammer-prompt-contract.test.mjs`, passed all seven tests on rerun after
  updating its deferral assertion.
- The posted reviews of the three candidate PRs contained no semicolon-form
  Problem with a `missing-behaviour` grounding tag. The demoted semicolon-form
  card on #12790 was tagged `unverified at head (quoted code absent)`. Its
  separate location-grounding check could not find the quotation at
  `84284501c33b`. A different card in that review was tagged `missing-behaviour`.
  The semicolon-form card in #12793's later review stayed blocking. The posted
  evidence leaves the probe's single semicolon-form `missing-behaviour` count
  unverified.
  [#12778](https://github.com/laceyenterprises/agent-os/pull/12778#pullrequestreview-6432520172),
  [#12790](https://github.com/laceyenterprises/agent-os/pull/12790#pullrequestreview-6434113513),
  [#12793](https://github.com/laceyenterprises/agent-os/pull/12793#pullrequestreview-6434412275)
