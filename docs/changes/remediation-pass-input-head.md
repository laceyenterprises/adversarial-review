# Record the input head on remediation passes

Remediation attempts retain the PR revision they started from in the review
pass journal. Usage readers can verify the head for unsuccessful rounds as well
as rounds that publish a new head. The writer uses the existing `head_sha`
column, so historical rows remain readable without a migration.
