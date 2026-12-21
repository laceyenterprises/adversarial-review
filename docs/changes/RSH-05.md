# Repository custody at review and merge effects

## Summary

Review admission and GitHub write transports consult Agent OS repository
custody. Admission shares a positive decision for the same repository and host
policy process for up to five seconds. Discovery does not invoke the host
command. A write to a custody-scoped destination requires a fresh decision. AMA custody
holds stay pending without starting recovery, and a hammer publication hold
before transport does not record a mutation or read back the remote head.
The hammer reports `factory-custody-held` through its close phases as a policy
stop, preserving local commits and avoiding closer fault accounting.
The hammer controller rechecks custody before enrolling a PR in remote
auto-merge. Existing enrollments require separate reconciliation.

## Interface changes

Configure canonical GitHub slugs in `factory_custody.excluded_repositories`
and deploy `hq factory custody check --repo OWNER/NAME` before enabling custody.
An absent or empty list bypasses custody subprocesses and custody-only destination
lookups. Policy timeouts and unreadable results hold the configured repository.
The integration sends only canonical GitHub repository
slugs. It resolves GitHub HTTPS URLs, SSH URLs including `git@github.com:OWNER/NAME.git`,
GitHub PR URLs, and `workerpush::`-wrapped GitHub remotes locally. Local paths,
`file:` URLs and unknown host aliases hold as `custody-target-ambiguous`.
An allow decision must identify the requested repository and carry a valid
policy generation. The repair host's installed `hq` lacks the custody command.
The offline suite verifies the slug interface using a fixture.

When custody is configured, the tagged PR creation helper resolves its cwd repository when `--repo` is
omitted and passes that explicit destination to the write. Safety-label writes,
including application of `no-merge-hold`, require custody. An unavailable
policy reader holds both the label write and factory merge effects for affected
repositories. The controller's policy read uses the same three-second bound as
the other writers. Hammer Git publication checks both the base and push
destination, including fork pull requests.

GraphQL read classification handles comments, fragments and file-backed query
fields. Mixed operations and duplicate query fields require custody. Offline
publication fixtures model GitHub destinations with disposable Git receivers.

## Verification

Run `npm test -- test/factory-custody.test.mjs test/hamcontrollerscript-01.test.mjs`
for strict config validation, destination binding, passive AMA waits and
review, merge, publication and retry transport coverage. The fast-merge source
projection changed because its existing custody guard now awaits the host.
The poll and closer source projections remain current. The existing review-row
and fast-merge transitions are preserved.

The queue fixtures cover holds after admission, policy timeouts, and takeover
on each side of the transport checkpoint. DIRTY holds requeue without charging
an attempt. Reviewer fixtures check retention for exact-head redelivery and
prevent deletion of pending reviews while held. The watcher ledger fixture
requires overlapping reads and one completed lookup per reviewer.

Publication tests explicitly configure custody when exercising push destination
checks. The metered CLI tests check child stderr independently of the schema
selection diagnostic emitted by the wrapper.
