# Review convergence

Code PRs use the domain's non-blocking remediation setting. Advisory findings
enter the existing batch and create no remediation round by default. The
security domain explicitly requires remediation.

Verified remediation and hammer publications request review of the immutable
published head. Reviewers use a delta when both heads resolve to
the same merge base and the diff is available. The security domain and requests
for a full review use the full PR diff. Hammer branch updates also hand off to
independent review. When the merge base moves, the reviewer uses the full PR
diff to exclude intervening base changes.
Reviewers use prior blocking findings to verify the repair and inspect the delta
for regressions. They recheck prior advisories at the new head and report those
that still apply with current citations. The final delivered review supplies
the source PR's batch. Required CI and live merge ownership still govern closure.

This retires builder final fix-all admission, its cap successor and deadline
sweep, mandatory advisory coverage in completed legacy replies, and the hammer
prompt's advisory fix-all. The watcher quietly consumes a redundant merge-agent
retrigger label during a live review of the labeled head. The watcher retains
a bot's new-head label when an older review still owns the row. A settled
advisory review records its review-pass round and honors the configured wake.
The label producer belongs to Agent OS.

The reviewer supplies the GitHub diff client for the full-review fallback.
Hammer can load the shared checkout helpers without loading that client. The
review and merge interfaces are unchanged.

Verified on Node 26 with `npm test -- test/hamintent-03.test.mjs
test/ten-06.test.mjs test/reviewer-workspace.test.mjs` (98 passed).

The PR #2179 repair passed `npm run lint` with zero errors,
`npm run typecheck:contracts`, and `bash demo/research-finding-walkthrough.sh`.
