## Summary

The Hammer edit-plan pre-check reads the cited review by ID over the same
Octokit transport as the watcher’s live-review reconciliation.
Unmanaged reads preserve `GH_TOKEN` precedence over `GITHUB_TOKEN`.
The single-review reader rejects non-object payloads before checking the plan.

For agent-os#12953, GitHub and captured pass 91326 both held the three literal
`\u0000` sequences and had digest `dae139cd`. Hammer’s `gh api` response held
`\^@` instead. Its advisory deferral expected `7ba5f5da` and found `dae139cd`
on head `e432aff3`. The existing capture can be used when Hammer re-drives
with the updated helper.

## Interface changes

None.

## Verification

The offline Hammer regression exercises the original `version-mismatch` and
then records the same advisory deferral through the default Octokit reader.
Additional offline cases cover unmanaged token selection and malformed payloads.
The Hammer prompt conformance test serves the exact review through a fixture
Fetch response when it runs the documented edit-plan commands.
All 444 tests passed across `hamscope-01`, `advisorysettle-04` through
`advisorysettle-06`, `review-body-capture`, `reviewer` and `hammer-token`.
`npm run lint` reported zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
