# Release repair epochs for launches that never started

## Summary

Cancelled repair launches could exhaust a PR's two repair epochs before any
worker ran. A same-head dispatch using the original key was refused, and rotating
the key used another slot.

A terminal epoch now stays in audit history as void when the canonical dispatch
lookup proves that its launch family had no lease or worker run and the epoch
had no publication. It frees a cap slot, and a same-key dispatch on the original
head can reserve a new epoch after the usual read preflight. Started launches
and terminal launches with uncertain start evidence remain counted. A fresh
same-key reservation without a project is refused before closer observation.
When retained replay sees only voided launch IDs, it reports unproven absence
and keeps the existing reservation.

Final comment remediation replaces the remaining PR-number prefixes in
`state-machines.json` with descriptive labels. Comparing
`dafaa78cac989654bec7990e1f0ce685a9828dfa` with
`ef65b0d4e015c91268508add446da3a0c18093a7` confirms that
`post-merge-verify.json`'s `recordedCloserLaunchCustody` only lost the words
"Native publication smoke" before its existing offline-fixture sentence.
All verification obligations in that entry remain intact, and the authored
void-epoch verification addition remains unchanged in `inPlaceRepairCustody`.
No verification requirement needs restoration.

The final Hammer pass confirmed that `27527124fd` changed only the wording
prefix in `recordedCloserLaunchCustody`. It clarified the deployed non-start
evidence to observe and limited the original exact-key custody rule to non-void
epochs. The smoke declaration names the runtime owner for revision verification.

## Interface changes

Repair epoch records can include `voidReason`, `voidEvidence` and
`voidedOwnerLaunches`. The consumer requires a compatible canonical dispatch
producer that returns `execution_started: false` for a launch proven never to
have held a lease or had a worker run.

## Verification

The pause timeout fixtures advance a controlled clock after the mocked GitHub
command starts, so CI scheduling does not exhaust the pre-spawn budget before
the hang is exercised.

- Final comment round after rebasing: `npm test -- test/smv.test.mjs test/inplacerepair-01.test.mjs test/repairdispatchread-01.test.mjs` passed all 186 tests. Lint, contract typecheck, the offline demo and `git diff --check` passed. Exact Git-history assertions confirmed wording-only reversal and preserved verification; no PR-number references remain in the state declarations.
- `npm test -- test/inplacerepair-01.test.mjs test/repairdispatchread-01.test.mjs test/repairownerscope-01.test.mjs test/repairownerscope-02.test.mjs test/closer-next-action.test.mjs test/watcher-claim-loop.test.mjs` passed all 532 tests.
- `npm run lint` reported zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable deliveries.

The source-preservation check required the original native-publication
wording in the recorded closer custody declaration. That wording is restored,
and the separate non-start verification remains in place.
