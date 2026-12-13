import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { processIsAbsent, SANDBOX_OWNER_MARKER } from './runner-sandbox.mjs';

function checkoutKey(root, files) {
  // Measure actual bytes. Git's status codes do not distinguish successive
  // edits to an already-dirty file, and porcelain diffs can apply filters.
  const git = (...args) => execFileSync('git', args, {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
  });
  try {
    const [topLevel, head] = git('rev-parse', '--show-toplevel', '--verify', 'HEAD').toString().split('\n');
    if (topLevel !== root || !head) return;
    const entries = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(git('ls-files', '-z', '--cached', '--others', '--exclude-standard')).split('\0');
    entries.pop();
    const hash = createHash('sha256').update(JSON.stringify([root, head, [...files].sort()]));
    for (const entry of [...new Set(entries)].sort()) {
      const file = path.join(root, entry);
      hash.update(JSON.stringify(entry));
      let stat;
      try { stat = lstatSync(file); } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        hash.update('missing');
        continue;
      }
      if (!stat.isFile() && !stat.isSymbolicLink()) return;
      const bytes = stat.isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file);
      hash.update(JSON.stringify([stat.mode, createHash('sha256').update(bytes).digest('hex')]));
    }
    return hash.digest('hex');
  } catch {
    // Source exports and a checkout changing during measurement can still run.
    return undefined;
  }
}

const COMPLETED_FLIGHT_TTL_MS = 10 * 60_000;
const WAITER_POLL_MS = 1_500;

function updateRecord(marker, flock, update) {
  // Keep the locked inode stable while replacing the JSON record atomically.
  const fd = openSync(`${marker}.lock`, 'a', 0o600);
  try {
    flock(fd, 'ex');
    let text;
    try { text = readFileSync(marker, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const { runs } = text ? JSON.parse(text) : { runs: [] };
    const { value, changed, afterWrite } = update(runs);
    if (changed) {
      writeFileSync(`${marker}.next`, JSON.stringify({ version: 1, runs }), { mode: 0o600 });
      renameSync(`${marker}.next`, marker);
    }
    afterWrite?.();
    return value;
  } finally {
    closeSync(fd);
  }
}

function ownerIsLive(file, flock) {
  let fd;
  try {
    fd = openSync(file, 'r');
    flock(fd, 'exnb');
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    if (['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) return true;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function localTestFlight(root, files) {
  let key = checkoutKey(root, files);
  if (!key) return;
  const { default: fsExt } = await import('fs-ext');
  const directory = path.join(root, 'scratch', 'test-runner');
  mkdirSync(directory, { recursive: true });
  const marker = path.join(directory, SANDBOX_OWNER_MARKER);
  const participant = { id: randomUUID(), pid: process.pid };
  const flock = fsExt.flockSync;
  const update = action => updateRecord(marker, flock, action);
  const ownerLock = id => path.join(directory, `.flight-${encodeURIComponent(id)}.lock`);

  for (;;) {
    let ownerFd;
    const owner = update(runs => {
      for (let i = runs.length - 1; i >= 0; i--) {
        const run = runs[i];
        run.waiters = run.waiters.filter(waiter => !processIsAbsent(waiter.pid));
        if (run.result) run.finishedAt ??= Date.now();
        if (run.result ? !run.waiters.length || Date.now() - run.finishedAt >= COMPLETED_FLIGHT_TTL_MS
          : !ownerIsLive(ownerLock(run.id), flock)) {
          rmSync(ownerLock(run.id), { force: true });
          runs.splice(i, 1);
        }
      }
      const run = runs.find(entry => entry.key === key && !entry.result);
      if (run) {
        run.waiters.push(participant);
        return { value: run, changed: true };
      }
      runs.push({ ...participant, key, waiters: [] });
      // Record the lock path before creating it, under the same marker lock,
      // so a crash can leave only records and lock files that peers can reclaim.
      return { changed: true, afterWrite: () => {
        ownerFd = openSync(ownerLock(participant.id), 'wx', 0o600);
        try { flock(ownerFd, 'exnb'); } catch (error) {
          closeSync(ownerFd);
          throw error;
        }
      } };
    });
    if (!owner) {
      const settle = result => {
        try {
          update(runs => {
            const index = runs.findIndex(run => run.id === participant.id);
            const run = runs[index];
            if (!run) return {};
            rmSync(ownerLock(participant.id), { force: true });
            // Publish only to callers that joined while this owner was running.
            run.waiters = run.waiters.filter(waiter => !processIsAbsent(waiter.pid));
            if (result && run.waiters.length) {
              run.result = result;
              run.finishedAt = Date.now();
            } else runs.splice(index, 1);
            return { changed: true };
          });
        } finally {
          closeSync(ownerFd);
        }
      };
      return {
        finish: (status, summary) => settle({ status, summary }),
        abandon: () => settle(),
      };
    }

    console.error('Waiting for an identical local test run in this checkout.');
    for (;;) {
      const result = update(runs => {
        const index = runs.findIndex(run => run.id === owner.id);
        const run = runs[index];
        if (!run) return { value: null };
        if (run.result) {
          run.waiters = run.waiters.filter(waiter => waiter.id !== participant.id);
          if (!run.waiters.length) runs.splice(index, 1);
          return { value: run.result, changed: true };
        }
        if (!ownerIsLive(ownerLock(run.id), flock)) return { value: null };
        return {};
      });
      if (result === null) break;
      if (result) return { result };
      await delay(WAITER_POLL_MS);
    }
    key = checkoutKey(root, files);
    if (!key) return;
  }
}
