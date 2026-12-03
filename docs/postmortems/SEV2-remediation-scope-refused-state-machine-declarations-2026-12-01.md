# SEV2 — Remediation scope refused required state-machine declarations

## Impact

The December 1, 2026 hourly review found that none of three closer launches
merged. Since November 28, ten PRs had recorded a `remediation-scope-exceeded`
refusal and at least seven were still open. The declaration gap accounted for
at least one refusal in the hour.

## What happened

- At 16:16 UTC, the closer for adversarial-review #2135 fixed three non-blocking
  findings. Publication refused `state-machines.json`, which the repository's
  state-machine verification required because the fix changed a producer.
- Adversarial-review #2132 changed producers without updating
  `state-machines.json`. Its state-machine verification reported drift.
  Both closer publication and native PR updates applied the same scope fence,
  so either repair path would refuse the needed declaration.
- The supported override required an authenticated operator at a terminal.

## Root cause

The scope fence introduced in adversarial-review #2114 paired the generated
state-machine index with its declaration. It had no rule to pair an existing
declaration with the in-scope change that made the declaration update necessary.
The broader scope fix in #2132 encountered the same gap when it needed repair.

## Correction

Admit a changed `state-machines.json` when it is a regular file at the base
and candidate and another changed, in-scope path is inside the declaration's
directory. The repository root covers the whole tree, but requires a changed
original-PR or reviewer-named path; self-admitted fragments and generated indexes
cannot support a root declaration. Module declarations can follow a paired
fragment within their directory. Declarations, fragments and generated indexes
share a regular-file check accepting Git modes `100644` and `100755`.
The existing generated index pair can use the admitted declaration. Report the
admitted paths and their evidence, and continue refusing unrelated paths.

Once the updated validator is deployed, the affected PRs can retry publication
through the normal paths.
