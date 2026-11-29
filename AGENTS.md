# AGENTS.md — Builder Primer

This repo is the Agent OS **gate-keeper**: cross-model adversarial PR review
plus the MSM merge authority that decides when agent-built PRs land. It is
deliberately an **independent failure domain** — its own repository (vendored
into agent-os as the `tools/adversarial-review` submodule), its own CI, and a
test suite that runs fully offline with no GitHub token, network, or Agent OS
host. A bug here can wave bad code into every downstream repo, so hold every
change to maximum rigor and keep the offline test property intact.

Repository change notes go in `docs/changes/<TICKET-ID>.md`; see
[the change-note convention](docs/changes/README.md). Existing module-local fragments remain valid. For this convention, the repository-root
`src/` is not a module directory. Do not add ticket notes anywhere
in the root README or update a shared index for each ticket. Keep existing
history. Correct affected canonical docs in place when their contract changes.
Use the topic page under `docs/` or the ticket fragment for feature documentation.
`state-machines.json` and `post-merge-verify.json` declare the owner state and
smoke page in `documentationPath`, relative to their directory. Update that page
with lifecycle and smoke contract changes. Stale state and smoke docs block review.

## Where code belongs

| Path | What lives there |
|---|---|
| `src/kernel/` | Stable review-loop contracts: verdict parsing, remediation-reply validation, prompt-stage selection. Small and typed — extend deliberately, don't fork. |
| `src/ama/` | Merge authority (MSM): eligibility predicates, daemon inline merge, hammer dispatch, leases, audits. |
| `src/adapters/` | Pluggable seams: `subject/`, `comms/`, `operator/`, `reviewer-runtime/`. New domains add adapters here, never kernel edits. |
| `src/` (root) | The GitHub-PR production daemons (`watcher.mjs`, `follow-up-*.mjs`) and supporting modules. |
| `domains/`, `prompts/` | Domain wiring configs and staged reviewer/remediator prompt sets. |
| `test/` | `node:test` suites; fixture-driven, offline. Behavior changes need a matching test. |

## Validation gate — every change, no exceptions

All four run offline; a change that breaks the offline property is wrong:

```bash
npm run lint                 # ESLint over src/ and bin/ (0 errors required)
npm test -- --base origin/main  # tests selected from the diff and dependency graph
npm run typecheck:contracts  # tsc over the kernel contract types
bash demo/research-finding-walkthrough.sh   # end-to-end byte-equivalence demo
```

Commit all intended changes before running diff-selected validation: staged and
unstaged edits are excluded from selection. To validate edits before committing,
pass the relevant test files explicitly, for example
`npm test -- test/watcher-claim-loop.test.mjs` (without `--base`).
Fetch the target branch first (`git fetch origin main` for this checkout).
`--base` accepts any locally resolvable Git revision for the target base;
forks tracking the target under `upstream` can fetch `upstream main` and use
`--base upstream/main`.

Test selection compares `origin/main` with your committed `HEAD`. CI runs
affected tests on every PR and the complete suite on main, nightly, and on
manual runs. Run the complete suite locally (`npm test` with no base) only when
the change touches the test runner, test selection, or its dependency graph.

Anything touching the watcher claim/dispatch path must keep
`test/watcher-claim-loop.test.mjs` green — that suite pins the pollOnce
claim-loop hot path (the single-claim CAS is the duplicate-review guarantee).

## PR titles

Internal worker-class PRs MUST carry the creation-time title prefix
(`[codex]`, `[claude-code]`, `[clio-agent]`) — see `AUTHOR_TAGGING.md`. The
watcher routes the cross-model reviewer off that prefix once, at creation; a
missing/unknown prefix is a fail-loud **terminal `malformed` row** (no
reviewer is spawned, and retitling does not retrigger). Use
`npm run pr:create:tagged` rather than remembering the tag by hand.

## Merge authority (MSM) — read before touching closure code

The two-path merge model (hammer = common path with findings/CI repair;
daemon inline merge = rare zero-finding path; kill switch
`autonomous_merge_execution_enabled`) is documented in
`docs/RUNBOOK-ama-closure.md` — that runbook plus `docs/STATE-MACHINE.md`
("MSM two-path merge authority") are the in-repo source of truth. Both paths
share `src/ama/merge-eligibility.mjs`. CI greenness is ONE classifier,
`classifyCheckRollup` in `src/checks-summary.mjs`: the closer reaches it through
`summarizeChecksConclusion`, the daemon and hammer through `requiredChecksGreen`
(CIDEDUPE-01). It reads each check's latest run and fails closed on an empty
rollup (LAC-1559), a missing required context, or a pending latest run. The
only deliberate difference is scope: the closer excludes the pipeline's own
adversarial-gate status context. Do not fork the classification rules again. A
closer that reads green while the daemon reads red deadlocks the PR (SEV3
2026-09-28, agent-os#7314).

## CI cost authorization (CIGUARD-01 / CIGUARDADV-01)

Do not add CI runners, matrix entries, triggers or long per-PR steps without
operator authorization (`ci-cost-approved`). Specs state cadence and runner OS
and justify any non-Linux per-PR job.

CIGUARDADV-01 records the 2026-10-06 operator decision, "Cost guard advisory
now": the AMA CI-cost predicate is advisory by default. Flagged, failed or
unreadable cost evidence returns `{ ok: true, advisory: <reason> }` rather
than refusing merge. Spend controls are the org budget cap, billing read and
ci-spend-alarm. Required-check greenness remains a separate merge gate.

`AMA_CI_COST_MODE=blocking` restores CIGUARD-01: flagged workflow changes
require a live `ci-cost-approved` label last applied by a human in
`roles.adversarial.operator_logins`; failed or pending cost checks and
unreadable evidence refuse merge. No worker, bot, `operator-approved` escape,
or repository without branch protection waives that blocking-mode gate.
`node bin/ci-cost-check.mjs OWNER/REPO PR HEAD` independently reads workflow
cost and label provenance against the live head before merge, emits the
evidence and advisory reason as JSON, and uses the same mode. See
[`docs/RUNBOOK-ama-closure.md`](docs/RUNBOOK-ama-closure.md#ci-cost-mode-ciguard-01--ciguardadv-01)
for deployment and override details.
