# Historical source preservation after final repair

## Summary

Agent OS PR 11762 passed preservation for `worker_pr_state.py` at
`d6cf37ad54100b576aaf2683641800a0de460a59`. It refused
`9a4346f3166e8f067cacee6565d366613d87a75b` at merge-base ranges 35–36 and
72–73. Both heads contain blob `71f419e42143233f0262934c7772b6541225f5da`.
The first repair commit, `056a61e7b54f97dbd7a8278778753288dcca9bb4`, added a
`mergedAt` fallback in that file. The second commit removed it and restored
the earlier blob. [Head comparison](https://github.com/laceyenterprises/agent-os/compare/d6cf37ad54100b576aaf2683641800a0de460a59...9a4346f3166e8f067cacee6565d366613d87a75b)

Both heads descend from protected author head
`d56bb4e17984b436576f85ffa22633d4307000f0`, the first Hammer commit's first
parent. The comparison merge base at both heads is
`afb1d1ed705f846ae100b47064ee0db09f53ae21`. It descends from the protected
merge base `826946ceab8f596b823e9d82cba9178f2e944278`. Projecting both final
trees against that earlier base preserves the original range coordinates.

The earlier pass used Gemini's contextual reversal review 6162069148. A
consumed review intent ties the posted review to `d6cf37a` and records
protected-head spans 25–44 and 48–49, both attributed to `d6cf37a`. The
receipt authorizes those ranges at `d6cf37a`. The current head has no
corresponding contextual review receipt.
[Gemini review](https://github.com/laceyenterprises/agent-os/pull/11762#pullrequestreview-6162069148)

The older lane commit `bc85576a9e1e` cites Codex review
`PRR_kwDOR6Em7c8AAAABarnDqg` on `ad036e77d0ff`. That reviewed commit diverges
from the lane commit's parent `5cb77518533e`. The stopped job binds the cited
review head and a Codex launch, but the verified canonical chain has no
produced row for `bc85576a9e1e`. The worker reported a signing failure on
the pre-rebase publication `4a202bdbd08a`. The same missing-attestation
diagnostic was already present in the earlier Hammer stop. The canonical
chain verifies a different lane commit, `a74116b55432`, against its own
job and review head `9f49295e93de`. Neither lane commit changes
`worker_pr_state.py`. [Worker publication](https://github.com/laceyenterprises/agent-os/pull/11762#issuecomment-7214959411)
· [Earlier Hammer stop](https://github.com/laceyenterprises/agent-os/pull/11762#issuecomment-7363525593)

## Interface changes

None. The authority that made the earlier head pass was issued for that
head. The current refusal follows the existing source-preservation contract.

## Verification

Replayed the protected path from immutable GitHub blobs with the original
merge-base bounds, live review snapshots, read-only review intent and job
records, and verified attestation reads. The scoped replay passed on `d6cf37a`
using the contextual review receipt and reproduced both refusals on `9a4346f`.
GitHub denied a branch-protection metadata read in the broader replay, so
these results cover the reported source file.

The offline tests cover both forms of authority. A fresh exact-head evaluation
retains a historical lane citation after a disjoint repair while its produced
attestation and owner still verify. Missing authority blocks both the closer
and daemon. A valid contextual review passes on its reviewed head, and the
same protected scope refuses on a later disjoint head without historical
authority, even when supplied with the previous contextual receipt.

`npm test -- test/primary-gate-review.test.mjs test/lanereversal-01.test.mjs`
passed 71 tests. `npm run lint` reported zero errors and 147 warnings.
`npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`
and `git diff --check` passed.
