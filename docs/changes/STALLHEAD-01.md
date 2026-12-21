# Scope terminal stall alerts to the current PR head

The tracker previously read the latest completed review for the PR without
selecting `reviewer_passes.head_sha`. Starting a review can already set
`reviewed_prs.reviewer_head_sha` to the newer head. A completed pass with
`status = 'completed'`, its own `head_sha`, and `ended_at` provides the verdict.
The current revision is `reviewed_prs.revision_ref`. The original discovery
time is `reviewed_at`. For a moved head entering the review queue, the wait
starts at `head_wait_started_at` or the new `rereview_requested_at`, depending on
the admission path.

The closer records validation in the AMA audit keyed by repository, PR and
head. A matching `validatedHead`, `ham_terminal_remediation_validated`
head-match marker, and successful terminal-remediation trace identify a
certificate. The first matching attempt's `startedAt` records its time.

Current-head review or certification now drives `terminal_but_unmerged` and
the terminal-clean re-review backlog count. The clock honors later
same-head posting and recorded head wait times. Pending requests without a
pass still use `rereview_unanswered` or `review-admission-overdue`. Failed
reviews still surface through `review:terminal_review_failure_active` and
`ownerless` when custody lapses. An expired in-flight lease still uses
`reviewer_lease_expired`. Existing thresholds and alert formatting apply.
