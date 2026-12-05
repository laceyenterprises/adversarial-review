# Reword quotes of a PR's own public text instead of holding the review

## Summary

A completed review that quoted a sentence or identifier from the PR's own
change note, diff, title or description was held from posting by the
public-hygiene scan, even though that text was already public. A held
exact-head review has no same-head retry lane, so the PR parked.

When the final scan still reports a conclusive text hit, the publisher now
applies one more deterministic rendering pass before holding. On the hit line
only, and only for `Problem`, `Why it matters` and `Recommended fix` lines
inside the Blocking or Non-blocking sections, each inline-code span or quoted
span (`"..."`, `“...”`) whose text appears verbatim in the PR's public content is
replaced with a neutral pointer: `the quoted text in <File> lines <Lines>`
using that finding's own File/Lines values, or `the text quoted from the PR
description` when the text lives only in the title or body. Public content is
the added and removed lines of the reviewed diff plus the PR title and body,
passed in by the reviewer from data it already holds. No model is called.

The whole reworded candidate is scanned again. Only a clean result is published,
through the same exact-head GitHub write, capture and attestation as before, and
`reviewer.public_hygiene_reworded` is logged with the repository, PR, head, line
and number of spans replaced, never the text. Any remaining hit, any span that
is not verbatim PR content, and any hit in a title, File/Lines bullet, code fence,
verdict or attribution holds exactly as before and retains the original review.

## Interface changes

`assertPublicSafeReview` accepts an optional `publicContent`
(`{ diff, title, body }`); without it behaviour is unchanged. The reviewer
supplies it through the existing hygiene options. `src/review-comment-body.mjs`
exports `renderReviewWithoutQuotedPublicText`. The scanner, its configuration,
inconclusive-scan handling (`clean-scan-unconfirmed`), and hold custody,
settlement and gate behaviour are unchanged. Redelivery of a retained
generation carries no public content and so does not reword.

## Verification

`test/public-hygiene-reword.test.mjs` uses synthetic fixtures and a stub
scanner. It covers: a quoted identifier present in the diff is reworded and
published with every title, File/Lines bullet and the verdict intact, with the
reworded event logged; the same quote absent from the diff, title and body is
held; hits in a code fence, File/Lines bullet, title or verdict are held; a
reworded body the stub still flags is held and never published; an inconclusive
rescan holds as `clean-scan-unconfirmed`; and the reviewer post path publishes
the reworded body for the exact head with attestation.
