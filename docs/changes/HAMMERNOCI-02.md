# Require review citations for hammer CI edits

## Summary

The hammer checks remediation edits under `.github/` even when a file already
appears in the original PR diff. An applicable review finding must cite the
exact file. A new job or added steps require a blocking citation.
Out-of-diff `.github/` paths use the existing protected-path reduction for
fast-forwards. When the base moves, the scope check compares workflow edits
against a replay of the previous PR onto the candidate's base and still
requires citations for conflicted workflow paths. The blocking-citation check
also covers changed triggers, permissions, matrices, action references and
step commands. An unreadable YAML baseline still requires blocking evidence.
A conflicting replay names the conflict in its refusal. Replaying scope uses
`git merge-tree --merge-base` from Git 2.40 or newer, and an unavailable replay
returns `remediation-scope-unproven`.

## Interface changes

The shared scope guard reports `remediation-ci-surface-added-without-citing-finding`
before either hammer transport publishes a candidate with uncited added CI
surface.

## Verification

The baseline fixture added a step to `.github/workflows/x.yml` on the original
PR diff. The guard accepted it with `outsideDiff: []` and `admissions: []`.

Run `npm test -- test/hammer-api-publish-cli.test.mjs
test/workflow-push-drift-recovery.test.mjs test/remlabel-publication.test.mjs`
to exercise the API and Git refusal paths, exact citations, and ordinary
remediation scope.
