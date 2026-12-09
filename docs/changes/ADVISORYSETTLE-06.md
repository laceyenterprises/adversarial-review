# ADVISORYSETTLE-06: a redaction marker may stand for a span with inner spaces, never a line break

## Summary

ADVISORYSETTLE-05 let `resolveFindingsCaptureIdentity` (`src/findings-backlog.mjs`)
accept an adapter-redacted verified body, with each literal `[REDACTED]` standing
for one non-empty, whitespace-free span of the captured pass. The GitHub adapter
also redacts spans that contain whitespace: an authorization-scheme word followed
by a token, and a setting name followed by a separator and a value. A clean, green,
reviewed PR whose review prose held such a phrase still deferred
`findings-capture-pending` with `findings-capture-not-current: version-mismatch`
naming the same head on both sides.

A `[REDACTED]` marker now stands for one non-empty span that contains no line break
(`\n` or `\r`). Spaces and tabs inside the span are allowed. Everything else from
ADVISORYSETTLE-05 is unchanged: anchored, in-order matching; exact literal text
between markers after CRLF/LF normalization; markers at the start or end of the
body; adjacent markers; and the fail-closed `version-mismatch` predicate when there
is no correspondence. The identity returned is still the capture's own head and
`sha256(body_md)`; how the version is computed is unchanged. The adapter is not
touched and its patterns are not copied.

## Bounded matching

The matcher is a linear scan; no regex is built from body text. It carries the
reachable capture offsets forward in ascending order (no backtracking). For each
marker it sweeps the line under the first start on that line once, collecting
every end where the next literal segment occurs on that line; a later start on
the same line can only reach a subset of those ends, so it is skipped. Without
the skip, a line with many candidate starts followed by a literal that only
occurs far past the line break rescans the tail once per start (tens of seconds
on a synthetic 240 KB body); with it, the same case resolves in milliseconds.

## Interface changes

None. No knob, config key, check, label or workflow. Strict mode, the fail-open
guard and every merge check are unchanged.

## Still refused (`version-mismatch`)

- a marker whose only possible span crosses a line break (LF, CRLF or a lone CR);
- a marker standing for an empty span;
- any edit to literal text outside a span, or text before or after the match;
- a capture holding a literal `[REDACTED]` the verified body does not carry.

## Verification

- `node --test test/advisorysettle-06.test.mjs` on unmodified main: 5 of 8 failed;
  the reproduction (word, space, ten-character token, redacted) refused
  `version-mismatch (expected head cccccccc version e7648010; found head cccccccc
  version f9429ea3)`. With the change: 8 of 8 pass.
- `node --test test/advisorysettle-05.test.mjs`: 10 of 10 pass. Two -05 assertions
  encoded the superseded whitespace-free rule and were updated in place: the
  resolver case `a [REDACTED] b` against `a <span> more b` now accepts, and the
  end-to-end "span containing whitespace" refusal now crosses a line break.

`docs/RUNBOOK-ama-closure.md` (findings capture paragraph) states the new rule in place.
