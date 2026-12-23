# NONSTRICTDOCS-01

## Summary

Mandate 2c and Appendix B2 of `templates/hammer-prompt.md` make a canonical
documentation update a landing condition. The non-strict remediation policy
(#2349) lets an advisory edit through only beside a blocking fix, a required-check
repair or a conflict repair, and `src/ama/hammer-edit-plan.mjs` deferred every
other advisory edit with exit 20. On a zero-blocking review whose doc drift is
reported as non-blocking, the helper deferred the edit mandate 2c requires; the
closer then stopped with a free-text reason that the stop-origin registry does not
know. The watcher recorded `unregistered-stop-code` and relaunched the closer with
backoff, forever, and no owner was ever asked for the docs.

## Interface changes

- `hammer-edit-plan`: new `codeRepair: "canonical-docs"`. Under non-strict policy
  an advisory plan carrying it is accepted (exit 0) when its `path` is a canonical
  documentation surface: `docs/` pages, README, walkthrough, `changes/` fragment,
  `docs/data-model/catalog.json` and `catalog.d/*.json`, `state-machines.json`,
  `post-merge-verify.json`. A noncanonical path or a pathless additive edit
  returns `code-repair-invalid` (exit 21). An author-lines edit without a path
  returns `edit-location-invalid` (exit 21). Prose is recognised by the shared
  `isDocumentationPath` of `src/slim-review-eligibility.mjs`, narrowed to those
  locations so a markdown prompt or template stays code. Strict-policy results are
  unchanged for cited edits. An uncited mandate 2c repair uses `author-lines`,
  reviewed coordinates and a `documentationObligation` of `schema`, `interface`,
  `state-smoke` or `migration`.
- `src/ama/hammer-stop-origin.mjs`: new registered `world` stop
  `doc-currency-owed` (`DOC_CURRENCY_OWED`), a member of `BUILDER_OWNED_STOP_CODES`.
  It names no continuation, is held as a deterministic refusal and reaches the PR's
  builder through the existing scoped PR-update route. `builderOwnedStopRecord`
  words its notice for documentation, not red checks.
  `test/fixtures/hammer-stop-origins.json` pins the origin.
- `templates/hammer-prompt.md`: the non-strict paragraph, the edit-plan section and
  mandate 2c state that a required doc update is made with
  `codeRepair: "canonical-docs"`, never deferred, and that one the closer cannot
  make ends on `doc-currency-owed`. Mandate 2c is not weakened.

Not covered: a smoke harness script is code, so a harness edit is not a
`canonical-docs` surface; when mandate 2c requires one the closer stops on
`doc-currency-owed` rather than looping.

## Verification

- `node --test test/nonstrictdocs-01.test.mjs`: accepts a non-strict
  `canonical-docs` plan on doc paths, refuses the same plan on code, prompt and
  malformed paths, leaves strict results unchanged, and shows `doc-currency-owed`
  resolving to a registered `world` stop that the inconclusive-retry classifier
  treats as real.
- Neighbouring edit-plan, stop-origin, builder-owned-stop and prompt-budget suites
  (see the PR for the exact commands and results).
