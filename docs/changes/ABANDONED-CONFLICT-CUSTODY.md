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
