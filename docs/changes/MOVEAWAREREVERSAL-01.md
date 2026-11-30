# MOVEAWAREREVERSAL-01

## Summary

The merge gate recognizes primary lines that move or shift within the same
file. The full normalized sequence must survive contiguously after ignoring
observed blank lines, and each final line can cover one occurrence. Matching
uses continuous ranges of added lines and unchanged context in the final
patch, or complete head text already present in the evidence.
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
