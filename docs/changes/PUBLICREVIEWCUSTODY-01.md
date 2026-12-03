# Recover public review publication after a scan hit

## Summary

The reviewer can simplify explicit citations in finding prose after a
conclusive text hit. The publisher scans the entire new rendering once before
using it for GitHub, capture and attestation. Quoted code evidence, finding
titles and locations, verdict mode, reviewer identity and head remain bound to
the original review.

## Interface changes

An unresolved scan enters `public-hygiene-hold` custody for the exact head and
session. The private generated-review record holds the refused rendering and
the match location for conclusive text hits, or sanitized `scanClass`
diagnostics for scanner failures (unavailable `line` and `rule` default to zero).
The watcher parks the existing claim in `failed` for
operator recovery. A changed head follows ordinary admission.

When the watcher misses the reviewer's exit, it can settle the matching
private hold after reconciling the dead session with GitHub. Startup recovery
and pass timeout recovery defer to that reconciliation. Startup logs the
deferral, and non-transient GitHub probe errors record a distinct recovery
event. Settling the claim also settles the running pass for that session and
head with the hygiene hold reason.

## Verification

The chunked delivery fixture exercises generation, grounding, the original
scan, one full rescan, publication with matching capture and attestation, and
the terminal hold when the rescan refuses. Other fixtures exercise scanner
failure and watcher claim settlement.

The hold fixture also runs startup recovery, the pass reaper and dead-session
reconciliation against the same saved receipt and a real review database. It
checks that the watcher parks the original claim without spending an
infrastructure retry or publishing a review.

The runtime owner records post-deploy acceptance by following the publication
custody procedure in the state and smoke documentation.

The final comment-only remediation clarifies scanner-failure custody and fixes
capitalization in the `ci-blocked` verification description; runtime behavior
and smoke promises are unchanged.

Final-round validation passed: `npm test -- test/public-hygiene.test.mjs
test/reviewer-generated-review-delivery.test.mjs` (37 tests), `npm run lint`
(zero errors), `npm run typecheck:contracts`,
`bash demo/research-finding-walkthrough.sh`, and `git diff --check`.
The verification JSON also parsed successfully with only the requested
capitalization change.
An additional watcher-claim-loop run exceeded its 120-second local bound;
that suite was not completed locally.
