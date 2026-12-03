# Scoped fenced repair retirement

## Summary

Adversarial Review can now verify and retire an exact abandoned same-head
in-place or final-fix reservation after HQ commits both canonical enqueue
fences. Retirement preserves the original epoch and its spend history, and
refuses if custody or the live PR head changed before the committed reread.

Final remediation catches producer CLI `SystemExit` failures and extracts
sanitized refusal tokens across captured stderr lines. Offline regression
coverage exercises the Python producer bridge directly and rejects missing
or malformed project scope and changed-head selectors for both owner families.

## Interface changes

Scoped producer CLI failures consistently return exit 75 from the adapter.
Safe refusal tokens survive leading blank lines and warnings; private
diagnostics remain redacted. Reservation lifecycle and ledger shape are unchanged.

## Verification

Targeted validation: `npm test -- test/retire-legacy-repair.test.mjs`
passed all 78 tests, including five direct Python adapter tests.
Repository guards passed: `npm run lint` (zero errors; 147 existing warnings),
`npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`,
and `git diff --check`.
