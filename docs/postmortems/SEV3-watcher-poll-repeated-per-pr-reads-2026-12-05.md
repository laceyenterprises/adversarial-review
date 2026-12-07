# SEV3 PERFARWATCH-02 — Watcher polls repeated immutable per-PR reads and rewrote unchanged state

Incident date: 2026-12-05. Severity: SEV3, steady-state CPU and process-spawn
cost. Disposition: source change with offline tests. Review routing, polling
outcomes and state transitions are unchanged. This note is deliberately
generic: no host paths, account names or operator names.

## What was observed

The long-running watcher sampled at roughly 59% and 99% CPU an hour apart,
averaged about 13% over a day, and spawned about 50 child processes a minute
(shell wrappers, Python helpers, `git`, `gh`). Its resident memory was flat, so
this is CPU and spawn cost, not a leak.

## Measurement (synthetic fixture, offline)

Fixture: 12 synthetic pull requests in 3 synthetic repositories, each with a
review row parked at an older head than the PR (a pending re-review that is
re-evaluated every poll), a fake GitHub client, and logging shims for `gh`,
`hq` and the memory probes. One process, 10 consecutive polls; the first poll
is excluded. Three alternating runs of base and changed tree, mean per poll:

| | Base | Changed | Delta |
|---|---|---|---|
| Child processes per poll | 125.4 | 89.3 | -28.8% |
| CPU per poll (user+system, ms) | 259 | 197 | -24% |

A 6-PR variant gave 64 -> 46 child processes per poll.

These measurements predate the review fixes that removed GitHub commit API
caching and added an on-disk pause-root status read before skipping a write.

`node --cpu-prof` over 12 PRs and 8 polls on the base tree (46.7% of samples
idle): the top non-idle self-time frames were `fsync` (8.0%),
`observeTtmReviewLane` (5.1%), child-process `spawn` (4.2%), better-sqlite3
`prepare` (3.5%) and `exec` (2.0%). Per PR per poll the base spawned: two
closer-commit identity reads (`git`/`gh api commits/<sha>`), one commit-subject
GraphQL read, plus the freshness, dedup, comment and CI reads listed below.

## Root cause

Three reads were repeated every poll although their inputs cannot change:

1. **Closer-commit identity.** The commit author, committer, message and
   changed files for a full 40-hex head SHA are immutable, yet each poll
   re-read them via local `git` (three spawns) or the `gh` commit API.
2. **Vocabulary-fatigue commit scan.** The GraphQL read of a PR's recent commit
   subjects was repeated per poll for a head that had not moved.
3. **Checkout inventory.** `hq repo list` (a shell wrapper that fans out to
   Python and `git`) was re-run on a 5 s window, so most PRs of one poll,
   which spans tens of seconds, each re-ran it.

Two writes were repeated although nothing changed:

4. **TTM lane observation.** Every poll upserted one row per PR (an fsync'd
   commit) whose only changed column was `observed_at`. No decision reads that
   column, and the tracker's per-tick sync already refreshes it for every open
   row.
5. **Pause-root status file.** The adapter that writes it is built once per PR,
   so every PR rewrote the same fsync'd file, differing only by `recordedAt`.

## Fix

- `src/head-closer-commit-suppression.mjs`: opt-in `commitCache` (the poll
  passes a process-lifetime store). Successfully read local Git content is
  kept by full SHA as a copy, for at most an hour, with up to 512 entries.
  The review fix reads GitHub linked identity and verification live, as with
  attestation comments. Checkout inventory TTL 5 s -> 60 s.
  The first attempt forwarded `commitCache` from
  `fetchHeadCloserVerifiedCommit` without declaring it; four existing tests
  caught that and it is fixed.
- `src/vocabulary-fatigue.mjs`: memoizes advisories for confirmed head and base
  pairs (10 minutes, 256 entries). Both revisions are read with the subjects.
- `src/ttm-owner.mjs`: skip the upsert when head, suppression flag and reason
  are unchanged.
- `src/adapters/operator/linear-triage/index.mjs`: skip a write when the record
  currently on disk matches and is less than 60 seconds old. Repair replaced,
  corrupt and deleted status files.

`test/watcher-poll-caches.test.mjs` covers local Git reuse, revoked remote
provenance, changed fatigue windows, positive advisory reuse and expiry,
unchanged TTM rows, and replaced pause-root files.

## Target not met, and why

The goal was -75% CPU and -50% spawns. The initial patch reached about -24% CPU
and -29% spawns on the fixture. What remains per PR per poll is deliberately
fresh: the head-freshness and already-reviewed-head probes (declared with a
zero TTL), the PR comment read used for closer attestations, review and label
reads, and the CI status read. Each can change without the head SHA changing,
so caching them by SHA would alter decisions. The fixture also cannot show
production-only cost (very large databases, real `hq`/Python start-up time),
so the production effect of the `hq repo list` TTL is likely larger than the
fixture shows.

Candidates for a follow-up that need a behaviour decision:

- Two closer-suppression checks per PR per poll each read the PR comments.
- `ensureReviewStateSchema` re-runs the full idempotent DDL, including a
  `reviewed_prs` identity backfill probe, on every connection open, and
  `nextReviewerPassAttemptNumber` opens a fresh connection per call. Making
  that once-per-process would skip rows written later by other processes.
- The PR-lifecycle attestation file is rewritten (fsync'd) once per repository
  per poll and holds only the last repository's summary.
- A claim transaction per parked pending row per poll (the single-claim CAS is
  the duplicate-review guarantee, so it was left alone).
