# Count repeated closer stops per PR

## Summary

Live-head credential failures and repeated unregistered stops with the same
original code keep their retry count across head changes. The watcher backs off
from the first ended launch and parks the PR with one operator notice at the
configured threshold. Other inconclusive retries retain per-head counting.

## Interface changes

The retry record has an optional `prStop` series and the dispatcher reports
`closer-pr-stop-repeated` at the threshold. The controller reports
`live-head-worker-credential-404` when its fallback worker credential receives
HTTP 404. Live-head authorization failures identify the credential and status.
The closure runbook describes the operator re-drive. Moved heads wait for a
prior stop to settle before dispatching and use existing retry receipts to avoid
repeated ledger queries. The helper reports the credential stop in the audit,
while rate-limited HTTP 403 responses stay on the read-failure path.

## Verification

Offline fixtures exercise cross-head admission, stop-code changes, revision
release, per-head backoff, and credential stop registration and emission.
The hammer retry-cap fixture also verifies that credential stops pace same-head
retries at five and ten minutes while refunding the ended launches.

- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed, including the state projection check.
- `bash demo/research-finding-walkthrough.sh` passed with byte-stable output.
- `shellcheck bin/hammer-close-controller.sh` passed.
- `node --test --test-concurrency=1 test/inconclusiveretry-01b.test.mjs test/hamselferrors-01.test.mjs` passed 43 tests.
- `node --test --test-concurrency=1 --test-name-pattern 'close live-head route' test/hamcontrollerscript-01.test.mjs` passed five tests.
