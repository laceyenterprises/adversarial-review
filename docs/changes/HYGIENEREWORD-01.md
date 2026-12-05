# Reword quotes of a PR's own public text instead of holding the review

A conclusive public-hygiene hit on finding prose can trigger citation cleanup
and a full rescan. If a conclusive hit remains, the publisher can replace one
inline-code or quoted span on the reported `Problem`, `Why it matters`, or
`Recommended fix` line in the Blocking or Non-blocking section. When the line
contains several quotes, one scan of the isolated quotes must identify a span
under the same rule. The replacement points to a unique line and column range
in the added or removed side of the reviewed diff, the PR title, or the PR
body. Other quotes stay intact so the reader can still distinguish the trigger,
observed result, and expected result.

The publisher scans the complete candidate before writing. A clean result
permits the exact-head GitHub write, capture, and attestation with identical
review text. `reviewer.public_hygiene_reworded` logs the repository, PR, head,
line and replacement count. Ambiguous source evidence, a remaining hit, or an
unconfirmed complete scan follows the existing private hold path.

`assertPublicSafeReview` accepts `publicContent` or a lazy `loadPublicContent`
callback. The direct reviewer supplies its diff, title and body when its PR
context matches the reviewed head. Redelivery of a retained generation uses
this same publication call and can apply quote recovery with that content.
Caller-post delivery reads PR context only when quote recovery is possible,
requires the reviewed head in that context, and reads the diff by base and head
commit IDs. Unavailable or mismatched content leaves the scan refusal in place.

`test/public-hygiene-reword.test.mjs` covers distinct operands, ambiguous source
locations, protected Markdown regions, inconclusive scans, and the combined
citation and quote recovery sequence. It verifies exact-head caller-post
publication, capture and attestation on a clean scan and zero writes on final
refusal or a moved content head.
