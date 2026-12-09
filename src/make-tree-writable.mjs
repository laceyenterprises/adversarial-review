import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Restore owner permission on a tree so a recursive remove can unlink it.
// Never follows a symlink: a link is skipped without touching its target.
// Directories get owner read/write/search. Regular files get owner read/write
// unless `includeFiles` is false. Unlinking needs only directory permission,
// and a file may share an inode with a path outside the tree, so callers that
// must not touch such inodes pass `includeFiles: false`.
export function makeTreeWritable(path, { includeFiles = true } = {}) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    chmodSync(path, 0o700);
    for (const entry of readdirSync(path)) makeTreeWritable(join(path, entry), { includeFiles });
  } else if (includeFiles) {
    chmodSync(path, 0o600);
  }
}
