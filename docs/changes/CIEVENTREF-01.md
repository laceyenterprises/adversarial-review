# Isolate pull request Test runs from main CI

## Summary

The Test workflow now groups pull request runs by PR number, even if GitHub
delivers a late event with the base branch ref. A PR event without a number
uses its run ID in a separate PR namespace. Full runs retain ref-based
grouping, so a newer push to `main` can still supersede stale work.

GitHub annotated all four jobs in the [canceled main attempt](https://github.com/laceyenterprises/adversarial-review/actions/runs/46935570207/attempts/1)
with a higher-priority waiting request in `test-Test-refs/heads/main`. The
[delayed PR run](https://github.com/laceyenterprises/adversarial-review/actions/runs/46935810097/attempts/1)
was created at 18:08:12 UTC after its PR merged, checked out `main`, and later
received the same concurrency-group annotation. The main jobs finished
canceling from 18:08:28 to 18:08:31 UTC. The annotations identify the group
and omit the ID of the request that triggered each cancellation.

## Interface changes

| Event | Previous group | New group |
| --- | --- | --- |
| Push to `main` | `test-Test-refs/heads/main` | `test-Test-refs/heads/main` |
| Open PR 2147 | `test-Test-refs/pull/2147/merge` | `test-Test-pr-2147` |
| Late PR 2147 with the `main` ref | `test-Test-refs/heads/main` | `test-Test-pr-2147` |
| Late PR with the `main` ref and no PR number | `test-Test-refs/heads/main` | `test-Test-pr-run-<run_id>` |
| Manual on `main` | `test-Test-refs/heads/main` | `test-Test-refs/heads/main` |
| Manual on `topic` | `test-Test-refs/heads/topic` | `test-Test-refs/heads/topic` |
| Scheduled on `main` | `test-Test-refs/heads/main` | `test-Test-refs/heads/main` |

The workflow still schedules two jobs for PR runs and four jobs for full runs.

## Verification

- Evaluated both workflow expressions with `@actions/expressions` for the
  event/ref pairs above, two pushes to `main`, and two separate PRs carrying
  the `main` ref. Confirmed the group keys and matrix sizes.
- `actionlint .github/workflows/test.yml` and
  `npm test -- test/test-workflow-concurrency.test.mjs` passed.
- `npm run lint` passed with zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
