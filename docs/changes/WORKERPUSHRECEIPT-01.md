# Worker push publication receipts

## Summary

The hammer Git route recognizes the configured `workerpush::` URL and Git's
`github.com:owner/repo.git` porcelain destination. A same-repository push
records a receipt when porcelain confirms the exact update or readback
returns the candidate head.

## Interface changes

None.

## Verification

- An offline Git 2.54.0 push through a stub remote helper printed
  `To github.com:example-org/example-repo.git`.
- `npm test -- test/hammer-api-publish-cli.test.mjs` covers receipt creation
  from porcelain and readback, and rejects a mismatched destination.
