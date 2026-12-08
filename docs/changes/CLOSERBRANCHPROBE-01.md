# CLOSERBRANCHPROBE-01: unreadable head branch no longer parks a repairable PR

## Summary

The closer's pre-launch probe confirmed head-branch existence with a separate
`git ls-remote` that used the process's ambient git credential. When that
credential could not read a repository the owner-routed GitHub credential could,
every same-repo PR settled `live-head-branch-unknown` on each poll, forever,
with the error visible only in the dispatch record.

- Branch existence now comes from an authenticated `gh api
  repos/<owner>/<repo>/git/matching-refs/heads/<branch>` read, the same
  invocation path and environment as the live PR read. Only a successful read
  whose list lacks the exact ref is "missing" (`live-head-branch-missing`);
  any error, including an inaccessible repository, stays unknown.
- The probe's actual error is logged once per PR and head, when the unresolved
  window opens, and again in the expiry warning.
- Unknown same-repo heads share the existing six-hour
  `AMA_UNRESOLVED_FORK_HEAD_WINDOW_MS` clock (`unresolvedForkHeadSince`). At
  expiry the record becomes `no-dispatch / live-head-branch-unresolved` and the
  closer returns `needsOperator: true`, exactly as the fork case does with
  `live-head-fork-unresolved`. Later calls for that head stop before probing.

## Interface changes

- New record reason `live-head-branch-unresolved` (no schema change; reuses
  `unresolvedForkHeadSince`). No config key, check, gate or label added.
- `defaultAmaLivePrProbe` no longer invokes `git`.

## Verification

`node --test test/msm-04-single-route.test.mjs` (synthetic fixtures): ambient
git failing while the authenticated read succeeds, absent ref still missing,
inaccessible repository unknown, same-repo window expiry to the owner path with
once-only logging, window cleared on recovery, fork window unchanged.

`state-machines.json` `sourceProjectionSha256` for `src/ama/dispatch-closer.mjs`
is refreshed. Reviewed state/transition evidence: the existing
`dispatching → dispatch-deferred-transient` and `dispatching → no-dispatch`
edges are unchanged; only the expiry guard widened from "unidentified fork" to
"any unresolved head". `test/smv.test.mjs` (16/16, including the canonical
sandbox smoke), `test/ama-hammer-retry-cap.test.mjs` and
`test/ama-closer-transient-classification.test.mjs` pass.
