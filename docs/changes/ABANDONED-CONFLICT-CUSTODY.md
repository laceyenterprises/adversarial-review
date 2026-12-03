# Retire an abandoned conflict repair independently of review

The existing same-head ledger-absence retirement accepts a recorded project
when it matches the exact pending reservation and the committed fence receipt.
The same HQ producer and PR locks verify global launch-family absence and
competing custody. This leaves the PR ready for ordinary rescue after
retirement, with its review and repair history intact.

Use the unchanged-head `--ledger-absence` procedure with matching base and
current heads and both producer and consumer deployed. The recorded project
travels in the confirmation and receipt. HQ still checks the entire owner
family across projects before it commits the owner and epoch fences.

## Final review remediation

Project identifiers accepted by retirement now start with an ASCII alphanumeric
character, followed by up to 255 ASCII alphanumeric, underscore, dot or hyphen
characters. Dot segments and leading dots or hyphens refuse retirement.
Negative regression coverage checks receipt-only projects, malformed recorded
projects, existing fence receipt fields and scoped retirement without
`--ledger-absence`; rejected attempts preserve the ledger.

Verification: `npm test -- test/retire-legacy-repair.test.mjs` passed all
72 tests. `npm run lint` passed with zero errors (existing warnings),
`npm run typecheck:contracts` passed, and
`bash demo/research-finding-walkthrough.sh` passed offline.
