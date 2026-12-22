# SEV3 — Detached closer scratch roots accumulate in the shared temp directory

## Impact and evidence

The December 21, 2026 incident probe found 17,335 `ar-hv-*` roots at 09:42 UTC,
up from 5,719 on December 19. Of those, 17,023 had a `.closer-scratch` target
that no longer existed. Sampled targets belonged to test fixtures, including
`art-*/t10/amascale-ten-*`. Ten links pointed to live evidence. There were 5,961
roots modified more than 24 hours earlier and 3,401 created during the 03:00
UTC hour. The reaper marker was last touched at 07:48 UTC. The shared temp
directory held 2.4 GB in total. The extra directory entries increased the cost of
scanning the volume.

Closer dispatch allocated the short command temp root under `/tmp` while tests
removed their evidence under the test runner's fixture directory. The dangling
reciprocal link no longer protected the temp root. Owner, age and process
checks still applied. The reaper wrote its hourly checkpoint before requesting
a complete process census, so a three-second timeout or other census failure
left eligible roots untouched for at least another hour. The worker's read-only
probe returned `EPERM` from `ps` at both time limits. The incident data does
not establish which census failure the deployed validator saw.

## Allocation paths in tests

These `.test.mjs` suites exercise the closer dispatch or its scratch environment
builder. Early exits in these suites can return before allocation. The `smv`
suite reaches the builder through `test/helpers/smv-scenario.mjs`.

```text
ama-closer-dispatch-priority ama-closer-single-repo-provision ama-closer-transient-
classification ama-hammer-background-dispatch ama-hammer-outcome-truth ama-hammer-retry-cap
ama-pre-receipt-intent ama-settled-verdict-resolution bootcrashrefund-01
budgetpark-01-replay ciblockham-01 ciblockham-03 closer-next-action closer-no-delivery
closerfallbackfailopen-01 closerreuse-01-replay closure-recovery-exec comment-only-final-
round-closer commentclose-01-replay commentclose-02-replay cyclecapham-01 dirtyown-02-replay
failclosedhammer-01 finalclose-01 finalization-queue-closer-race finalization-queue-closer
hambootnocustody-01 hamclose-replay hamlane hammer-scratch-sweep hammer-scratch hamrefund-01
hamwritertimeout-01 host-identity-cache hostrestartroundvoid-01 inconclusiveretry-01b kb-
closer-dispatch launch-request-status msm-04-single-route noowner-01 stacked-base-default-
branch stacked-base-merged unregistered-repo wake-closeout smv
```

## Interface changes

The closer fixture uses a dedicated test allocator under its own directory
and removes the roots with the fixture. Production allocation enforces the
Unix socket path budget for both default and explicitly supplied bases.

The validation reaper runs after results are recorded and scratch cleanup is
attempted. It holds the marker lock through the pass. After listing and sorting
names, discovery and removal each check a five-second elapsed budget between
entries. Each recursive removal also has a five-second process deadline. The cursor resumes from the completed portion of the pass. A failed
or incomplete three-second census receives one 15-second retry. If the retry is
unreadable or the sweep throws, the previous cursor is retained and the hourly
cooldown still applies. An unreadable census or aborted sweep emits a diagnostic
without printing process output. Every removal requires a complete process census and
a second check of owner, link, age, device and inode.

## Verification

- The isolated `AMASCALE: pending demand admits ten closer dispatches with
  floor three and ceiling 32` case attempted ten `/private/tmp` allocations
  on the baseline. A write interceptor blocked them. Both counts were 17,339.
  The fixed case passed with zero attempts and the count again stayed at 17,339.
  It also verified that fixture cleanup removed all ten roots it created.
- The reaper fixtures exercise timeout recovery, unreadable retries, elapsed
  budgets, cooldown after listing failure, reciprocal custody, live PIDs and
  process references.
- Existing host roots are left to the normal validator reaper. After deployment,
  observe creations, removals, validation-active hours and the count of expired
  dangling roots across successful hourly passes. Use 512 new roots per
  validation-active hour as the initial peak workload to verify, based on the
  former cap. The incident did not establish a measured production maximum.
  Verify removals outpace observed creations while the backlog exists, and
  extend the observation to the measured peak if it exceeds that workload.
