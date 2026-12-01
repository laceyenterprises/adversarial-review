# Remediation scope evidence

## Summary

The remediation publisher accepts exact path citations throughout the final
review body, including its summary and recommendations. A test or fixture
outside the original diff can also qualify when a failed local check on the
closer's clean candidate or an exact-head required CI check names that path.
Production paths still require the original diff, a review citation, or an
existing paired-artifact rule. Review citations and failing checks cannot admit
`.github/` paths.

## Interface changes

When publication uses either evidence rule, the publisher reports each admitted
path and why it qualified. The Hammer publication comment and the follow-up
remediation outcome comment surface those reasons. Scope refusals still report
`remediation-scope-exceeded` with the refused paths in `followUps`.

## Verification

The affected publisher, validation, prompt and comment tests passed with
synthetic evidence. `npm run lint` passed with zero errors, and
`npm run typecheck:contracts` passed.
