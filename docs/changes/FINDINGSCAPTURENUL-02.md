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
