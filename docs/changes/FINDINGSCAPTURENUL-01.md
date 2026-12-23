# Review body escape fidelity

## Summary

The exact-head review writer sends literal `\u0000` text and actual ESC
characters intact to GitHub's transport boundary. The capture records the
same body, and findings identity accepts it.

A loopback endpoint confirmed that `gh api` 2.102.0 sends the original JSON
bytes. The endpoint returned the same JSON, and the CLI rendered the literal
`\u0000` as `\^@` on stdout for both POST and GET. An actual ESC in the JSON
was rendered as `^[`. The rewrite occurs in CLI output after the HTTP
response, so a CLI read can make an intact stored body appear different.

## Interface changes

The follow-up fixes this rewrite on AMA closure reads by decoding GitHub
REST responses directly. [FINDINGSCAPTURENUL-02](FINDINGSCAPTURENUL-02.md)

## Verification

- `npm test -- test/review-body-capture.test.mjs test/reviewer-exact-head-post.test.mjs test/advisorysettle-06.test.mjs`
  passed all 54 tests with one worker.
- A loopback fixture exercised `gh api --input -` on POST, raw GET output,
  and GET with `--jq .body`. The request bytes matched the input and all
  three stdout forms showed the caret rewrite.
