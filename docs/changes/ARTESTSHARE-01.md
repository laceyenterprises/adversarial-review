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
`scratch/test-runner/` and dead owners are reclaimed. Completed results are
retained only for callers that joined while the owner was running. CI uses
its existing execution path.

## Verification

The synthetic runner fixtures cover one coordinator for identical runs,
failure status and summary reuse, distinct selections, HEAD and dirty-tree
changes, CI bypass, and dead-owner reclamation. The findings-batch test pins
the prompt guidance.

- Eight scoped runner, selector, sandbox and findings-batch test files passed
  with one local worker (392 cases).
- `npm run lint` passed with zero errors and 126 warnings.
- `npm run typecheck:contracts`, `bash demo/research-finding-walkthrough.sh`
  and `git diff --check` passed.
