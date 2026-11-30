# MOVEAWAREREVERSAL-01

## Summary

The merge gate recognizes primary lines that move or shift within the same
file. The full normalized sequence must survive contiguously after ignoring
observed blank lines. Each matched line consumes one addition from the final
patch. To account for Git alignment, an unchanged prefix or suffix can match
when an identical added copy directly adjoins the opposite edge of the span.
Each addition covers one occurrence. Surviving additions in fully or partially
preserved regions are reserved before matching displaced regions. Longer
displaced regions match first, and each requires a unique unused destination.
Pure insertions reanchored within a base hunk with blank padding still use
the byte-exact LAC-2424 proof. The data-model catalog retains its dedicated
LAC-2229 field move proof.
Restored author deletions still require reversal authorization.

## Interface changes

None.

## Verification

- The `moveawarereversal-01`, `lanereversal-01`, `primary-change-reversal-rebase`
  and `reversalrename-01` suites passed with `node --test` under the Netguard
  `site-liveports` profile. Synthetic cases include relocation, a shifted
  region, edited or deleted lines, duplicate copies and restored deletions.
- `npm run lint` reported zero errors. `npm run typecheck:contracts` and
  `bash demo/research-finding-walkthrough.sh` passed.
- Regression fixtures cover reordered blocks with a shared opening line,
  intervening content, omitted patch lines and observed blank lines.
- Remediation fixtures cover unchanged base copies in patch context and complete
  head text, alignment backing across intervening content, reuse of an added
  line backing an alignment and competing long and short destination spans.
- Regression fixtures cover ambiguous destinations, equivalent Git alignments
  backed by the same addition, and surviving additions in a partially reversed
  replacement.
- Final comment-round coverage verifies same-hunk blank-padded reanchors:
  exact bytes survive, while changed indentation, whitespace-only padding and
  wrong-edge padding still require reversal authorization. The equality helper
  is already imported from `node:util`; no production change is needed.
- `npm test -- test/moveawarereversal-01.test.mjs test/primary-change.test.mjs
  test/primary-change-reopened-2424.test.mjs` passed all 115 tests after the
  final-round rebase. Lint passed with zero errors; contract typechecking and
  the offline research-finding walkthrough also passed.
