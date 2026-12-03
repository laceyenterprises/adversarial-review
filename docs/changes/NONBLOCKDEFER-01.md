# Defer advisories after exact-head review

## Summary

`code-pr` and `research-finding` can merge an exact-head Comment-only or
Approved review with zero blocking findings and green required CI. The daemon
queues advisory findings in the existing FINDINGS backlog before merge. The
follow-up queue releases advisory-only jobs before starting a remediation
round. `code-pr-security` continues to remediate advisories.

## Interface changes

The two domain policies set `strictNonBlockingRemediation` to `false`. The
strict-mode approval and terminal-evidence rules still apply. The `code-pr`
clone references beginning with `~/` resolve relative to the invoking user's
home by default. Set `ADVERSARIAL_CLONE_REFERENCE_HOME` to an absolute service
home when different accounts share a cache. Both consumers
(`cloneRemediationWorkspace` and AMA derived-artifact collection) use
`loadDomainConfig` and honor the override. Absolute references in
`domains/code-pr.json` work independently of this setting. Workspace cloning
warns and falls back to a network clone when the optional reference is
unavailable.

Domain resolution fails closed when PR identity, the database or the review row
is missing; only an existing legacy row with a null domain inherits `code-pr`.
Read-only lookups wait up to one second for SQLite locks. Explicit caller
strictness wins over domain defaults. Stale-head policy retains strict advisory
requirements, and docs fast paths do not capture advisories from an older review.
Advisory-only deferred merges require real green CI; they cannot use the no-CI
bootstrap exception while strict mode is on.

## Verification

The watcher daemon fixture checks the backlog at the merge command. The
follow-up claim fixtures verify zero rounds for the deferring domains and
admission for the security domain.

Final remediation added missing-domain, SQLite-contention, explicit-policy,
stale-head and docs-fast-path regressions. The three focused suites
(`strict-settled-remediation`, `daemon-next-action` and
`watcher-daemon-clean-merge`) pass all 206 tests. `npm run lint` reports zero
errors; `npm run typecheck:contracts`, `git diff --check` and
`bash demo/research-finding-walkthrough.sh` pass.

The reviewed head's required CI run 47148948342 identified the hammer-prompt
contract and SMV handoff fixtures as failures. Their strict examples now pin
strict policy in isolated fixture domains rather than inheriting production
advisory deferral. `npm test -- test/smv.test.mjs
test/hammer-prompt-contract.test.mjs` passes all 17 tests, including the
disposable-Git sandbox smoke.
`npm test -- test/watcher-claim-loop.test.mjs` passes all 214 claim-loop tests
under a 600-second bound; an initial 120-second invocation was too short.
