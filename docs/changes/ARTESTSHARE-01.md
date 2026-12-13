# ARTESTSHARE-01

## Summary

Identical in-progress local test runs share one execution within a checkout.
The findings-batch prompt calls for one diff-selected run per head to be
pushed and names the tests as required evidence in each applied outcome.

## Interface changes

The runner matches the checkout, HEAD, tracked and non-ignored untracked
working-tree content, and selected test files. A matching caller waits for
the owner and reports its suite summary and exit status on stderr. A changed
checkout or selection starts its own run. The owner record lives under
`scratch/test-runner/`. A stable sidecar lock serializes record updates. Waiters
check every 1.5 seconds to limit lock traffic and detect an abandoned owner via
its kernel-held lock, even after PID reuse. Cancelling the owner lets a waiter
take over. Only callers that joined the live run can reuse its completed result.
The next run removes completed records older than ten minutes. Shared failures report checkout
`data/` writes or suite deadlines when those checks determine the outcome.
CI and callers requesting timings, checkpoints or native-addon reports execute
independently. Hammer validations retain their own TAP and native-addon evidence
without creating the checkout's single-flight marker.

## Verification

The synthetic runner fixtures cover one coordinator for identical runs,
failure status and summary reuse, distinct selections, HEAD and dirty-tree
changes, CI bypass, PID reuse, takeover after cancellation, independent timings
and checkpoint output, and shared checkout leak diagnostics. The findings-batch
test pins the prompt guidance.

- Eight scoped runner, selector, sandbox and findings-batch test files passed
  with one local worker (392 cases).
- `npm run lint` passed with zero errors and 126 warnings.
- `npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`
  and `git diff --check` passed.
- The Node 22 CI repair passed all 83 cases in
  `CI=true npm test -- test/hammer-node-pin.test.mjs test/parallel-runner.test.mjs`,
  including the concurrent native-addon report regression.
