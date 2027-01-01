import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { timerDelayMs } from './load-aware-timeout.mjs';
import { resolveProgressTimeoutMs } from './reviewer-timeout.mjs';
import { PROGRESS_TIMEOUT_REASON_PREFIX, FIRST_OUTPUT_TIMEOUT_REASON_PREFIX } from './reviewer-timeout-reason.mjs';

const DEFAULT_KILL_GRACE_MS = 5_000;
const DEFAULT_FAILURE_TAIL_BYTES = 8 * 1024;
const SPAWN_DETACHED = true;
const GROUP_SUPERVISOR = fileURLToPath(new URL('./process-group-supervisor.mjs', import.meta.url));
const SUPPORTED_OPTIONS = new Set([
  'cwd',
  'env',
  'failureTailBytes',
  'firstOutputTimeout',
  'input',
  'killGraceMs',
  'maxBuffer',
  'onSpawn',
  'onMessage',
  'onStdoutData',
  'progressTimeout',
  'progressOnStdoutOnly',
  'reapGroupOnExit',
  'settleAfterKillMs',
  'signal',
  'stderrPath',
  'stdoutPath',
  'stdoutCapture',
  'timeout',
  'stallReviewer',
  'onStall',
]);

function tailText(value, maxBytes = DEFAULT_FAILURE_TAIL_BYTES) {
  const text = String(value || '');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let result = '';
  let bytes = 0;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index];
    const charBytes = Buffer.byteLength(char, 'utf8');
    if (bytes + charBytes > maxBytes) break;
    result = char + result;
    bytes += charBytes;
  }
  return `[truncated to last ${maxBytes} bytes]\n${result}`;
}

function formatCapturedFailureDetails({ stdout, stderr, maxBytes = DEFAULT_FAILURE_TAIL_BYTES, frameStreams = false } = {}) {
  const sections = [];
  const stdoutTail = tailText(stdout, maxBytes).trim();
  const stderrTail = tailText(stderr, maxBytes).trim();
  for (const [stream, text] of [['stdout', stdoutTail], ['stderr', stderrTail]]) {
    if (!text) continue;
    sections.push(frameStreams
      ? text.split(/\r?\n/).map(line => `${stream} tail | ${line}`).join('\n')
      : `${stream} tail:\n${text}`);
  }
  return sections.join('\n');
}

function readTailText(filePath, maxBytes = DEFAULT_FAILURE_TAIL_BYTES) {
  if (!filePath || maxBytes <= 0) return '';
  let fd = null;
  try {
    const { size } = statSync(filePath);
    if (size <= 0) return '';
    const truncated = size > maxBytes;
    const banner = `[truncated to last ${maxBytes} bytes]\n`;
    if (truncated && Buffer.byteLength(banner, 'utf8') >= maxBytes) {
      return banner.slice(0, maxBytes);
    }
    const payloadMaxBytes = truncated
      ? maxBytes - Buffer.byteLength(banner, 'utf8')
      : maxBytes;
    const bytesToRead = Math.min(size, payloadMaxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    fd = openSync(filePath, 'r');
    readSync(fd, buffer, 0, bytesToRead, size - bytesToRead);
    let start = 0;
    while (start < buffer.length && (buffer[start] & 0xC0) === 0x80) {
      start += 1;
    }
    const text = buffer.subarray(start).toString('utf8');
    return truncated ? `${banner}${text}` : text;
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// Signal the child's WHOLE process group, not just the child.
// `process.kill(-pid, sig)` targets the group whose pgid === pid, which holds
// because spawnCapturedProcessGroup always spawns `detached: true` (setsid):
// the child becomes its own session/group leader, so its pid IS the pgid.
// Group-targeting is the point — reviewer/remediator CLIs fork grandchildren
// (language servers, gh subprocesses) that would survive a plain child.kill
// and leak past timeouts.
//
// Fallback semantics: ESRCH (group already gone) returns false — nothing to
// do, and retrying against a dead pid risks a RECYCLED pid that now belongs
// to an unrelated process group; the kernel reusing the pid is exactly why we
// never re-derive the group from anything but the live child handle. Any
// other error (e.g. EPERM from a setuid grandchild in the group) falls back
// to `child.kill(signal)`, which is safe because Node signals only the exact
// child process it spawned and tracks its liveness — degraded (grandchildren
// may survive) but never misdirected.
function signalProcessGroup(child, signal) {
  if (!child?.pid) return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    try {
      child.kill(signal);
      return true;
    } catch {
      return false;
    }
  }
}

function validateOptions(options = {}) {
  const unknown = Object.keys(options).filter((key) => !SUPPORTED_OPTIONS.has(key));
  if (unknown.length > 0) {
    throw new TypeError(`Unsupported spawnCapturedProcessGroup options: ${unknown.join(', ')}`);
  }
}

function spawnCapturedProcessGroup(command, args, options = {}) {
  validateOptions(options);
  const {
    env,
    cwd,
    input = null,
    timeout = 0,
    progressTimeout = resolveProgressTimeoutMs(env),
    progressOnStdoutOnly = false,
    // One-shot deadline for the FIRST byte on either pipe. Unlike
    // progressTimeout this is armed once and cleared permanently on first
    // output, never re-armed. Legacy non-streaming CLI callers may disable it.
    firstOutputTimeout = 0,
    stallReviewer = null,
    onStall = receipt => console.error(`[reviewer-stall] ${JSON.stringify(receipt)}`),
    killGraceMs = DEFAULT_KILL_GRACE_MS,
    maxBuffer = 10 * 1024 * 1024,
    onSpawn,
    onMessage,
    onStdoutData,
    signal,
    failureTailBytes = DEFAULT_FAILURE_TAIL_BYTES,
    stdoutPath = null,
    stdoutCapture = 'all',
    stderrPath = null,
    reapGroupOnExit = false,
    // Hard settle deadline, opt-in (0 = off). Normally the promise settles on
    // 'close'. When the group cannot be signalled (it runs as another OS user
    // behind sudo) neither a kill nor the exit reap can force that, so settle
    // this long after the SIGKILL was due, or after the main process exited,
    // without waiting for 'close'. An abandoned process is left running.
    settleAfterKillMs = 0,
  } = options;
  if (stdoutCapture !== 'all' && stdoutCapture !== 'tail') {
    throw new TypeError(`Unsupported stdoutCapture: ${stdoutCapture}`);
  }

  return new Promise((resolve, reject) => {
    const stdoutFd = stdoutPath ? openSync(stdoutPath, 'w') : null;
    const stderrFd = stderrPath ? openSync(stderrPath, 'w') : null;
    const child = spawn(reapGroupOnExit ? process.execPath : command, reapGroupOnExit ? [GROUP_SUPERVISOR] : args, {
      // Give the command its original environment via IPC. In particular,
      // target-specific NODE_OPTIONS must not run in the supervisor.
      env: reapGroupOnExit ? {} : env,
      cwd,
      detached: SPAWN_DETACHED,
      stdio: [
        input === null ? 'ignore' : 'pipe',
        stdoutFd === null ? 'pipe' : stdoutFd,
        stderrFd === null ? 'pipe' : stderrFd,
        ...(onMessage || reapGroupOnExit ? ['ipc'] : []),
      ],
    });

    const startedAt = Date.now();
    let wallTimeoutMs = timeout;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let outputOverflow = false;
    let groupExitHandled = false;
    let commandExit;
    let settled = false;
    let timeoutReason = null;
    let pendingKill = false;
    let killTimer = null;
    let wallTimer = null;
    let progressTimer = null;
    let firstOutputTimer = null;
    let settleTimer = null;
    let sawFirstOutput = false;
    let firstOutputAt = null;
    let lastProgressAt = startedAt;
    let fileProgressTimer = null;
    let lastStdoutSize = 0;
    let lastStderrSize = 0;
    let abortListenerAttached = false;

    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer);
      if (wallTimer) clearTimeout(wallTimer);
      if (progressTimer) clearTimeout(progressTimer);
      if (firstOutputTimer) clearTimeout(firstOutputTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (fileProgressTimer) clearInterval(fileProgressTimer);
      settleTimer = null;
      killTimer = null;
      wallTimer = null;
      progressTimer = null;
      firstOutputTimer = null;
      fileProgressTimer = null;
      if (signal && abortListenerAttached) {
        signal.removeEventListener('abort', onAbort);
        abortListenerAttached = false;
      }
      if (stdoutFd !== null) closeSync(stdoutFd);
      if (stderrFd !== null) closeSync(stderrFd);
    };

    const sendToSupervisor = message => {
      if (child.connected) child.send(message, () => {});
    };
    const signalGroup = signal => reapGroupOnExit
      ? sendToSupervisor({ signal })
      : signalProcessGroup(child, signal);

    const requestKill = (reason) => {
      if (settled) return;
      if (!timeoutReason && stallReviewer && (
        reason.startsWith(PROGRESS_TIMEOUT_REASON_PREFIX)
        || reason.startsWith(FIRST_OUTPUT_TIMEOUT_REASON_PREFIX)
      )) {
        const receipt = {
          reviewer: stallReviewer,
          startedAt: new Date(startedAt).toISOString(),
          firstOutputAt: firstOutputAt === null ? null : new Date(firstOutputAt).toISOString(),
          lastProgressAt: new Date(lastProgressAt).toISOString(),
          stalledAt: new Date().toISOString(),
          firstOutputBudgetMs: firstOutputTimeout,
          noProgressWindowMs: progressTimeout,
          ceilingMs: wallTimeoutMs,
          reason: reason.startsWith(FIRST_OUTPUT_TIMEOUT_REASON_PREFIX) ? 'first-output' : 'no-progress',
        };
        // A receipt sink must not prevent termination or release of the seat.
        try { onStall(receipt); } catch { /* best-effort telemetry */ }
      }
      if (!timeoutReason) timeoutReason = reason;
      if (groupExitHandled) return;
      if (!child.pid) {
        pendingKill = true;
        return;
      }
      pendingKill = false;
      if (!killTimer) {
        signalGroup('SIGTERM');
        killTimer = setTimeout(() => {
          signalGroup('SIGKILL');
        }, killGraceMs);
      }
      if (settleAfterKillMs > 0 && !settleTimer) {
        settleTimer = setTimeout(() => abandon(null, null, 'SIGKILL'), killGraceMs + settleAfterKillMs);
      }
    };

    const armProgressTimer = () => {
      if (progressTimer) clearTimeout(progressTimer);
      lastProgressAt = Date.now();
      if (progressTimeout > 0) {
        progressTimer = setTimeout(() => {
          requestKill(`${PROGRESS_TIMEOUT_REASON_PREFIX} ${progressTimeout}ms`);
        }, progressTimeout);
      }
    };

    // Fires at most once, and only before any output has been seen.
    const armFirstOutputTimer = () => {
      if (firstOutputTimeout > 0 && !sawFirstOutput) {
        firstOutputTimer = setTimeout(() => {
          requestKill(`${FIRST_OUTPUT_TIMEOUT_REASON_PREFIX} ${firstOutputTimeout}ms`);
        }, firstOutputTimeout);
      }
    };

    // Permanent: once the child has written a byte, the first-output deadline
    // is retired for the life of the process. It is never re-armed.
    const noteFirstOutput = () => {
      if (sawFirstOutput) return;
      sawFirstOutput = true;
      firstOutputAt = Date.now();
      if (firstOutputTimer) clearTimeout(firstOutputTimer);
      firstOutputTimer = null;
    };

    const statSize = (filePath) => {
      if (!filePath) return 0;
      try {
        return statSync(filePath).size;
      } catch {
        return 0;
      }
    };

    const readSideChannelOutput = () => {
      if (stdoutPath) {
        stdoutBytes = statSize(stdoutPath);
        stdout = readTailText(stdoutPath, Math.min(maxBuffer, failureTailBytes));
      }
      if (stderrPath) {
        stderrBytes = statSize(stderrPath);
        stderr = readTailText(stderrPath, Math.min(maxBuffer, failureTailBytes));
      }
    };

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      readSideChannelOutput();
      cleanup();
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    };

    const onAbort = () => {
      requestKill('aborted');
    };

    child.on('spawn', () => {
      if (typeof onSpawn === 'function') {
        try {
          // The pgid reported here is persisted by callers (the watcher's
          // reviewed_prs.reviewer_pgid) and later used for liveness probes and
          // group kills long after this process may have restarted. pgid=pid
          // is ONLY true because the spawn is detached (setsid). If someone
          // flips SPAWN_DETACHED, the child would share OUR process group and
          // a stored "pgid" would (a) be wrong and (b) let a later
          // kill(-pgid) — possibly against a since-RECYCLED pid — SIGKILL an
          // unrelated group or the daemon's own. Fail the spawn loudly
          // instead of reporting a fabricated group id.
          assert.equal(SPAWN_DETACHED, true, 'onSpawn pgid=pid assumes detached process groups');
          onSpawn({ pid: child.pid, pgid: child.pid });
        } catch (err) {
          requestKill(`onSpawn callback failed: ${err?.message || err}`);
        }
      }
      if (pendingKill) requestKill(timeoutReason || 'aborted');
      if (reapGroupOnExit && !timeoutReason) {
        sendToSupervisor({ start: { command, args, env: env ?? process.env, relayMessages: Boolean(onMessage) } });
      }
    });

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
        abortListenerAttached = true;
      }
    }

    const armWallTimer = () => {
      if (wallTimer) clearTimeout(wallTimer);
      wallTimer = setTimeout(() => {
        requestKill(`timed out after ${wallTimeoutMs}ms`);
      }, timerDelayMs(startedAt + wallTimeoutMs - Date.now()));
    };
    const handleCommandMessage = message => {
      if (settled || timeoutReason) return;
      try {
        // The owner validates the plan and persists its lease before extending
        // the timer. Budgets are total elapsed time, never relative renewals.
        const nextMs = onMessage(message);
        if (Number.isFinite(nextMs) && nextMs > 0 && (wallTimeoutMs === 0 || nextMs > wallTimeoutMs)) {
          wallTimeoutMs = timerDelayMs(nextMs);
          armWallTimer();
        }
      } catch (err) {
        requestKill(`onMessage callback failed: ${err?.message || err}`);
      }
    };
    if (onMessage && !reapGroupOnExit) child.on('message', handleCommandMessage);
    if (timeout > 0) armWallTimer();
    armProgressTimer();
    armFirstOutputTimer();
    // Poll side-channel sizes to observe first output, re-arm the no-progress
    // kill, or enforce maxBuffer mid-flight. When these are all
    // are disabled — agent-os-hq paths sometimes set progressTimeout=0 with
    // maxBuffer=Infinity — the previous always-on timer was hot for no
    // reason 99% of the time.
    if ((stdoutPath || stderrPath) && (firstOutputTimeout > 0 || progressTimeout > 0 || Number.isFinite(maxBuffer))) {
      const outputBudgetMs = Math.min(firstOutputTimeout || Infinity, progressTimeout || Infinity);
      const intervalMs = Number.isFinite(outputBudgetMs)
        ? Math.max(25, Math.min(1_000, Math.floor(outputBudgetMs / 4)))
        : 250;
      fileProgressTimer = setInterval(() => {
        if (settled) return;
        const stdoutSize = statSize(stdoutPath);
        const stderrSize = statSize(stderrPath);
        if (stdoutSize > maxBuffer || stderrSize > maxBuffer) {
          const exceeded = stdoutSize > maxBuffer ? stdoutSize : stderrSize;
          requestKill(`maxBuffer exceeded (${maxBuffer} bytes; saw ${exceeded} bytes)`);
          return;
        }
        const stdoutProgress = stdoutSize !== lastStdoutSize;
        if (stdoutProgress || stderrSize !== lastStderrSize) {
          lastStdoutSize = stdoutSize;
          lastStderrSize = stderrSize;
          if (stdoutProgress || !progressOnStdoutOnly) {
            noteFirstOutput();
            armProgressTimer();
          }
        }
      }, intervalMs);
    }

    const appendChecked = (target, targetBytes, chunk) => {
      const text = dataToText(chunk);
      const nextBytes = targetBytes + Buffer.byteLength(text, 'utf8');
      if (nextBytes > maxBuffer) {
        requestKill(`maxBuffer exceeded (${maxBuffer} bytes)`);
        if (reapGroupOnExit) {
          // Keep the kill and exit handlers armed until owned-group cleanup
          // runs, even if the leader ignores TERM or exits with closed pipes.
          outputOverflow = true;
          return null;
        }
        const err = new Error(`Command failed: maxBuffer exceeded (${maxBuffer} bytes)`);
        finishReject(err);
        return null;
      }
      return { text: target + text, bytes: nextBytes };
    };

    const dataToText = (chunk) => (
      typeof chunk === 'string' ? chunk : chunk.toString()
    );

    child.stdout?.setEncoding('utf8').on('data', (data) => {
      if (settled || outputOverflow) return;
      noteFirstOutput();
      // Streamed CLIs can emit an unbounded transcript. The consumer sees every
      // chunk, while only a diagnostic tail is retained in this mode.
      const next = stdoutCapture === 'tail'
        ? { text: tailText(stdout + dataToText(data), failureTailBytes), bytes: stdoutBytes }
        : appendChecked(stdout, stdoutBytes, data);
      if (next !== null) {
        stdout = next.text;
        stdoutBytes = next.bytes;
        const progress = typeof onStdoutData === 'function' ? onStdoutData(dataToText(data)) : true;
        if (progress !== false) armProgressTimer();
      }
    });

    child.stderr?.setEncoding('utf8').on('data', (data) => {
      if (settled || outputOverflow) return;
      if (!progressOnStdoutOnly) {
        noteFirstOutput();
        armProgressTimer();
      }
      const next = appendChecked(stderr, stderrBytes, data);
      if (next !== null) {
        stderr = next.text;
        stderrBytes = next.bytes;
      }
    });

    child.on('error', (err) => {
      finishReject(err);
    });

    if (reapGroupOnExit) child.on('message', ({ type, code, signal, message, payload }) => {
      if (settled) return;
      if (type === 'message') { handleCommandMessage(payload); return; }
      groupExitHandled = true;
      commandExit = { code, signal, ...(type === 'error' && { error: Object.assign(new Error(message), { code }) }) };
      if (wallTimer) clearTimeout(wallTimer);
      if (progressTimer) clearTimeout(progressTimer);
      if (firstOutputTimer) clearTimeout(firstOutputTimer);
      // Cancellation already owns the full TERM → KILL interval, including
      // when the command exits and its descendants close every capture pipe.
      if (killTimer) return;
      signalGroup('SIGKILL');
      if (settleAfterKillMs > 0) {
        settleTimer = setTimeout(() => abandon(code, signal, 'exit'), settleAfterKillMs);
      }
    });

    // Settle without 'close' (see settleAfterKillMs). Data still buffered in a
    // pipe is lost, so a caller that needs all of it uses side-channel files.
    function abandon(code, exitSignal, after) {
      if (settled) return;
      const note = after === 'exit'
        ? `stdio stayed open ${settleAfterKillMs}ms after the process exited`
        : `the process group did not exit ${settleAfterKillMs}ms after SIGKILL`;
      try { child.stdout?.destroy(); } catch { /* already closed */ }
      try { child.stderr?.destroy(); } catch { /* already closed */ }
      try { child.stdin?.destroy(); } catch { /* already closed */ }
      if (reapGroupOnExit && child.connected) child.disconnect();
      try { child.unref(); } catch { /* already gone */ }
      finishFromClose(commandExit ? commandExit.code : code, commandExit ? commandExit.signal : exitSignal,
        { note: `abandoned: ${note}` });
    }

    child.on('close', (code, closeSignal) => {
      if (commandExit?.error && !timeoutReason) { finishReject(commandExit.error); return; }
      if (commandExit) {
        finishFromClose(commandExit.code, commandExit.signal);
        return;
      }
      if (reapGroupOnExit && !timeoutReason) {
        finishReject(Object.assign(new Error('Process group supervisor exited before reporting command status.'), {
          code, signal: closeSignal, abandoned: true,
        }));
        return;
      }
      finishFromClose(code, closeSignal);
    });

    function finishFromClose(code, closeSignal, { note = '' } = {}) {
      if (settled) return;
      settled = true;
      readSideChannelOutput();
      cleanup();
      if ((stdoutCapture === 'all' && stdoutBytes > maxBuffer) || stderrBytes > maxBuffer) {
        const exceeded = stdoutBytes > maxBuffer ? stdoutBytes : stderrBytes;
        const err = new Error(`Command failed: maxBuffer exceeded (${maxBuffer} bytes; saw ${exceeded} bytes)`);
        err.code = code;
        err.exitCode = code;
        err.signal = closeSignal;
        err.killed = closeSignal != null || timeoutReason !== null;
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      if (code === 0 && !timeoutReason) {
        resolve({ stdout, stderr, code, signal: closeSignal, ...(note && { abandoned: true }) });
        return;
      }
      const reason = timeoutReason || `failed with code ${code}${closeSignal ? ` signal ${closeSignal}` : ''}`;
      const reviewerStalled = Boolean(stallReviewer && (
        timeoutReason?.startsWith(PROGRESS_TIMEOUT_REASON_PREFIX)
        || timeoutReason?.startsWith(FIRST_OUTPUT_TIMEOUT_REASON_PREFIX)
      ));
      const details = formatCapturedFailureDetails({ stdout, stderr, maxBytes: failureTailBytes,
        frameStreams: reviewerStalled });
      const err = new Error(`${reviewerStalled ? '[reviewer-stalled] ' : ''}Command ${reason}${note ? ` (${note})` : ''}${details ? `\n${details}` : ''}`);
      err.reviewerStalled = reviewerStalled;
      err.code = timeoutReason === 'aborted' ? 'ABORT_ERR' : code;
      err.exitCode = code;
      err.signal = closeSignal;
      err.killed = closeSignal != null || timeoutReason !== null;
      err.runnerKillReason = timeoutReason;
      err.timedOut = timeoutReason?.startsWith('timed out') || false;
      err.progressTimedOut = timeoutReason?.startsWith(PROGRESS_TIMEOUT_REASON_PREFIX) || false;
      err.firstOutputTimedOut = timeoutReason?.startsWith(FIRST_OUTPUT_TIMEOUT_REASON_PREFIX) || false;
      err.aborted = timeoutReason === 'aborted';
      err.abandoned = Boolean(note);
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    }

    child.stdin?.on('error', (err) => {
      if (err?.code === 'EPIPE') return;
      finishReject(err);
    });

    if (input !== null && child.stdin) {
      child.stdin.end(input);
    }
  });
}

export {
  DEFAULT_FAILURE_TAIL_BYTES,
  DEFAULT_KILL_GRACE_MS,
  PROGRESS_TIMEOUT_REASON_PREFIX,
  FIRST_OUTPUT_TIMEOUT_REASON_PREFIX,
  formatCapturedFailureDetails,
  spawnCapturedProcessGroup,
};
