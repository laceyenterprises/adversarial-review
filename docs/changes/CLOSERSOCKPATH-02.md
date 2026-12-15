# Short temp directories for closer commands

## Summary

Closer commands use a private, per-run temp directory allocated by the same
short-root allocator as canonical validation. This leaves room for nested Unix
socket paths on macOS. Closeout scripts and evidence stay in the watcher-owned
run directory. Terminal cleanup and the existing sweep reclaim both directories.

## Interface changes

`TMPDIR` points to the short root, and pytest receives `--basetemp` under it.
`GIT_CEILING_DIRECTORIES` still fences Git discovery at the prompt directory
and its parent. The sweep checks for processes using either directory.

## Verification

`npm test -- test/hammer-scratch.test.mjs test/hammer-scratch-sweep.test.mjs`
covers temp path length and permissions, evidence location, Git discovery,
terminal cleanup, and orphan reclamation after processes exit. The offline
handoff smoke verifies the short path budget and removal of both directories.
