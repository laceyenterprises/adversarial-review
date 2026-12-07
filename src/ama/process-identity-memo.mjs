import { captureCloserProcessSync } from './dispatch-submitter.mjs';

// One `ps` per process per evidence window, shared by every concurrent
// ownership proof. Each capture is a synchronous child process that blocks the
// event loop, and every PR whose lease names the same watcher asked for the
// same answer. Only a successful capture is reused: an unreadable one stays
// unknown and is retried. Liveness itself (kill -0) is still checked per call
// by the caller; the memo only supplies the start time that a live pid proves.
export const PROCESS_IDENTITY_WINDOW_MS = 5_000;
const MAX_PIDS = 256;

export function createProcessIdentityMemo(capture = captureCloserProcessSync,
  { windowMs = PROCESS_IDENTITY_WINDOW_MS, now = Date.now } = {}) {
  const seen = new Map();
  return function captureMemoized(pid, options) {
    if (options !== undefined) return capture(pid, options);
    const key = Number(pid);
    const at = now();
    const hit = seen.get(key);
    if (hit && at >= hit.at && at - hit.at < windowMs) return hit.identity;
    seen.delete(key);
    const identity = capture(pid, options);
    if (identity?.startedAt) {
      seen.set(key, { at, identity });
      if (seen.size > MAX_PIDS) seen.delete(seen.keys().next().value);
    }
    return identity;
  };
}

export const sharedProcessIdentity = createProcessIdentityMemo();
