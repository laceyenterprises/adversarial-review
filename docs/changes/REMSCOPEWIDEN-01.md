# Remediation scope evidence

## Summary

The remediation publisher accepts exact path citations throughout the final
review body, including its summary and recommendations. Obvious instructions
to leave a path alone cancel its review citation. A test or fixture outside
the original diff can also qualify when it is a regular file on the PR base
and a failed required CI check on the exact source or candidate commit names
it. Code from an earlier remediation round can influence that check's output.
Worker-selected local commands and worker-written validation receipts never
grant scope.
Production paths still require the original diff, a review citation, or an
existing paired-artifact rule. Review citations and failing checks cannot admit
`.github/`, `.githooks/` or `.gitleaks.toml` paths.

## Interface changes

When publication uses either evidence rule, the publisher reports each admitted
path and why it qualified. The Hammer publication comment and the follow-up
remediation outcome comment surface those reasons. The daemon independently
recomputes follow-up disclosures from published changed paths, the captured
review and required CI evidence; the worker sidecar only triggers that read.
Whole Actions job logs do not grant scope. Classic-protection HTTP 403 can
fall back to available ruleset contexts with a diagnostic. Unavailable CI
evidence yields `remediation-scope-unproven`. Hammer uses its existing
retryable publication-read outcome, and follow-up reconciliation can requeue
the round within its transient retry budget. The API publisher checks
scope before every mutation. Scope refusals still report
`remediation-scope-exceeded` with the refused paths in `followUps`.
Disclosure uses the complete compare file inventory even when GitHub caps
the separate commit list.

## Verification

`npm test -- test/hammer-api-publish-cli.test.mjs test/hammer-validation-deferral.test.mjs test/remlabel-publication.test.mjs test/hammer-ci-mirror-validation.test.mjs test/remediation-publication-recovery.test.mjs`
passed all 169 tests across five files in a 600-second bounded foreground run.
`npm run lint` passed with zero errors (147 existing warnings),
`npm run typecheck:contracts` passed, and
`node scripts/validate-data-model-catalog.mjs` validated 108 entries.
`bash demo/research-finding-walkthrough.sh` passed offline with byte-equivalent
transcript assertions. `git diff --check` and the post-rebase duplicate audit
passed. No full local suite was run.

The final integration retains main's declaration refresh rules alongside
review-cited and required-CI evidence. The follow-up producer declaration
tracks the existing retry transition used for an unavailable evidence read.
Focused tests cover exact review scope, unavailable CI evidence, custody
retry, state-machine projection and prompt wording.
