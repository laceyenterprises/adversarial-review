# Watcher start-up environment

## Summary

The watcher launcher resolves configuration through the shell exporter so the
script can make its own start-up decisions. The exporter's full variable tree
(about 1,900 names) was also inherited by the node daemon, so every native
environment lookup scanned it linearly and every config load enumerated it.
The daemon now drops that tree from its own environment once, as the first step
of `main()` (`src/watcher-env-scrub.mjs`). The module list and the Python
loader's event-log control are kept; everything else the exporter produced is
removed. The launcher scripts are unchanged, so this covers both launchers.

## Interface changes

None. The node config loader resolves from files and its own canonical
environment names, never from the exporter's namespace, so resolution results,
cache keys and every review, merge and closure decision are unchanged. Nothing
in this repository, and no child it spawns from here, reads the dropped names.
Children that run a loader resolve config from files themselves. The follow-up
daemon and runtime canary launchers never exported the tree.

## Verification

- `node --test test/watcher-env-scrub.test.mjs test/arc18-decomposition-gates.test.mjs`
  passed 9 of 9. The new cases cover a 2,000-name synthetic tree being dropped
  while the kept names survive, a real child process inheriting only the kept
  names, config resolution (values, provenance, dynamic app aliases, cache slot)
  equal with and without the tree, and the call's position in `main()`.
- `npm run lint` reported zero errors; `npm run typecheck:contracts` passed.
