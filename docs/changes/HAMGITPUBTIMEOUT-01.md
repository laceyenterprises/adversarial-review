## Summary

Hammer Git transport uses a load-aware 120-second nominal timeout with a
360-second cap. GitHub CLI calls retain their 15-second nominal timeout. The
API publication helper uses a 1,800-second nominal and a 7,200-second ceiling
to allow for its Git ancestry, scope and scratch synchronization calls.

An ambiguous push reads the destination ref under publication ownership. An
exact candidate follows the normal publication and disclosure path. The
expected tip refuses the attempt, another tip or a deleted ref yields
`head-changed`, and an unavailable read refuses with uncertain ownership.
Transport failures report the Git subcommand and effective budget.

## Interface changes

None.

## Verification

`npm test --` with the five changed test files passed. The fixtures cover
timed-out push settlement, stale lease rejection, public rebase recovery, and
Git and GitHub CLI timeout budgets. `npm run lint` reported zero errors.
`npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`,
and error-level ShellCheck on the rendered procedures also passed.
