# LOADER-CONTRACT.md - Cross-language config loader behavior spec

This repository carries the Node.js adversarial-review implementation of the
Agent OS CFG loader. The full Agent OS CFG contract lives at this same path in
the parent Agent OS repository; this local mirror records the Node-facing
behavior that must stay aligned with the Python and shell loaders.

## Strict schema

The v1 schema is strict by default. Unknown keys fail validation at startup,
including nested keys under an otherwise-known section. Type and enum violations
also fail loud with the offending dotted key, expected shape, rejected value, and
source location when available.

Direct validator calls are strict unless the caller explicitly opts into a
documented compatibility mode. A source filename ending in `.local.yaml` or
`.local.yml` is not enough to enable tolerance by itself.

## Local sibling tolerance

Layer 4 is the only automatic local override layer. The loader identifies it by
deriving gitignored siblings from already-selected Layer 2 and Layer 3 sources:

- top-level `config.yaml` -> top-level `config.local.yaml`
- module `<module>/config.yaml` -> module `<module>/config.local.yaml`

Only files discovered through that sibling path may automatically tolerate
nested unknown keys. When enabled, a nested unknown key under a schema root this
reader owns is dropped from the validated output instead of crashing the daemon.
Unknown top-level keys still fail unless they are covered by the separate
foreign-reader top-level exception below.

This tolerance applies to both top-level local siblings and module local
siblings, but only while they are loaded as Layer 4. A caller that points
`topPath` directly at `config.local.yaml`, passes `mod.local.yaml` directly as a
module path, or calls `validateSchema(..., { source: "/tmp/config.local.yaml" })`
gets strict validation unless it deliberately passes the explicit
`tolerateNestedUnknownLocalKeys` validator option.

The compatibility mode exists for rolling cross-language schema deployments:
operator-edited local override files may contain a newly-added nested key before
every daemon's loader has been upgraded. Dropping that unknown nested key makes
the old reader behave as though the future key were unset; it must not expose
the unknown key as a resolved value.

## Foreign top-level local sections

Top-level `config.local.yaml` is shared by multiple CFG readers. A loader may
ignore only root sections it explicitly allowlists as foreign to that reader
because those sections are owned by another reader sharing the same local file.

This exception does not apply to checked-in `config.yaml`, checked-in module
files, direct standalone validator calls, module-local direct loads,
unallowlisted root keys, or nested keys.

## `worker_pool` partial Node mirror

### Public hygiene declarations and cache freshness

`worker_pool.public_hygiene` accepts `repos` (default `[]`), `identities`
(default `{}` with `code-default` provenance) and an optional absolute
`denylist_path`. Each identity maps a worker class to exactly `name` and `email`.
Layers may override individual identity fields; complete identity records are
required by the final merged-config validator and by standalone `validateSchema`.
Unknown policy fields and explicit null mappings remain invalid.

A configured denylist must be a readable UTF-8 regular file, and nonempty
`repos` requires that path. Cached loaders watch the path resolved from all
layers alongside the YAML inputs. Metadata changes, removal or a changed
content digest invalidate the cached config and rerun policy validation.
Unchanged cache hits reuse digests without reading or decoding the denylist;
the existing one-second digest TTL periodically rehashes watched files.
`configSignatureStatus` force-hashes the same dependencies for drift diagnostics.
Scanner rule semantics remain owned by the canonical scanner.

### Other worker-pool declarations

The adversarial-review Node loader treats `worker_pool` as a known partial
schema root, not as a foreign top-level local section. Python remains canonical
for the worker-pool schema, but the Node loader mirrors checked-in cross-reader
knobs so the shared `config.yaml` can carry them without crash-looping the
adversarial-review watcher:

- `worker_pool.comms.responder.alert_lookback_hours`
- `worker_pool.comms.responder.session_ttl_hours`
- `worker_pool.dag.autowalk.deep_reconcile`
- `worker_pool.dispatch.codex_exec_mode`
- `worker_pool.dispatch.fleet_launch_health.*`
- `worker_pool.dispatch.goal_lineage.*`
- `worker_pool.dispatch.substrate.*`
- `worker_pool.quota.reserve_floor.*`
- `worker_pool.quota.fallback_reroute_horizon_seconds`
- `worker_pool.memory.dynamic.*`
- `worker_pool.oss_dispatch.*`
- `worker_pool.secrets.prewarm.*`
- `worker_pool.secrets_bus.*`
- `worker_pool.worker_process_niceness`

`worker_pool.memory.dynamic` is strict and mirrors `enabled: false`,
`shadow_only: false`, `admit_percentile: p95`, `pressure_margin_mb: 512`,
`rss_window_minutes: 30`, `oss_model_reserve_mb: 0`,
`snapshot_stale_seconds: 60`, and `require_pressure_normal: true`.
Python owns admission behavior; this Node subtree only validates shared config.
The mirror matches the canonical Python default (`shadow_only: false`) landed
in [agent-os #7593](https://github.com/laceyenterprises/agent-os/pull/7593)
(MEMENF-01).

Hosts with `enabled: true` and no explicit `shadow_only` use enforcement.
Hosts that want shadow mode must pin
`worker_pool.memory.dynamic.shadow_only: true` in `config.local.yaml`.
`worker_pool.memory_retention.shadow_only` remains `true` by default.

`worker_pool.oss_dispatch` is strict and mirrors `enabled` (bool, default
`false`), `local_routes_enabled` (bool, default `false`),
`local_tool_call_passthrough` (bool, default `false`) and `team_monthly_cap_usd`
(float, default `25`, minimum `0.01`). Python owns the behavior.
`local_tool_call_passthrough` is read by the local OSS model backend at startup:
when true it returns a model's call to a tool the request did not offer as a
tool call, as hosted providers do, instead of as text. A host opts in through
`config.local.yaml`, so this strict reader must know the key before any host
sets it.

`worker_pool.quota.fallback_reroute_horizon_seconds` is an integer with default
`21600` (six hours) and minimum `0`, with no maximum. Python owns the admission
reroute behavior; Node validates this shared field so checked-in configuration
can carry the same policy. Other unknown keys under `worker_pool.quota` still fail.

`worker_pool.worker_process_niceness` is an integer with default `10` and
range `0`–`19`. Its canonical environment override is
`AGENT_OS_WORKER_POOL_WORKER_PROCESS_NICENESS`; blank and whitespace-only
overrides for this key are rejected. Python and worker-launch own scheduling
behavior; Node only validates the shared value.

Deployment order: land and deploy this Node mirror before the companion
agent-os change sets this key in checked-in `config.yaml`. The companion must
verify its Python default `10`, bounds `0`–`19`, and blank-env rejection against
this contract, and exercise this leaf in `scripts/cfg-parity-gate.py` / the
`CFG schema parity` CI job after the submodule revision is live.
`worker_pool.quota.reserve_floor` mirrors the strict Python schema in
`platform/agent-os-config/src/agent_os_config/schema_v1/worker_pool.py`:
credentials `openai-oauth`, `openai-oauth-corp`, and `anthropic-oauth`, each with
`remaining_pct` (float, default `0`, range `0`–`100`) and `protected_classes`
(string list, default `[]`). There is no `enabled` leaf. Python owns admission;
Node validates configuration only. Patterns remain unrestricted strings to
match Python: empty or whitespace patterns protect no class; operators should
use explicit nonempty class names or globs such as `remediator-*`.

Checked-in `config.yaml` accepts only those mirrored `worker_pool` subtrees. Any
other checked-in `worker_pool.*` key is an unknown nested key under a known
strict root and must fail loud.

Layer-4 `config.local.yaml` siblings may drop other nested `worker_pool.*` keys
only when nested-local tolerance is enabled by the local-sibling layer or by an
explicit `tolerateNestedUnknownLocalKeys` validator option. Those tolerated
unknown nested keys are omitted from resolved values and provenance. The
mirrored `worker_pool` keys are validated and exposed normally when present.

Direct `validateSchema` callers do not get this local tolerance from the
filename alone. A direct call with `source: "/tmp/config.local.yaml"` remains
strict unless it explicitly opts into `tolerateNestedUnknownLocalKeys`; enabling
foreign top-level tolerance does not make `worker_pool` foreign again.

## `main_catchup` Node mirror

The adversarial-review Node loader treats `main_catchup` as a known schema root,
not as a foreign top-level local section. Python remains canonical for the
main-catchup daemon schema, but the Node loader mirrors the checked-in daemon
control surface that appears in the shared `config.yaml`:

- `main_catchup.poll_interval_seconds` (default `300`)
- `main_catchup.drain_timeout` (default `5m`)
- `main_catchup.stale_drain_reap_seconds` (default `600`)
- `main_catchup.submodule_update_timeout_seconds` (default `120`)
- `main_catchup.pull_retry_delays_seconds` (default `[5, 15]`; a list of
  integers, each `0..30`; each entry enables one retry after a transient parent
  pull failure)
- `main_catchup.recovery_max_attempts` (default `5`, range `1..50`)
- `main_catchup.bounce_throttle_interval_seconds` (default `300`)
- `main_catchup.adversarial_review_drain_timeout_seconds` (default `180`,
  matching Python's 3-minute adversarial-review drain timeout)
- `main_catchup.adversarial_watcher_drain_bounce_slack_seconds` (default `120`,
  matching Python's 2-minute watcher bounce slack)

`worker_pool.quota.fallback_reroute_horizon_seconds` is an integer with default
`21600` (six hours) and minimum `0`, with no maximum. Python owns the admission
reroute behavior; Node validates this shared field so checked-in configuration
can carry the same policy. Other unknown keys under `worker_pool.quota` still fail.

Checked-in `config.yaml` accepts only those mirrored `main_catchup` keys. Any
other checked-in `main_catchup.*` key is an unknown nested key under a known
strict root and must fail loud.

Layer-4 `config.local.yaml` siblings may drop other nested `main_catchup.*`
keys only when nested-local tolerance is enabled by the local-sibling layer or
by an explicit `tolerateNestedUnknownLocalKeys` validator option. Those
tolerated unknown nested keys are omitted from resolved values and provenance.
The mirrored daemon keys are validated and exposed normally when present.

Direct `validateSchema` callers do not get this local tolerance from the
filename alone. A direct call with `source: "/tmp/config.local.yaml"` remains
strict unless it explicitly opts into `tolerateNestedUnknownLocalKeys`; enabling
foreign top-level tolerance does not make `main_catchup` foreign.

## `mcp_metering` Node mirror

The adversarial-review Node loader treats `mcp_metering` as a known schema root
because the parent Agent OS checked-in `config.yaml` carries the MCM-07 MCP
call-metering section. Python owns the metering behavior and validates the
whole section. This reader does not consume it and mirrors only the scalar
controls:

- `mcp_metering.enabled` (bool, default `true`)
- `mcp_metering.surfaces.dispatched` (bool, default `false`)
- `mcp_metering.surfaces.host` (bool, default `false`)
- `mcp_metering.policy.mode` (`observe` or `enforce`, default `observe`)

Unlike the strict mirrors above, `mcp_metering`, `mcp_metering.surfaces` and
`mcp_metering.policy` are non-strict. Other keys under them, such as
`policy.rules` and `policy.rule_modes`, are accepted and passed through
unvalidated, because the Python loader is canonical for them. The mirrored
scalars are validated normally: a non-boolean `enabled` or an unknown
`policy.mode` fails loud.

Defaults are leaf defaults only. The mirrored scalars merge per key, so a
partial `config.local.yaml` override (for example only `surfaces.host`) keeps
the mirrored values inherited from `config.yaml` for every key it does not set.
Defaults fill only mirrored keys that no layer sets, including when the section
is absent.

Extension subtrees are not merged by this reader. A higher layer that sets
`policy.rules` or `policy.rule_modes` replaces the inherited value as a whole:
a base `rule_modes: {r1: enforce, r2: enforce}` under a local
`rule_modes: {r1: observe}` resolves here to `{r1: observe}`, and a local
`rule_modes: {}` clears it. Local empty maps have the same replacement
behavior with or without `version: 1`. This reader does not consume those keys;
the Python loader is canonical for how they merge.

## `post_deploy_verify` Node mirror

The adversarial-review Node loader treats `post_deploy_verify` as a known schema
root because the parent Agent OS checked-in `config.yaml` carries the
report-only PMV section. Python/main-catchup remain canonical for consuming
these values, but the Node loader mirrors:

- `post_deploy_verify.enabled`
- `post_deploy_verify.spawn_timeout_seconds`
- `post_deploy_verify.boot_window_seconds`

`worker_pool.quota.fallback_reroute_horizon_seconds` is an integer with default
`21600` (six hours) and minimum `0`, with no maximum. Python owns the admission
reroute behavior; Node validates this shared field so checked-in configuration
can carry the same policy. Other unknown keys under `worker_pool.quota` still fail.

Checked-in `config.yaml` accepts only those mirrored `post_deploy_verify` keys.
Any other checked-in `post_deploy_verify.*` key is an unknown nested key under a
known strict root and must fail loud.

Layer-4 `config.local.yaml` siblings may drop other nested
`post_deploy_verify.*` keys only when nested-local tolerance is enabled by the
local-sibling layer or by an explicit `tolerateNestedUnknownLocalKeys` validator
option. Those tolerated unknown nested keys are omitted from resolved values and
provenance. The mirrored PMV keys are validated and exposed normally when
present.

## `op` Node mirror

The adversarial-review Node loader treats `op` as a known schema root, not as a
foreign top-level local section. The Agent OS Python/shell CFG loaders remain
canonical for the global 1Password schema; this repository mirrors only the
Node side until the parent Agent OS rollout lands the canonical Python/shell
schema and conformance cases. Shared checked-in `config.yaml` files must not
depend on `op.vault` being portable across all CFG loaders until that parent
rollout is merged.

The Node mirror exists so an Agent OS rollout that introduces `op.vault` can
update the adversarial-review submodule in the same parent change without
crash-looping the adversarial-review watcher.

Checked-in `config.yaml` accepts only `op.vault`, which defaults to
`Cliovault`. Any other checked-in `op.*` key is an unknown nested key under a
known strict root and must fail loud.

Layer-4 `config.local.yaml` siblings may drop other nested `op.*` keys only
when nested-local tolerance is enabled by the local-sibling layer or by an
explicit `tolerateNestedUnknownLocalKeys` validator option. Those tolerated
unknown nested keys are omitted from resolved values and provenance. The
mirrored `op.vault` key is validated and exposed normally when present.

Direct `validateSchema` callers do not get this local tolerance from the
filename alone. A direct call with `source: "/tmp/config.local.yaml"` remains
strict unless it explicitly opts into `tolerateNestedUnknownLocalKeys`; enabling
foreign top-level tolerance does not make `op` foreign.

## Env-materialized app entries

`apps` is a keyed map. The key after `apps.` is an app id, not dotted path
syntax; quoted YAML ids such as `"foo.bar"` and `"foo.__proto__"` must remain a
single app id when loaders validate, default, and expose the resolved map.

Environment variables in the `AGENT_OS_APPS_<id>_<leaf>` family may materialize
an app entry even when no file layer declared that app id. The supported leaf
suffixes are `MODE`, `SUBSCRIBES`, and `CONTRACT_VERSION`; the app id segment is
lowercased and `_` is normalized to `-` before it is inserted under `apps`.

An env-materialized app entry receives the same schema defaults as a YAML
entry. For example, `AGENT_OS_APPS_FOO_MODE=standalone` resolves
`apps.foo` with `mode: standalone`, `subscribes: []`, and
`contract_version: "1.0"`. Defaults that are backfilled only because the app was
materialized by env expose provenance source
`code-default (env-registered app)`; file-declared app default provenance remains
`code-default`, even when env aliases later override or fill sibling leaves on
that file-declared app entry.

Loaders must not re-parse keyed-map ids as dotted paths while applying these
defaults. They must mutate the already-resolved map entry, or use path helpers
that treat the app id as one segment, and path helpers must not traverse
prototype-bearing segments such as `__proto__`, `prototype`, or `constructor`.

## Conformance expectations

Python, Node, and shell CFG loaders must agree on this surface:

- checked-in config files reject unknown keys at every strict section
- checked-in `worker_pool` accepts only the mirrored cross-reader subtrees; all
  other checked-in `worker_pool.*` keys fail as nested unknown keys
- checked-in `main_catchup` accepts only the mirrored daemon keys; all other
  checked-in `main_catchup.*` keys fail as nested unknown keys
- checked-in `post_deploy_verify` accepts only the mirrored PMV keys; all other
  checked-in `post_deploy_verify.*` keys fail as nested unknown keys
- checked-in `mcp_metering` validates the mirrored scalar controls and passes
  other keys under it through unvalidated; a partial override keeps inherited
  mirrored scalars, and a higher layer replaces an extension subtree whole
- direct validator calls remain strict even when `source` names a `.local.yaml`
  file
- Layer-4 local siblings may drop nested unknown keys under owned roots
- Layer-4 local siblings may drop non-mirrored nested `worker_pool.*` keys only
  through nested-local tolerance, while preserving mirrored `worker_pool` values
- Layer-4 local siblings may drop non-mirrored nested `main_catchup.*` keys only
  through nested-local tolerance, while preserving the mirrored daemon keys
- Layer-4 local siblings may drop non-mirrored nested `post_deploy_verify.*`
  keys only through nested-local tolerance, while preserving the mirrored PMV
  keys
- Layer-4 local siblings still reject arbitrary unknown top-level typo roots
- tolerated unknown keys are omitted from resolved values and provenance
- env-materialized `apps.<id>` entries receive the same schema defaults as
  file-declared app entries, with env-registered default provenance as described
  above
- keyed-map ids are not split on dots or allowed to traverse object prototypes
  during default backfill

Any loader that infers nested-key tolerance from filename alone is out of
contract; the tolerance must be scoped to the actual local-sibling layer or an
explicit validator option used by a caller that is deliberately reproducing that
layer.

The Node-only `op.vault` mirror above is intentionally excluded from the
cross-loader conformance list until the Agent OS Python/shell loaders accept the
same checked-in key, default, strict rejection behavior, and local-sibling
nested tolerance. The parent Agent OS rollout that promotes shared `op.vault`
must add those canonical loader changes before treating `op.vault` as part of
the portable CFG contract.

## Role enums

`roles.remediator` is a shared CFG role pin. All CFG loaders must accept the
same values for this key:

- `adversarial` - default sentinel; select the remediation worker from the
  reviewed PR's builder tag
- `claude-code`
- `codex`
- `gemini`

The canonical environment override is `AGENT_OS_ROLES_REMEDIATOR`. The
adversarial-review legacy alias is `ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR`.
When both environment names are set to different values, startup must fail loud
with both env names in the diagnostic; when both are set to the same value, the
canonical env source wins provenance.

## Node AMA no-CI repository declaration

The Node schema accepts `roles.adversarial.merge_authority.no_ci_repositories`
as a list of repository names, default `[]`. `getMergeAuthorityConfig()` exposes
an independent copy as `noCiRepositories`. The canonical environment override is
`AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_NO_CI_REPOSITORIES`. Repository matching
is exact and case-insensitive. Entries authorize the daemon to corroborate an
operator declaration of no CI. Only live proof authorizes substituting CI and
waiving required adversarial-gate protection for that repository's daemon call.
The domain-wide `branchProtection.required` remains enabled for other repos
and all calls without proof. Dispatch also passes the declaration to the hammer
context, which skips check and protection reads without live corroboration and
marks checks inapplicable in its advisory bootstrap snapshot.
See `docs/RUNBOOK-ama-closure.md` for the live probes and retry/audit contract.
Until the parent Agent OS Python schema and shell loader register this key,
**only the watcher environment override is safe**. Do not add it to shared
`config.yaml`: strict non-Node readers reject the unknown key. Ship parent
loader parity with the submodule bump before YAML enablement. This repository
does not contain those parent loaders or their cfg-parity gate, and its default
module configuration leaves the feature disabled.
