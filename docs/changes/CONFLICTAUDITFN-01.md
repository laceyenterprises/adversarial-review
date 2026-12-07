## Summary

The close controller calls the terminal-audit helper directly when conflict
replay leaves unresolved changes or reaches its replay limit. The helper records
`needs-rebase-repair` with a deferred audit and a same-head continuation for the
closure sweep. Conflict repair exit 75 uses the same helper to record
`canonical-validation-deferred`.

## Interface changes

None.

## Verification

- The six `CLOSERCONFLICT-01` controller fixtures pass. The unresolved-conflict
  and exhausted-budget cases verify the durable audit and its continuation.
- ESLint reports zero errors. The controller passes ShellCheck, the merge
  script passes `bash -n`, and `npm run typecheck:contracts` passes.
- `bash demo/research-finding-walkthrough.sh` produces a byte-stable transcript.
