# Antigravity Gemini Reviewer Runtime

This runbook covers the Antigravity Gemini reviewer runtime. The live reviewer
path now delegates Antigravity auth and quota behavior to the `agy` CLI, which
uses the per-user macOS keychain generic-password item service `gemini`, account
`antigravity`. The older AGR-01 file-backed OAuth bridge remains documented
below only for legacy credential maintenance; `reviewWithGemini(runtime=antigravity)`
no longer selects bridge accounts, injects per-account access tokens, marks
rate limits, pages all-capped account pools, or emits AGR-06 account telemetry.

## Scope

- `bin/agr-auth.mjs` is the operator CLI.
- `src/auth/antigravity-bridge.mjs` owns PKCE login, refresh-token storage,
  access-token refresh, and credential validation for the legacy file-backed
  bridge only.
- `reviewer.gemini.runtime` selects the Gemini reviewer runtime.
- `reviewer.gemini.runtime: antigravity` invokes
  `agy --print --print-timeout <N> -m <model>` and feeds the review prompt on
  stdin. The print timeout is derived from the reviewer subprocess timeout and
  kept slightly lower than the outer wall clock so capture/cleanup has slack.
- `src/agy-reviewer-auth.mjs` owns the fail-closed pre-flight: first
  `security find-generic-password -s gemini -a antigravity`, then `agy models`.
  Both probes run with the same OAuth-scrubbed env used for the review spawn,
  so `GEMINI_API_KEY` and `GOOGLE_API_KEY` cannot satisfy the probe. The
  default probe timeout is 5s. Timeout-shaped keychain probe failures and
  transient `agy models` transport failures are retried with bounded backoff
  before surfacing an OAuth failure; definitive missing-keychain and
  non-transient probe failures still fail closed immediately. Watcher startup
  runs the same probe as a warning-only visibility check when the runtime is
  `antigravity`, and successful real probes are cached briefly in the process
  that performs the check.
- `agy` may leave a language-server descendant alive after the direct command
  exits, with that descendant still holding inherited stdout/stderr pipes. The
  auth preflight therefore runs `agy models` in a detached process group and
  treats main-process exit as authoritative: after the direct `agy` process
  exits, the runtime kills the group, drains already-buffered stdout/stderr
  until close, and reports the direct process's real output/status instead of a
  synthetic timeout. The live reviewer spawn uses the same contract for
  `agy --print -m <model>` via process-group reaping. Killing descendants is
  safe only for these dedicated AGY probe/review groups after the direct process
  has exited, or when the configured timeout/max-buffer guard has fired.
- Quota and rate-limit handling for the live Antigravity reviewer is whatever
  `agy` returns to the subprocess. The old bridge-level hold decision,
  all-capped page, and per-account rate-limit marking are retired for this
  runtime path.
- Credential validity is asserted by direct JSON file read, schema validation,
  and file-mode checks only when an operator explicitly uses the legacy bridge
  CLI. The live reviewer path does not consume these files.

## Configuration

Set OAuth client configuration at runtime:

```bash
export GEMINI_ANTIGRAVITY_CLIENT_ID='<oauth-client-id>'
export GEMINI_ANTIGRAVITY_CLIENT_SECRET='<oauth-client-secret>'
```

Credential files default to:

```text
~/.gemini/antigravity-bridge/<account-id>.json
```

Override the credential directory with:

```bash
export GEMINI_ANTIGRAVITY_BRIDGE_DIR=/path/to/private/bridge-dir
```

The directory must be mode `0700`. Credential files must be mode `0600`.
Reads reject looser permissions before parsing credential JSON.

### Runtime Selection

The Gemini reviewer defaults to the direct Gemini CLI runtime:

```yaml
reviewer:
  gemini:
    runtime: cli
```

Select the Antigravity runtime:

```yaml
reviewer:
  gemini:
    runtime: antigravity
```

Before spawning a review, the runtime checks that the `gemini`/`antigravity`
keychain item exists and that `agy models` returns non-empty stdout. Transient
timeouts and `agy models` network/transport blips are retried before
escalation. The keychain existence probe is only the fast-path for a truly
absent item; `agy models` is the authoritative readability/ACL check. If the
keychain item is definitively missing, `agy models` returns empty output, or a
non-transient probe failure persists, the reviewer fails closed with an OAuth
error and remediation text matched to the failed probe class.

If `agy models` or `agy --print` appears to return useful output but the caller
hangs until timeout, suspect the inherited-pipe language-server failure mode
first. Do not replace the runtime helper with `execFile`, command substitution,
or another capture primitive that waits for pipe EOF from all descendants. The
expected diagnostic shape after the fix is the direct `agy` result: successful
model output, a normal non-zero `agy` failure, `agy-probe-empty`, or the
configured timeout/max-buffer guard. A recurring `agy-probe-timeout` after the
group-reaping path usually means the direct `agy` process itself failed to exit
inside `AGY_AUTH_PROBE_TIMEOUT_MS`, not merely that an orphaned language server
kept the pipes open.

Troubleshooting logs and remediation surfaces report the probed keychain item as
`keychainItem: gemini/antigravity`. Search for that composite value when
diagnosing an Antigravity reviewer auth failure; the older `Gemini Safe Storage`
item belongs to the desktop app path and is not the live `agy` selector.

Watcher startup also runs this probe when `runtime: antigravity` is configured.
Startup logs a warning on failure rather than refusing to boot; the per-review
probe remains fail-closed. Startup visibility is not a cross-process cache
warmup for reviewer subprocesses. Successful real preflights may be cached
briefly in the process performing the probe; `agy --print` remains the
authoritative reviewer invocation and still fails closed if credential state is
lost inside that short TTL.

Probe knobs:

```bash
export AGY_AUTH_PROBE_TIMEOUT_MS=5000
export AGY_AUTH_PROBE_MAX_ATTEMPTS=3
export AGY_AUTH_PROBE_RETRY_BACKOFF_MS=250
export AGY_AUTH_PROBE_SUCCESS_TTL_MS=60000
```

Env aliases:

```bash
export AGENT_OS_REVIEWER_GEMINI_RUNTIME=antigravity
```

Legacy aliases are also accepted:

```bash
export ADVERSARIAL_REVIEW_GEMINI_RUNTIME=antigravity
```

The historical `reviewer.gemini.antigravity.accounts[]` config remains parsed
for compatibility with older modules, but the live `agy` runtime does not use
it for reviewer dispatch.

### Gemini reviewer token holders (ITP-11; CCX-08 compatibility)

With `runtime: antigravity`, `reviewer.gemini.identities` lists the OS users
that `agy` reviews may run as, in lease order:

```yaml
reviewer:
  gemini:
    runtime: antigravity
    identities: [<hq-owner>, <reviewer-user-1>, <reviewer-user-2>]
```

All logins power one role, `gemini-reviewer`, with the existing Gemini GitHub
actor, HCP subject and review family. The OS username is a credential holder,
never routing authority. If the key is unset, or lists only the HQ owner,
Antigravity runs directly as that user with one leased execution slot. Every
other entry is an added holder. The watcher reaches it only through `sudo -n -H -u <user>` and the
root-owned pinned commands CCX-07 installs under
`/usr/local/libexec/agent-os/`. A Gemini review then leases one ready identity
for its whole run. On an added identity, the snapshot is streamed into that
user's 0700 scratch copy, and the scratch copy is removed on every exit path.
`root`, the default dispatch-worker account and the `AGENT_OS_WORKER_RUN_AS_USER` /
`HQ_WORKER_RUN_AS_USER` user are refused, and the watcher logs the refusal.

**The runtime must be able to carry the identity.** Only a reviewer runtime
that advertises `capabilities.agyReviewerIdentity` passes the leased identity
to the reviewer child. Today that is only `cli-direct`. `agent-runtime` (the
`domains/code-pr.json` default) and `agent-os-hq` do not. On those runtimes the
identities are inert, and the watcher logs this once per runtime:

```text
[agy-identities] reviewer.gemini.identities is set but reviewer runtime <id> cannot run a review as an added identity; ...
```

Gemini reviews on those runtimes stay on the HQ-owner path, with no lease and
the broker cap.

#### Sign in a second Google AI Ultra reviewer seat

Run the [Agent OS reviewer identity activation](https://github.com/laceyenterprises/agent-os/blob/main/modules/worker-pool/RUNBOOK-agy-reviewer-identities.md#activation-ccx-09)
from the Agent OS deploy checkout for the dedicated OS user for the second seat. The examples use `reviewer-seat-two`.
After provisioning its isolated keychain, run this one-time command from an
admin shell and choose the second Google AI Ultra account in the browser.
Leave that account signed in.

```bash
sudo -u reviewer-seat-two -H /usr/local/libexec/agent-os/agy-reviewer-agy
```

Re-run the bootstrap as the HQ owner and verify the identity as an admin.
Check for `READY`, `token.file=ready` and `keychain.item=readable`.

```bash
modules/worker-pool/bin/agy-keychain-bootstrap-start --user reviewer-seat-two
sudo scripts/verify-reviewer-os-user.sh --user reviewer-seat-two
```

Append `reviewer-seat-two` after the HQ owner in the `reviewer.gemini.identities`
list above. Use a watcher running the `cli-direct` reviewer runtime. Confirm the
effective runtime before activation. The existing `ADVERSARIAL_REVIEWER_RUNTIME=cli-direct`
watcher override can select it if needed. Each OS user has a separate
`gemini/antigravity` item. The next eligible pass can use the second seat when
the first is busy, held or cooled. Check a completed pass
from the review service checkout with the following read-only query.

```bash
sqlite3 -readonly data/reviews.db "
  SELECT repo, pr_number, ended_at,
         json_extract(metadata_json, '$.reviewerAttribution.tokenAccountId') AS account,
         token_total
  FROM reviewer_passes
  WHERE json_extract(metadata_json, '$.reviewerAttribution.holderRef') = 'reviewer-seat-two'
    AND status = 'completed'
  ORDER BY ended_at DESC LIMIT 5;"
```

**How the Gemini cap is chosen, per watcher drain:**

A Gemini candidate is one whose reviewer is Gemini, or, on a pipeline-enabled
domain, one with a stage seat whose role runs Gemini. Pipeline stages lease an
identity too, so they count against the cap the same way.

- No Gemini candidate on a leasing runtime, or a non-Antigravity runtime:
  the existing broker credential cap. A capable Antigravity runtime uses holder
  capacity even with only the HQ owner.
- Every Gemini candidate on a leasing runtime: the number of *ready*
  identities. The broker is not consulted. An identity this watcher has leased
  stays ready, so the ready count is total capacity; the queue subtracts the
  watcher's in-flight Gemini reviews from it once.
- A mix of both: the lower of the ready count and the broker count.

**Account declarations and fences.** The ITP-10 reader supplies the ordered
`oauth.identity_token_pools.gemini-reviewer` members and their existing agy
holder bindings when declared. When the raw pool mapping has no
`gemini-reviewer` entry, the existing ordered login list (or the HQ owner) is
imported with stable opaque account IDs, even if another role's pool is invalid
or has a legacy/new account-policy conflict. The reviewer uses a separate
config-cache view for these legacy reads; ordinary config readers still
validate all pools. A declared reviewer pool retains full validation:
conflicting legacy holder order, duplicate holder aliases or invalid descriptors
hold admission. Legacy/new conflicts warn as `pool-config-conflict` with the
key path alone, once per key per process, rather than as an unreadable holder
declaration. Correct the conflicting contract using the migration report.
An omitted pool mapping uses the empty-map default; a null OAuth root follows
the loader's existing default normalization. Neither bypasses validation of a
declared reviewer pool. Malformed legacy identity values fail through structured
config errors, including at the raw-loader seam. Test fixtures may call
`resetPoolConfigConflictWarnings()` from `src/pool-config-conflict.mjs` to begin
a fresh warning scope; ordinary config reloads retain process deduplication.
A validated
holder/model fingerprint fences readiness; a changed declaration needs a new
pass. Existing reviews retain their original lease. Explicit descriptors must
authorize the configured agy model exactly; no CLI-slug/display-name equivalence
is inferred. The current shared model-ID vocabulary cannot represent agy display
names containing spaces/parentheses, so those explicit declarations remain held
until that owner contract is reconciled before cutover. Legacy imported holders
retain the existing runtime/model policy. This change emits no configuration.

Every holder claim is durable before spawn. An OS-user-scoped flock prevents
independent watchers from granting the same slot. Release compares a unique
lease generation. A live owner PID, a live reviewer process group (even in a
terminal run record), unknown process evidence, or an undrained added-user
process retains the slot. Failed workspace cleanup or process draining retains
the durable claim until a readiness retry succeeds; after owner exit, reclaim
retries cleanup using the durable review ID before clearing the claim. Failed-review
auth requirements persist during that hold. Heartbeat age never frees it. See
[holder lease data model](data-model/agy-holder-leases.md). Existing drain logs
also emit `[agy-holders]` with canonical identity, per-account holder references,
capacity/active/free/held and generation; host and reviewer-pool caps still apply.
Adopted seats remain excluded from this watcher's dispatch capacity to avoid
counting inherited work twice.

Failed authentication recovery probes persist exponential backoff: 1, 2, 4,
8, then 15 minutes, capped at 15 minutes, across watcher restarts. The initial
recovery probe starts immediately after a failed review releases a drained holder,
or when acquisition discovers a durable authentication hold. Admission stays
isolated until recovery succeeds. A successful probe from an obsolete holder/model
generation keeps admission fenced for a fresh probe without adding failures or
backoff. Sibling holders remain usable. Only a successful authenticated probe for
the current generation clears the hold. Quota cooldown stays in the
existing username-keyed store and does not change role or signing identity.
Within a watcher, cheap readiness passes retain the latest authenticated probe
failure diagnostic throughout its cooldown; successful recovery clears it.

**Readiness and isolation.** Each drain that has a leasing Gemini candidate
runs `status` and `settings` on the keychain helper for every added identity.
A lease does not depend on that drain: before leasing, the pool runs the same
pass itself when none has run yet, when an added identity has never been
checked, or when the last pass is more than 60s old. The pool-disabled watcher
path (`ADVERSARIAL_REVIEWER_POOL_ENABLED=false`) and pipeline stages lease this
way. With multiple holders, the pool checks the idle HQ owner's keychain item
directly. The check retries timeouts within the existing auth probe attempt
and backoff limits. Success is cached for the auth probe success TTL
(`AGY_AUTH_PROBE_SUCCESS_TTL_MS`, 60s by default). Failures are checked again on
the next eligible pass. A timeout after retries or an indeterminate result
logs a diagnostic and preserves confirmed keychain isolation. Once a prior
lease or release hold clears, an inconclusive keychain check permits the owner
to return to service if no other readiness condition blocks admission.
Acquisition also checks durable claims and surviving run records.

An identity is isolated when:

- its login keychain is missing or its settings file is invalid;
- the added identity's helper reports a token file that is not ready, is not
  owned by that identity (`token.owner=yes`), is not mode `600`, or has a home
  directory mode other than `700`. This is the token file background reviews
  read. Ownership and file-mode diagnostics are checked only when the token
  file is ready; the home-directory mode check remains independent.
  In a multi-holder pool, a confirmed missing `keychain.item` also isolates
  the seat. With a ready token file, other item lookup failures remain
  diagnostic. Older pinned helpers that omit `token.file` require
  `keychain.item=readable`;
- a multi-holder readiness pass confirms that the HQ owner's keychain item is
  missing;
- its settings drift from the HQ-owner path's effective agy settings;
- a CCX-07 keychain-bootstrap record marks it not ready;
- a review it ran fails with any failure class other than `cancelled`,
  `reviewer-stalled`, `stale-review-head`, `daemon-bounce`, or the provider-wide classes
  `cascade`, `provider-overloaded` and `quota-exhausted` (those hit every
  identity at once). A failed review isolates the HQ owner too;
- a review process still runs as that user after its review ended (see
  below);
- a review a previous watcher leased on it is still running (see "Watcher
  restarts" below).

Log lines:

```text
[agy-identities] identity=<user> isolated: <reasons>
[agy-identities] identity=<user> re-admitted
```

An identity isolated by a failed review or a bootstrap record is re-admitted
automatically. This happens once its cheap check passes and a background
authenticated tiny `agy --print` probe (`probe` on the added identity's
keychain helper) succeeds. Helper failures include `probe.reason` in the
isolation reason when available. The HQ owner keeps its existing auth probe.
No operator step is needed. An identity that stays isolated lowers the cap by
one. Fix the reason in the log line (token file, login keychain, settings file)
and the next drain re-admits it. Probe cadence and timeouts are unchanged.

**No lease available.** If no identity is ready and free within 5 minutes,
the review does not run. It fails with the transient class
`agy-identity-unavailable`, and its error lists each unready identity with its
reasons. Like `cascade`, it parks the PR in `pending-upstream` on the bounded
infra auto-recovery budget. It is deliberately not `reviewer-timeout`: no
reviewer ran, so it does not count toward the reviewer-timeout merge-agent
handoff.

**Processes the watcher cannot signal.** agy on an added identity runs as
another OS user, and the HQ owner cannot signal that user's processes. So the
process-group reaping that handles agy's leftover language server on the
HQ-owner path does not reach them, and neither does the SIGTERM/SIGKILL on a
timeout. Two things keep this from hanging a review or sharing a HOME:

- The reviewer child captures agy's output through HQ-owner files that agy
  writes via inherited descriptors, not through pipes. A leftover descendant
  therefore cannot hold the capture open, and the review settles when sudo
  exits. If sudo itself outlives a timeout kill, the capture settles 10s after
  the SIGKILL was due anyway and leaves the process running.
- When a lease is released, the watcher lists the processes whose real user is
  that identity (`/bin/ps -U <user> -o pid=,pgid=,comm=`, no privilege
  needed) and keeps only the ones a review started:
  - agy, the pinned `agy-reviewer-agy` wrapper, or agy's language server
    (`antigravity*`, `language_server*`), by process name;
  - anything in the process group of one of those;
  - anything in a process group whose leader is not one of that user's own
    processes, which is every group a pinned command starts through sudo.

  The per-user agents launchd keeps running for a user that has used
  CoreFoundation or Security.framework (`cfprefsd`, `distnoted`,
  `trustd --agent`, `secd`) and any LaunchAgent job lead their own process
  groups, so they never count. If a review process is left, for example a
  language server or an agy that outlived a timeout, the identity is isolated
  as draining. It is not leased again until none are left, and each readiness
  pass checks again. The watcher's own helper calls as that user (`status`,
  `settings`, `probe`, `cleanup`) would look like review processes, so while
  one is running the check is deferred to the next pass. An unreadable answer
  counts as "still running". Those helper calls read the pinned command's
  output through pipes, and a process a helper leaves as the identity can
  inherit them, so a helper capture never waits for pipe EOF alone: it settles
  2s after the sudo process exits, or 2s after the SIGKILL that follows a timeout,
  with whatever output arrived.

```text
[agy-identities] identity=<user> isolated: N review process(es) still running as <user> (<pid> <name>, ...); not leased until they exit
```

The CCX-07 pinned commands have no verb that kills a process as the identity,
so nothing in this module kills survivors. agy's own `--print-timeout` bounds
a surviving agy. A language server that never exits keeps its identity out
until an administrator ends it, for example with
`sudo pkill -KILL -u <user>`. The durable fix belongs in CCX-07's pinned agy
wrapper: run agy in its own process group and SIGKILL that group when agy
exits or the wrapper is signalled.

**Watcher restarts.** `cli-direct` reviewer children survive a watcher bounce.
Every lease is therefore also written into the reviewer run record
(`data/reviewer-runs/<session>.json`, `subjectContext.agyHolderLease`, mirrored into `agyIdentityLease` for rolling
readers and written before the reviewer child is spawned). Every readiness pass reads the
run records, including terminal holder records with live process groups. It keeps a holder out while a review that this watcher
does not hold in memory still runs on it: the record is `launching` with no
process group yet, or its process group is alive and is that review's. A PGID
is not an identity: macOS reuses them. In every state, including `launching`,
a live group requires a start-time identity check against `spawnedAt`. The
leader must have started with the review, from just before `spawnedAt` to the
load-scaled launch grace after it. A proven mismatch cannot hold the slot;
unknown identity evidence still holds. A terminal record without a PGID does
not hold admission. Strict scans continue reading historical records; no age
cutoff may free a review whose leader is verified. For example, a review leased
by the watcher before a restart:

```text
[agy-identities] identity=<user> review <reviewId> (reviewer session <uuid>, state heartbeating, age 4m12s, verified: process group <pgid> leader started with this review) from a previous watcher still runs; not leased until it ends
```

The state, age and identity result tell a stale hold from a live one. An
`unverified` result means the evidence could not be read. **Stale `launching`
records (AGYSTALELAUNCH-01).** A record still `launching` past the launch grace
(60 s, load-scaled) without a verified leader holds nothing. That covers no
PGID, a gone or recycled process group, and unreadable evidence. Each readiness
pass, and the watcher's startup checks before the first lease, settle it
`failed`, clear its PGID and release the holder, logged once:

```text
[agy-identities] identity=<user> reaped stale launching reviewer run record <uuid> (review <reviewId>, age 15d0h > launch grace 1m0s, recycled: process group <pgid> leader started <time>, not with this review (spawnedAt <time>)); settled failed, identity released
```

No manual quarantine of the record is needed. A restart clears these holds.
The startup reap scans persisted holder records regardless of the current
identity/runtime plan, including an undeclared owner-only pool or a runtime
that no longer leases agy holders.

Once that review ends, the pass does what the lease release would have done.
It removes the review's scratch copy and re-probes the identity if the run
record says `failed`. For an added identity, it also runs the survivor check
above. An added identity also starts every watcher's life as draining, so its
first readiness pass runs the survivor check before it can be leased. If the
run records cannot be read, or any active run record file is unreadable or not
valid JSON, every identity not leased in memory stays out, and its reason names
the damaged file(s). A damaged record may be the only trace of a review that is
still extracting its workspace. Repair or remove the file named in the reason
to re-admit the identities.

**Alerts.** Three conditions page the operator through the alert bus. Each pages
again at most every 15 minutes while it lasts:

- `reviewer.agy_identity_draining`: an identity has been draining (survivors,
  or a review from a previous watcher) for 15 minutes.
- `reviewer.agy_identities_none_ready`: a drain has had Gemini work on a
  leasing runtime and zero ready identities for 15 minutes. The dispatch cap
  is then 0, so no review reaches the lease and nothing else would fail.

- `reviewer.agy_identities_insufficient_capacity`: every queued leasing
  candidate needs more Gemini seats than are ready for 15 minutes, even with
  a nonzero ready count. The alert reports ready and required seat counts.
  A fitting smaller candidate, recovered capacity, or an empty queue resets
  the shortage clock.

- `reviewer.agy_identity_down`: in a pool with multiple configured seats,
  a readiness pass sees a seat still down 60 minutes after a fault was first
  observed. The alert does not require queued work or a capacity shortage.
  It names the OS account, elapsed
  minutes, and reason in a summary of up to 200 characters. Invalid settings
  or an unreadable reason also adds a primary-group check and points to
  `RUNBOOK-post-macos-upgrade.md`. The watcher repeats the alert at most every
  24 hours and re-arms it when a readiness pass observes recovery. An ordinary
  lease, drain, first authenticated probe, or quota cooldown cannot start an
  outage or trigger a page. A failed authenticated probe counts as a fault.
  The timestamps survive watcher restart in the holder state directory.
  Single-seat pools continue to use the existing alerts.

Each alert also logs `[agy-identities] ALERT: ...`.

**Startup sweep.** At watcher startup, each added identity's workspace helper
runs `sweep`, which removes leaked scratch copies older than the helper's age
threshold. A non-zero result is logged as
`identity=<user> startup sweep removed N leaked scratch dir(s)`. A failing
sweep only warns; it never blocks startup.

**Bounded extract.** The snapshot `tar` has its own bound. If the workspace
helper exits or fails to spawn before draining the archive (for example
because the review id already exists or the scratch disk is full), `tar` is
killed immediately. The review then fails with `agy-identity-extract-failed`
instead of holding the slot until the reviewer timeout.

**Extract retry.** The extract runs before any reviewer does, so the reviewer
child retries a transient failure itself: sudo or the workspace helper timed
out, died on a signal, could not be spawned for lack of a system resource
(`EAGAIN`, `EMFILE`, `ENFILE`, `ENOMEM`, `EBUSY`, `EINTR`), or exited
`EX_TEMPFAIL` (75). It re-attempts twice, after 2s and then 10s, and cleans
the review id's scratch copy before each re-attempt. Permanent failures fail
at once: sudo asking for a password, a missing or non-executable helper, a
full disk, or a review id that already exists. A transient failure that
outlasts the retries is tagged `[agy-identity-unavailable]`. Like a lease that
never became free, it parks the PR in `pending-upstream` without charging a
review attempt.

**Preflight.** The cli-direct adapter normally probes the HQ owner's Gemini
CLI and `oauth_creds.json` before it spawns a Gemini reviewer. It skips that
probe for a review leased to an added identity. That review runs agy as the
added user and never touches the HQ owner's Gemini CLI. The pool leased the
identity only after its own readiness check passed (token file, login keychain
and settings, with the authenticated helper probe required after review or
bootstrap isolation), and that check is at most 60s old. Older helpers retain
the keychain-item readiness check described above. A missing or expired
HQ-owner Gemini CLI login therefore blocks only HQ-owner reviews.

## Output Guard And Timeout Behavior

The harness requests `--output-format stream-json` before `--print <prompt>`.
When supported, it extracts the final `result.response` for review validation
and joins the unique `conversation_id` to usage evidence. The pinned CLI and
root-owned `agy-reviewer-agy` wrapper's flag support still require deployed
verification; offline fixtures do not establish a minimum supported version.
If either rejects `--output-format` as an unknown, unrecognized, unsupported,
unexpected or invalid option/flag/argument, the harness retries once without
that flag, retaining the model, prompt, identity and original subprocess
deadline. Other failures never trigger this compatibility retry.
Plain output retains the existing usage estimate when measured evidence is
absent. Stream events without `result.response` have their error, message,
text and content fields decoded before timeout/model-unavailable classification.

In plain agentic mode agy can print planning/tool narration before the final answer. The
bad failure shape seen on PR #2435 was two concatenated attempts under the
Gemini review heading, each made of "I will..." exploration text, one ending in
`Error: timed out waiting for response`, and neither containing `## Verdict`.

The reviewer therefore validates captured AGY output before posting:

- a body must contain a parseable `## Verdict` section that normalizes to
  `Comment only`, `Request changes`, or `Approve`/`Approved`
- narration-only output, `Error: timed out waiting for response`, other AGY
  error sentinel lines, and unparseable bodies raise reviewer failure instead
  of posting a GitHub review
- when a valid review block is preceded by narration, only the review block
  from the review heading or first real `##` section is posted
- inline verdict headings such as `## Verdict: Comment only` are normalized to
  the downstream parser's canonical two-line form before posting

Telemetry is fail-open. The dedicated-account helper's `usage CONVERSATION_ID`
result must contain non-negative safe integer input/output/cache-read counters,
positive input + output and cache-read no greater than input. Invalid or zero
helper counters fall back to stream session totals. Local transcript reads use
`$GEMINI_HOME/antigravity-cli` when set, otherwise
`$HOME/.gemini/antigravity-cli`; the checkout materializer sets `GEMINI_HOME`.
Only complete, valid `PLANNER_RESPONSE` counters are reconciled. Files larger
than 8 MiB, changing files and missing/unreadable transcripts use session totals;
the reader never loads an unbounded transcript. Dedicated OS users use the
pinned helper rather than the caller's filesystem privileges.

This is intentionally the same operational class as a Claude/Codex subprocess
failure before posting a verdict: the watcher retry and attempt-budget handling
owns recovery, and operators diagnose the failed reviewer attempt rather than
cleaning up a garbage PR review.

The review command's `--print-timeout` is sized from
`reviewer.timeout_ms`. With the default 20 minute reviewer timeout, AGY receives
`--print-timeout 1170s`. If `reviewer.timeout_ms` is lowered, confirm the
derived print timeout still leaves enough time for AGY to finish a real review;
if it is raised, the AGY print timeout rises with it.

### Interrupted result during model execution

An agy `ERROR` result with `error: interrupted` and an empty response can be
emitted during local teardown. Check the session stderr for the
`[reviewer-stall]` timing receipt and the reviewer wrapper's
`[reviewer-stalled]` error. The wrapper conveys a local model progress stall
with a reserved exit status, so long diagnostics cannot hide it from the
watcher. The existing session-fenced release and cascade backoff own the next
eligible claim. A result that only says `interrupted` follows ordinary failure
classification. Unattributed termination signals follow daemon-bounce
recovery. For an operator cancellation, the watcher checks GitHub for a posted
review on the session head before recording a terminal failure. The
cancellation audit receipt identifies the operator and reason.

### Stalled delivery after `Review generated` (REVPOSTSTALL-01)

This applies to every hosted reviewer family. A reply that passes the posting
contract is preserved in
[`data/reviewer-generated-reviews/`](data-model/reviewer-generated-reviews.md)
before the pre-post side calls. The delivery phase is then bounded: by default
10 minutes nominal, load-scaled, capped at 20 minutes, and kept inside the
Gemini process deadline. `ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS` overrides it.
If the GitHub write has not started by then, the reviewer prints a
`[reviewer-delivery-stall]` receipt naming the stuck phase and exits as
`[reviewer-stalled]`. That releases the claim without charging review or
recovery budgets. The next same-head claim posts the preserved review through
the normal path without rerunning the model. Once the write has started, the
post path's own controls own the outcome.

Recovery is automatic. Do not hand-post a preserved review: that bypasses the
reviewer identity, verdict-mode, grounding and capture path. Read-only
evidence (run from the deployed checkout):

```bash
grep -h '\[reviewer-delivery-stall\]' data/reviewer-runs/<session>.stderr
jq '{deliveryState, headSha, originSessionUuid, deferrals, redeliveries}' \
  data/reviewer-generated-reviews/<repo-slug>-<pr>-<head>-*.json
cat data/api-cache/rate-limit-state.json.throttled.json
grep '"rate_limit_throttle_seconds"' data/api-call-log/$(date -u +%F).jsonl | tail
```

Run the `cat` as the daemon's owner. A process whose uid does not own the
shared store writes `data/api-cache/rate-limit-state.uid-<uid>.json.throttled.json`
instead (GHSTATEOWNER-01). `runtime-status` prints a `GitHub budget store:` line
naming the scope and any unreadable store. See
[`docs/data-model/github-rate-limit-state.md`](data-model/github-rate-limit-state.md#store-ownership-ghstateowner-01).

A `write-started` record that never reaches `delivered` means a write may
have landed. Check the PR's reviews for the reviewer bot at that head before
any manual step.

## Review Provenance Stamp

A posted Antigravity review carries a labelled stamp under its header:

```text
> Reviewer: harness antigravity · model Gemini 3.8 Flash (High) · effort high
```

`harness antigravity` means the review ran through `agy`; a direct Gemini CLI
review stamps `harness gemini-cli`. agy has no separate effort flag, so the
effort is the thinking level in the configured `reviewer.gemini.model` display
name. A display name without a parenthesised level, and every Gemini CLI
review, stamps `effort n/a`. The reviewer pass persists the same value as its
`reasoning_effort`. See `docs/SPEC-adversarial-review-auto-remediation.md` for
the stamp shape on every reviewer runtime.

## Oversized Prompt Fallback

When an Antigravity prompt exceeds the argv budget, the reviewer first tries
the configured cross-model route for the builder class. If no safe route is
available, it splits the diff into bounded Antigravity chunks. File patches
that must be split by line carry the `diff --git`, file metadata, `---`/`+++`,
and active hunk header on every emitted chunk so the reviewer still has file
and line context.

Merged chunk reviews preserve the parent review contract: the final body has
one `## Summary`, one `## Blocking issues`, one `## Non-blocking issues`, and
one `## Verdict`. Only issue bullets from each child review's matching section
are copied into the merged sections; child summaries, verdicts, and duplicate
headings are not nested into the public review body.

If neither cross-model routing nor chunk fallback can produce a review, the
no-review prevention guard sends the OpenClaw wake-hook alert. Transient
`curl`/transport failures such as timeouts, DNS/TLS/network errors, and
temporary 5xx-class unavailability are retried with a small bounded backoff
before the alert attempt is logged as failed.

## Login

```bash
agr-auth login <account-id> [--project-id <project-id>]
```

The CLI starts a local OAuth callback listener on:

```text
http://localhost:51121/oauth-callback
```

The browser is opened only after the listener reports ready. If the port is
already in use, login fails with `CALLBACK_SERVER_FAILED` and the message names
the occupied callback port.

The stored file schema is:

```json
{
  "email": "user@example.com",
  "refreshToken": "<redacted-refresh-token>",
  "projectId": "optional-project-id"
}
```

## Status

```bash
agr-auth status [account-id]
agr-auth status [account-id] --check-token
```

Default status is read-only: it checks credential presence, JSON schema, and
permissions without refreshing or rotating tokens. Use `--check-token` when an
operator intentionally wants a live refresh-token check.

Without an account id, `status` lists all valid credential files in the bridge
directory and ignores unrelated files.

## Refresh Rotation

`getAccessToken(accountId)` serializes refreshes per credential path:

- in-process callers share one in-flight refresh promise;
- cross-process refreshes use a bounded lock file beside the credential file;
- rotated refresh tokens are persisted with a private temp file plus rename;
- if a rotated refresh token cannot be persisted, the fresh access token is
  still returned and a warning hook or process warning records the persistence
  failure.

If status or reviewer wiring reports `REFRESH_TOKEN_EXPIRED`, re-run login for
that account id. Do not hand-edit refresh tokens.

## Current Non-Goals

- The legacy AGR bridge account IDs apply only to that bridge. The live
  `agy` runtime uses the reviewer holder list and per-holder cooldown above.
- No OAuth client secrets are committed to the repository.


CCX-08 final closeout notes:

- Pipeline admission reserves the maximum simultaneous Gemini seats in a panel,
  including detached reviews while their current stage uses another model.
  Actual Gemini spawns replace the reservation rather than double-counting it.
  After a watcher restart the reservation is rebuilt from the persisted spawn
  records (`docs/data-model/reviewer-spawn-records.md`) of stages that still
  run, bounded by the reviewer timeout.
  Pipeline reservations apply only to multi-identity plans; unset/single-owner
  deployments retain their existing admission behavior.
- Added identities carry prompts through the pinned wrapper's `--prompt-stdin`
  protocol. The native `--print` binding is restored after sudo, keeping diffs
  out of sudo COMMAND logs while preserving model selection. Install the Agent OS
  companion wrapper from PR #7386 before enabling multi-identity reviews.
- Captured output is read with a positioned, bounded tail read; the child never
  allocates the entire captured file while settling.
- Config parity: Agent OS Python schema `schema_v1/misc.py` validates the ordered
  identity list with its local-user pattern. The shell loader delegates parsing
  and validation to that Python loader and exports the validated JSON leaves;
  it does not maintain an independent schema for this key. Node keeps its own
  matching schema. The shell's optional-key allowlist does not reject extra
  validated leaves, so no separate shell schema entry is required.

## Provider-wide quota cooldown

An unsuccessful Gemini review classified by the runtime as `quota-exhausted`
starts a durable hold for the selected holder in `data/gemini-quota-cooldown.json` (or directly
under `ADVERSARIAL_REVIEW_STATE_DIR`). The watcher logs
`source=quota-cooldown resetAt=...` when every runtime holder is cooled;
an uncooled sibling keeps Gemini available across PRs and restarts. GitHub posting failures and stale-head review
prose do not trigger this hold.

If an eligible base route exists, the triggering review immediately falls back
with a new reviewer-pass ledger attempt number, retaining the logical review
round and delivery session. The fallback uses its own broker, bot identity and
credential-outage gate. Its result settles under the model that actually ran.
If the fallback's credentials are held, the review remains quota-held without
charging either retry budget.

A valid future provider reset wins over the default 30-minute window. Missing,
invalid or past reset times use `AGENT_OS_GEMINI_QUOTA_COOLDOWN_MS` when positive,
or 30 minutes otherwise. Both provider reset and override durations are capped
at seven days; a clamp emits a warning. Expired records are removed on read.

To clear a holder hold manually, first verify its quota is available, then
clear that entry in the resolved `gemini-quota-cooldown.json` file. No restart is required.
Per-PR quota and OAuth holds are independent and may still defer dispatch.
See [the store contract](data-model/gemini-quota-cooldown.md) for path and schema.

Same-pass quota fallback transfers the session-fenced review claim to a fresh
runtime UUID and records the effective reviewer and broker before spawn. Bounce
recovery therefore searches the fallback bot. The Gemini credential probe is
released on transfer; the fallback uses the AFH and timeout routing chain with
Gemini disabled. The fallback spawn carries zero Gemini seats and does not lease
an AGY identity. Queue admission and depth spill remain charged to the original
Gemini worker class for this one logical pass: a provider-wide outage can
temporarily overshoot Claude/Codex per-class capacity by the number of already
admitted Gemini passes. New admissions use the durable cooldown and are charged
to their effective class normally.
