# Capture non-blocking findings across reviewer families

At merge, each reviewer family contributes findings from its newest captured
pass on the settling head. The settling review still supplies the head, digest,
and expected count. Capture verifies each family's count before deduplication.
The migration replaces candidate selection without rewriting historical rows.
Merge-boundary capture upgrades older review stores before reading candidate
views, including when recording an individual deferred finding.
