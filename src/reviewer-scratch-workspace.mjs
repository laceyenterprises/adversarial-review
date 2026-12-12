import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

// Agent OS reclaims slot digests and registered worker directories under its
// scratch roots. Keep this workspace in its own top-level directory.
const WORKSPACE_NAME = '.adversarial-review-workspace';

export function resolveReviewerScratchWorkspace(hqRoot) {
  if (!hqRoot) return null;
  try {
    const pointer = resolve(hqRoot, 'worker-tmp');
    if (lstatSync(pointer).isSymbolicLink() && !isAbsolute(readlinkSync(pointer))) return null;
    const target = realpathSync.native(pointer);
    const info = statSync(target);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)
        || info.dev === statSync(hqRoot).dev) return null;

    const path = join(target, WORKSPACE_NAME);
    const existing = lstatSync(path, { throwIfNoEntry: false });
    // An existing child must still be a dedicated directory on this volume.
    if (existing && (!existing.isDirectory() || existing.dev !== info.dev
        || existing.uid !== info.uid || (existing.mode & 0o022))) return null;
    return { path, alias: join(pointer, WORKSPACE_NAME) };
  } catch {
    return null;
  }
}
