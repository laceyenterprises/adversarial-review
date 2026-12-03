# Check reviewed producer projections before publication

## Summary

The managed worker pre-push mirror runs the CDM guard and contract typecheck
in its fast tier. The state-machine test ran only in the slow `npm test` tier,
so the fast checks could pass with a stale producer fingerprint.

The initial head of PR #2171 (`3aa01c2`) had drift in
`src/reviewer-reattach.mjs`. The later head (`a855db3`) matched its manifest.
PR #2172 (`7ff619b`) had drift in `src/follow-up-remediation.mjs`, as reported
by the Node 26 test job. Its independent graph hash and Mermaid diagrams
both matched.
[PR #2171 test job](https://github.com/laceyenterprises/adversarial-review/actions/runs/47192148943/job/144560250400)
and [PR #2172 test job](https://github.com/laceyenterprises/adversarial-review/actions/runs/47204510854/job/144604876619).

## Interface changes

`npm run typecheck:contracts` checks only the producers listed in
`state-machines.json` before running TypeScript. The check identifies a stale
producer and asks for reviewed state and transition evidence in the PR before
the fingerprint is refreshed. The same projection code serves the independent
SMV test, which still verifies the graph and diagrams. The check only reads
files.

## Verification

- Replayed the manifest and producer blobs from both failing heads. The check
  reported the same producer as each hosted failure. The later #2171 head
  and `origin/main` passed.
- `npm test -- test/smv.test.mjs` passed all 14 tests, including an opposite
  guard with a stale fingerprint, the matching reviewed fixture, an unlisted
  source, unrelated edits, and a missing producer.
- `npm run lint` passed with zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
