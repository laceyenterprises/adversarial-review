import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SOCKET_PATH_HARNESS_FAULT } from '../harness-fault.mjs';

const PREFIX = 'ar-hv-';
const NAME = /^ar-hv-[a-f0-9]{8}$/;
const OWNER = '.validator-pid';
export const HAMMER_TEMPDIR_LINK = '.closer-tmpdir';
export const HAMMER_SCRATCH_LINK = '.closer-scratch';
const MAX_SOCKET_BYTES = 92;
// The longest observed fixture uses 52 suffix bytes. Reserve 64 for nested
// temp fixtures, leaving at least 12 bytes below Darwin's 104-byte sun_path.
// A scratch root under the canonical Darwin shared temp parent is 27 bytes.
// With the suffix it uses 91 of the 92 budgeted bytes, one byte of margin.
const SOCKET_SUFFIX_BYTES = 64;
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const REAP_INTERVAL_MS = 60 * 60 * 1000;
const REAP_PHASE_MS = 5000;
const execFileAsync = promisify(execFile);

export function assertValidationSocketBudget(root) {
  const bytes = Buffer.byteLength(root) + SOCKET_SUFFIX_BYTES;
  if (bytes > MAX_SOCKET_BYTES) {
    throw new Error(`${SOCKET_PATH_HARNESS_FAULT}: temp root ${root} and fixture suffix need ${bytes} bytes (budget ${MAX_SOCKET_BYTES})`);
  }
}

export function validationScratchEnv(env, root) {
  const result = { ...env, TMPDIR: root, TMP: root, TEMP: root };
  // Replace the closer's fixed pytest basetemp while preserving caller flags.
  if (env.HAM_RUN_DIR && env.PYTEST_ADDOPTS) {
    const path = join(root, 'p');
    const quotedPath = /[\s'"\\]/.test(path) ? `'${path.replaceAll("'", "'\\''")}'` : path;
    result.PYTEST_ADDOPTS = env.PYTEST_ADDOPTS.replace(
      /(^|\s)--basetemp=(?:"(?:\\.|[^"\\])*"|'[^']*'|\S+)/g,
      (_option, space) => `${space}--basetemp=${quotedPath}`);
  }
  return result;
}

function validatorAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function readOwner(path) {
  const file = await open(join(path, OWNER), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 10) return '';
    const buffer = Buffer.alloc(11);
    const { bytesRead } = await file.read(buffer);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await file.close(); }
}

async function orphanCandidate(path, now) {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700
      || now - Math.max(stat.mtimeMs, stat.birthtimeMs) < ORPHAN_GRACE_MS) return null;
    // Recorded closer roots follow dispatch custody, including parked launches
    // with no live process after a watcher restart.
    try {
      const evidenceDir = await readlink(join(path, HAMMER_SCRATCH_LINK));
      if (await readlink(join(evidenceDir, HAMMER_TEMPDIR_LINK)) === path) return null;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EINVAL') return null;
    }
    let owner;
    try { owner = await readOwner(path); }
    catch (error) { if (error.code !== 'ENOENT') return null; }
    if (owner !== undefined && (!/^[1-9]\d{0,9}$/.test(owner) || validatorAlive(Number(owner)))) return null;
    return stat;
  } catch { return null; }
}

async function readProcessSnapshot(timeout) {
  const { readHammerScratchProcessSnapshot } = await import('./hammer-scratch-sweep.mjs');
  return readHammerScratchProcessSnapshot({ timeout, logger: {} });
}

async function withReapInterval(base, now, sweep) {
  const uid = process.getuid();
  const { default: fsExt } = await import('fs-ext');
  const marker = await open(join(base, `.ar-hv-reap-${uid}`),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = await marker.stat();
    if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) return false;
    try { fsExt.flockSync(marker.fd, 'exnb'); }
    catch (error) {
      if (['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) return false;
      throw error;
    }
    // Retain the lock through the sweep. The marker's mtime controls cadence
    // and its contents schedule the next batch after the last completed one.
    const last = await marker.stat();
    if (last.size && now - last.mtimeMs < REAP_INTERVAL_MS) return false;
    try {
      if (!last.size) await marker.write('1', 0);
      const buffer = Buffer.alloc(14);
      const { bytesRead } = await marker.read(buffer, 0, buffer.length, 0);
      const cursor = buffer.toString('utf8', 0, bytesRead);
      const next = await sweep(NAME.test(cursor) ? cursor : '');
      await marker.write(next || '1', 0);
      await marker.truncate(next ? next.length : 1);
    } finally {
      await marker.utimes(now / 1000, now / 1000);
    }
  } finally { await marker.close(); }
}

async function completeProcessSnapshot(snapshot) {
  for (const timeout of [3000, 15_000]) {
    try {
      const result = await snapshot(timeout);
      if (!result.cwdTimedOut && result.ps?.trim() && result.lsof?.trim()) return result;
    } catch { /* A failed census cannot authorize removal. */ }
  }
  return null;
}

export async function reapValidationScratch(base, {
  now = Date.now(), snapshot = readProcessSnapshot,
  clock = () => performance.now(), listNames = readdir,
} = {}) {
  base = await realpath(base);
  await withReapInterval(base, now, async cursor => {
    const names = (await listNames(base)).filter(name => NAME.test(name) && name > cursor).sort();
    const scanDeadline = clock() + REAP_PHASE_MS;
    const candidates = new Map();
    let scanned = 0;
    for (const name of names) {
      const path = join(base, name);
      const stat = await orphanCandidate(path, now);
      if (stat) candidates.set(name, stat);
      scanned++;
      if (clock() >= scanDeadline) break;
    }
    if (candidates.size) {
      const census = await completeProcessSnapshot(snapshot);
      if (!census) {
        console.warn('hammer-validate: orphan scratch cleanup deferred because the process census was unavailable after retry');
        return cursor;
      }
      const removalDeadline = clock() + REAP_PHASE_MS;
      let completed = cursor;
      for (const [name, before] of candidates) {
        if (completed !== cursor && clock() >= removalDeadline) return completed;
        completed = name;
        const path = join(base, name);
        if (census.ps.includes(path) || census.lsof.includes(path)) continue;
        const after = await orphanCandidate(path, now);
        if (after?.ino === before.ino && after.dev === before.dev) {
          try { await execFileAsync('/bin/rm', ['-rf', '--', path], { timeout: REAP_PHASE_MS, killSignal: 'SIGKILL' }); }
          catch (error) {
            if (error.killed) console.warn('hammer-validate: orphan scratch removal exceeded its deadline');
            // An unremovable tree can wait for the next lap.
          }
        }
      }
    }
    return scanned < names.length ? names[scanned - 1] : '';
  });
}

async function createScratchIn(base, closer, checkSocketBudget = true) {
  // Pass canonical paths to tools that resolve paths before binding sockets
  // or resolving imports.
  const parent = await realpath(base);
  if (checkSocketBudget) assertValidationSocketBudget(join(parent, `${PREFIX}00000000`));
  for (;;) {
    const path = join(parent, PREFIX + randomBytes(4).toString('hex'));
    try { await mkdir(path, { mode: 0o700 }); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    try {
      await chmod(path, 0o700);
      // Closer custody uses reciprocal run links and a process census. The
      // watcher's long-lived PID would keep a detached closer root forever.
      if (!closer) await writeFile(join(path, OWNER), String(process.pid), { mode: 0o600, flag: 'wx' });
      return path;
    } catch (error) {
      await rm(path, { recursive: true, force: true });
      throw error;
    }
  }
}

export async function createValidationScratch(base, { closer = false } = {}) {
  if (closer && base != null) return createScratchIn(base, closer);
  base ??= '/tmp';
  try { return await createScratchIn(base, closer); }
  catch (error) {
    const fallback = tmpdir();
    if (fallback === base || !['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ERR_ACCESS_DENIED'].includes(error.code)) {
      throw error;
    }
    return createScratchIn(fallback, closer);
  }
}

// Fixture roots live inside the test's own disposable directory.
export function createCloserScratchForTests(base) {
  return createScratchIn(base, true, false);
}
