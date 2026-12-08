# Findings batch follow-up

## Summary

- Keep closure admission tied to authoritative launch, PR and base evidence.
  Settle a late closer intent when a builder owns the branch, and surface
  permanent KB attribution holds in the closure result.
- Preserve failed local validation evidence during cancellation and incomplete
  baseline replay. Keep plain check exit 124 distinct from an adapter deadline,
  and report an empty or unsupported selection as inconclusive.
- Retry an unposted alert after an unacknowledged CI recovery close. Keep the
  ambiguous close fenced. Route repeated canonical absence of a decision-held
  repair to existing operator retirement.
- Record exact wait timestamps and refund-check diagnoses, keep unowned head
  moves out of remediation round spend, and pace repeated terminal evidence
  reads. Cover the affected paths with offline fixtures.

## Interface changes

Mirror receipts can report `selection-empty-after-scoping` and
`canonical-mirror-selection-seam-unavailable`. Daemon lease releases report
`pr-base-moved` separately from `stacked-base-read-failed`.

## Verification

Preparation validation at `61003a4a5` reported these results.

- `npm run lint` reported zero errors and 148 warnings.
- `npm run typecheck:contracts` passed with the refreshed closer lifecycle
  source projection.
- `node scripts/validate-data-model-catalog.mjs` validated 106 entries and
  69 fragments.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable
  transcript deliveries.
- The offline focused rerun of `closer-no-delivery`, `kb-closure-integration`,
  `watcher-daemon-clean-merge`, `docs-fast-path-base-read`, `hamwritertimeout-01`,
  `closure-recovery-exec`, and `hammer-outcome` passed 274 tests with three skips.
