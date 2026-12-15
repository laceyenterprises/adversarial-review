## Summary

Hammer Git transport uses a load-aware 120-second nominal timeout with a
360-second cap. GitHub CLI calls retain their 15-second nominal timeout. The
API and head-mode Git publication helpers each use a 1,800-second nominal and
a 7,200-second ceiling to allow for Git ancestry, scope and scratch
synchronization calls. Public rebase Git transport shares the absolute rebase/CI
deadline across attempts and backoff.

An ambiguous push reads the destination ref under publication ownership. An
exact candidate follows the normal publication and disclosure path. Publication
evidence recognizes matching GitHub HTTPS destinations with user info and SSH
destinations. The expected tip permits retry after a transient failure. Head
mode makes up to three pushes with the same exact lease and reads the
destination after each ambiguous failure. Another tip or a deleted ref yields
`head-changed` for ordinary push failures. Explicit push rejections and readback
showing the candidate did not land clear uncertain ownership. Public rebase
restores the original checkout on settled refusals. A credential refresh
failure during a push still requires readback. If publication cannot be
confirmed, credential failures retain status 76, and unavailable readback
retains uncertain ownership. Transport failures report the Git subcommand and
effective budget.

## Interface changes

None.

## Verification

`npm test --` with the five changed test files passed. The fixtures cover
timed-out push settlement, stale lease rejection, public rebase recovery, and
Git and GitHub CLI timeout budgets. `npm run lint` reported zero errors.
`npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`,
and error-level ShellCheck on the rendered procedures also passed.
