# ORPHANOWNCOST-01: orphan-ownership proof cost under concurrent load

## Summary

The orphan-ownership proof (`probeOrphanOwnership`, run inside the closure
pass as the timed `orphan-ownership` coexistence operation) repeated two
host-wide costs for every PR, and both run synchronously on the event loop, so
concurrent proofs queued behind each other and overran the 40 s operation
timeout (observed 77-80 s):

- Every proof read and parsed **every** `pending/` and `in-progress/`
  remediation job file on the host (queue file names do not always carry the
  PR), once per PR.
- Every proof whose pending closer lease named the same watcher spawned its
  own blocking `ps` for that watcher's start time.

Both are now shared. What counts as proof of absence of a live or uncertain
owner is unchanged, as are the 40 s timeout, merge authority and every gate.

- `src/ama/queue-job-record-cache.mjs`: parsed queue job files are reused only
  while inode, size and nanosecond mtime are unchanged, and only if the file
  was already quiet for 2 s when read (the same racy-timestamp rule as
  `dispatch-dir-names.mjs`). A rewritten, recent or unreadable file is read
  from disk exactly as before; unreadable records still make the proof
  uncertain.
- `src/ama/process-identity-memo.mjs`: one `ps` per pid per 5 s window across
  proofs. Only a successful capture is reused; an unreadable capture stays
  unknown and is retried. Liveness (`kill -0`) is still checked on every call.

## Observability

`orphan-ownership` now emits `ama.coexistence_timing` entries in the style of
`hammer-head-ownership/*`: `orphan-ownership/lease-process-identity`,
`orphan-ownership/ledger-read` and
`orphan-ownership/dispatch-records/<bucket>` for `pending`, `in-progress`,
`ama-closer-dispatches` and `merge-agent-dispatches`. Each measurement emits a
separate debug event, including repeated `ledger-read` operations. The
dispatch and merge-agent bucket spans include their nested ledger reads. Use
the bucket totals for scan wall time or the ledger events for read latency.

## Interface changes

None for operators. `probeOrphanOwnership` accepts an optional `time(step, run)`
and `recoverOrphan` an optional `ownershipTime` that it forwards; both default
to a pass-through.

## Verification

- `node --test test/orphanowncost-01.test.mjs`: 7 pass. Covers one queue read
  and one process-identity probe across three concurrent PRs with unchanged
  per-PR decisions, cache invalidation and racy-write handling, unreadable
  records, and the emitted sub-phase steps.
- `node --test test/remorphan-01.test.mjs test/orphandaemonmerge-01.test.mjs test/orphan-post-reconcile.test.mjs`
  and, on their own, `test/leaseorphan-01.test.mjs` and
  `test/ama-merge-agent-coexistence.test.mjs`: pass.
- `npm run lint` (0 errors) and `npm run typecheck:contracts`: pass.
