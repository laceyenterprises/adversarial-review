# Remediation reply delivery for routed repositories

## Summary

Forward broker connection settings to the comment adapter so routed reviewer
roles can resolve credentials for the target repository.

## Interface changes

Terminal `commentDelivery` records include the redacted adapter failure and
exit code in `error` and the redacted stderr tail in `stderr`.

## Verification

With broker and GitHub transports stubbed, the deployed adapter returned exit
77 before the write without the broker secret-file setting. With the setting
forwarded, it reached the stubbed comment write once.

`npm test -- test/pr-comments.test.mjs test/comment-delivery.test.mjs` passed
all 157 tests.
