# Route review retrigger labels to the PR repository

## Summary

The watcher supplies the repository explicitly when metering GitHub label
timeline queries. The GraphQL `name` variable no longer leaves installation
selection dependent on inference from CLI arguments. Label removal and
acknowledgement use the same repository-aware transport with `--repo`.

Processing failures page and log once per PR head. Each normal poll can
retry processing while the label remains. The page includes the repository,
PR, head and error class.

## Interface changes

Operators receive a page when the watcher cannot process the release label.

## Verification

`npm test -- test/github-owner-token.test.mjs test/github-label-events.test.mjs test/follow-up-retrigger-review-label.test.mjs`
passed all 60 offline tests.
