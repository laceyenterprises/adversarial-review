# KBCLOSE-01 — a working closer for knowledge-base PRs

## Summary

A pull request to a knowledge-base (KB) repository was reviewed Comment-only
with non-blocking findings that were factual errors in the content, then sat
ownerless for nine hours: the daemon merge failed closed with
`worker-identity-unresolved`, recovery routed to a hammer whose wake was skipped
as `checks-pending` (the repository has no CI at all), and no closer could write
the PR because KB repositories accept commits only from the `iq` worker class
with `--kb-source-agent`.

A repository is a KB repository when `modules/worker-pool/kb-repos.json`
declares it, read by `readFindingBatchKbPolicy`. No new configuration key,
domain flag or label is added. Everything else is unchanged.

- **Checks.** An empty rollup reads green only when live reads show
  the base branch has no required status checks (classic protection and every
  ruleset page) and the exact head has no check runs or status contexts. This
  reuses `verifyNoCiConfigured` with `scanConfigFiles: false`, so a large tree
  cannot make the proof unavailable. A required check that is pending, a failed
  check and configured required contexts are classified as before, and a
  non-KB repository with no checks keeps waiting. The proof reaches the closer
  (`summarizeChecksConclusion`, `noRequiredChecksProven`), the hammer
  eligibility predicate and the daemon, which treats the repository as a
  declared no-CI repository and no longer pages `repo has no CI`. Hammer repair
  admission accepts this proof even without a protected-branch gate context;
  merge-agent and cap re-head admission consume the proof as well.
- **Unconfirmed committers.** When no worker identity resolves, a KB merge is
  recorded through the existing autonomous-merge-accountability shape:
  label `kb-repository-declaration`, the KB policy hash, the exact reviewed
  head, the clean review counts and the distinct commit authors as
  `unconfirmedCommitters`. An unreadable author list, a review that is not
  clean at the exact live head, or a non-KB repository still fails closed.
  Mergeability and the live head stay mandatory. The commit listing must
  match the PR commit count and head. Every page comes from an immutable
  base-to-head comparison, which also avoids the 250-commit PR-list limit.
- **Routing.** Remediation, closer/hammer, merge-agent, cap re-head,
  safety-stop repair and reviewer size-update dispatches for a KB repository use
  worker class `iq` with `--kb-source-agent` from `findingBatchKbSource` (commit
  `KB-Source-Agent` trailers checked against `kb-repos.json`). An ambiguous or
  unresolvable agent holds with `batch-kb-source-agent-unattributable` as an
  operator next action (`needsOperator`, or a stopped job whose failure is
  `needsOperator`) and never falls back to a code class. A transient commit read
  defers or requeues without spending a round or attempt. A KB attribution
  hold can be explicitly rearmed after source correction, refunding the
  unspawned claim. Size dispatch resolves attribution before reservation,
  and verified KB rounds bypass code-builder preparation and code-worker OAuth
  checks. HQ provisions the KB worker's credentials. The app-contract
  remediation transport carries no source agent, so KB rounds use the direct
  `hq dispatch` transport.
- **Findings.** For a KB repository `strictNonBlockingRemediation` is true where
  `strictFindings` is derived (closure orchestration) and in the effective-policy
  resolvers, so non-blocking findings are remediated and a clean re-review goes
  to the daemon merge.

Unchanged: draft PRs, non-KB repositories, review strictness for code, round
budgets, merge authority arming and `domains/*.json`.

## Interface changes

- New `src/kb-repository.mjs` (`kbPolicyForRepo`, `isKbRepository`,
  `resolveKbDispatchRoute`, `applyKbDispatchRoute`, `kbRouteHold`,
  `kbNoRequiredChecks`, `readUnconfirmedCommitters`).
- `KB_SOURCE_HOLD` and `kbRepoSlug` are exported from
  `src/finding-batch-kb-source.mjs`.
- `summarizeChecksConclusion` accepts `noRequiredChecksProven`;
  `verifyNoCiConfigured` accepts `scanConfigFiles` (default `true`).

## Verification

Offline, synthetic fixtures: `test/kb-closure.test.mjs`,
`test/kb-closure-integration.test.mjs`, `test/kb-closer-dispatch.test.mjs`, plus
KB cases in `test/follow-up-remediation.test.mjs` and
`test/safety-stop-repair.test.mjs`. See the PR for the commands and results.
