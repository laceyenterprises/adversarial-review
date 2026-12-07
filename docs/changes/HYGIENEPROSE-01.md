# Reword host-specific tokens in the reviewer's own prose instead of holding

HYGIENEREWORD-01 replaces quotes of a PR's own public text. A conclusive hit can
also come from the reviewer's own wording, for example an explanation that
writes an absolute temporary-directory path. That is not a quote of the PR, so
the quote pass cannot resolve it and the review was held with
`safe-rendering-unproven`.

After the quote pass, if the full scan still reports a conclusive text hit,
`renderReviewWithoutHostPaths` rewrites that one line deterministically, with no
model call. It applies only to the `Problem`, `Why it matters` and
`Recommended fix` lines in the Blocking or Non-blocking sections and to lines of
the Summary paragraph. Lines in code fences, titles, `File` and `Lines`
bullets, the verdict and attribution are never touched, and a line with
ambiguous inline-code delimiters is left alone.

Host-specific tokens are absolute paths with two or more segments, `~` and
`$HOME` forms, `%VAR%` forms and drive-letter paths. The publisher scans
eligible tokens on isolated lines and requires the same scanner rule to
identify the span. Only that span becomes a neutral description, such as
"the OS temporary-directory path", "a user home-directory path" or "an absolute
host path". Sentence punctuation and unflagged operands stay verbatim.
Composite inline code, quoted paths with ambiguous boundaries and quotes
with ambiguous PR source locations keep the hold.

The publisher rescans the complete candidate once. A clean result is published
exactly as in the quote path, and `reviewer.public_hygiene_reworded` logs the
repository, PR, head, `kind: "reviewer-prose"`, the line and the span count,
never the text. A remaining hit, a hit outside finding prose, or an inconclusive
rescan follows the existing private hold path, and no body is published without
a clean full scan. The scanner, its configuration and the hold record contract
are unchanged.

`test/public-hygiene-reword.test.mjs` covers the reword and its log, the
temporary, home and drive-letter forms, the Summary paragraph, a line combining
a PR quote with a reviewer path, protected regions and remaining hits. The
exact-head publication fixtures verify that the expected value survives and
that an inconclusive full rescan prevents publication.
