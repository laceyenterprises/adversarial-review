# Preserve verified Hammer publications across a run

## Summary

A Hammer run can publish a remediation commit and then publish a rebase of
that commit. The watchdog keeps the first `remediation-pushed` milestone and
its timestamp. Hammer's publisher now also records each distinct verified
head under the registered launch, run, repository and PR.

## Interface changes

The [publication evidence contract](../data-model/hammer-publication-ownership.md#successful-publication-evidence)
defines the dispatch path, bounded schema and eligible transport results.
Closeout can use the entry matching an exact refusal head after checking
the launch, run, target and publication time. The producer records publication
before scratch sync, comment delivery, or CI. Source checks, review scheduling,
and merge authority continue to use their existing evidence.

## Verification

Seven focused offline Hammer test files completed with 241 passing tests and
one skip. The publisher regression covers an API publication followed by a
server rebase, repeated and unchanged results, foreign launch/run/target
observations, Git push confirmation, and the head cap.

`npm run lint` completed with zero errors. `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
