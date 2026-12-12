import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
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

function updateRecord(marker, flock, update) {
  for (;;) {
    const fd = openSync(marker, 'a+', 0o600);
    try {
      flock(fd, 'ex');
      const opened = fstatSync(fd), current = lstatSync(marker);
      // A contender may have opened the old inode before the atomic rename.
      if (opened.dev !== current.dev || opened.ino !== current.ino) continue;
      const text = readFileSync(fd, 'utf8');
      const { runs } = text ? JSON.parse(text) : { runs: [] };
      const { value, changed } = update(runs);
      if (changed) {
        writeFileSync(`${marker}.next`, JSON.stringify({ version: 1, runs }), { mode: 0o600 });
        renameSync(`${marker}.next`, marker);
      }
      return value;
    } finally {
      closeSync(fd);
    }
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
  const update = action => updateRecord(marker, fsExt.flockSync, action);

  for (;;) {
    const owner = update(runs => {
      for (let i = runs.length - 1; i >= 0; i--) {
        const run = runs[i];
        run.waiters = run.waiters.filter(waiter => !processIsAbsent(waiter.pid));
        if (run.result ? !run.waiters.length : processIsAbsent(run.pid)) runs.splice(i, 1);
      }
      const run = runs.find(entry => entry.key === key && !entry.result);
      if (run) run.waiters.push(participant);
      else runs.push({ ...participant, key, waiters: [] });
      return { value: run, changed: true };
    });
    if (!owner) {
      return {
        finish: (status, summary) => update(runs => {
          const index = runs.findIndex(run => run.id === participant.id);
          const run = runs[index];
          if (!run) return {};
          // Publish only to callers that joined while this owner was running.
          if (run.waiters.length) run.result = { status, summary };
          else runs.splice(index, 1);
          return { changed: true };
        }),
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
        if (processIsAbsent(run.pid)) return { value: null };
        return {};
      });
      if (result === null) break;
      if (result) return { result };
      await delay(100);
    }
    key = checkoutKey(root, files);
    if (!key) return;
  }
}
