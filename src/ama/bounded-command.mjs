import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { constants } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { writeSync } from 'node:fs';
import { controllerGroupSnapshot } from '../controller-process-census.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { currentProcessGroupId } from '../process-group-identity.mjs';

// A mirror battery and its optional replay share one controller socket.
// The controller answers each complete request after a fresh group census.
function reusableControllerValidation(fd) {
  let pipe;
  return () => new Promise(resolve => {
    if (!pipe) {
      try { pipe = new Socket({ fd, readable: true, writable: true }).unref(); }
      catch { resolve(false); return; }
      pipe.on('error', () => pipe.destroy());
    }
    if (pipe.destroyed) { resolve(false); return; }
    const token = randomUUID();
    let received = '';
    const finish = ok => {
      clearTimeout(timer);
      pipe.off('close', closed);
      pipe.off('data', onData);
      pipe.pause().unref();
      resolve(ok);
    };
    const closed = () => finish(false);
    const onData = chunk => {
      received += chunk;
      let newline;
      while ((newline = received.indexOf('\n')) !== -1) {
        const line = received.slice(0, newline);
        received = received.slice(newline + 1);
        if (line === `clear:${token}`) { finish(true); return; }
        if (line === `blocked:${token}`) { finish(false); return; }
      }
      if (received.length > 1024) finish(false);
    };
    const timer = setTimeout(() => finish(false), loadAwareTimeoutMs(10_000));
    pipe.once('close', closed);
    pipe.on('data', onData);
    pipe.resume();
    pipe.write(`complete:${process.pid}:${token}\n`);
  });
}

let confirmReusableControllerValidation;

function comparisonGroupSnapshot(pgid) {
  // The trusted census helper must not count itself as a check descendant.
  return controllerGroupSnapshot(pgid, { timeoutImpl: () => 1000,
    execFileSyncImpl: (file, args, options) => execFileSync(file, args, { ...options, detached: true }) });
}

// Retain a bounded tail. Child bytes, never CPU usage or heartbeats, reset idle.
export async function runBounded(command, args, {
  timeoutMs = 900_000, idleMs = 120_000, tailBytes = 4096, graceMs = 5000,
  cwd, env = process.env, stdout = process.stdout, stderr = process.stderr,
  observeOutput = () => {}, observeStop = () => {}, observeCleanup = () => {}, stopOnTimeoutExit = false,
  reusableControllerChannel = false, confirmDrainOnTimeout = false,
  validationSlotFd,
  spawnImpl = spawn, killImpl = (pid, signal) => process.kill(pid, signal),
  groupSnapshot = pgid => controllerGroupSnapshot(pgid, { timeoutImpl: () => 1000 }),
} = {}) {
  // A registered closer owns one group for shell + validators + test children.
  // Keeping validators in it closes the nested-detach cancellation escape.
  const controlled = Boolean(env.HAM_CONTROLLER_RECORD);
  let controllerShell;
  let confirmControllerValidation;
  if (controlled) {
    const controller = await import('./hammer-controller.mjs');
    const { assertHammerController } = controller;
    controllerShell = assertHammerController(env).shellPid;
    if (reusableControllerChannel) {
      confirmReusableControllerValidation ??= reusableControllerValidation(Number(env.HAM_CONTROLLER_FD));
    }
    confirmControllerValidation = reusableControllerChannel
      ? confirmReusableControllerValidation : controller.confirmControllerValidation;
  }
  return new Promise(resolve => {
    const started = performance.now();
    let lastOutput = started;
    let totalBytes = 0;
    let tail = Buffer.alloc(0);
    let outcome;
    let exitCode;
    let closed = false;
    let escalation;
    let cleanupDeadline;
    let escalated = false;
    let finished = false;
    let finishing = false;
    let cleanupFailed = false;
    let controllerStopRequested = false;
    const stdio = ['inherit', 'pipe', 'pipe'];
    if (validationSlotFd === 9) stdio.push(...Array(6).fill('ignore'), validationSlotFd);
    const child = spawnImpl(command, args, { cwd, env, detached: !controlled, stdio });
    stderr.write(`run-bounded: started absolute=${timeoutMs}ms idle=${idleMs}ms\n`);
    function signalGroup(signal) {
      if (!child.pid) return;
      if (controlled && (child.exitCode !== null || child.signalCode !== null)) return;
      try { killImpl(controlled ? child.pid : -child.pid, signal); }
      catch (error) {
        if (error.code !== 'ESRCH') {
          // Standalone delivery errors are diagnostic. The final group
          // observation decides whether any process can still do work.
          cleanupFailed ||= controlled;
          stderr.write(`run-bounded: cleanup ${error.code}\n`);
          if (child.exitCode === null && child.signalCode === null) {
            try { child.kill(signal); }
            catch (cause) { stderr.write(`run-bounded: direct cleanup ${cause.code}\n`); }
          }
        }
      }
    }
    function groupPresent() {
      if (!child.pid) return false;
      if (controlled) return child.exitCode === null && child.signalCode === null;
      try { killImpl(-child.pid, 0); return true; }
      catch (error) { return error.code !== 'ESRCH'; }
    }
    function standaloneGroupDrained() {
      if (!groupPresent()) return true;
      // Run the census from the supervisor, outside the validator group.
      // A zombie can keep the group probe positive. A live member of any
      // UID, or an unreadable census, keeps the result unconfirmed.
      try {
        const members = groupSnapshot(child.pid);
        if (members.length === 0) return true;
        const pids = members.slice(0, 8).map(member => member.pid).join(',');
        stderr.write(`run-bounded: cleanup live pgid=${child.pid} members=${members.length} pids=${pids}\n`);
        return false;
      } catch (error) {
        stderr.write(`run-bounded: cleanup census unavailable (${error.code || 'unreadable'})\n`);
        return false;
      }
    }
    function escalate() {
      escalated = true;
      // KILL delivery is asynchronous. Give the group a bounded drain window,
      // even when the leader has already closed its pipes.
      cleanupDeadline = setTimeout(() => {
        // Permission failures cannot turn an idle bound into an infinite lease
        // hold. Report unknown cleanup as failure; canonical worker teardown
        // remains responsible for any process we could not terminate.
        cleanupFailed ||= !closed;
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish();
      }, 1000);
      signalGroup('SIGKILL');
    }
    // `true` confirms every timeout outcome; a list confirms only those outcomes,
    // so every other stop still asks the controller to end the whole group.
    const drainOutcomes = Array.isArray(confirmDrainOnTimeout) ? confirmDrainOnTimeout
      : ['absolute-timeout', 'no-progress-timeout', 'child-check-timeout'];
    const canConfirmTimeoutDrain = () => Boolean(confirmDrainOnTimeout) && exitCode === 124
      && drainOutcomes.includes(outcome);
    let comparisonDrain;
    async function drainTimedOutComparison() {
      // The candidate already passed a controller census, and the close shell
      // is waiting for this validator. Keep the replay attached for cancellation
      // and clean up only excess members once its wrapper can no longer fork.
      const until = performance.now() + graceMs;
      try {
        do {
          const members = comparisonGroupSnapshot(controllerShell);
          if (![controllerShell, process.pid].every(pid => members.some(member => member.pid === pid))) return false;
          const remaining = members.filter(({ pid }) => pid !== controllerShell && pid !== process.pid);
          if (remaining.length === 0) return true;
          for (const { pid } of remaining) {
            if (performance.now() >= until) return false;
            if (currentProcessGroupId({ pid }) !== controllerShell) continue;
            try { killImpl(pid, 'SIGKILL'); }
            catch (error) { if (error.code !== 'ESRCH') return false; }
          }
          await delay(25);
        } while (!controllerStopRequested && performance.now() < until);
      } catch { /* The owning controller handles unconfirmed cleanup. */ }
      return false;
    }
    function requestControllerStop() {
      if (controllerStopRequested) return;
      controllerStopRequested = true;
      // FD 4 is a private inherited pipe to the owning controller.
      try { writeSync(Number(env.HAM_CONTROLLER_FD), 'stop\n'); }
      catch { cleanupFailed = true; }
    }
    async function finish() {
      if (finished || finishing) return;
      finishing = true;
      let confirmed = false;
      if (comparisonDrain && !await comparisonDrain) cleanupFailed = true;
      if (controlled && (!outcome || (canConfirmTimeoutDrain() && closed && !cleanupFailed))) {
        confirmed = await confirmControllerValidation();
        if (!confirmed) {
          cleanupFailed = true;
          if (canConfirmTimeoutDrain()) requestControllerStop();
          else stop('validation-drain-unconfirmed', 125);
        }
      } else if (controlled && canConfirmTimeoutDrain()) {
        requestControllerStop();
      }
      finished = true;
      clearInterval(deadline);
      clearTimeout(escalation);
      clearTimeout(cleanupDeadline);
      // A successful KILL delivery alone does not confirm group drain.
      const unconfirmed = cleanupFailed || (!controlled && escalated && !standaloneGroupDrained());
      for (const [signal, handler] of handlers) process.off(signal, handler);
      if (unconfirmed) exitCode = 125;
      stdout.write(tail);
      stdout.write('\n');
      const timeoutDrained = canConfirmTimeoutDrain() && confirmed && !controllerStopRequested;
      const cleanup = unconfirmed ? 'unconfirmed' : controlled && outcome && !timeoutDrained ? 'controller-owned' : 'finished';
      stderr.write(`run-bounded: ${outcome || 'exited'} elapsed=${Math.round(performance.now() - started)}ms idle=${Math.round(performance.now() - lastOutput)}ms bytes=${totalBytes} cleanup=${cleanup} status=${exitCode}\n`);
      try { observeCleanup({ reason: outcome || 'exited', cleanup, status: exitCode }); }
      catch { /* The caller treats a missing receipt as unconfirmed. */ }
      resolve(exitCode);
    }
    function stop(reason, code) {
      if (outcome) return;
      outcome = reason;
      exitCode = code;
      // A registered controller may stop this process as soon as FD 4 is
      // notified. Let the caller retain the reason before requesting teardown.
      try { observeStop(reason, code); } catch { /* Cleanup still owns the group. */ }
      // An optional comparison may return its timeout only after the owning
      // controller observes that the entire check group drained.
      if (controlled && !canConfirmTimeoutDrain()) requestControllerStop();
      signalGroup('SIGTERM');
      // Keep escalation after leader exit: pipe closure is not group closure.
      escalation ??= setTimeout(escalate, graceMs);
    }
    const handlers = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGALRM'].map(signal => {
      const handler = () => {
        if (controlled && canConfirmTimeoutDrain()) requestControllerStop();
        stop(signal === 'SIGALRM' ? 'external-timeout:SIGALRM' : `canceled:${signal}`,
          signal === 'SIGALRM' ? 124 : 128 + constants.signals[signal]);
      };
      process.on(signal, handler);
      return [signal, handler];
    });
    const deadline = setInterval(() => {
      if (closed && escalation && !groupPresent()) {
        finish();
        return;
      }
      const now = performance.now();
      if (now - started >= timeoutMs) stop('absolute-timeout', 124);
      else if (now - lastOutput >= idleMs) stop('no-progress-timeout', 124);
    }, Math.min(100, idleMs, timeoutMs));
    const capture = (chunk, stream) => {
      // Diagnostic observers cannot interrupt process-group cleanup.
      try { observeOutput(chunk, stream); } catch { /* Retain the bounded command result. */ }
      lastOutput = performance.now();
      totalBytes += chunk.length;
      tail = Buffer.concat([tail, chunk.subarray(-tailBytes)]).subarray(-tailBytes);
    };
    child.stdout.on('data', chunk => capture(chunk, 'stdout'));
    child.stderr.on('data', chunk => capture(chunk, 'stderr'));
    child.on('error', error => {
      stderr.write(`run-bounded: spawn ${error.code}\n`);
      exitCode = 127;
    });
    child.on('exit', (code, signal) => {
      if (finished) return;
      if (stopOnTimeoutExit && code === 124) stop('child-check-timeout', 124);
      if (!outcome) exitCode = code ?? 128 + constants.signals[signal];
      if (controlled && canConfirmTimeoutDrain() && !controllerStopRequested) {
        comparisonDrain = drainTimedOutComparison();
      }
      signalGroup('SIGTERM');
      if (!escalation) escalation = setTimeout(escalate, graceMs);
    });
    child.on('close', () => {
      if (finished) return;
      closed = true;
      if (!escalation || !groupPresent()) finish();
    });
  });
}
