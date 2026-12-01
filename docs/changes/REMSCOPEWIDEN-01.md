# Remediation scope evidence

## Summary

The remediation publisher accepts exact path citations throughout the final
review body, including its summary and recommendations. Any plausible exact
path mention grants scope, even a negative instruction or quotation; this is
lexical citation matching, not interpretation of reviewer intent. A test or fixture
outside the original diff can also qualify when a failed required CI check on
the exact source or candidate commit names that path. Worker-selected local
commands and worker-written validation receipts never grant scope.
Production paths still require the original diff, a review citation, or an
existing paired-artifact rule. Review citations and failing checks cannot admit
`.github/` paths.

## Interface changes

When publication uses either evidence rule, the publisher reports each admitted
path and why it qualified. The Hammer publication comment and the follow-up
remediation outcome comment surface those reasons. The daemon independently
recomputes follow-up disclosures from published changed paths, the captured
review and required CI evidence; the worker sidecar only triggers that read.
Whole Actions job logs do not grant scope. Classic-protection HTTP 403 can
fall back to available ruleset contexts with a diagnostic; failed evidence
collection logs a diagnostic and grants no CI scope. The API publisher checks
scope before every mutation. Scope refusals still report
`remediation-scope-exceeded` with the refused paths in `followUps`.

## Verification

`npm test -- test/hammer-api-publish-cli.test.mjs test/hammer-validation-deferral.test.mjs test/remlabel-publication.test.mjs test/hammer-ci-mirror-validation.test.mjs test/remediation-publication-recovery.test.mjs`
passed all 169 tests across five files in a 600-second bounded foreground run.
`npm run lint` passed with zero errors (147 existing warnings),
`npm run typecheck:contracts` passed, and
`node scripts/validate-data-model-catalog.mjs` validated 108 entries.
`bash demo/research-finding-walkthrough.sh` passed offline with byte-equivalent
transcript assertions. `git diff --check` and the post-rebase duplicate audit
passed. No full local suite was run.
