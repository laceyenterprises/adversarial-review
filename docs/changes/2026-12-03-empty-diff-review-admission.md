# Recover review admission after an unreadable empty-diff probe

## Summary

The deployed watcher discovered Agent OS PR #11958 at
`88e3f29d9a68ae7c289f3bc241538962df2f3b28`, logged a JSON end-of-input error
in the empty-close probe, and parked first-review admission. GitHub
independently reported four changed files and six successful checks on that
head. For a nonempty PR, the parser error points to the initial metadata
command because a usable positive count returns before the compare. The
watcher logged the metadata call as successful after 45.4 seconds because
the subprocess resolved and JSON parsing happened outside telemetry. The log
has no HTTP response record for that call. A subsequent metadata request
returned valid JSON, so the original empty or truncated output could not be
attributed to a specific subprocess or HTTP failure.

A fresh read through the GitHub subject adapter can now send the same open,
nonempty head through ordinary admission after an initial probe failure.
Unreadable, possibly empty or moved heads wait for the next poll. Closure
still requires an empty compare and a final read confirming the exact base and
head and eligible draft, label and lifecycle state.

## Interface changes

None for operators.

## Verification

The offline watcher claim-loop fixture reproduces a successful CLI process
with empty stdout. It covers admission on independent matching metadata,
retry on unreadable or zero-file metadata, and refusal on moved or terminal
heads. The subject adapter fixture covers bypassing discovery and falling
back when the adapter omits the file count. The empty-PR fixtures cover actual
closure, failures during closure verification, and base and head movement.

`npm test -- test/watcher-claim-loop.test.mjs test/empty-pr-close.test.mjs
test/adapters/subject-github-pr.test.mjs test/hamclose-replay.test.mjs` passed
304 tests. `npm test -- test/smv.test.mjs` passed 11 tests. Lint, contract
typechecking, and `bash demo/research-finding-walkthrough.sh` also passed.
The `--base origin/main` run expanded to the full suite on the root smoke
declaration, so validation used the explicit affected test files.
