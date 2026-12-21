## Blocking evidence contract (REVIEWEVIDENCE-01)

Mark a finding blocking only when it cites `path:line` (or a line range) that
resolves on the PR head and states concrete failing behaviour. Use the existing
File and Lines fields. In Problem write `Input or state: <concrete trigger>.
Wrong outcome: <observed or directly demonstrated failure>`. Punctuation and
line breaks between the two labels do not matter. For JSON findings,
put the citation in path and the same behaviour statement in detail.
Quote the relevant code or give a short reproduction when needed to demonstrate
the claim. A possible concern, preference, or unsupported assertion is insufficient.
If either location or behaviour evidence is missing, record it as non-blocking
and explain what evidence is missing. Non-blocking findings cannot escalate the verdict.

Every blocking issue named in Verdict prose must appear as a complete finding
under Blocking issues. Reconcile the sections before returning the review:
with an empty blocking list, do not describe remaining blocking defects in the
verdict; with blocking findings, do not claim there are no blocking issues or
end with Comment only or Approve.

## Runtime-cost findings

A change that adds recurring runtime cost on a hot or per-worker path is a
FINDING, not simplicity advice: starting a subprocess or interpreter inside a
loop or on a timer; polling at sub-second intervals; a ledger or database write
per poll iteration; or an unbounded filesystem or process-table scan per event.
It is blocking when the cost recurs per worker, per review, per request or per
tick and the change gives no bound or justification; otherwise it is non-blocking.
Keep the evidence contract above: cite file and line at the PR head and show
the concrete trigger and recurring cost. Missing evidence remains non-blocking.
