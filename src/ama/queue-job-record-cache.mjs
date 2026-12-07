import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Parsed queue job files, shared by every ownership proof in this process.
//
// The orphan-ownership proof must look at every pending/in-progress job file
// (a job's file name does not always carry its PR), so each PR's proof used to
// read and parse the whole host-wide queue synchronously. Concurrent proofs
// multiplied that work and starved the event loop.
//
// An entry is trusted only while the file's inode, size and nanosecond mtime
// are unchanged, and only when the file had already been quiet for SETTLE_MS
// when it was read (git's "racy index" rule: a later in-place rewrite lands in
// a later timestamp granule even on a coarse-mtime filesystem). Anything else
// is read from disk, so a proof never sees a record older than the file.
const SETTLE_MS = 2_000;
const MAX_ENTRIES = 4_000;
const entries = new Map();
const pathsByDir = new Map();

const defaultFs = { readFileSync: (...args) => readFileSync(...args), statSync: (...args) => statSync(...args) };

function deleteEntry(path) {
  const entry = entries.get(path);
  if (!entry) return;
  entries.delete(path);
  const paths = pathsByDir.get(entry.dir);
  paths.delete(path);
  if (!paths.size) pathsByDir.delete(entry.dir);
}

// Returns the parsed record. Rejects exactly as readFileSync/JSON.parse would;
// callers keep their own ENOENT / unreadable handling. The record is shared
// and must be treated as read-only.
export function readQueueJobRecord(path, { fsImpl = defaultFs, nowMs = Date.now() } = {}) {
  let stat;
  try { stat = fsImpl.statSync(path, { bigint: true }); }
  catch (error) { deleteEntry(path); throw error; }
  const cached = entries.get(path);
  if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeNs === stat.mtimeNs) {
    entries.delete(path);
    entries.set(path, cached);
    return cached.record;
  }
  deleteEntry(path);
  const record = JSON.parse(fsImpl.readFileSync(path, 'utf8'));
  if (nowMs - Number(stat.mtimeNs / 1_000_000n) >= SETTLE_MS) {
    const dir = dirname(path);
    entries.set(path, { ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, record, dir });
    if (!pathsByDir.has(dir)) pathsByDir.set(dir, new Set());
    pathsByDir.get(dir).add(path);
    if (entries.size > MAX_ENTRIES) deleteEntry(entries.keys().next().value);
  }
  return record;
}

// Run on a fresh bucket listing, before reading any jobs from that listing.
export function pruneQueueJobRecords(dir, names) {
  const paths = pathsByDir.get(dir);
  if (!paths) return;
  const livePaths = new Set(names.map(name => join(dir, name)));
  for (const path of paths) {
    if (!livePaths.has(path)) deleteEntry(path);
  }
}

export function _resetQueueJobRecordCacheForTests() {
  entries.clear();
  pathsByDir.clear();
}
