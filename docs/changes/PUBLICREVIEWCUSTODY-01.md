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
scanner location. The watcher parks the existing claim in `failed` for
operator recovery. A changed head follows ordinary admission.

## Verification

The chunked delivery fixture exercises generation, grounding, the original
scan, one full rescan, publication with matching capture and attestation, and
the terminal hold when the rescan refuses. Other fixtures exercise scanner
failure and watcher claim settlement.

The runtime owner records post-deploy acceptance by following the publication
custody procedure in the state and smoke documentation.
