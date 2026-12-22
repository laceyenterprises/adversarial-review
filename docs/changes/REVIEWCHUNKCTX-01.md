# Bound supporting context in chunked reviews

## Summary

Chunked reviews reserve the unchanged rubric and framing first, then allocate
half of the remaining bytes to shared context. Oversized context is excerpted
with a visible omission marker and repeated paragraphs in the previous-review
excerpt are deduplicated. Chunk planning and dispatch use the same excerpt.

## Interface changes

None.

## Verification

The offline reviewer tests cover oversized context for Claude and Gemini,
including multibyte text, duplicate findings, omission markers, and the
original prompt bytes on the ordinary review path. ESLint completed with
zero errors. The contract type check and the research finding walkthrough
passed. The walkthrough produced three byte-stable transcript deliveries.
