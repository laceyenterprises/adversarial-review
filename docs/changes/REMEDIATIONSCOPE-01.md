# REMEDIATIONSCOPE-01 — Remediation file scope

## Summary

Remediation prompts direct workers to edit only the original PR diff, exact
paths cited by findings, and repository-paired companions. The guarded
follow-up and Hammer publishers validate changed paths before pushing.
The companion command `bin/remediation-scope-check.mjs` exposes the same
validation to the native Agent OS PR-update publisher. Hammer puts the scope
instructions before its operating steps.

## Interface changes

A `remediation-scope-exceeded` refusal records the paths in `followUps[]`.
Remediation replies can use the same optional field to report deferred work.

New ticket fragments can qualify in an existing root or nested `changes/`
directory. Follow the target repository's authoring convention. In this
repository, new repository-level notes go in `docs/changes/`.

If a replacement lease commit is missing locally, the guarded publisher fetches
the advertised PR branch within a shared timeout budget for transient retries
and verifies the fetched tip against the exact lease.

If expansion requires evidence from an in-progress job, a missing or
mismatched record reports `remediation-scope-unproven`. The native scope
companion includes a safe cause category when it cannot prove scope.
Finding citations can name several files, including unquoted paths separated
by `and`. Backticked repository paths in `Problem` and `Recommended fix` also
qualify, so a governing doc cited only in the problem can be corrected.
Suggested and unquoted paths must look like repository paths. Finding
citations cannot authorize any `.github/` path, regardless of case.
Unreadable job evidence reports `remediation-scope-unproven` with its original
error retained as the cause. Authentication recovery likewise leaves missing
review evidence unproven when an edit needs a finding grant.

Transient-history comparison caches each history's merge base and uses compact
binary summaries with full blob identities. It preserves matching edits across
rebases without expanding binary patches. The Hammer API publisher checks scope
only when it is about to mutate; a Git fallback leaves that check to the Git
publisher, without passing reusable authorization through worker input.

Explicit ended-round recovery records refused paths on the retained
commit and uses the ordinary successor-round budget. Ordinary Hammer
records `validation-failed` with the refused paths. Hammer uses
authoritative findings from the applicable review head and grants no
paths from dismissed reviews.

Worker prompts use the scope section from their stage template when present.
The outcome comment includes refusal paths and worker follow-ups together.

## Verification

Synthetic publisher tests cover in-scope publication, refusal with an unchanged
remote head, finding-named additions, change fragments, generated indexes and
retained candidates. The Hammer CLI fixture verifies refusal before either
publication transport can run. The focused suites verify Hammer prompt order,
root and nested fragments, and branch movement before and during a lease fetch.
Run `node test/run-tests.mjs test/remlabel-publication.test.mjs test/prompt-stage.test.mjs`
and `npm run typecheck:contracts`.

[SEV3 report](../postmortems/SEV3-REMEDIATIONSCOPE-01-remediation-expanded-pr-diffs-2026-11-28.md)

Hammer follow-through preserves matching transient path edits across rebases and
retains existing companion allowances on subsequent publications. Custody scope
refusals stop redrive once durably recorded. The worker can narrow an unpublished
candidate and retry the guarded publisher once, and the closure runbook names
who owns required-check failures outside the PR scope.

Final CI repair uses the existing registered world-fact stop
`validation-failed` for a durably recorded custody
scope refusal. The bare, unregistered code previously became an infrastructure
deferral and failed the shipped-stop registry test. The custody wrapper test
covers terminal and unrecorded-receipt outcomes, including the retained scope
diagnostic and follow-ups.

Final-round verification: 153 tests passed across the publication, prompt-stage,
custody, stop-origin and SMV suites. Lint (zero errors), ShellCheck, contract
typechecking, the offline research-finding walkthrough, the data-model catalog
validator and `git diff --check` passed.

Final Comment-only regression coverage includes prose-only spec citations,
multi-path citations and `.github` exclusions, unreadable evidence with a retained
errno cause, bounded binary comparison that still refuses different transient
edits, and privileged workflow-push refusal without a push. Publisher lease-fetch
mocks locate the Git subcommand independently of option positions.

The final advisory round admits the unbackticked governing-spec path in the
literal shipped spec-drift template, with the existing path and `.github/`
filters. Native publication now resolves applicable prior-head reviews using
the shared authoritative-review selector and local ancestry proof for both REST
and GraphQL inputs. Hammer resolves the live base SHA and fetches it with
`--no-write-fetch-head` and an empty refmap to preserve scratch fetch state.
Unreadable job evidence includes its errno category in the public diagnostic.
Owner and workflow auth recovery share the lazy missing-review guard; the owner
route has a publisher injection seam for offline regression coverage.

Targeted regression commands: `npm test -- test/remlabel-publication.test.mjs
test/workflow-push-drift-recovery.test.mjs` (111 passed) and
`npm test -- test/hammer-api-publish-cli.test.mjs` (33 passed). These cover the literal spec template,
REST and prior-head evidence, missing owner review evidence, errno diagnostics,
scratch fetch flags, and refusal of an index edit without an allowed docs input.
Lint (zero errors), contract typechecking, the offline walkthrough, the catalog
validator (106 entries), and `git diff --check` also passed.
