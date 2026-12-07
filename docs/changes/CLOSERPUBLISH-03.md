# Preserve closer publication with advisory warnings

## Summary

A completed baseline comparison allows publication when failures reproduce
on the target base and other local checks report advisory warnings. A
candidate-only failure still blocks publication.

## Interface changes

The local validation receipt retains `warn` rows with their original result
and details. Published heads proceed to independent review and required CI.

## Verification

The offline closer controller fixture exercises publication with 29 passes,
one `baseline-red` check and two warnings. It also exercises a candidate-only
failure alongside matching baseline failure evidence and warnings.
