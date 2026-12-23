# Preserve review bodies during findings capture verification

AMA closure reads GitHub REST directly using the existing Octokit client
and repository-scoped App credentials. The previous adapter route could
use `gh pr view --json url,reviews`, and its fallback used paginated
`gh api -i`. The reconciled review supplies the body for the daemon's
identity check. The merge boundary checks the local capture against
that identity.

In the offline closure regression, the `gh api -i` fixture produced invalid
JSON for literal `\u0000` text and failed capture identity for ESC and NUL.
All three cases now reach the merge boundary and persist their advisory
findings. REST JSON decoding preserves an actual NUL in the body string,
and the local SQLite capture preserves it through the comparison.

Exact review reads use the shared GitHub CLI meter for `gh auth token` and
retry transient failures within the existing read retry budget. For GitHub
Enterprise hosts, the reader uses the host's CLI credential and REST endpoint,
including Enterprise token environment variables. GitHub.com uses
repository-scoped routing.
The exact-head POST extracts only the review ID and commit ID before `gh`
renders stdout, keeping review body escapes out of the capture receipt.
