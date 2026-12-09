# HAMSCRATCHRO-01: scratch cleanup removes a tree holding a read-only directory

## Summary

Hammer validation runs the target repo's tests with `TMPDIR` pointing at a
per-run `hammer-scratch-*` directory. A target-repo test can leave a directory
in that tree without owner write permission (for example a read-only tree
holding a file and a symlink). Node's recursive `rmSync` cannot unlink entries
in such a directory and throws (`ENOTEMPTY` on Node 26, `EACCES`/`EPERM`
elsewhere), so `cleanupHammerScratchDir` logged a failure and returned false,
and the scratch sweep retried the same directory on every pass indefinitely.

`cleanupHammerScratchDir` now retries once after restoring owner
read/write/search permission on the **directories inside the scratch tree**.
The sweep removes through `cleanupHammerScratchDir`, so both callers share this
one fix.

Safety properties:

- Symlinks are never followed; a link is skipped, so its target keeps its
  contents and mode.
- Only directories are chmodded. Regular files are left alone (unlinking needs
  only directory permission, and a file may share an inode with a path outside
  the tree).
- Only a permission-shaped failure (`EACCES`, `EPERM`, `ENOTEMPTY`) triggers
  the repair. Any other error is logged and the directory is retried later, as
  before.
- The `hammer-scratch-` namespace and prompt-directory containment check, the
  lease check, the live-pid check, terminal-custody rules and the sweep's
  budgets and cursor are unchanged.

The existing `makeTreeWritable` helper from `src/reviewer-workspace.mjs` moved
to the leaf module `src/make-tree-writable.mjs` so both callers reuse it
rather than keeping a second copy. It gained an `includeFiles` option
(default `true`, preserving the reviewer-workspace behaviour); scratch cleanup
passes `false`.

## Interface changes

- New module `src/make-tree-writable.mjs` exporting `makeTreeWritable(path, { includeFiles })`.
- No config, flag, gate, label or workflow changes.

## Verification

- `test/hammer-scratch.test.mjs` and `test/hammer-scratch-sweep.test.mjs`
  (`HAMSCRATCHRO-01` cases): on base the read-only-tree cases fail with
  `ENOTEMPTY`; with the fix all seven pass. They cover removal, an untouched
  outside symlink target (contents and mode), live pid and held lease keeping
  the directory, namespace refusal, a non-permission error still logging and
  returning false, and the sweep path.
- `test/reviewer-workspace.test.mjs`: all pass except `trusted home MCP
  settings do not become project harness settings`, which fails identically on
  clean base.
- `npm run lint` (0 errors) and `npm run typecheck:contracts` pass.
