# SEV2 closer validation saturated the shared host

On 2026-12-21, eight Rundix closers started between 09:08 and 09:34 UTC. The
host's one-minute load rose from 54 at 09:28 to 229 at 09:33, with 0% CPU idle.
Two `go test -p 4 -timeout=2m ./...` processes under the same closer validation
root were the top consumers. Load fell to 63 by 09:37. In that window the gym
host registry timed out and deferred 18 attempts.

The deployed `hammer-validate.mjs`, `hammer-ci-mirror-validation.py`, and
`hammer-canonical-validation.mjs` had no slot acquisition before the suite.
Builder validation already acquired a host-wide flock slot through Agent OS.
Each closer could add a suite outside that pool.

The canonical runner selects the command. `hammer-validate.mjs` starts it
through `runBounded`, and the mirror wrapper starts each selected check as an
attached subprocess. A candidate run completes and confirms drain before any
base replay starts. The load-aware absolute deadline spans both runs, and each
bounded command has a child-output idle limit. These timers limit individual
validations. The outer controller also enforces its own lifetime and checks
launch ownership.

The canonical close controller validates before acquiring the merge lease and
yields the lease before revalidation. The legacy merge-agent acquires the merge
lease before rebase and validation. Both now wait for builder-pool admission
outside the lease and local validation timers. One admission covers the
candidate and any base replay. Evidence records admission and wait time,
including the shared pool's wait-ceiling fallback.
