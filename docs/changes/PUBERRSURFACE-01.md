# PUBERRSURFACE-01 | Guarded publication refusal diagnostics

## Summary

Guarded remediation publication retains GitHub's diagnostic in the failure
sidecar and follow-up stop reason. A rejected credential can retry once when
the same route supplies a fresh credential. Permission and branch protection
refusals go directly to the owner hold.

See the [SEV4 report](../postmortems/SEV4-PUBERRSURFACE-01-guarded-publication-stderr-lost-2026-11-28.md).

## Interface changes

Publication failure records may include `pushExitCode`, `httpStatus`,
`stderrTail`, `githubMessage`, `authRefusal` and `credentialRetried`. The tail is limited to
2,048 UTF-8 bytes after secret redaction.

Final comment-only remediation makes the text formatter return an empty string
when called without options. Only reported integer statuses from 400 through
599 take precedence over stderr HTTP extraction; process exit statuses cannot
hide an HTTP authentication or permission refusal.

## Verification

- `node --test test/remediation-owner-auth.test.mjs` passed all 50 cases.
- `node --test test/remlabel-publication.test.mjs` passed all 60 cases.
- Both suites ran under netguard with a 600-second validation bound.
- `npm run lint`, `npm run typecheck:contracts`, and
  `bash demo/research-finding-walkthrough.sh` passed.
- Final comment-only remediation: `node --test
  test/remediation-publication-diagnostics.test.mjs` passed all 25 cases.
  The repository runner passed all 135 cases across that file,
  `test/remediation-owner-auth.test.mjs` and `test/remlabel-publication.test.mjs`
  under a 600-second bound.
  `npm run lint` passed with 0 errors (147 warnings); contract typechecking,
  the offline walkthrough and `git diff --check` passed.
