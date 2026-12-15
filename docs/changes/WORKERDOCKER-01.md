## Summary

All code-PR remediation stages forbid local containers and VMs, direct workers to build or type-check for the target platform, and leave platform-only test execution to PR CI. Workers list the platform-only tests they compiled in their remediation replies.

**Interface changes** — None.

**Verification** — `npm test -- test/prompt-stage.test.mjs` passed all 17 tests. `npm run lint`, `npm run typecheck:contracts`, and `bash demo/research-finding-walkthrough.sh` passed.
