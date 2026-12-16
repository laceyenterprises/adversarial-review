# Preserve daemon refusal through closer handoff

## Summary

The watcher retains failed-closed refusals across passes, preserving closer custody before boot.

## Interface changes

The per-PR closure-wait database supplies the refusal to next-action selection.

## Verification

500 scoped tests passed. `npm run lint`, `npm run typecheck:contracts`, and
`bash demo/research-finding-walkthrough.sh` also passed.
