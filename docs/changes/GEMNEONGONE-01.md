# GEMNEONGONE-01: retry once on an allowlisted model when Antigravity refuses the configured one

## Summary

A vendor model retirement or rename failed every Gemini review until an operator
changed the registry default. When an Antigravity pass fails
`reviewer-model-unavailable`, `spawnReviewer` now picks the first model in the
`gemini-reviewer` class `allowedModels` (declared order) that the refusal's
offered catalog also lists, and retries the pass once on it.

- Match rule: names equal after trimming (`exact`), or the allowlisted name minus
  exactly one standalone generation number equals the offered name
  (`unversioned-alias`, e.g. `Model 4 Neon (High)` → `Model Neon (High)`). Never
  the reverse, and never a different number. The refused model is never chosen.
- The retry is a new session, claim owner and ledger attempt through the same
  spawn path (the existing fallback claim-transfer seam keeps the Gemini route).
  The substitute reaches the reviewer child as `GEMINI_REVIEWER_MODEL`, which the
  registry allowlist still validates there.
- At most one substitution per pass. A refused substitute, an empty offered
  catalog, no allowlisted match, an unreadable registry, or a non-Antigravity
  runtime all keep today's outcome (class fallback when allowed, else terminal).
- The `reviewer.model_unavailable` alert is still queued and names the chosen
  model and match rule.

## Interface changes

- New pass metadata key `reviewerModelSubstitution` (see
  `docs/data-model/reviewer-passes.md`); no new table.
- `readWorkerClassAllowedModels` exported from the local remediation adapter
  (read-only registry helper).
- Registry, allowlists, defaults and configuration are unchanged.

## Verification

- `node --test test/reviewer-model-substitution.test.mjs`: 9 pass (order follows
  `allowedModels`; alias, reverse and different-number cases; one retry then
  completion; no second substitution; no-match fallback and terminal; non-Antigravity
  unchanged; adapter env hand-off).
- `node --test test/reviewer-spawn-settle-quota.test.mjs test/osg-reviewer-spawn.test.mjs`
  and `test/reviewer-spawn-settle.test.mjs` pass individually. Run together,
  `reviewer-spawn-settle.test.mjs` fails on a pre-existing "wrote into the checkout
  data directory" guard that reproduces on the unmodified base.
- `npm run lint` (0 errors) and `npm run typecheck:contracts` pass.
