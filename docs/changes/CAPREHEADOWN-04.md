## Summary
HQ rejected the colon in cap-rehead keys before creating a launch. Dot-separated keys allow recovery on the next eligible tick.
## Interface changes
Inconclusive submissions keep the same reservation and retry at a capped interval. Refusals report the exit code and redacted stderr.
## Verification
The deployed HQ validator under the watcher plist environment rejected both archived keys and accepted their corrected forms. `npm test -- test/cap-rehead.test.mjs` passed, covering redaction, backoff and terminal refusal.
