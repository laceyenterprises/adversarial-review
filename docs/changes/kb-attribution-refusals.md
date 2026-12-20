# KB commit attribution and refusal reporting

FINDINGS prepare and publish launches use IQ with the source agent verified
from reviewed commits. KB edit prompts direct workers to the authorized KB
commit command and retain the role's required provenance trailers.

The AMA closer reports an attribution refusal on the affected PR head with
invalid commit SHAs when available and instructions to re-stamp the branch.
The alert outbox deduplicates the operator alert by repository, PR and head.
A refused KB follow-up claim settles before a worker starts and leaves the
round available for another attempt after the attribution is corrected.
