# Data Model - Reviewer Credential Outages

**Owner:** reviewer OAuth credential outage suppression
**Store:** `data/reviewer-credential-outages/`
**Source of truth:** `src/reviewer-cascade.mjs`
**Runtime surface:** `src/reviewer-cascade.mjs`, `src/pollonce-phases.mjs`, `src/reviewer-spawn-settle.mjs`

## Purpose

`data/reviewer-credential-outages/` stores one durable JSON file per reviewer
model when OAuth failures indicate a model-wide credential outage. The watcher
consults this state before spawning another reviewer for that model so one bad
credential does not burn every PR's review budget or flood the operator with
duplicate failures.

The store is model-scoped, not PR-scoped. It is separate from
`data/cascade-state/`, which still owns the per-PR transient backoff window.

## Files

Directory: `data/reviewer-credential-outages/`

| File | Shape | Contract |
|---|---|---|
| `<encodeURIComponent(model)>.json` | Credential outage state object | Durable per-model outage state. The writer uses a unique per-write tmp file, fsync, and rename so readers never rely on a torn JSON file. Missing or unreadable files are treated as no credential outage state. |

## State Object

| Field | Shape | Contract |
|---|---|---|
| `reviewerModel` | string | Normalized reviewer model name that owns the outage file. |
| `active` | boolean | `true` after the distinct-PR threshold until a successful review or the failed-probe cap. |
| `exhausted` | boolean | Sticky marker after three failed recovery probes. Suppresses another model-wide hold until a successful review clears the file. |
| `probeFailures` | number | Failed recovery probes since activation; reaching three ends the model-wide hold. |
| `reason` | string | Stable outage reason in the form `reviewer-credential:<model>`, used in parked-row failure messages. |
| `startedAt` | string or null | ISO-8601 timestamp from the first failure that activated the outage. Preserved while the outage remains active. |
| `nextProbeAt` | string or null | ISO-8601 timestamp when the next recovery probe may be reserved. This is advanced by the pre-spawn reservation path and may be preserved by a failed probe when the reservation already set the next window. |
| `lastProbeAt` | string or null/absent | ISO-8601 timestamp of the last recovery probe reservation. This is written when a hold expires so one queued PR can test the credential while later PRs stay parked until the next window. |
| `lastUnverifiedSuccessAt` | string, optional | Parseable post timestamp from the first unverified success recorded at or after the active probe's reservation. Recovery diagnostics report it while the outage persists. |
| `failures` | array | Recent distinct PR failures inside the rolling credential window. Each entry stores `repo`, numeric `prNumber`, and ISO-8601 `failedAt`. |
| `distinctPrCount` | number | Distinct `(repo, PR)` count represented in `failures` after the rolling-window filter. |

## Operational Contract

- `recordReviewerCredentialFailure` opens the outage only after OAuth failures
  hit the distinct-PR threshold inside the rolling credential window. Three
  failed probes exhaust the model-wide hold; later failures use the normal
  per-PR infrastructure recovery cap and leave terminal evidence when exhausted.
  Promotion preserves each PR's existing infrastructure recovery count.
- `shouldPauseReviewerModel` holds reviewer spawns for an active model outage
  until `nextProbeAt`. The watcher first calls it with `reserve: false` as a
  read-only admission check, then calls it with reservation enabled immediately
  before the actual spawn path. When the hold expires, the reserving call
  records `lastProbeAt`, advances `nextProbeAt`, returns `probe: true`, and
  lets one normal reviewer spawn path test whether the credential has
  recovered. Later spawns remain held until the next probe window. A failed
  `oauth-broken` probe records a fresh failure while preserving the reserved
  retry window when it is still in the future. A reservation is released if
  dispatch aborts before process start.
- The helper returns `nextProbeAfter` from persisted timestamps for watcher
  spawn-decision logs; the persisted source is `nextProbeAt`.
- `recordUnverifiedReviewerCredentialSuccess` records a parseable post timestamp
  during an active probe. Missing, unparseable and pre-probe timestamps leave
  the state intact.
  A non-string post timestamp or an unparseable reservation timestamp also
  leaves the state intact.
- `clearReviewerCredentialOutage` removes the model file after a verified post
  newer than the latest recorded failure. The settle path also re-arms rows
  parked with `[outage-transient:reviewer-credential:<model>]`.
- The files contain transient credential failure diagnostics and no secrets or
  review bodies.

Same-pass Gemini quota fallback also reserves/checks the fallback model's hold
before runtime dispatch. If held, it returns the Gemini quota disposition
without charging attempts or recording a synthetic OAuth failure. A reserved
probe is released if runtime dispatch is never reached. Results carry
`effectiveReviewerModel`; both early and ordinary settlement prefer that model
for clearing credential outages, recording OAuth failures and cascade attribution.
