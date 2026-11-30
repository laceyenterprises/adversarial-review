# SEV3 — Remediation expanded PR diffs beyond review scope

Ticket REMEDIATIONSCOPE-01. Reported November 28, 2026.

## Impact

| Instance | Observed impact |
| --- | --- |
| agent-os #11760 (PUBTITLEID-01) | The PR grew to 33 files and +1,253/−65 lines. A 96,652-byte diff exceeded the terminal reviewer chunk budget and triggered shrink-diff recovery. |
| agent-os #11647 (FLDREADY-01) | A remediation round added changes across scheduler, polling, worker-pool, session-ledger and token-budget code. The operator requested a narrower PR. |
| rundix #58 | Build Session 4 reported that the file scope widened across remediation rounds. |
| agent-os #11770 | Build Session 4 reported another PR whose scope widened across remediation rounds. |

## Cause

Prompts permitted related hardening, documentation changes and mandatory CI
repair without anchoring those edits to file paths. Publication validated
source identity and checked that the candidate preserved the PR diff. It had no
check for paths added by remediation. A round could therefore publish a repair
while enlarging the next review's scope.

## Correction

Use the original PR diff and explicit finding citations to decide which files
remediation may change. Keep existing repository-paired change fragments and
generated outputs available. Refuse larger changes in pre-publication validation
and retain the paths as follow-ups. The operator can take ownership through the
existing PR recovery route if broader work belongs in the same PR.

Synthetic coverage uses local bare Git repositories and a stub Hammer transport.
